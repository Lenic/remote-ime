// 用户词库叠在系统词库上（docs/architecture.md 第 5 节）：引擎通过 Lexicon 接口查词，
// 这一层在系统词库的结果上：
//
//   - 去掉隐藏的系统词（M-S-d 删掉的）；
//   - 给学到过的词加分（次数越多越高，随时间衰减）；
//   - 加上自造词；
//   - 提供词间搭配加分 pairBonus；
//   - 告诉整句小模型哪些少见的词你自己常用（ownUse），免得它换成常见的同音词。
//
// 用户数据为空时，lookup 原样返回系统词库的结果，所以评测结果和没有用户词库时一样。

import type { PairTable } from '../engine/shuangpin.ts';
import type { Completion, Entry, Lexicon, SysDict } from '../engine/sysdict.ts';

import type { UserStore, UserWord } from './store.ts';

import { prefixStates } from '../engine/prefixes.ts';
import { entryWeight, readingsOf } from '../engine/sysdict.ts';

// 打分参数（设计选择，docs/architecture.md 第 5 节）：写成有名字的常量，以后放进配置文件，不在设置页公开。

/**
 * 自造词的基础分相当于词频多少。万象两字词的词频中位数约 335、九成在 2346 以下；
 * 自造词是你自己改字锁出来的，给到前百分之几的水平，造过一次下次整句就能出来（设计选择）。
 */
export const MADE_WORD_FREQ = 10000;
/** 学到的词加分：USER_WORD_BONUS × ln(1 + 次数) × 衰减。学 1 次约 +1.0，3 次约 +2.1，10 次约 +3.6。 */
export const USER_WORD_BONUS = 1.5;
/** 搭配加分：USER_PAIR_BONUS × ln(1 + 次数) × 衰减。 */
const USER_PAIR_BONUS = 1.5;
/**
 * ownUse() 的参数：学过一次，就当你用这个词的概率是 e^-8，约三千字里一次；和词库里一般人的比，高出来的才算。
 * 所以只管平常少见的词（落盘、埋点、自造词），“可以”“现在”这类学多少次都是 0。
 */
export const OWN_USE_LOG_PROB = -8;
/** 学到这么多次以后不再加；词库里没有的、特别少见的，最多当成概率 e^-14。 */
export const OWN_USE_MAX_COUNT = 3;
export const OWN_USE_MIN_LOG_PROB = -14;
/** 衰减的半衰期：多久没再用，加分减半。 */
export const BONUS_HALF_LIFE_DAYS = 60;

const DAY = 86400;

/** 学到的次数换成加分：越多越高，离上次越久越低。 */
export function learnedBonus(weight: number, count: number, last: number, now: number): number {
  if (count <= 0) return 0;
  return weight * Math.log1p(count) * halved(last, now);
}

/** 离上次用过了多久，折成几分之几。 */
function halved(last: number, now: number): number {
  return 0.5 ** (Math.max(0, now - last) / DAY / BONUS_HALF_LIFE_DAYS);
}

export interface UserLexiconOptions {
  /** 当前时间，Unix 秒；测试里换成固定时间 */
  now?: () => number;
}

export const unixNow = (): number => Math.floor(Date.now() / 1000);

export class UserLexicon implements Lexicon {
  readonly sys: SysDict;
  readonly store: UserStore;
  private readonly now: () => number;
  private readonly cache = new Map<string, readonly Entry[]>();
  private readonly completeCache = new Map<string, readonly Completion[]>();
  private readonly ownUseCache = new Map<string, number>();
  /** 自造词的每种开头 */
  private madePrefixes: { version: number; states: ReadonlySet<number> } | null = null;
  private cacheVersion = -1;
  private cacheHour = -1;

  constructor(sys: SysDict, store: UserStore, opts: UserLexiconOptions = {}) {
    this.sys = sys;
    this.store = store;
    this.now = opts.now ?? unixNow;
  }

  get pairs(): PairTable {
    return this.sys.pairs;
  }

