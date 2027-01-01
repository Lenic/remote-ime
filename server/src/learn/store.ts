// 用户数据 user.db（docs/architecture.md 第 5、8 节）：学到的词频、自造词、词间搭配和隐藏的系统词。
//
// 只存学习规则需要的东西，不存上屏文字的记录：
//
//   word    词、读音、次数、最近一次的时间、是不是自造词
//   pair    前词、后词、次数、最近一次的时间
//   hidden  M-S-d 删掉的系统词（读音 + 词）和什么时候删的
//   mark    删掉的词、学回来的系统词，各在什么时候：别的电脑也要跟着删、跟着恢复
//   peer    别的电脑学到的那几份（docs/architecture.md 8.3）；word、pair、hidden、mark 只记这台自己的
//   setting 服务端设置：密码的 scrypt 哈希、配置（直接写库，不走批量写回）
//   app     每个应用进入时的中英设置和上次的状态（直接写库）
//   site    浏览器里每个网站的，和 app 一样；只记切换过的，切回英文就删掉
//
// 查到的次数是几台电脑加起来的（合并的规则在 merge.ts）；没有别的电脑时就是这台自己的。
//
// 数据不多（几千到几万行），打开时整份读进内存，查词只查内存；改动先改内存、记下哪些行脏了，
// flush() 在一个事务里写回。什么时候 flush 由 persist.ts 用 RxJS 安排（批量写库），关闭时也会写。
// 全部是普通的同步函数。

import type { LearnRecord, Merged, PeerFile } from './merge.ts';

import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { gunzipSync, gzipSync } from 'node:zlib';

import {
  addPair,
  addWord,
  beyond,
  key2,
  laterMark,
  mergeRecords,
  parseFile,
  phoneRevision,
  split2,
  toFile,
  unpairedAt,
} from './merge.ts';

/** 只让自己读写：里面有学到的词和密码的哈希。文件不存在、文件系统不支持权限时算了，不影响使用。 */
function ownerOnly(path: string, mode: number): void {
  try {
    chmodSync(path, mode);
  } catch {
    // 比如装在不分权限的外接盘上
  }
}

/** setting 表里放配置的那一项（内容由 net/config.ts 管）；导出、导入也用。 */
export const CONFIG_SETTING = 'config';

/** user.db 的表结构版本。 */
export const USERDB_SCHEMA_VERSION = 2;

/** 每个应用进入时的中英设置：记住上次（默认）、默认中文、默认英文（docs/architecture.md 6.1）。 */
export const APP_MODES = ['last', 'zh', 'en'] as const;
export type AppMode = (typeof APP_MODES)[number];

/** app 表里的一行；site 表也一样，id 是域名。 */
export interface AppRow {
  /** 应用标识：macOS 是 bundle id */
  id: string;
  mode: AppMode;
  /** 上次的中英状态，没记过是 null */
  last: 'zh' | 'en' | null;
  /** 应用的名字，给设置页看；客户端没报过就没有 */
  name?: string;
}

/** 用户词表里的一行：学到的词频，或者自造词。 */
export interface UserWord {
  /** 空格分隔的无调全拼（ü 记 v），和系统词库一样 */
  pinyin: string;
  text: string;
  /** 学到的次数 */
  count: number;
  /** 最近一次学到的时间，Unix 秒 */
  last: number;
  /** 自造词：系统词库里没有，从你锁定过的字造出来的 */
  made: boolean;
}

/** 搭配表里的一行：prev 后面紧跟 next 出现过几次。 */
export interface UserPair {
  prev: string;
  next: string;
  count: number;
  last: number;
}

/** 隐藏的系统词。 */
export interface HiddenWord {
  pinyin: string;
  text: string;
}

/** 导出、导入用的整份数据。 */
export interface UserData {
  words: UserWord[];
  pairs: UserPair[];
  hidden: HiddenWord[];
}

/** 导入时可以一起替换的设置；没给的那几项不动。 */
export interface UserSettings {
  apps?: AppRow[];
  sites?: AppRow[];
  /** 配置，和 setting 表里存的一样：只有和默认值不同的项 */
  config?: Record<string, unknown>;
}

const EMPTY: LearnRecord = { epoch: 0, words: [], pairs: [], hidden: [], deleted: [], unpaired: [] };

/** 没有时间的隐藏（合并功能以前记的、导入的）：谁都比它晚。 */
const LONG_AGO = 1;

function syllableCount(pinyin: string): number {
  return pinyin.split(' ').length;
}

function recordOf({ words, pairs, hidden, deleted, unpaired }: Merged, epoch: number): LearnRecord {
  const pair = (k: string) => {
    const [pinyin, text] = split2(k);
    return { pinyin, text };
  };
  return {
    epoch,
    words: [...words.values()],
    pairs: [...pairs.values()],
    hidden: [...hidden].map(([k, h]) => ({ ...pair(k), ...h })),
    deleted: [...deleted].map(([k, at]) => ({ ...pair(k), at })),
    unpaired: [...unpaired].map(([text, at]) => ({ text, at })),
  };
}

/** 别的电脑的一份。 */
export interface Peer {
  id: string;
  name: string;
  /** 取它时云上的 ETag：没变就不用再取。空的是拷来的、不是从云上取的（见 belongTo） */
  etag: string;
  /** 那份里的随机数；手机的是 phone- 加一个数（merge.ts 的 phoneRevision） */
  stamp: string;
}

