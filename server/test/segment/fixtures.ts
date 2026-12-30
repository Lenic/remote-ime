// 段状态机测试用的小数据：一个小系统词库（复用引擎测试的写库函数）、一个能“删词”的词库外壳，
// 和几个读状态的小工具。真数据的评测见 tools 的 `pnpm eval`。

import type { PairTable } from '../../src/engine/shuangpin.ts';
import type { Completion, Entry, Lexicon } from '../../src/engine/sysdict.ts';
import type {
  DeletedWord,
  SegmentDeps,
  SegmentOptions,
  SegmentResult,
  SegmentStart,
  SegmentState,
} from '../../src/segment/index.ts';

import { join } from 'node:path';
import { after } from 'node:test';

import { SentenceDecoder } from '../../src/engine/decoder.ts';
import { SysDict } from '../../src/engine/sysdict.ts';
import { Learner } from '../../src/learn/learner.ts';
import { UserStore } from '../../src/learn/store.ts';
import { Segment } from '../../src/segment/index.ts';
import { PairedLexicon, tempDir, writeSysDict } from '../engine/fixtures.ts';

/**
 * [全拼, 词, 词频]。双拼键：我 wo、喜/西/系/洗/戏/细 xi、欢/换 hr、你 ni、好 hk、
 * 咖/卡 ka、啡/费 fz、
 * 不 bu、不行/不幸 bux;、巧/桥/乔 qc、
 * 张/章 vh、三 sj、风/丰 fg、天 tm、气/起 qi、行 x;、啊 oa。
 */
export const WORDS: [string, string, number][] = [
  ['wo', '我', 1000],
  ['xi', '喜', 500],
  ['xi', '西', 400],
  ['xi', '系', 300],
  ['xi', '洗', 200],
  ['xi', '戏', 100],
  ['xi', '细', 90],
  ['huan', '欢', 300],
  ['huan', '换', 200],
  ['xi huan', '喜欢', 5000],
  ['xi huan', '西环', 10],
  ['wo xi', '我系', 1],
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
  ['xing', '行', 100],
  ['a', '啊', 100],
  ['ka', '卡', 100],
  ['ka', '咖', 50],
  ['fei', '费', 100],
  ['fei', '飞', 90],
  ['fei', '非', 80],
  ['fei', '肥', 70],
  ['ka fei', '咖啡', 3000],
  ['ka fei', '卡费', 10],
  ['bu', '不', 1000],
  ['bu xing', '不行', 9000],
  ['bu xing', '不幸', 8000],
  ['bu xing qiao', '步行桥', 1],
  ['qiao', '巧', 1000],
  ['qiao', '桥', 900],
  ['qiao', '乔', 200],
];

/** [英文词, 词频]：词频照万象的真数据，同一个词可以有几种大小写。 */
export const ENGLISH: [string, number][] = [
  ['window', 8055],
  ['win', 8053],
  ['Windows', 6698],
  ['wind', 5827],
  ['winter', 5567],
  ['wine', 4798],
  ['winning', 3202],
  ['winner', 2410],
  ['git', 149],
  ['GitHub', 7],
  ['GitLab', 7],
  ['GitHub Actions', 6],
  ['Claude', 179],
  ['Claude Code', 3],
  ['the', 4709228],
  ['there', 249594],
  ['code', 5000],
  ['cold', 6000],
  ['MPa', 1],
  ['MPLS', 7],
  ['mpeg', 13],
  ['mpv', 1],
  ['Node.js', 7],
  ['node', 584],
  ['log', 900],
  ['login', 5],
  ['logic', 700],
  ['Yes, I am.', 0],
  ['yes', 7000],
  ['AI', 5],
  ['air', 9000],
];

/** 词 → emoji。 */
export const EMOJI: Record<string, string[]> = {
  天气: ['⛅', '☀️'],
  你好: ['👋'],
  你好天气: ['🌈'],
  咖啡: ['☕'],
  卡费: ['🧾'],
  咖: ['🫘'],
  飞: ['✈️'],
};

const { dir, cleanup } = tempDir();
const dbPath = join(dir, 'sysdict.db');
writeSysDict(dbPath, { words: WORDS, english: ENGLISH, emoji: EMOJI, maxSyllables: 3 });
export const dict = new SysDict(dbPath);
after(() => {
  dict.close();
  cleanup();
});

/** 在系统词库外面加一层隐藏表，模拟 M-S-d。 */
export class HidingLexicon implements Lexicon {
  readonly hidden = new Set<string>();
  private readonly inner: Lexicon;
  constructor(inner: Lexicon) {
    this.inner = inner;
  }
  get maxSyllables(): number {
    return this.inner.maxSyllables;
  }
  get pairs(): PairTable {
    return this.inner.pairs;
  }
  lookup(pairs: readonly string[], limit: number): readonly Entry[] {
    return this.inner
      .lookup(pairs, limit + this.hidden.size)
      .filter((e) => !this.hidden.has(e.text))
      .slice(0, limit);
  }
  complete(pairs: readonly string[], limit: number): readonly Completion[] {
    return dict
      .complete(pairs, limit + this.hidden.size)
      .filter((e) => !this.hidden.has(e.text))
      .slice(0, limit);
  }
}

export interface Harness {
  seg: Segment;
  deps: SegmentDeps;
  lexicon: HidingLexicon;
  deleted: DeletedWord[];
  store: UserStore;
  learner: Learner;
}

export function make(
  start: SegmentStart = {},
  opts: Partial<SegmentOptions> = {},
  /** 搭配加分：“前一个词|词” */
  table: Record<string, number> = {},
): Harness {
  const lexicon = new HidingLexicon(dict);
  const paired = new PairedLexicon(lexicon, table);
  const deleted: DeletedWord[] = [];
  const store = new UserStore(':memory:');
  const learner = new Learner(dict, store, { now: () => 1_766_000_000 });
  const deps: SegmentDeps = {
    createDecoder: () => new SentenceDecoder(paired),
    deleteWord: (w) => {
      deleted.push(w);
      lexicon.hidden.add(w.text);
    },
    english: learner.english,
    emoji: (word) => dict.emoji(word),
  };
  return { seg: new Segment(deps, start, opts), deps, lexicon, deleted, store, learner };
}

/** 依次输入一串字符，返回最后一次的结果。 */
export function type(seg: Segment, s: string): SegmentResult {
  let r: SegmentResult = { type: 'state', state: seg.state() };
  for (const ch of s) r = seg.key(ch);
  return r;
}

export function stateOf(r: SegmentResult): SegmentState {
  if (r.type !== 'state') throw new Error(`期望状态，实际是 ${r.type}`);
  return r.state;
}

/**
 * 把段画成一行字：分隔符画成 ·，光标画成 |，锁定的字前后加 [ ]（同一个锁定词一对括号）。
 * 例如“我·[喜欢]|”。
 */
export function show(s: SegmentState): string {
  let out = '';
  s.units.forEach((u, i) => {
    const prevLock = s.units[i - 1]?.lockId;
    if (prevLock !== undefined && prevLock !== u.lockId) out += ']';
    if (u.sep) out += '·';
    if (i === s.cursor) out += '|';
    if (u.lockId !== undefined && u.lockId !== prevLock) out += '[';
    out += u.text;
  });
  if (s.units.at(-1)?.lockId !== undefined) out += ']';
  if (s.cursor === s.units.length) out += '|';
  return out;
}

export function view(seg: Segment): string {
  return show(seg.state());
}

export function cands(seg: Segment): string[] | null {
  const c = seg.state().candidates;
  return c ? c.items.map((i) => i.text) : null;
}
