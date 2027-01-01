// 系统词库：只读的 sysdict.db（tools 的 `pnpm data` 生成，表见 docs/architecture.md 第 8 节）。
//
// 词库按无调全拼索引；引擎按双拼两键查，两键先换成音节（lo 对 luo 和 lo 两个音节），
// 每种读音组合各查一次，再按词去重。两键怎么换成音节看双拼方案：withScheme 换一个方案，用的还是同一个打开的库。
// 词的分数照 librime：weight = ln(词频) - ln(1e8)，词频为 0 时用 DBL_EPSILON。
//
// 同一个库里还有英文词表（english），englishPrefix / englishFreq 给英文候选用（docs/architecture.md 4.5）；
// 和 emoji 词表（emoji），emoji() 给 emoji 候选用（4.3）。emoji 表是后加的，旧库里没有时就没有 emoji。

import type { StatementSync } from 'node:sqlite';

import type { Scheme } from './scheme.ts';

import { DatabaseSync } from 'node:sqlite';

import { PrefixFilter } from './prefixes.ts';
import { PairTable } from './shuangpin.ts';

/** sysdict.db 的表结构版本，和 tools/src/build.ts 的 SCHEMA_VERSION 一致。 */
const SYSDICT_SCHEMA_VERSION = 1;

export interface Entry {
  text: string;
  /** 词库分数：ln(词频) - ln(1e8) */
  weight: number;
  /** 用户自造词（server/src/learn/）：整段正好是它时，压过同音的系统词 */
  made?: true;
  /** 按改过的编码查到的（手指按偏，见 spelling.ts）：实际用的是哪几个两键；照按的没有 */
  pairs?: readonly string[];
}

/** 往后猜的词：以打出来的几个音节开头、比它们长。 */
export interface Completion extends Entry {
  /** 收录的读音，空格分隔的无调全拼 */
  pinyin: string;
  /** 还没打的那几个音节的双拼两键 */
  rest: readonly string[];
}

/** 引擎查词的接口。用户词库（server/src/learn/）在这层叠加用户词、学到的词频和隐藏词。 */
export interface Lexicon {
  /** 按双拼两键查词，分数从高到低，最多 limit 条；没有返回空数组。 */
  lookup(pairs: readonly string[], limit: number): readonly Entry[];
  /** 最长的词有几个音节，决定词格里一条边最长多少。 */
  readonly maxSyllables: number;
  readonly pairs: PairTable;
  /**
   * 词间搭配加分：prev 后面紧跟 word 时加的分（docs/architecture.md 第 5 节）。
   * prev 是空串表示前面没有词（段开头）。系统词库没有这一项，等于 0。
   */
  pairBonus?(prev: string, word: string): number;
  /**
   * 这个词你自己用得比一般人多多少（概率的自然对数之差）；没学过、本来就常见的是 0。
   * 只给整句小模型的分数补上（docs/architecture.md 4.8），引擎自己不用。
   */
  ownUse?(pairs: readonly string[], word: string): number;
  /**
   * 以这几个音节开头、比它们长的词，分数从高到低，最多 limit 条（打字时往后猜，docs/architecture.md 4.3）。
   * 不实现就不往后猜。
   */
  complete?(pairs: readonly string[], limit: number): readonly Completion[];
  /**
   * 有没有词以这串音节开头（prefixes.ts 的编号，两个音节以上）：没有的一定说没有，说有的偶尔会错。
   * 不实现就当都有，纠正按偏的键时多查几次词库。
   */
  begins?(state: number): boolean;
}

const LN_1E8 = Math.log(1e8);
const DBL_EPSILON = 2.220446049250313e-16;

/**
 * 一串双拼两键的全部读音（空格分隔的无调全拼）：lo 对 luo 和 lo，所以可能不止一种。
 * 有一个两键不是音节时返回 null。
 */
export function readingsOf(pairs: readonly string[], table: PairTable): string[] | null {
  let readings: string[] = [''];
  for (const p of pairs) {
    const sylls = table.syllables(p);
    if (!sylls) return null;
    const next: string[] = [];
    for (const r of readings) for (const s of sylls) next.push(r ? r + ' ' + s : s);
    readings = next;
  }
  return readings;
}

export function entryWeight(freq: number): number {
  return Math.log(freq > 0 ? freq : DBL_EPSILON) - LN_1E8;
}

/** 锁定的字不在词库里时（比如“张三丰”）用的分数：等于词频 1 的词。 */
export const UNKNOWN_WORD_WEIGHT = entryWeight(1);

export interface SysDictOptions {
  /** 双拼方案，默认微软 */
  scheme?: Scheme;
  /** 同一段里会反复查同样的编码，留一个小缓存；默认 4096 条 */
  cacheEntries?: number;
}