/** 手机刚交来、还没传到 R2 的那份，etag 记成这个。 */
export const UNSENT = 'unsent';

export class UserStore {
  readonly path: string;
  private readonly db: DatabaseSync;
  private readonly now: () => number;
  // 查词看的是合起来的结果
  private readonly words = new Map<string, Map<string, UserWord>>();
  private readonly pairMap = new Map<string, UserPair>();
  private readonly hiddenMap = new Map<string, Set<string>>();
  /** 这台自己的 */
  private own: Merged = mergeRecords([], 0);
  /** 别的电脑加起来的 */
  private others: Merged = mergeRecords([], 0);
  private readonly peerMap = new Map<string, Peer & { record: LearnRecord }>();
  private readonly dirtyWords = new Set<string>();
  private readonly dirtyPairs = new Set<string>();
  private readonly dirtyHidden = new Set<string>();
  private readonly dirtyDeleted = new Set<string>();
  private readonly dirtyUnpaired = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private changes = 0;
  private ownChanged = 0;
  private madeMax = 0;
  private replaced = 0;
  private closed = false;

  /** 打开（没有就新建）user.db；path 是 ':memory:' 时只在内存里，用于测试和评测。 */
  constructor(path: string, opts: { now?: () => number } = {}) {
    this.path = path;
    this.now = opts.now ?? (() => Math.floor(Date.now() / 1000));
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    if (path !== ':memory:') ownerOnly(path, 0o600); // 新建的 -wal、-shm 跟着这个文件的权限走，所以先改它
    try {
      if (path !== ':memory:') {
        this.db.exec('PRAGMA journal_mode = WAL');
        // 旧版留在盘上的不会跟着变，单独改；没有时不管
        for (const f of [`${path}-wal`, `${path}-shm`]) ownerOnly(f, 0o600);
      }
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS word (
          pinyin TEXT NOT NULL, text TEXT NOT NULL, count INTEGER NOT NULL, last INTEGER NOT NULL, made INTEGER NOT NULL,
          PRIMARY KEY (pinyin, text)) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS pair (
          prev TEXT NOT NULL, next TEXT NOT NULL, count INTEGER NOT NULL, last INTEGER NOT NULL,
          PRIMARY KEY (prev, next)) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS hidden (pinyin TEXT NOT NULL, text TEXT NOT NULL, PRIMARY KEY (pinyin, text)) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS setting (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS app (id TEXT PRIMARY KEY, mode TEXT NOT NULL, last TEXT, name TEXT) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS site (id TEXT PRIMARY KEY, mode TEXT NOT NULL, last TEXT) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS mark (kind TEXT NOT NULL, a TEXT NOT NULL, b TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (kind, a, b)) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS peer (id TEXT PRIMARY KEY, etag TEXT NOT NULL, data BLOB NOT NULL) WITHOUT ROWID;
      `);
      // name 是 2026-12-23 加的一列。旧版服务端读写时不管它，所以不用改版本号，退回旧版也打得开
      const has = (table: string, column: string) =>
        (this.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === column);
      if (!has('app', 'name')) this.db.exec('ALTER TABLE app ADD COLUMN name TEXT');
      if (!has('hidden', 'at')) this.db.exec(`ALTER TABLE hidden ADD COLUMN at INTEGER NOT NULL DEFAULT ${LONG_AGO}`);
      const v = this.db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as
        { value: string } | undefined;
      if (!v)
        this.db
          .prepare("INSERT INTO meta (key, value) VALUES ('schema_version', ?)")
          .run(String(USERDB_SCHEMA_VERSION));
      else if (v.value === '1') {
        // 版本 1 的库：这一版只多了 setting 和 app 两张表，上面已经建好
        this.db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run(String(USERDB_SCHEMA_VERSION));
      } else if (v.value !== String(USERDB_SCHEMA_VERSION)) {
        throw new Error(`用户数据 ${path} 的表结构版本是 ${v.value}，这个版本的服务端只认 ${USERDB_SCHEMA_VERSION}`);
      }
      this.load();
    } catch (err) {
      this.db.close();
      throw err;
    }
  }

  private load(): void {
    const all = <T>(sql: string) => this.db.prepare(sql).all() as unknown as T[];
    this.own = mergeRecords([], 0);
    for (const r of all<Omit<UserWord, 'made'> & { made: number }>(
      'SELECT pinyin, text, count, last, made FROM word',
    )) {
      this.own.words.set(key2(r.pinyin, r.text), {
        pinyin: r.pinyin,
        text: r.text,
        count: Number(r.count),
        last: Number(r.last),
        made: !!r.made,
      });
    }
    for (const r of all<UserPair>('SELECT prev, next, count, last FROM pair')) {
      this.own.pairs.set(key2(r.prev, r.next), {
        prev: r.prev,
        next: r.next,
        count: Number(r.count),
        last: Number(r.last),
      });
    }
    for (const r of all<HiddenWord & { at: number }>('SELECT pinyin, text, at FROM hidden'))
      this.own.hidden.set(key2(r.pinyin, r.text), { hidden: true, at: Number(r.at) });
    for (const r of all<{ kind: string; a: string; b: string; at: number }>('SELECT kind, a, b, at FROM mark')) {
      if (r.kind === 'word') this.own.deleted.set(key2(r.a, r.b), Number(r.at));
      else if (r.kind === 'pair') this.own.unpaired.set(r.a, Number(r.at));
      else if (r.kind === 'shown') this.own.hidden.set(key2(r.a, r.b), { hidden: false, at: Number(r.at) });
    }
    this.peerMap.clear();
    for (const r of all<{ id: string; etag: string; data: Uint8Array }>('SELECT id, etag, data FROM peer')) {
      try {
        const { record, name, stamp } = parseFile(JSON.parse(gunzipSync(r.data).toString('utf8')));
        this.peerMap.set(r.id, { id: r.id, etag: r.etag, name, stamp, record });
      } catch (err) {
        // 不能因此起不来；不在 peers 里，下次同步会重新取
        console.error(
          `[remote-ime] 另一台电脑的学习记录读不出来，先不算：${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    this.combine();
  }

  /**
   * 把这台的和别的电脑的重新合一遍。别的电脑后来删掉的词、后来的整份导入，也要从这台自己的那份里去掉，
   * 不然这台再打一次，以前的次数又全回来了。join：还没合并过的话，这次就算加入。
   */
  private combine(join = false): void {
    const peers = [...this.peerMap.values()].map((p) => p.record);
    const mine = this.epoch;
    const epoch = Math.max(mine ?? 0, ...peers.map((r) => r.epoch));
    if (mine === null) {
      // 第一次加入：以前学的全留着，和别的电脑的加在一起
      if (join && this.merging) {
        this.setMeta('joined', String(Math.max(this.now(), epoch)));
        this.setMeta('epoch', String(epoch));
      }
    } else if (mine < epoch && epoch <= this.joinedAt) {
      // 那次导入在这台加入以前，只是现在才看到：和第一次加入一样，以前学的留着
      this.setMeta('epoch', String(epoch));
      this.ownChanged++;
    } else if (mine < epoch) {
      const { own } = this;
      const drop = <T>(m: Map<string, T>, at: (v: T) => number, dirty: Set<string>) => {
        for (const [k, v] of m) if (at(v) <= epoch && m.delete(k)) dirty.add(k);
      };
      drop(own.words, (w) => w.last, this.dirtyWords);
      drop(own.pairs, (p) => p.last, this.dirtyPairs);
      drop(own.hidden, (h) => h.at, this.dirtyHidden);
      drop(own.deleted, (at) => at, this.dirtyDeleted);
      drop(own.unpaired, (at) => at, this.dirtyUnpaired);
      // 先把去掉的写进库，再改 epoch：中间断电的话，下次打开重做一遍
      this.flush();
      this.setMeta('epoch', String(epoch));
      this.replaced++;
      this.ownChanged++;
    }
    this.others = mergeRecords(peers, epoch, this.own);
    for (const [k, w] of this.own.words) {
      if (w.last <= (this.others.deleted.get(k) ?? -1)) this.dropOwn(this.own.words, k, this.dirtyWords);
    }
    for (const [k, p] of this.own.pairs) {
      if (p.last <= unpairedAt(this.others, p)) this.dropOwn(this.own.pairs, k, this.dirtyPairs);
    }
    this.words.clear();
    this.pairMap.clear();
    this.hiddenMap.clear();
    this.madeMax = 0;
    for (const k of this.own.words.keys()) this.showWord(k);
    for (const k of this.others.words.keys()) if (!this.own.words.has(k)) this.showWord(k);
    for (const k of this.own.pairs.keys()) this.showPair(k);
    for (const k of this.others.pairs.keys()) if (!this.own.pairs.has(k)) this.showPair(k);
    for (const k of this.own.hidden.keys()) this.showHidden(k);
    for (const k of this.others.hidden.keys()) if (!this.own.hidden.has(k)) this.showHidden(k);
  }

  private dropOwn(m: Map<string, unknown>, k: string, dirty: Set<string>): void {
    if (!m.delete(k)) return;
    dirty.add(k);
    this.ownChanged++;
  }

  /** 一个词合起来是什么样，写进查词用的表里。 */
  private showWord(k: string): void {
    const own = this.own.words.get(k);
    const other = this.others.words.get(k);
    const w = own && other ? addWord(own, other) : (own ?? other);
    if (w) {
      let m = this.words.get(w.pinyin);
      if (!m) this.words.set(w.pinyin, (m = new Map()));
      m.set(w.text, w);
      if (w.made) this.madeMax = Math.max(this.madeMax, syllableCount(w.pinyin));
      return;
    }
    const [pinyin, text] = split2(k);
    const m = this.words.get(pinyin);
    if (m?.delete(text) && m.size === 0) this.words.delete(pinyin);
  }

  private showPair(k: string): void {
    const own = this.own.pairs.get(k);
    const other = this.others.pairs.get(k);
    const p = own && other ? addPair(own, other) : (own ?? other);
    if (p) this.pairMap.set(k, p);
    else this.pairMap.delete(k);
  }

  private hiddenMark(k: string): { hidden: boolean; at: number } | undefined {
    const own = this.own.hidden.get(k);
    const other = this.others.hidden.get(k);
    return own && other ? laterMark(own, other) : (own ?? other);
  }

  private showHidden(k: string): void {
    const [pinyin, text] = split2(k);
    let s = this.hiddenMap.get(pinyin);
    if (this.hiddenMark(k)?.hidden) {
      if (!s) this.hiddenMap.set(pinyin, (s = new Set()));
      s.add(text);
    } else if (s?.delete(text) && s.size === 0) this.hiddenMap.delete(pinyin);
  }

  // ---------- 改动通知 ----------

  /** 每次改动加一；查词缓存据此作废。 */
  get version(): number {
    return this.changes;
  }

  /** 整份替换（这台或别的电脑导入）过几次；替换以前的学习回执据此作废。 */
  get generation(): number {
    return this.replaced;
  }

  /** 有没有还没写进 user.db 的改动。 */
  get dirty(): boolean {
    return (
      this.dirtyWords.size +
        this.dirtyPairs.size +
        this.dirtyHidden.size +
        this.dirtyDeleted.size +
        this.dirtyUnpaired.size >
      0
    );
  }

  /** 每次改动后调用 fn；返回取消订阅的函数。 */
  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private touched(): void {
    this.changes++;
    for (const fn of this.listeners) fn();
  }

  // ---------- 用户词 ----------

  /** 自造词最长有几个音节（决定词格里的边最长多少）。 */
  get maxMadeSyllables(): number {
    return this.madeMax;
  }

  word(pinyin: string, text: string): UserWord | undefined {
    return this.words.get(pinyin)?.get(text);
  }

  wordsAt(pinyin: string): Iterable<UserWord> {
    return this.words.get(pinyin)?.values() ?? [];
  }

  /** 读音以 prefix 开头的用户词（整个扫一遍，调用方自己缓存）。 */
  wordsFrom(prefix: string): UserWord[] {
    return [...this.words].flatMap(([pinyin, m]) => (pinyin.startsWith(prefix) ? [...m.values()] : []));
  }

  /** 读音以 prefix 开头的隐藏词有几个。 */
  hiddenFrom(prefix: string): number {
    let n = 0;
    for (const [pinyin, s] of this.hiddenMap) if (pinyin.startsWith(prefix)) n += s.size;
    return n;
  }

  /**
   * 改一个词。count 是合起来的次数：和现在差多少，就加减在这台自己的那份上；减到没有了就去掉。
   * 撤回学习也走这里，不算删词。
   */
  putWord(w: UserWord): void {
    const k = key2(w.pinyin, w.text);
    const own = this.own.words.get(k);
    const count = (own?.count ?? 0) + w.count - (this.word(w.pinyin, w.text)?.count ?? 0);
    const last = Math.max(w.last, (this.deletedAt(k) ?? -1) + 1); // 刚删过又打出来的（同一秒、时钟差一点）也要算在删之后
    if (count > 0) this.own.words.set(k, { ...w, count, last });
    else this.own.words.delete(k);
    this.dirtyWords.add(k);
    this.ownChanged++;
    this.showWord(k);
    this.touched();
  }

  private deletedAt(k: string): number | undefined {
    const [a, b] = [this.own.deleted.get(k), this.others.deleted.get(k)];
    return a !== undefined && b !== undefined ? Math.max(a, b) : (a ?? b);
  }

  /** 删掉一个词，别的电脑学的也一起删。 */
  deleteWord(pinyin: string, text: string): boolean {
    const w = this.word(pinyin, text);
    if (!w) return false;
    const k = key2(pinyin, text);
    this.own.words.delete(k);
    this.others.words.delete(k);
    this.own.deleted.set(k, Math.max(this.now(), w.last));
    this.dirtyWords.add(k);
    this.dirtyDeleted.add(k);
    this.ownChanged++;
    this.showWord(k);
    this.touched();
    return true;
  }

  // ---------- 搭配 ----------

  get pairCount(): number {
    return this.pairMap.size;
  }

  pair(prev: string, next: string): UserPair | undefined {
    return this.pairMap.get(key2(prev, next));
  }

  /** 改一条搭配；count 的意思和 putWord 一样。 */
  putPair(p: UserPair): void {
    const k = key2(p.prev, p.next);
    const count = (this.own.pairs.get(k)?.count ?? 0) + p.count - (this.pairMap.get(k)?.count ?? 0);
    const last = Math.max(p.last, unpairedAt(this.own, p) + 1, unpairedAt(this.others, p) + 1);
    if (count > 0) this.own.pairs.set(k, { ...p, count, last });
    else this.own.pairs.delete(k);
    this.dirtyPairs.add(k);
    this.ownChanged++;
    this.showPair(k);
    this.touched();
  }

  /** 删掉含这个词的全部搭配（删词时连带），别的电脑学的也一起删。返回删了几条。 */
  deletePairsWith(text: string): number {
    let n = 0;
    let last = 0;
    for (const [k, p] of this.pairMap) {
      if (p.prev !== text && p.next !== text) continue;
      last = Math.max(last, p.last);
      this.own.pairs.delete(k);
      this.others.pairs.delete(k);
      this.pairMap.delete(k);
      this.dirtyPairs.add(k);
      n++;
    }
    if (n) {
      this.own.unpaired.set(text, Math.max(this.now(), last));
      this.dirtyUnpaired.add(text);
      this.ownChanged++;
      this.touched();
    }
    return n;
  }

  // ---------- 隐藏的系统词 ----------

  isHidden(pinyin: string, text: string): boolean {
    return this.hiddenMap.get(pinyin)?.has(text) ?? false;
  }

  hiddenAt(pinyin: string): ReadonlySet<string> | undefined {
    return this.hiddenMap.get(pinyin);
  }

  /** 已经隐藏的也再记一次时间：别的电脑可能刚恢复过它，只是还没传过来，后来的为准。 */
  hide(pinyin: string, text: string): void {
    this.markHidden(pinyin, text, true);
  }

  unhide(pinyin: string, text: string): boolean {
    if (!this.isHidden(pinyin, text)) return false;
    this.markHidden(pinyin, text, false);
    return true;
  }

  private markHidden(pinyin: string, text: string, hidden: boolean): void {
    const k = key2(pinyin, text);
    this.own.hidden.set(k, { hidden, at: Math.max(this.now(), (this.hiddenMark(k)?.at ?? 0) + 1) });
    this.dirtyHidden.add(k);
    this.ownChanged++;
    this.showHidden(k);
    this.touched();
  }

  // ---------- 整份数据 ----------

  /** 全部用户词，不排序、不复制，只读。 */
  *allWords(): Iterable<Readonly<UserWord>> {
    for (const m of this.words.values()) yield* m.values();
  }

  /** 全部隐藏的系统词，不排序。 */
  *allHidden(): Iterable<HiddenWord> {
    for (const [pinyin, s] of this.hiddenMap) for (const text of s) yield { pinyin, text };
  }

  /** 整份数据，按读音和词排好（导出用）。 */
  snapshot(): UserData {
    const words = [...this.words.values()].flatMap((m) => [...m.values()].map((w) => ({ ...w })));
    words.sort((a, b) => a.pinyin.localeCompare(b.pinyin) || a.text.localeCompare(b.text));
    const pairs = [...this.pairMap.values()].map((p) => ({ ...p }));
    pairs.sort((a, b) => a.prev.localeCompare(b.prev) || a.next.localeCompare(b.next));
    const hidden = [...this.hiddenMap].flatMap(([pinyin, s]) => [...s].map((text) => ({ pinyin, text })));
    hidden.sort((a, b) => a.pinyin.localeCompare(b.pinyin) || a.text.localeCompare(b.text));
    return { words, pairs, hidden };
  }

  /** 在一个事务里写库：写到一半出错就什么都没变。 */
  private transaction(work: () => void): void {
    this.db.exec('BEGIN');
    try {
      work();
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /** 把这台自己的那份整份换成 r（在事务里用）。 */
  private writeOwn(r: LearnRecord): void {
    this.db.exec('DELETE FROM word; DELETE FROM pair; DELETE FROM hidden; DELETE FROM mark;');
    const iw = this.db.prepare('INSERT OR REPLACE INTO word (pinyin, text, count, last, made) VALUES (?, ?, ?, ?, ?)');
    for (const w of r.words) iw.run(w.pinyin, w.text, w.count, w.last, w.made ? 1 : 0);
    const ip = this.db.prepare('INSERT OR REPLACE INTO pair (prev, next, count, last) VALUES (?, ?, ?, ?)');
    for (const p of r.pairs) ip.run(p.prev, p.next, p.count, p.last);
    const ih = this.db.prepare('INSERT OR REPLACE INTO hidden (pinyin, text, at) VALUES (?, ?, ?)');
    const im = this.db.prepare('INSERT OR REPLACE INTO mark (kind, a, b, at) VALUES (?, ?, ?, ?)');
    for (const h of r.hidden) {
      if (h.hidden) ih.run(h.pinyin, h.text, h.at);
      else im.run('shown', h.pinyin, h.text, h.at);
    }
    for (const d of r.deleted) im.run('word', d.pinyin, d.text, d.at);
    for (const d of r.unpaired) im.run('pair', d.text, '', d.at);
  }

  /** 库里整份换过以后，从头读一遍。 */
  private reload(): void {
    this.clearDirty();
    this.replaced++;
    this.ownChanged++;
    this.load();
    this.touched();
  }

  /**
   * 用 data 整份替换现有数据，并马上写进 user.db（导入用；替换前的备份由调用方做）。
   * 全在一个事务里：写到一半出错就什么都没变。密码不在 data 里，从来不动。
   *
   * 开着合并时，几台电脑合起来的结果都换成 data：记下时间，别的电脑在那以前学的都不算了。
   * 没开（或者还没合并过一次）时只管这台，别的电脑以前拿来的那几份也去掉；以后再开，算第一次加入。
   * 有手机交来过的话也要记下时间：不然手机下次一交，导入以前学的又回来了。
   */
  replaceAll(data: UserData & UserSettings): void {
    const everywhere = this.merging && this.epoch !== null;
    const phones = this.peers.filter((p) => phoneRevision(p.stamp) !== null).map((p) => p.id);
    const epoch = everywhere || phones.length ? Math.max(this.now(), (this.epoch ?? 0) + 1) : null;
    this.transaction(() => {
      this.writeOwn({
        ...EMPTY,
        words: data.words,
        pairs: data.pairs,
        hidden: data.hidden.map((h) => ({ ...h, hidden: true, at: epoch ?? LONG_AGO })),
      });
      if (!everywhere) {
        const drop = this.db.prepare('DELETE FROM peer WHERE id = ?');
        for (const p of this.peers) if (!phones.includes(p.id)) drop.run(p.id);
      }
      this.setMeta('epoch', epoch === null ? undefined : String(epoch));
      if (data.apps) {
        this.db.exec('DELETE FROM app');
        for (const a of data.apps) this.putApp(a);
      }
      if (data.sites) {
        this.db.exec('DELETE FROM site');
        for (const s of data.sites) this.putSite(s);
      }
      if (data.config)
        this.setSetting(CONFIG_SETTING, Object.keys(data.config).length ? JSON.stringify(data.config) : undefined);
    });
    this.reload();
  }

  // ---------- 几台电脑合并（docs/architecture.md 8.3） ----------

  /** meta 表里的一项。 */
  private meta(key: string): string | undefined {
    return (this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined)?.value;
  }

  private setMeta(key: string, value: string | undefined): void {
    if (value === undefined) this.db.prepare('DELETE FROM meta WHERE key = ?').run(key);
    else this.db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(key, value);
  }

  /** 最近一次整份换掉是什么时候；还没和别的电脑合并过是 null。 */
  private get epoch(): number | null {
    const v = this.meta('epoch');
    return v === undefined ? null : Number(v);
  }

  /** 什么时候加入合并的（Unix 秒）；别的电脑在那以前的导入，不用这台跟着换。 */
  private get joinedAt(): number {
    return Number(this.meta('joined') ?? 0);
  }

  /** 合并过没有：没有的话，以前学的都算这台自己的。 */
  get joined(): boolean {
    return this.epoch !== null;
  }

  /** 开着合并没有。关掉以后，别的电脑已经拿来的词留着，只是不再更新。 */
  get merging(): boolean {
    return this.meta('merging') === '1';
  }

  set merging(on: boolean) {
    this.setMeta('merging', on ? '1' : undefined);
  }

  /** 上次传上去的那份的随机数：看得出云上的是不是这台写的。 */
  get stamp(): string | undefined {
    return this.meta('stamp');
  }

  set stamp(v: string | undefined) {
    this.setMeta('stamp', v);
  }

  /** 这台自己的那份每改一次就加一；据此决定要不要再传。 */
  get ownVersion(): number {
    return this.ownChanged;
  }

  /** 这台自己的那份。 */
  record(): LearnRecord {
    return recordOf(this.own, this.epoch ?? 0);
  }

  get peers(): Peer[] {
    return [...this.peerMap.values()].map(({ id, name, etag, stamp }) => ({ id, name, etag, stamp }));
  }

  /** 手机交来它自己学到的那份；比已经有的旧、一样就不用换，返回 false。 */
  putPhone(file: Omit<PeerFile, 'etag'>): boolean {
    const revision = phoneRevision(file.stamp ?? '');
    if (revision === null) throw new TypeError('不是手机的学习记录');
    if (revision <= (phoneRevision(this.peerMap.get(file.id)?.stamp ?? '') ?? -1)) return false;
    this.putPeers([{ ...file, etag: UNSENT }]);
    return true;
  }

  /** 别的电脑（手机）的那份，存着的样子。 */
  peerData(id: string): Uint8Array {
    return (this.db.prepare('SELECT data FROM peer WHERE id = ?').get(id) as { data: Uint8Array }).data;
  }

  /** 替手机传到 R2 了。 */
  peerSent(id: string, etag: string): void {
    this.db.prepare('UPDATE peer SET etag = ? WHERE id = ?').run(etag, id);
    this.peerMap.get(id)!.etag = etag;
  }

  /** 除了 id 那份，这台和别的电脑的合在一起：给手机的，它自己那份在它手里。 */
  recordWithout(id: string): LearnRecord {
    const epoch = this.epoch ?? 0;
    const peers = [...this.peerMap.values()].filter((p) => p.id !== id).map((p) => p.record);
    return recordOf(mergeRecords([this.record(), ...peers], epoch), epoch);
  }

  /**
   * 换上别的电脑新的那几份，重新合一遍；还没合并过的话就算加入了，所以要把取到的一次给齐。
   *
   * 那台整份换掉过（导入、恢复备份），这台在那以前学的就要去掉。里面可能有还没传出去的，去掉就找不回来，
   * 所以先调用 beforeReplace（name 是那台的名字）让调用方备份；它抛错就什么都不改。
   */
  putPeers(files: readonly PeerFile[], beforeReplace?: (name: string) => void): void {
    if (this.epoch !== null) {
      const since = Math.max(this.epoch, this.joinedAt);
      const newest = files.reduce<PeerFile | undefined>(
        (a, f) => (f.record.epoch > (a?.record.epoch ?? since) ? f : a),
        undefined,
      );
      if (newest) beforeReplace?.(newest.name);
    }
    // 拷来的那份要换成它自己传的了：它没有的部分留在这台自己的里面，不能跟着没了
    const rests = files.flatMap((f) => {
      const old = this.peerMap.get(f.id);
      return old?.etag === '' ? [beyond(old.record, f.record)] : [];
    });
    this.flush();
    try {
      this.transaction(() => {
        for (const r of rests) this.addOwn(r);
        this.writeDirty();
        const put = this.db.prepare('INSERT OR REPLACE INTO peer (id, etag, data) VALUES (?, ?, ?)');
        for (const f of files) put.run(f.id, f.etag, f.data);
      });
    } catch (err) {
      if (rests.length) this.reload(); // 内存里已经加上了，退回库里的样子
      throw err;
    }
    this.clearDirty();
    for (const { id, etag, name, stamp = '', record } of files) this.peerMap.set(id, { id, etag, name, stamp, record });
    this.combine(true);
    this.touched();
  }

  /** 把 r 加进这台自己的那份；这台后来跟着别的电脑换过的话，那以前的不加。 */
  private addOwn(r: LearnRecord): void {
    const { own, joinedAt } = this;
    const epoch = this.epoch ?? 0;
    const since = r.epoch < epoch && epoch > joinedAt ? epoch : -1;
    const add = <T>(m: Map<string, T>, dirty: Set<string>, k: string, at: number, merge: (old: T | undefined) => T) => {
      if (at <= since) return;
      m.set(k, merge(m.get(k)));
      dirty.add(k);
    };
    for (const w of r.words) add(own.words, this.dirtyWords, key2(w.pinyin, w.text), w.last, (old) => addWord(old, w));
    for (const p of r.pairs) add(own.pairs, this.dirtyPairs, key2(p.prev, p.next), p.last, (old) => addPair(old, p));
    for (const { pinyin, text, hidden, at } of r.hidden)
      add(own.hidden, this.dirtyHidden, key2(pinyin, text), at, (old) => laterMark(old, { hidden, at }));
    for (const { pinyin, text, at } of r.deleted)
      add(own.deleted, this.dirtyDeleted, key2(pinyin, text), at, (old = 0) => Math.max(old, at));
    for (const { text, at } of r.unpaired)
      add(own.unpaired, this.dirtyUnpaired, text, at, (old = 0) => Math.max(old, at));
    this.ownChanged++;
  }

  /**
   * user.db 里“自己的那份”是哪台电脑的。和现在这台对不上（整个目录或 user.db 是从别的电脑拷来的，
   * 或者两个服务端用了同一个标识，这台换了新的），就把它记成那台的，这台从库里存着的自己那份、或者从零开始：
   * 合起来的结果不变，也不会算两遍。那台自己传的取下来以后，它没有的部分再算回这台的（putPeers）。
   * 还没合并过的不用分：以前学的都算这台的，和第一次加入一样。
   */
  belongTo(id: string, name = ''): void {
    const before = this.meta('owner');
    if (before === id) return;
    if (before === undefined || !this.joined) {
      this.setMeta('stamp', undefined);
      return this.setMeta('owner', id);
    }
    this.flush();
    const old = gzipSync(JSON.stringify(toFile(this.record(), name, '')));
    const mine = this.peerMap.get(id)?.record ?? { ...EMPTY, epoch: this.epoch ?? 0 };
    this.transaction(() => {
      this.db.prepare('INSERT OR REPLACE INTO peer (id, etag, data) VALUES (?, ?, ?)').run(before, '', old);
      this.db.prepare('DELETE FROM peer WHERE id = ?').run(id);
      this.writeOwn(mine);
      this.setMeta('epoch', String(mine.epoch));
      this.setMeta('owner', id);
      this.setMeta('stamp', undefined);
    });
    this.reload();
  }

  // ---------- 设置和每个应用（直接写库） ----------

  /** setting 表里的一项，没有是 undefined。 */
  setting(key: string): string | undefined {
    const r = this.db.prepare('SELECT value FROM setting WHERE key = ?').get(key) as { value: string } | undefined;
    return r?.value;
  }

  /** 写一项设置；value 是 undefined 时删掉。 */
  setSetting(key: string, value: string | undefined): void {
    if (value === undefined) this.db.prepare('DELETE FROM setting WHERE key = ?').run(key);
    else this.db.prepare('INSERT OR REPLACE INTO setting (key, value) VALUES (?, ?)').run(key, value);
  }

  /** 一个应用的设置；没记过是 undefined。 */
  app(id: string): AppRow | undefined {
    return this.modeRow('app', id);
  }

  private modeRow(table: 'app' | 'site', id: string): AppRow | undefined {
    const r = this.db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as
      { id: string; mode: string; last: string | null; name?: string | null } | undefined;
    if (!r) return undefined;
    const mode: AppMode = r.mode === 'zh' || r.mode === 'en' ? r.mode : 'last';
    return {
      id: r.id,
      mode,
      last: r.last === 'zh' || r.last === 'en' ? r.last : null,
      ...(r.name ? { name: r.name } : {}),
    };
  }

  /** 记过的全部应用，按标识排（设置页用）。 */
  apps(): AppRow[] {
    return (this.db.prepare('SELECT id FROM app ORDER BY id').all() as { id: string }[]).map((r) => this.app(r.id)!);
  }

  /** 一个网站（域名）的设置；没记过是 undefined。 */
  site(id: string): AppRow | undefined {
    return this.modeRow('site', id);
  }

  /** 记过的全部网站，按域名排。 */
  sites(): AppRow[] {
    return (this.db.prepare('SELECT id FROM site ORDER BY id').all() as { id: string }[]).map((r) => this.site(r.id)!);
  }

  /** 在一个网站上切换了中英。 */
  setSiteLang(id: string, last: 'zh' | 'en'): void {
    this.putSite({ id, mode: 'last', ...this.site(id), last });
  }

  /** 在设置页改了一个网站进入时的中英。 */
  setSiteMode(id: string, mode: AppMode): void {
    this.putSite({ id, last: null, ...this.site(id), mode });
  }

  /** 没有另外设置、上次又是英文的网站不留：没记过的本来就是英文，不多留一条去过哪里。 */
  private putSite({ id, mode, last }: AppRow): void {
    if (mode === 'last' && last !== 'zh') this.deleteSite(id);
    else this.db.prepare('INSERT OR REPLACE INTO site (id, mode, last) VALUES (?, ?, ?)').run(id, mode, last);
  }

  deleteSite(id: string): void {
    this.db.prepare('DELETE FROM site WHERE id = ?').run(id);
  }

  putApp(row: AppRow): void {
    this.db
      .prepare('INSERT OR REPLACE INTO app (id, mode, last, name) VALUES (?, ?, ?, ?)')
      .run(row.id, row.mode, row.last, row.name ?? null);
  }

  /** 忘掉一个应用；下次用到它时重新从英文开始记。 */
  deleteApp(id: string): void {
    this.db.prepare('DELETE FROM app WHERE id = ?').run(id);
  }

  // ---------- 写回 ----------

  /** 把内存里的改动在一个事务里写进 user.db。没有改动时什么都不做。 */
  flush(): void {
    if (!this.dirty || this.closed) return;
    this.transaction(() => this.writeDirty());
    this.clearDirty();
  }

  /** 写改过的那些行（在事务里用）。 */
  private writeDirty(): void {
    const upW = this.db.prepare('INSERT OR REPLACE INTO word (pinyin, text, count, last, made) VALUES (?, ?, ?, ?, ?)');
    const delW = this.db.prepare('DELETE FROM word WHERE pinyin = ? AND text = ?');
    for (const k of this.dirtyWords) {
      const w = this.own.words.get(k);
      if (w) upW.run(w.pinyin, w.text, w.count, w.last, w.made ? 1 : 0);
      else delW.run(...split2(k));
    }
    const upP = this.db.prepare('INSERT OR REPLACE INTO pair (prev, next, count, last) VALUES (?, ?, ?, ?)');
    const delP = this.db.prepare('DELETE FROM pair WHERE prev = ? AND next = ?');
    for (const k of this.dirtyPairs) {
      const p = this.own.pairs.get(k);
      if (p) upP.run(p.prev, p.next, p.count, p.last);
      else delP.run(...split2(k));
    }
    const upM = this.db.prepare('INSERT OR REPLACE INTO mark (kind, a, b, at) VALUES (?, ?, ?, ?)');
    const delM = this.db.prepare('DELETE FROM mark WHERE kind = ? AND a = ? AND b = ?');
    const mark = (kind: string, [a, b]: [string, string], at: number | undefined) =>
      at === undefined ? delM.run(kind, a, b) : upM.run(kind, a, b, at);
    const upH = this.db.prepare('INSERT OR REPLACE INTO hidden (pinyin, text, at) VALUES (?, ?, ?)');
    const delH = this.db.prepare('DELETE FROM hidden WHERE pinyin = ? AND text = ?');
    for (const k of this.dirtyHidden) {
      const h = this.own.hidden.get(k);
      if (h?.hidden) upH.run(...split2(k), h.at);
      else delH.run(...split2(k));
      mark('shown', split2(k), h && !h.hidden ? h.at : undefined);
    }
    for (const k of this.dirtyDeleted) mark('word', split2(k), this.own.deleted.get(k));
    for (const k of this.dirtyUnpaired) mark('pair', [k, ''], this.own.unpaired.get(k));
  }

  private clearDirty(): void {
    for (const d of [this.dirtyWords, this.dirtyPairs, this.dirtyHidden, this.dirtyDeleted, this.dirtyUnpaired])
      d.clear();
  }

  /**
   * 先 flush，再用 VACUUM INTO 写一份完整拷贝到 file。先写到 `.part`，写完才改名：
   * 写到一半断电、磁盘满时不会留下一份坏的，还被当成今天已经备份过。
   */
  backupTo(file: string): void {
    this.flush();
    mkdirSync(dirname(file), { recursive: true });
    ownerOnly(dirname(file), 0o700);
    const part = `${file}.part`;
    rmSync(part, { force: true });
    try {
      writeFileSync(part, '', { mode: 0o600 }); // VACUUM INTO 可以写进空文件，权限就定好了
      this.db.prepare('VACUUM INTO ?').run(part);
      renameSync(part, file);
    } catch (err) {
      rmSync(part, { force: true });
      throw err;
    }
  }

  /** 写回改动后关闭。 */
  close(): void {
    if (this.closed) return;
    this.flush();
    this.closed = true;
    this.listeners.clear();
    this.db.close();
  }
}