  get maxSyllables(): number {
    return Math.max(this.sys.maxSyllables, this.store.maxMadeSyllables);
  }

  /**
   * 加分用的时间取到整点：同一个小时里查词结果不变，可以缓存；
   * 衰减以天计，差一小时无所谓。
   */
  private hourNow(): number {
    return Math.floor(this.now() / 3600) * 3600;
  }

  /** 用户数据变了、或者过了整点，缓存作废。 */
  private freshen(): void {
    const hour = this.hourNow();
    if (this.cacheVersion === this.store.version && this.cacheHour === hour) return;
    this.cache.clear();
    this.completeCache.clear();
    this.ownUseCache.clear();
    this.cacheVersion = this.store.version;
    this.cacheHour = hour;
  }

  lookup(pairs: readonly string[], limit: number): readonly Entry[] {
    this.freshen();
    const key = pairs.join('') + '#' + limit;
    const hit = this.cache.get(key);
    if (hit) return hit;
    const out = this.query(pairs, limit);
    this.cache.set(key, out);
    if (this.cache.size > 4096) this.cache.delete(this.cache.keys().next().value!);
    return out;
  }

  private query(pairs: readonly string[], limit: number): readonly Entry[] {
    if (pairs.length === 0) return [];
    const readings = readingsOf(pairs, this.sys.pairs);
    if (!readings) return [];
    const rows: UserWord[] = [];
    let hiddenCount = 0;
    for (const r of readings) {
      for (const w of this.store.wordsAt(r)) rows.push(w);
      hiddenCount += this.store.hiddenAt(r)?.size ?? 0;
    }
    if (rows.length === 0 && hiddenCount === 0) return this.sys.lookup(pairs, limit);

    // 多取一些系统词，补上被隐藏的和被用户词挤下去的
    const isHidden = (text: string) => readings.some((r) => this.store.isHidden(r, text));
    const best = new Map<string, number>();
    for (const e of this.sys.lookup(pairs, limit + rows.length + hiddenCount)) {
      if (!isHidden(e.text)) best.set(e.text, e.weight);
    }
    // 同一个词可能按两个读音各学过一次（lo 和 luo），取加分高的那个
    const now = this.cacheHour;
    const learned = new Map<string, { bonus: number; made: boolean }>();
    const madeTexts = new Set<string>();
    for (const w of rows) {
      const bonus = learnedBonus(USER_WORD_BONUS, w.count, w.last, now);
      const cur = learned.get(w.text);
      learned.set(w.text, { bonus: Math.max(bonus, cur?.bonus ?? 0), made: w.made || !!cur?.made });
    }
    for (const [text, { bonus, made }] of learned) {
      let base = best.get(text);
      if (base === undefined) {
        if (made) base = entryWeight(MADE_WORD_FREQ);
        else {
          // 学到过的系统词排在多取的范围之外：单独查它的系统分数；被隐藏或词库里没有就不出
          if (isHidden(text)) continue;
          const sys = this.sys.readingsOfWord(pairs, text);
          if (sys.length === 0) continue;
          base = Math.max(...sys.map((s) => s.weight));
        }
      } else if (made) {
        base = Math.max(base, entryWeight(MADE_WORD_FREQ));
      }
      if (made) madeTexts.add(text);
      best.set(text, base + bonus);
    }
    return [...best]
      .map(([text, weight]): Entry => (madeTexts.has(text) ? { text, weight, made: true } : { text, weight }))
      .sort((a, b) => b.weight - a.weight)
      .slice(0, limit);
  }

  /** 往后猜的词：去掉隐藏的，学到过的加分，加上自造词。 */
  complete(pairs: readonly string[], limit: number): readonly Completion[] {
    this.freshen();
    const key = `${pairs.join('')}#${limit}`;
    let out = this.completeCache.get(key);
    if (!out) {
      out = this.queryComplete(pairs, limit);
      this.completeCache.set(key, out);
      if (this.completeCache.size > 4096) this.completeCache.delete(this.completeCache.keys().next().value!);
    }
    return out;
  }

