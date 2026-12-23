// 用户数据 user.db（docs/architecture.md 第 5、8 节）：学到的词频、自造词、词间搭配和隐藏的系统词。
//
// 只存学习规则需要的东西，不存上屏文字的记录：
//
//   word    词、读音、次数、最近一次的时间、是不是自造词
//   pair    前词、后词、次数、最近一次的时间
//   hidden  M-S-d 删掉的系统词（读音 + 词）
//   setting 服务端设置：密码的 scrypt 哈希、配置（第 6 个 PR 加，直接写库，不走批量写回）
//   app     每个应用进入时的中英设置和上次的状态（第 6 个 PR 加，直接写库）
//   site    浏览器里每个网站的，和 app 一样；只记切换过的，切回英文就删掉
//
// 数据不多（几千到几万行），打开时整份读进内存，查词只查内存；改动先改内存、记下哪些行脏了，
// flush() 在一个事务里写回。什么时候 flush 由 persist.ts 用 RxJS 安排（批量写库），关闭时也会写。
// 全部是普通的同步函数。

import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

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

const SEP = '\t';
const key2 = (a: string, b: string) => a + SEP + b;
const split2 = (k: string) => k.split(SEP) as [string, string];

function syllableCount(pinyin: string): number {
  return pinyin.split(' ').length;
}

export class UserStore {
  readonly path: string;
  private readonly db: DatabaseSync;
  private readonly words = new Map<string, Map<string, UserWord>>();
  private readonly pairMap = new Map<string, UserPair>();
  private readonly hiddenMap = new Map<string, Set<string>>();
  private readonly dirtyWords = new Set<string>();
  private readonly dirtyPairs = new Set<string>();
  private readonly dirtyHidden = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private changes = 0;
  private madeMax = 0;
  private replaced = 0;
  private closed = false;