/** 打开的 sysdict.db 和准备好的查询：和双拼方案无关，各方案的 SysDict 共用一份。 */
class SysDb {
  readonly maxSyllables: number;
  readonly syllables: readonly string[];
  readonly meta: ReadonlyMap<string, string>;
  readonly db: DatabaseSync;
  readonly stmt: StatementSync;
  readonly prefixStmt: StatementSync;
  readonly freqStmt: StatementSync;
  readonly enPrefixStmt: StatementSync;
  readonly enStmt: StatementSync;
  readonly emojis = new Map<string, readonly string[]>();
  /** 旧库没有这张表 */
  readonly prefixes: PrefixFilter | undefined;

  constructor(path: string) {
    this.db = new DatabaseSync(path, { readOnly: true });
    try {
      const meta = new Map<string, string>();
      for (const row of this.db.prepare('SELECT key, value FROM meta').all() as { key: string; value: string }[]) {
        meta.set(row.key, row.value);
      }
      this.meta = meta;
      const version = meta.get('schema_version');
      if (version !== String(SYSDICT_SCHEMA_VERSION)) {
        throw new Error(
          `系统词库 ${path} 的表结构版本是 ${version ?? '空'}，需要 ${SYSDICT_SCHEMA_VERSION}；重跑一次 pnpm data build`,
        );
      }
      this.syllables = (this.db.prepare('SELECT pinyin FROM syllable').all() as { pinyin: string }[]).map(
        (r) => r.pinyin,
      );
      this.maxSyllables = Number(meta.get('max_syllables')) || this.scanMaxSyllables();
      this.stmt = this.db.prepare('SELECT text, freq FROM word WHERE pinyin = ? ORDER BY freq DESC LIMIT ?');
      // 空格比字母和 ! 都小，所以“gao xing”到“gao xing!”正好是读音等于它、或以它加空格开头的词
      this.prefixStmt = this.db.prepare(
        'SELECT text, pinyin, freq FROM word WHERE pinyin >= ? AND pinyin < ? ORDER BY freq DESC LIMIT ?',
      );
      this.freqStmt = this.db.prepare('SELECT max(freq) AS freq FROM word WHERE pinyin = ? AND text = ?');
      // 万象的词表里混着些整句（“Yes, I am.”），当补全没用，跳过
      this.enPrefixStmt = this.db.prepare(
        "SELECT text, freq FROM english WHERE lower >= ? AND lower < ? AND text NOT GLOB '* *[.!?]' ORDER BY lower = ? DESC, freq DESC, length(text), text LIMIT ?",
      );
      this.enStmt = this.db.prepare('SELECT freq FROM english WHERE text = ?');
      const table = this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?");
      if (table.get('prefix')) {
        const row = this.db.prepare('SELECT bits FROM prefix').get() as { bits: Uint8Array } | undefined;
        if (row) this.prefixes = new PrefixFilter(row.bits);
      }
      if (table.get('emoji')) {
        // 五千来条，全放内存里。合成一段文字取：手机上一行一行地搬进 JavaScript 要慢五倍
        const { all } = this.db
          .prepare('SELECT group_concat(word || char(9) || emoji, char(10)) AS "all" FROM emoji')
          .get() as { all: string | null };
        for (const line of all?.split('\n') ?? []) {
          const [word, emoji] = line.split('\t');
          this.emojis.set(word!, emoji!.split(' '));
        }
      }
    } catch (err) {
      this.db.close();
      throw err;
    }
  }

  /** 旧库的 meta 里没有 max_syllables 时现算，全表扫一遍约 0.2 秒。 */
  private scanMaxSyllables(): number {
    const row = this.db
      .prepare("SELECT max(length(pinyin) - length(replace(pinyin, ' ', ''))) AS m FROM word")
      .get() as { m: number | null };
    return (row.m ?? 0) + 1;
  }
}

export class SysDict implements Lexicon {
  readonly pairs: PairTable;
  private readonly sys: SysDb;
  private readonly cache = new Map<string, readonly Entry[]>();
  private readonly completeCache = new Map<string, readonly Completion[]>();
  private readonly cacheMax: number;

  constructor(path: string | SysDb, opts: SysDictOptions = {}) {
    this.sys = typeof path === 'string' ? new SysDb(path) : path;
    this.pairs = new PairTable(this.sys.syllables, opts.scheme);
    this.cacheMax = opts.cacheEntries ?? 4096;
  }

  /** 同一个词库，换一个双拼方案来查。库是共用的，关一个就都关了。 */
  withScheme(scheme: Scheme): SysDict {
    return scheme === this.pairs.scheme ? this : new SysDict(this.sys, { scheme, cacheEntries: this.cacheMax });
  }