  private queryComplete(pairs: readonly string[], limit: number): readonly Completion[] {
    const prefixes = (pairs.length ? (readingsOf(pairs, this.sys.pairs) ?? []) : []).map((r) => `${r} `);
    const rows = prefixes.flatMap((p) => this.store.wordsFrom(p));
    const hidden = prefixes.reduce((n, p) => n + this.store.hiddenFrom(p), 0);
    if (rows.length === 0 && hidden === 0) return this.sys.complete(pairs, limit);
    const best = new Map<string, Completion>();
    for (const c of this.sys.complete(pairs, limit + hidden)) {
      if (!this.store.isHidden(c.pinyin, c.text)) best.set(c.text, c);
    }
    for (const w of rows) {
      const rest = w.pinyin
        .split(' ')
        .slice(pairs.length)
        .map((s) => this.pairs.scheme.encode(s));
      if (!rest.every((p) => p !== null)) continue;
      // 学到过的系统词可能排在取回来的之外，单独查它的系统分数；被隐藏或词库里没有就不出
      const sys = this.store.isHidden(w.pinyin, w.text)
        ? undefined
        : this.sys.readingsOfWord([...pairs, ...rest], w.text).find((r) => r.pinyin === w.pinyin)?.weight;
      const base = Math.max(sys ?? -Infinity, w.made ? entryWeight(MADE_WORD_FREQ) : -Infinity);
      if (base === -Infinity) continue;
      const weight = base + learnedBonus(USER_WORD_BONUS, w.count, w.last, this.cacheHour);
      if ((best.get(w.text)?.weight ?? -Infinity) < weight) {
        best.set(w.text, { text: w.text, weight, pinyin: w.pinyin, rest, ...(w.made ? { made: true as const } : {}) });
      }
    }
    return [...best.values()].sort((a, b) => b.weight - a.weight).slice(0, limit);
  }

  /** 系统词库里有，或者有自造词这样开头；学到过的系统词已经在系统词库里了。 */
  begins(state: number): boolean {
    if (this.sys.begins(state)) return true;
    const { version } = this.store;
    if (this.madePrefixes?.version !== version) {
      const made = this.store.wordsFrom('').filter((w) => w.made);
      this.madePrefixes = { version, states: new Set(made.flatMap((w) => prefixStates(w.pinyin))) };
    }
    return this.madePrefixes.states.has(state);
  }

  /** 只看两个字以上的词：单字到处都有，学过说明不了什么。 */
  ownUse(pairs: readonly string[], word: string): number {
    if (pairs.length < 2) return 0;
    this.freshen();
    const key = `${pairs.join('')} ${word}`;
    let out = this.ownUseCache.get(key);
    if (out === undefined) {
      out = Math.max(0, ...(readingsOf(pairs, this.sys.pairs) ?? []).map((r) => this.ownUseAt(r, pairs, word)));
      this.ownUseCache.set(key, out);
      if (this.ownUseCache.size > 4096) this.ownUseCache.delete(this.ownUseCache.keys().next().value!);
    }
    return out;
  }

  private ownUseAt(reading: string, pairs: readonly string[], word: string): number {
    const w = this.store.word(reading, word);
    if (!w || w.count <= 0) return 0;
    const count = Math.min(w.count, OWN_USE_MAX_COUNT) * halved(w.last, this.cacheHour);
    const usual = Math.max(OWN_USE_MIN_LOG_PROB, ...this.sys.readingsOfWord(pairs, word).map((s) => s.weight));
    return Math.max(0, Math.log(count) + OWN_USE_LOG_PROB - usual);
  }

  pairBonus(prev: string, word: string): number {
    if (!prev || this.store.pairCount === 0) return 0;
    const p = this.store.pair(prev, word);
    return p ? learnedBonus(USER_PAIR_BONUS, p.count, p.last, this.hourNow()) : 0;
  }
}