  /** 打开（没有就新建）user.db；path 是 ':memory:' 时只在内存里，用于测试和评测。 */
  constructor(path: string) {
    this.path = path;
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
      `);
      // name 是 2026-12-23 加的一列。旧版服务端读写时不管它，所以不用改版本号，退回旧版也打得开
      const columns = this.db.prepare('PRAGMA table_info(app)').all() as { name: string }[];
      if (!columns.some((c) => c.name === 'name')) this.db.exec('ALTER TABLE app ADD COLUMN name TEXT');
      const v = this.db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string } | undefined;
      if (!v) this.db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', ?)").run(String(USERDB_SCHEMA_VERSION));
      else if (v.value === '1') {
        // 第 5 个 PR 建的库：只多了 setting 和 app 两张表，上面已经建好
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
    for (const r of this.db.prepare('SELECT pinyin, text, count, last, made FROM word').all() as unknown as (Omit<UserWord, 'made'> & { made: number })[]) {
      this.setWordRow({ pinyin: r.pinyin, text: r.text, count: Number(r.count), last: Number(r.last), made: !!r.made });
    }
    for (const r of this.db.prepare('SELECT prev, next, count, last FROM pair').all() as unknown as UserPair[]) {
      this.pairMap.set(key2(r.prev, r.next), { prev: r.prev, next: r.next, count: Number(r.count), last: Number(r.last) });
    }
    for (const r of this.db.prepare('SELECT pinyin, text FROM hidden').all() as unknown as HiddenWord[]) {
      let s = this.hiddenMap.get(r.pinyin);
      if (!s) this.hiddenMap.set(r.pinyin, (s = new Set()));
      s.add(r.text);
    }
  }

  // ---------- 改动通知 ----------

  /** 每次改动加一；查词缓存据此作废。 */
  get version(): number {
    return this.changes;
  }

  /** 整份替换（导入）过几次；替换以前的学习回执据此作废。 */
  get generation(): number {
    return this.replaced;
  }

  /** 有没有还没写进 user.db 的改动。 */
  get dirty(): boolean {
    return this.dirtyWords.size + this.dirtyPairs.size + this.dirtyHidden.size > 0;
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

  private setWordRow(w: UserWord): void {
    let m = this.words.get(w.pinyin);
    if (!m) this.words.set(w.pinyin, (m = new Map()));
    m.set(w.text, w);
    if (w.made) this.madeMax = Math.max(this.madeMax, syllableCount(w.pinyin));
  }

  putWord(w: UserWord): void {
    this.setWordRow({ ...w });
    this.dirtyWords.add(key2(w.pinyin, w.text));
    this.touched();
  }

  deleteWord(pinyin: string, text: string): boolean {
    const m = this.words.get(pinyin);
    if (!m?.delete(text)) return false;
    if (m.size === 0) this.words.delete(pinyin);
    this.dirtyWords.add(key2(pinyin, text));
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

  putPair(p: UserPair): void {
    const k = key2(p.prev, p.next);
    this.pairMap.set(k, { ...p });
    this.dirtyPairs.add(k);
    this.touched();
  }

  deletePair(prev: string, next: string): boolean {
    const k = key2(prev, next);
    if (!this.pairMap.delete(k)) return false;
    this.dirtyPairs.add(k);
    this.touched();
    return true;
  }

  /** 删掉含这个词的全部搭配（删词时连带）。返回删了几条。 */
  deletePairsWith(text: string): number {
    let n = 0;
    for (const [k, p] of this.pairMap) {
      if (p.prev !== text && p.next !== text) continue;
      this.pairMap.delete(k);
      this.dirtyPairs.add(k);
      n++;
    }
    if (n) this.touched();
    return n;
  }

  // ---------- 隐藏的系统词 ----------

  isHidden(pinyin: string, text: string): boolean {
    return this.hiddenMap.get(pinyin)?.has(text) ?? false;
  }

  hiddenAt(pinyin: string): ReadonlySet<string> | undefined {
    return this.hiddenMap.get(pinyin);
  }

  hide(pinyin: string, text: string): void {
    let s = this.hiddenMap.get(pinyin);
    if (!s) this.hiddenMap.set(pinyin, (s = new Set()));
    if (s.has(text)) return;
    s.add(text);
    this.dirtyHidden.add(key2(pinyin, text));
    this.touched();
  }

  unhide(pinyin: string, text: string): boolean {
    const s = this.hiddenMap.get(pinyin);
    if (!s?.delete(text)) return false;
    if (s.size === 0) this.hiddenMap.delete(pinyin);
    this.dirtyHidden.add(key2(pinyin, text));
    this.touched();
    return true;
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

  /**
   * 用 data 整份替换现有数据，并马上写进 user.db（导入用；替换前的备份由调用方做）。
   * 全在一个事务里：写到一半出错就什么都没变。密码不在 data 里，从来不动。
   */
  replaceAll(data: UserData & UserSettings): void {
    this.db.exec('BEGIN');
    try {
      this.db.exec('DELETE FROM word; DELETE FROM pair; DELETE FROM hidden;');
      const iw = this.db.prepare('INSERT OR REPLACE INTO word (pinyin, text, count, last, made) VALUES (?, ?, ?, ?, ?)');
      for (const w of data.words) iw.run(w.pinyin, w.text, w.count, w.last, w.made ? 1 : 0);
      const ip = this.db.prepare('INSERT OR REPLACE INTO pair (prev, next, count, last) VALUES (?, ?, ?, ?)');
      for (const p of data.pairs) ip.run(p.prev, p.next, p.count, p.last);
      const ih = this.db.prepare('INSERT OR IGNORE INTO hidden (pinyin, text) VALUES (?, ?)');
      for (const h of data.hidden) ih.run(h.pinyin, h.text);
      if (data.apps) {
        this.db.exec('DELETE FROM app');
        for (const a of data.apps) this.putApp(a);
      }
      if (data.sites) {
        this.db.exec('DELETE FROM site');
        for (const s of data.sites) this.putSite(s);
      }
      if (data.config) this.setSetting(CONFIG_SETTING, Object.keys(data.config).length ? JSON.stringify(data.config) : undefined);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    this.words.clear();
    this.pairMap.clear();
    this.hiddenMap.clear();
    this.dirtyWords.clear();
    this.dirtyPairs.clear();
    this.dirtyHidden.clear();
    this.madeMax = 0;
    this.replaced++;
    this.load();
    this.touched();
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
    const r = this.db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as { id: string; mode: string; last: string | null; name?: string | null } | undefined;
    if (!r) return undefined;
    const mode: AppMode = r.mode === 'zh' || r.mode === 'en' ? r.mode : 'last';
    return { id: r.id, mode, last: r.last === 'zh' || r.last === 'en' ? r.last : null, ...(r.name ? { name: r.name } : {}) };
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
    this.db.prepare('INSERT OR REPLACE INTO app (id, mode, last, name) VALUES (?, ?, ?, ?)').run(row.id, row.mode, row.last, row.name ?? null);
  }

  /** 忘掉一个应用；下次用到它时重新从英文开始记。 */
  deleteApp(id: string): void {
    this.db.prepare('DELETE FROM app WHERE id = ?').run(id);
  }

  // ---------- 写回 ----------

  /** 把内存里的改动在一个事务里写进 user.db。没有改动时什么都不做。 */
  flush(): void {
    if (!this.dirty || this.closed) return;
    this.db.exec('BEGIN');
    try {
      const upW = this.db.prepare('INSERT OR REPLACE INTO word (pinyin, text, count, last, made) VALUES (?, ?, ?, ?, ?)');
      const delW = this.db.prepare('DELETE FROM word WHERE pinyin = ? AND text = ?');
      for (const k of this.dirtyWords) {
        const [py, text] = split2(k);
        const w = this.word(py, text);
        if (w) upW.run(w.pinyin, w.text, w.count, w.last, w.made ? 1 : 0);
        else delW.run(py, text);
      }
      const upP = this.db.prepare('INSERT OR REPLACE INTO pair (prev, next, count, last) VALUES (?, ?, ?, ?)');
      const delP = this.db.prepare('DELETE FROM pair WHERE prev = ? AND next = ?');
      for (const k of this.dirtyPairs) {
        const p = this.pairMap.get(k);
        if (p) upP.run(p.prev, p.next, p.count, p.last);
        else delP.run(...split2(k));
      }
      const upH = this.db.prepare('INSERT OR IGNORE INTO hidden (pinyin, text) VALUES (?, ?)');
      const delH = this.db.prepare('DELETE FROM hidden WHERE pinyin = ? AND text = ?');
      for (const k of this.dirtyHidden) {
        const [py, text] = split2(k);
        if (this.isHidden(py, text)) upH.run(py, text);
        else delH.run(py, text);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    this.dirtyWords.clear();
    this.dirtyPairs.clear();
    this.dirtyHidden.clear();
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
