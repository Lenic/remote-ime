// Tab 选高亮的下一个候选（docs/requirements.md 5.3）：三种候选条都一样，翻页的边界，还没显示时不起作用。

import type { Segment, SegmentOpName } from '../../src/segment/index.ts';

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { cands, make, stateOf, type, view } from './fixtures.ts';

type Start = Parameters<typeof make>[0];
type Step = Exclude<SegmentOpName, 'pick'>;

/** 打 keys，再按 steps；每次都是新的一段。 */
const seg = (keys: string, steps: Step[] = [], start: Start = {}): Segment => {
  const { seg: s } = make(start);
  type(s, keys);
  for (const op of steps) s.op({ op });
  return s;
};
const bar = (s: Segment) => s.state().candidates!;
const tab = (s: Segment, unseen = false) => stateOf(s.op({ op: 'pickNext' }, unseen));

/** 按 Tab 和按数字 n 的结果完全一样。 */
const sameAsDigit = (n: number, ...args: Parameters<typeof seg>): Segment => {
  const a = seg(...args);
  const b = seg(...args);
  assert.ok(bar(a).items[n - 1], `有第 ${n} 个`);
  b.key(String(n));
  assert.deepEqual(tab(a), b.state());
  return a;
};

describe('Tab：选高亮的下一个候选', () => {
  test('段尾的中文候选没有高亮：选第一个', () => {
    assert.equal(view(sameAsDigit(1, 'woxihr')), '我·[西环]|');
  });

  test('C-f 移过高亮：Tab 选它的下一个，空格仍选高亮的', () => {
    assert.equal(view(sameAsDigit(2, 'woxihr', ['candNext'])), '我·[喜换]|');
    const s = seg('woxihr', ['candNext']);
    s.key(' ');
    assert.equal(view(s), '我·[西环]|');
  });

  test('光标左移以后第一个是高亮的：空格选第一个，Tab 选第二个', () => {
    assert.equal(cands(seg('woxihr', ['wordLeft']))![1], '西环');
    assert.equal(view(sameAsDigit(2, 'woxihr', ['wordLeft'])), '我·[西环]|');
    sameAsDigit(3, 'woxihr', ['wordLeft', 'candNext']);
    const s = seg('woxihr', ['wordLeft']);
    s.key(' ');
    assert.equal(view(s), '我·[喜欢]|');
  });

  test('英文候选', () => {
    assert.equal(view(sameAsDigit(1, 'wi', [], { lang: 'en' })), 'window|');
    assert.equal(view(sameAsDigit(2, 'wi', ['candNext'], { lang: 'en' })), 'win|');
  });

  test('下一个是 emoji 时也照选', () => {
    const steps: Step[] = [];
    const n = bar(seg('nihktmqi')).items.length;
    for (let i = 1; i < n; i++) steps.push('candNext');
    assert.equal(view(sameAsDigit(n, 'nihktmqi', steps)), '🌈|');
  });

  test('C-g 撤销和选别的候选一样', () => {
    const s = seg('woxihr', ['pickNext', 'undoLock']);
    assert.equal(view(s), '我·喜欢|');
  });
});

describe('Tab：到了页边', () => {
  /** 光标在“喜”前面，把高亮移到第一页最后一个。 */
  const last = (): Step[] => {
    const n = bar(seg('xi', ['left'])).items.length;
    return ['left', ...Array.from({ length: n - 1 }, (): Step => 'candNext')];
  };

  test('高亮在这一页最后一个：选下一页的第一个', () => {
    const s = seg('xi', last());
    assert.equal(bar(s).highlight, bar(s).items.length - 1);
    assert.equal(bar(s).pages, 2);
    const next = seg('xi', ['left', 'pageNext']);
    next.key('1');
    assert.deepEqual(tab(s), next.state());
  });

  test('后面没有候选了：不起作用，高亮留在原处', () => {
    const s = seg('xi', ['left', 'pageNext']);
    while (bar(s).highlight < bar(s).items.length - 1) s.op({ op: 'candNext' });
    const before = s.state();
    assert.deepEqual(tab(s), before);
  });

  test('没有高亮时翻了页：选这一页的第一个', () => {
    sameAsDigit(1, 'wi', ['pageNext'], { lang: 'en' });
  });
});

describe('Tab：什么时候不起作用', () => {
  test('边打边出的候选还没显示（unseen）', () => {
    for (const s of [seg('woxihr'), seg('wi', [], { lang: 'en' })]) {
      const before = s.state();
      assert.deepEqual(tab(s, true), before);
    }
  });

  test('光标左移后的、高亮过的不用等，照看得见算', () => {
    assert.equal(view(seg('woxihr')), '我·喜欢|');
    const mid = seg('woxihr', ['wordLeft']);
    tab(mid, true);
    assert.equal(view(mid), '我·[西环]|');
    const tail = seg('woxihr', ['candNext']);
    tab(tail, true);
    assert.equal(view(tail), '我·[喜换]|');
  });

  test('没有候选：什么都不插', () => {
    for (const s of [seg('w'), seg('wo,'), seg('woxihr', ['undoLock']), seg('the ', [], { lang: 'en' })]) {
      const before = s.state();
      assert.equal(before.candidates, null);
      assert.deepEqual(tab(s), before);
    }
  });
});
