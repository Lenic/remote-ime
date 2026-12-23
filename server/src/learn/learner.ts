// 学习（docs/requirements.md 第 10 节，docs/architecture.md 4.3、第 5 节）：每次提交整段时学三样东西。
//
//   词频   整段提交的内容，按最终显示的分词，每个认得的词次数加一
//   搭配   整段里相邻的两个词（同一串汉字里），次数加一
//   新词   只从你锁定过的字造：一个锁定词，或者连续几次只锁一个字的选择拼起来；
//          2 到 6 个字，至少一个字是你改过的，而且不是（没隐藏的）系统词
//   英文   段里的英文按空格切开，每个词次数加一，词表里没有的记成自造词（规则在 english.ts）
//
// 被 M-S-d 删掉的词可以学回来：自造词按新词规则重新造；隐藏的系统词满足新词规则时从隐藏表移除。
//
// 上屏后按退格撤回学习（architecture 第 3 节 commit.undo）：learn() 返回一张回执，记着这次学了什么，
// 只留在内存里；undo(回执, 删掉的字数) 撤掉这次学的全部，再按剩下的字重学。
// 不记上屏文字的日志：存进 user.db 的只有上面三样的次数和时间。
//
// 全部是普通的同步函数。

import type { SysDict } from '../engine/sysdict.ts';
import { committedText, type DeletedWord, type Unit } from '../segment/index.ts';
import { EN_PINYIN, EnglishLexicon, englishWordIn } from './english.ts';
import { unixNow } from './lexicon.ts';
import type { UserStore } from './store.ts';

/** 新词的字数范围（已定，architecture 第 5 节）。 */
export const MIN_NEW_WORD_CHARS = 2;
export const MAX_NEW_WORD_CHARS = 6;

/** 提交的段里的一个词：一串连续的汉字单元。 */
export interface LearnWord {
  text: string;
  /** 每个字的两个双拼键 */
  pairs: string[];
  /** 在单元列表里的范围 [start, end) */
  start: number;
  end: number;
}

/** 从一段提交里分析出来要学的东西（纯函数，方便测试）。 */
export interface Analysis {
  /** 按最终分词的词，每串汉字一个数组（标点、英文、不合法的两键把段切开） */
  runs: LearnWord[][];
  /** 新词的候选：锁定过、2 到 6 个字、至少改过一个字（还没判断是不是系统词） */
  newWords: LearnWord[];
}

/** 记下的一次改动，撤回时反着做。 */
type Change =
  | { kind: 'word'; pinyin: string; text: string; delta: number; created: boolean; prevLast: number }
  | { kind: 'pair'; prev: string; next: string; delta: number; created: boolean; prevLast: number }
  | { kind: 'unhide'; pinyin: string; text: string };

/** 学习回执里的一条改动（命令行模拟客户端的查询要看）。 */
export type LearnChange = Change;

/** learn() 的回执：撤回学习用，只在内存里。 */
export interface LearnReceipt {
  readonly units: readonly Unit[];
  /** 每个单元在上屏文字里结束的位置（码点数） */
  readonly ends: readonly number[];
  /** 上屏文字的长度（码点数） */
  readonly length: number;
  /** 学不学英文词（配置 englishCandidates） */
  readonly english: boolean;
  /** 现在生效的改动 */
  changes: Change[];
  /** 已经按删掉几个字重学过 */
  deleted: number;
  /** 学的时候 store.generation 是几：之后导入过别的数据，就没有东西可撤了 */
  readonly generation: number;
}

export interface LearnerOptions {
  now?: () => number;
}

const HAN = /^\p{Script=Han}$/u;

function isHanzi(u: Unit): boolean {
  return u.kind === 'hanzi' && !!u.keys && HAN.test(u.text);
}

/** 段里的英文，按空格和别的单元切开。 */
export function englishTokens(units: readonly Unit[]): string[] {
  return units
    .map((u) => (u.kind === 'en' ? u.text : ' '))
    .join('')
    .split(/\s+/)
    .filter(Boolean);
}

/** 同一个英文词里挨着的两个字符。 */
function sameEnglishWord(a: Unit | undefined, b: Unit): boolean {
  return a?.kind === 'en' && b.kind === 'en' && a.text !== ' ' && /^[A-Za-z0-9]$/.test(b.text);
}

function wordOf(units: readonly Unit[], start: number, end: number): LearnWord {
  const us = units.slice(start, end);
  return { text: us.map((u) => u.text).join(''), pairs: us.map((u) => u.keys!), start, end };
}

/**
 * 分析一段提交：按分词切词，找出新词候选。
 *
 * 新词候选（architecture 第 5 节、4.3）：
 * - 一个锁定词（同一次选择锁的连续几个字，包括在词里只改一个字后整个词锁定，如“张三丰”）；
 * - 连续几次只锁一个字的选择，拼成一串（如逐字选出“张”“三”“丰”）。一串超过 6 个字就不学（设计选择）。
 * 两种都要 2 到 6 个字、至少一个字是改过的。
 */