  get maxSyllables(): number {
    return this.sys.maxSyllables;
  }

  get meta(): ReadonlyMap<string, string> {
    return this.sys.meta;
  }

  lookup(pairs: readonly string[], limit: number): readonly Entry[] {
    const key = pairs.join('') + '#' + limit;
    const hit = this.cache.get(key);
    if (hit) return hit;
    const out = this.query(pairs, limit);
    this.cache.set(key, out);
    if (this.cache.size > this.cacheMax) this.cache.delete(this.cache.keys().next().value!);
    return out;
  }

  complete(pairs: readonly string[], limit: number): readonly Completion[] {
    const key = `${pairs.join('')}#${limit}`;
    const hit = this.completeCache.get(key);
    if (hit) return hit;
    const best = new Map<string, Completion>();
    for (const r of pairs.length ? (readingsOf(pairs, this.pairs) ?? []) : []) {
      const rows = this.sys.prefixStmt.all(`${r} `, `${r}!`, limit) as { text: string; pinyin: string; freq: number }[];
      for (const w of rows) {
        const weight = entryWeight(w.freq);
        if ((best.get(w.text)?.weight ?? -Infinity) >= weight) continue;
        const rest = w.pinyin
          .split(' ')
          .slice(pairs.length)
          .map((s) => this.pairs.scheme.encode(s));
        if (rest.every((p) => p !== null)) best.set(w.text, { text: w.text, weight, pinyin: w.pinyin, rest });
      }
    }
    const out = [...best.values()].sort((a, b) => b.weight - a.weight).slice(0, limit);
    this.completeCache.set(key, out);
    if (this.completeCache.size > this.cacheMax) this.completeCache.delete(this.completeCache.keys().next().value!);
    return out;
  }

  /**
   * 一个词在系统词库里按哪些读音收录（读音由两键换算，按 readingsOf 的顺序）；不收录时返回空数组。
   * 学习时用它判断“是不是系统词”和用户词记哪个读音。
   */
  readingsOfWord(pairs: readonly string[], text: string): { pinyin: string; weight: number }[] {
    if (pairs.length === 0 || pairs.length > this.maxSyllables) return [];
    const out: { pinyin: string; weight: number }[] = [];
    for (const r of readingsOf(pairs, this.pairs) ?? []) {
      const row = this.sys.freqStmt.get(r, text) as { freq: number | null } | undefined;
      if (row && row.freq !== null) out.push({ pinyin: r, weight: entryWeight(row.freq) });
    }
    return out;
  }

  /** 英文词表里以 prefix 开头的词，不分大小写：先是就差大小写的（ai → AI），再按词频从高到低。 */
  englishPrefix(prefix: string, limit: number): { text: string; freq: number }[] {
    const p = prefix.toLowerCase();
    return this.sys.enPrefixStmt.all(p, `${p}\uffff`, p, limit) as { text: string; freq: number }[];
  }

  /** 英文词表里这个词的词频，大小写要一样；没有是 undefined。 */
  englishFreq(text: string): number | undefined {
    return (this.sys.enStmt.get(text) as { freq: number } | undefined)?.freq;
  }

  /** 词库里有没有 emoji：旧库没有，重跑一次 pnpm data 才有。 */
  get hasEmoji(): boolean {
    return this.sys.emojis.size > 0;
  }

  begins(state: number): boolean {
    return this.sys.prefixes?.has(state) ?? true;
  }

  /** 这个词的 emoji，好的在前；没有是空数组。 */
  emoji(word: string): readonly string[] {
    return this.sys.emojis.get(word) ?? [];
  }

  private query(pairs: readonly string[], limit: number): readonly Entry[] {
    if (pairs.length === 0 || pairs.length > this.maxSyllables) return [];
    const readings = readingsOf(pairs, this.pairs);
    if (!readings) return [];
    if (readings.length === 1) {
      const rows = this.sys.stmt.all(readings[0]!, limit) as { text: string; freq: number }[];
      return rows.map((r) => ({ text: r.text, weight: entryWeight(r.freq) }));
    }
    // 多个读音：合起来按词去重，同一个词取分数高的
    const best = new Map<string, number>();
    for (const r of readings) {
      for (const row of this.sys.stmt.all(r, limit) as { text: string; freq: number }[]) {
        const w = entryWeight(row.freq);
        const prev = best.get(row.text);
        if (prev === undefined || prev < w) best.set(row.text, w);
      }
    }
    return [...best]
      .map(([text, weight]) => ({ text, weight }))
      .sort((a, b) => b.weight - a.weight)
      .slice(0, limit);
  }

  close(): void {
    this.sys.db.close();
  }
}
