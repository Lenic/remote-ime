// 学习测试用的小数据：一个小系统词库、内存里的 user.db、固定的时钟，和接好学习的段状态机。
// 真数据的评测见 tools 的 `pnpm eval`。

import type { LearnReceipt } from '../../src/learn/learner.ts';
import type { SegmentDeps, SegmentResult, SegmentStart } from '../../src/segment/index.ts';

import { join } from 'node:path';
import { after } from 'node:test';

import { SentenceDecoder } from '../../src/engine/decoder.ts';
import { SysDict } from '../../src/engine/sysdict.ts';
import { Learner } from '../../src/learn/learner.ts';
import { UserLexicon } from '../../src/learn/lexicon.ts';
import { UserStore } from '../../src/learn/store.ts';
import { Segment } from '../../src/segment/index.ts';
import { TableGrammar, tempDir, writeSysDict } from '../engine/fixtures.ts';
import { stateOf, type } from '../segment/fixtures.ts';

/**
 * [全拼, 词, 词频]。双拼键：我 wo、喜/西/系 xi、欢/换 hr、你 ni、好 hk、张/章 vh、三 sj、风/丰 fg、
 * 天 tm、气/起 qi、罗/咯 lo（lo 既是 luo 也是 lo）、啊 oa。
 */
export const WORDS: [string, string, number][] = [
  ['wo', '我', 1000],
  ['xi', '喜', 500],
  ['xi', '西', 400],
  ['xi', '系', 300],
  ['huan', '欢', 300],
  ['huan', '换', 200],
  ['xi huan', '喜欢', 5000],
  ['xi huan', '西环', 10],
  ['xi huan', '喜换', 1],
  ['ni', '你', 1000],
  ['hao', '好', 1000],
  ['ni hao', '你好', 3000],
  ['zhang', '张', 100],
  ['zhang', '章', 50],
  ['san', '三', 100],
  ['feng', '风', 500],
  ['feng', '丰', 10],
  ['zhang san', '张三', 1000],
  ['zhang san feng', '张三风', 5000],
  ['san feng', '三峰', 100],
  ['tian', '天', 100],
  ['qi', '气', 100],
  ['qi', '起', 90],
  ['tian qi', '天气', 2000],
  ['luo', '罗', 100],
  ['lo', '咯', 50],
  ['a', '啊', 100],
];

const { dir, cleanup } = tempDir();
export const dataDir = dir;
const dbPath = join(dir, 'sysdict.db');
writeSysDict(dbPath, { words: WORDS, maxSyllables: 3 });
export const dict = new SysDict(dbPath);
after(() => {
  dict.close();
  cleanup();
});

/** 固定时钟：Unix 秒，可以往前拨。 */
export class Clock {
  t = 1_800_000_000;
  now = (): number => this.t;
  days(n: number): void {
    this.t += n * 86400;
  }
}

export interface Harness {
  store: UserStore;
  lexicon: UserLexicon;
  learner: Learner;
  clock: Clock;
  deps: SegmentDeps;
  grammar: TableGrammar;
  /** 开一段 */
  seg(start?: SegmentStart): Segment;
  /** 开一段、按 keys 打字、提交并学习，返回回执 */
  commit(keys: string, edit?: (seg: Segment) => void): { text: string; receipt: LearnReceipt };
  /** 开一段、按 keys 打字，返回整段显示的文字（不提交） */
  decode(keys: string): string;
}

export function make(store = new UserStore(':memory:'), table: Record<string, number> = {}): Harness {
  const clock = new Clock();
  const grammar = new TableGrammar(table);
  const lexicon = new UserLexicon(dict, store, { now: clock.now });
  const learner = new Learner(dict, store, { now: clock.now });
  const deps: SegmentDeps = {
    createDecoder: () => new SentenceDecoder(lexicon, grammar),
    deleteWord: (w) => learner.deleteWord(w),
  };
  const h: Harness = {
    store,
    lexicon,
    learner,
    clock,
    deps,
    grammar,
    seg: (start = {}) => new Segment(deps, start),
    commit(keys, edit) {
      const seg = h.seg();
      type(seg, keys);
      edit?.(seg);
      const r: SegmentResult = seg.op({ op: 'commit' });
      if (r.type !== 'committed') throw new Error(`期望提交，实际是 ${r.type}`);
      return { text: r.text, receipt: learner.learn(r.units) };
    },
    decode(keys) {
      const seg = h.seg();
      return stateOf(type(seg, keys)).text;
    },
  };
  return h;
}

/** 光标移到第 i 个单元前。 */
export function moveTo(seg: Segment, i: number): void {
  seg.op({ op: 'start' });
  for (let k = 0; k < i; k++) seg.op({ op: 'right' });
}

/** 光标移到第 i 个单元前，选当前页里文字是 text 的候选（找不到就翻页）。 */
export function pickText(seg: Segment, i: number, text: string): void {
  moveTo(seg, i);
  for (;;) {
    const bar = seg.state().candidates;
    if (!bar) throw new Error(`第 ${i} 个单元前没有候选条`);
    const k = bar.items.findIndex((c) => c.text === text);
    if (k >= 0) {
      seg.op({ op: 'pick', index: k + 1 });
      return;
    }
    if (bar.page + 1 >= bar.pages) throw new Error(`候选里没有“${text}”：${bar.items.map((c) => c.text).join(' ')}`);
    seg.op({ op: 'pageNext' });
  }
}

/** 用户词表里的一行，方便断言：[读音, 词, 次数, 是不是自造词]。 */
export function rows(store: UserStore): [string, string, number, boolean][] {
  return store.snapshot().words.map((w) => [w.pinyin, w.text, w.count, w.made]);
}

export function pairs(store: UserStore): [string, string, number][] {
  return store.snapshot().pairs.map((p) => [p.prev, p.next, p.count]);
}