export function analyze(units: readonly Unit[]): Analysis {
  const runs: LearnWord[][] = [];
  const newWords: LearnWord[] = [];
  const hasEdit = (a: number, b: number) => units.slice(a, b).some((u) => u.edited);
  const consider = (a: number, b: number) => {
    const n = b - a;
    if (n >= MIN_NEW_WORD_CHARS && n <= MAX_NEW_WORD_CHARS && hasEdit(a, b)) newWords.push(wordOf(units, a, b));
  };
  for (let i = 0; i < units.length; ) {
    if (!isHanzi(units[i]!)) {
      i++;
      continue;
    }
    let j = i;
    while (j < units.length && isHanzi(units[j]!)) j++;
    // 这一串里的词：以分隔符为界
    const words: LearnWord[] = [];
    for (let a = i; a < j; ) {
      let b = a + 1;
      while (b < j && !units[b]!.sep) b++;
      words.push(wordOf(units, a, b));
      a = b;
    }
    runs.push(words);
    // 这一串里的锁定词
    const groups: [number, number][] = [];
    for (let a = i; a < j; ) {
      const id = units[a]!.lockId;
      if (id === undefined) {
        a++;
        continue;
      }
      let b = a + 1;
      while (b < j && units[b]!.lockId === id && !units[b]!.lockStart) b++;
      groups.push([a, b]);
      a = b;
    }
    for (let g = 0; g < groups.length; ) {
      const [a, b] = groups[g]!;
      if (b - a >= 2) {
        consider(a, b);
        g++;
        continue;
      }
      // 连续几个单字锁定拼成一串
      let h = g + 1;
      while (h < groups.length && groups[h]![1] - groups[h]![0] === 1 && groups[h]![0] === groups[h - 1]![1]) h++;
      if (h - g >= 2) consider(a, groups[h - 1]![1]);
      g = h;
    }
    i = j;
  }
  return { runs, newWords };
}

export class Learner {
  readonly sys: SysDict;
  readonly store: UserStore;
  readonly english: EnglishLexicon;
  private readonly now: () => number;

  constructor(sys: SysDict, store: UserStore, opts: LearnerOptions = {}) {
    this.sys = sys;
    this.store = store;
    this.now = opts.now ?? unixNow;
    this.english = new EnglishLexicon(sys, store, { now: this.now });
  }

  /**
   * 学一段提交。units 是段状态机提交时回的单元，autoSpace 是当时的中英间空格设置，
   * english 是英文候选开着没有（关掉时英文词也不学）。
   */
  learn(units: readonly Unit[], autoSpace = true, english = true): LearnReceipt {
    const { text, ends } = committedText(units, autoSpace);
    const receipt: LearnReceipt = { units: units.map((u) => ({ ...u })), ends, length: Array.from(text).length, english, changes: [], deleted: 0, generation: this.store.generation };
    receipt.changes = this.apply(receipt.units, english);
    return receipt;
  }

  /**
   * 上屏后按退格删掉了这段末尾的 deleted 个字：撤掉这次学的全部，再按剩下的字重学，
   * 效果和“当时上屏的就是剩下那些字”一样。可以多次调用，deleted 是从上屏算起一共删了几个字。
   * 被删到一半的词，剩下的部分不学（设计选择）。
   */
  undo(receipt: LearnReceipt, deleted: number): void {
    if (!Number.isInteger(deleted) || deleted < 0) throw new RangeError(`删掉的字数应是非负整数：${deleted}`);
    if (deleted === receipt.deleted || receipt.generation !== this.store.generation) return;
    this.revert(receipt.changes);
    receipt.deleted = deleted;
    const keep = receipt.length - deleted;
    let n = 0;
    while (n < receipt.units.length && receipt.ends[n]! <= keep) n++;
    // 第 n 个单元被删到（或删了一部分）：它所在的词剩下的字也不学
    if (n < receipt.units.length && isHanzi(receipt.units[n]!) && !receipt.units[n]!.sep) {
      while (n > 0 && isHanzi(receipt.units[n - 1]!) && !receipt.units[n]!.sep) n--;
    }
    if (n < receipt.units.length && sameEnglishWord(receipt.units[n - 1], receipt.units[n]!)) {
      while (n > 0 && receipt.units[n - 1]!.kind === 'en' && receipt.units[n - 1]!.text !== ' ') n--;
    }
    receipt.changes = keep > 0 ? this.apply(receipt.units.slice(0, n), receipt.english) : [];
  }

  /**
   * M-S-d：把词从词库删除（architecture 4.3、第 5 节）。系统词记进隐藏表，用户词真正删掉，
   * 连带删掉学到的这个词的次数和含它的搭配。单字不从词库删。
   */
  deleteWord(w: DeletedWord): void {
    if (Array.from(w.text).length < 2 || w.pairs.length !== Array.from(w.text).length) return;
    for (const r of this.sys.readingsOfWord(w.pairs, w.text)) this.store.hide(r.pinyin, w.text);
    for (const r of this.readings(w.pairs)) this.store.deleteWord(r, w.text);
    this.store.deletePairsWith(w.text);
  }

  // ---------- 内部 ----------

  private readings(pairs: readonly string[]): string[] {
    let out: string[] = [''];
    for (const p of pairs) {
      const sylls = this.sys.pairs.syllables(p);
      if (!sylls) return [];
      out = out.flatMap((r) => sylls.map((s) => (r ? r + ' ' + s : s)));
    }
    return out;
  }

  /** 系统词库里认得、没被隐藏的读音；不认得返回 undefined。 */
  private visibleSysReading(w: LearnWord): string | undefined {
    return this.sys.readingsOfWord(w.pairs, w.text).find((r) => !this.store.isHidden(r.pinyin, w.text))?.pinyin;
  }

  /** 已有的自造词的读音。 */
  private madeReading(w: LearnWord): string | undefined {
    return this.readings(w.pairs).find((r) => this.store.word(r, w.text)?.made);
  }

  /** 自造词记哪个读音：每个字取系统词库里收了这个字的那个音节（lo 对 luo 和 lo 时有用），都没有就取第一个。 */
  private chooseReading(w: LearnWord): string {
    const chars = Array.from(w.text);
    return w.pairs
      .map((p, k) => {
        const sylls = this.sys.pairs.syllables(p) ?? [p];
        if (sylls.length === 1) return sylls[0]!;
        const hit = this.sys.readingsOfWord([p], chars[k]!)[0];
        return hit ? hit.pinyin : sylls[0]!;
      })
      .join(' ');
  }

  private apply(units: readonly Unit[], english: boolean): Change[] {
    const changes: Change[] = [];
    const now = this.now();
    const { runs, newWords } = analyze(units);
    const spanKey = (w: LearnWord) => `${w.start}:${w.end}`;
    const counted = new Set<string>();

    const bumpWord = (pinyin: string, text: string, made: boolean) => {
      const cur = this.store.word(pinyin, text);
      changes.push({ kind: 'word', pinyin, text, delta: 1, created: !cur, prevLast: cur?.last ?? 0 });
      this.store.putWord({ pinyin, text, count: (cur?.count ?? 0) + 1, last: now, made: cur ? cur.made : made });
    };

    // 新词：自造词次数加一（没有就新建）；隐藏的系统词从隐藏表移除，算学回来
    for (const w of newWords) {
      if (this.visibleSysReading(w)) continue; // 系统词库里已有，不是新词
      const hidden = this.sys.readingsOfWord(w.pairs, w.text);
      if (hidden.length) {
        for (const r of hidden) {
          if (this.store.unhide(r.pinyin, w.text)) changes.push({ kind: 'unhide', pinyin: r.pinyin, text: w.text });
        }
        bumpWord(hidden[0]!.pinyin, w.text, false);
      } else {
        bumpWord(this.madeReading(w) ?? this.chooseReading(w), w.text, true);
      }
      counted.add(spanKey(w));
    }

    // 词频：按最终分词，认得的词（没隐藏的系统词或自造词）次数加一
    const known = new Set<string>();
    for (const run of runs) {
      for (const w of run) {
        if (counted.has(spanKey(w))) {
          known.add(spanKey(w));
          continue;
        }
        const reading = this.visibleSysReading(w) ?? this.madeReading(w);
        if (!reading) continue;
        bumpWord(reading, w.text, false);
        known.add(spanKey(w));
      }
    }

    // 搭配：同一串里相邻的两个认得的词
    for (const run of runs) {
      for (let k = 1; k < run.length; k++) {
        const a = run[k - 1]!;
        const b = run[k]!;
        if (!known.has(spanKey(a)) || !known.has(spanKey(b))) continue;
        const cur = this.store.pair(a.text, b.text);
        changes.push({ kind: 'pair', prev: a.text, next: b.text, delta: 1, created: !cur, prevLast: cur?.last ?? 0 });
        this.store.putPair({ prev: a.text, next: b.text, count: (cur?.count ?? 0) + 1, last: now });
      }
    }

    if (english) {
      for (const token of englishTokens(units)) {
        const word = englishWordIn(token);
        const t = word && this.english.target(word);
        if (t) bumpWord(EN_PINYIN, t.text, t.made);
      }
    }
    return changes;
  }

  private revert(changes: readonly Change[]): void {
    for (const c of [...changes].reverse()) {
      switch (c.kind) {
        case 'word': {
          const cur = this.store.word(c.pinyin, c.text);
          if (!cur) break;
          const count = cur.count - c.delta;
          if (count <= 0) this.store.deleteWord(c.pinyin, c.text);
          else this.store.putWord({ ...cur, count, last: c.created ? cur.last : c.prevLast });
          break;
        }
        case 'pair': {
          const cur = this.store.pair(c.prev, c.next);
          if (!cur) break;
          const count = cur.count - c.delta;
          if (count <= 0) this.store.deletePair(c.prev, c.next);
          else this.store.putPair({ ...cur, count, last: c.created ? cur.last : c.prevLast });
          break;
        }
        case 'unhide':
          this.store.hide(c.pinyin, c.text);
          break;
      }
    }
  }
}
