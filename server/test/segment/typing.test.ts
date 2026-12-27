// 段中间的两种状态（docs/requirements.md 5.5，架构 2.3）：移动光标是选词，打字、删字、按 C-g 是输入，
// 输入时和光标在段尾一样。空格只看有没有高亮的候选（5.3）。

import type { PlainOp, SegmentState } from '../../src/segment/index.ts';

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { Segment } from '../../src/segment/index.ts';

import { cands, make, show, stateOf, type, view } from './fixtures.ts';

const op = (s: Segment, ...ops: PlainOp['op'][]): SegmentState => {
  let st = s.state();
  for (const o of ops) st = stateOf(s.op({ op: o }));
  return st;
};
/** 打 left 和 right，光标回到两者中间。 */
const between = (left: string, right: string): Segment => {
  const { seg: s } = make();
  type(s, left);
  const at = s.state().cursor;
  type(s, right);
  op(s, 'start');
  for (let i = 0; i < at; i++) op(s, 'right');
  assert.equal(s.state().cursor, at);
  return s;
};
const highlight = (s: Segment) => s.state().candidates?.highlight;

describe('移动光标是选词，打字是输入', () => {
  test('移过去：右边那个字的候选，高亮第一个；一打字就换成左边正在打的，没有高亮', () => {
    const s = between('wo', 'nihk');
    assert.equal(s.state().picking, true);
    assert.equal(highlight(s), 0);
    assert.equal(cands(s)![0], '你好');
    s.key('x');
    assert.equal(s.state().picking, undefined);
    assert.equal(cands(s), null, '只打了一个键，还没有候选');
    type(s, 'ihr');
    assert.equal(s.state().text, '我喜欢你好');
    assert.equal(highlight(s), -1);
    assert.deepEqual(cands(s)!.slice(0, 2), ['西环', '换']);
    op(s, 'left');
    assert.equal(highlight(s), 0);
  });

  test('数字、标点、英文、粘贴、删字、切换中英也是输入', () => {
    const enter: ((s: Segment) => unknown)[] = [
      (s) => type(s, '8xi'),
      (s) => s.key(','),
      (s) => s.key('A'),
      (s) => s.paste('foo'),
      (s) => op(s, 'deleteLeft'),
      (s) => op(s, 'deleteRight'),
      (s) => op(s, 'toggleLang'),
    ];
    for (const f of enter) {
      const s = between('woni', 'xihrni');
      assert.equal(highlight(s), 0);
      f(s);
      assert.notEqual(highlight(s), 0, f.toString());
      assert.equal(s.state().picking, undefined, f.toString());
    }
  });

  test('删字以后打字、按数字都不会选到右边的字', () => {
    const s = between('woni', 'xihr');
    op(s, 'deleteLeft');
    assert.equal(cands(s), null);
    s.key('2');
    assert.equal(s.state().text, '我 2 喜欢');
  });
});

describe('在段中间打字时选候选', () => {
  test('选的是光标左边的，光标留在原处接着打', () => {
    const s = between('wo', 'nihk');
    type(s, 'xihr');
    s.key('1');
    assert.equal(view(s), '我·[西环]·|你好');
    assert.equal(cands(s), null);
    type(s, 'tm');
    assert.equal(s.state().text, '我西环天你好');
  });

  test('往后猜的词补在光标处，右边的字不动；撤销后回到原样', () => {
    const s = between('wo', ',nihk');
    type(s, 'vhs');
    const before = s.state();
    assert.equal(show(before), '我·张s|，你好');
    s.key('1');
    assert.equal(view(s), '我·[张三风]|，你好');
    assert.deepEqual({ ...op(s, 'undoLock'), candidates: null }, { ...before, candidates: null });
    assert.equal(cands(s), null);
    s.key('1');
    assert.equal(s.state().text, '我张s1，你好');
  });

  test('emoji：换掉左边的词，光标在它后面；撤销后回到原样', () => {
    const s = between('wo', 'nihk');
    type(s, 'kafz');
    const before = s.state();
    s.key(String(cands(s)!.indexOf('☕') + 1));
    assert.equal(view(s), '我☕|你好');
    assert.deepEqual({ ...op(s, 'undoLock'), candidates: null }, { ...before, candidates: null });
  });

  test('数字选第一个，C-n 再空格选高亮的；高亮着时空格不会多打一个', () => {
    const s = between('wo', 'nihk');
    type(s, 'xihr');
    s.key('1');
    assert.equal(view(s), '我·[西环]·|你好');
    const t = between('wo', 'nihk');
    type(t, 'xihr');
    op(t, 'candNext');
    t.key(' ');
    assert.equal(view(t), '我·[西环]·|你好');
  });
});

describe('空格：有高亮就选，没有就是空格（2026-12-25 Lenic 定）', () => {
  test('选词时连着按：一个词一个词往后选', () => {
    const s = between('', 'nihkxihrtm');
    for (const want of ['[你好]·|喜欢·天', '[你好]·[喜欢]·|天', '[你好]·[喜欢]·[天]|']) {
      s.key(' ');
      assert.equal(view(s), want);
    }
  });

  test('打过字、按过 C-g 以后是空格；段中间连按两次是两个空格，不上屏', () => {
    const s = between('wo', 'nihk');
    type(s, 'xihr');
    s.key(' ');
    assert.equal(view(s), '我·喜欢 |你好');
    assert.equal(s.key(' ').type, 'state');
    assert.equal(view(s), '我·喜欢  |你好');
    const t = between('wo', 'nihk');
    assert.equal(op(t, 'undoLock').candidates, null);
    t.key(' ');
    assert.equal(view(t), '我 |你好');
    assert.equal(t.state().lang, 'en', '和段尾的空格一样，接下来打英文');
    assert.equal(op(t, 'deleteLeft').lang, 'zh');
  });

  test('粘贴块前插空格', () => {
    const { seg: s } = make();
    type(s, 'ni');
    s.paste('foo');
    op(s, 'left');
    s.key(' ');
    assert.equal(view(s), '你 |foo');
  });
});

describe('刚选完词时，收起下一个词的候选的 C-g 不算进“连按两次取消整段”', () => {
  const dismiss = (st: SegmentState) => st.candidates?.dismiss ?? false;

  test('空格、数字选完都不算；翻看候选以后还是', () => {
    for (const pick of ['space', 'pick'] as const) {
      const { seg: s } = make();
      type(s, 'woxihrni');
      assert.equal(dismiss(op(s, 'start')), false, '光标移过来的照旧算');
      const st = pick === 'pick' ? stateOf(s.op({ op: 'pick', index: 1 })) : op(s, pick);
      assert.ok(st.candidates, pick);
      assert.equal(dismiss(st), true, pick);
      assert.equal(dismiss(op(s, 'candNext')), true);
      assert.equal(op(s, 'undoLock').candidates, null);
      const back = op(s, 'undoLock');
      assert.equal(back.cursor, 0, '第二下退回选错的词');
      assert.equal(dismiss(back), false, '第三下照旧算，接着快按就取消整段');
    }
  });

  test('选完又挪了光标、打了字，就照旧算', () => {
    const { seg: s } = make();
    type(s, 'woxihrni');
    op(s, 'start', 'space');
    assert.equal(dismiss(op(s, 'right', 'left')), false);
    const t = make().seg;
    type(t, 'woxihrni');
    op(t, 'start', 'space');
    type(t, 'ni');
    assert.equal(dismiss(t.state()), false);
  });
});

describe('C-g / Esc 收起候选就是输入状态', () => {
  test('一下收起，再按才撤销锁定', () => {
    const s = between('wo', 'xihrni');
    s.key('2'); // 西环
    assert.equal(view(s), '我·[西环]·|你');
    const st = op(s, 'undoLock');
    assert.equal(st.candidates, null);
    assert.equal(show(st), '我·[西环]·|你');
    assert.equal(show(op(s, 'undoLock')), '我·|喜欢·你');
    assert.equal(highlight(s), 0, '回到选词，马上能重选');
  });

  test('移过高亮、翻过页也是一下收起', () => {
    const s = between('wo', 'xi');
    op(s, 'pageNext', 'candNext', 'undoLock');
    assert.equal(cands(s), null);
    s.key('2');
    assert.equal(s.state().text, '我 2 喜');
  });

  test('收起以后，数字是数字，挪一下光标又是选词；在段首按 M-b 也行', () => {
    const s = between('wo', 'nihk');
    op(s, 'undoLock');
    s.key('2');
    assert.equal(view(s), '我2|你好');
    assert.equal(highlight(s) ?? null, null);
    op(s, 'left');
    op(s, 'right');
    assert.equal(highlight(s), 0);
    op(s, 'start');
    assert.equal(op(s, 'undoLock').candidates, null);
    op(s, 'wordLeft');
    assert.equal(cands(s)![0], '我');
  });
});

test('重连：是选词还是输入照副本发回来的', () => {
  const s = between('wo', 'nihk');
  const back = (st: SegmentState) =>
    Segment.resume(make().deps, {
      lang: st.lang,
      cursor: st.cursor,
      units: st.units,
      ...(st.picking ? { picking: true as const } : {}),
    });
  assert.equal(highlight(back(s.state())), 0);
  op(s, 'undoLock');
  const r = back(s.state());
  assert.equal(cands(r), null);
  r.key(' ');
  assert.equal(view(r), '我 |你好');
});

test('M-S-d：选词时删右边那个词，打字时删左边刚打的', () => {
  const h = make();
  type(h.seg, 'nihkni');
  op(h.seg, 'start');
  type(h.seg, 'xihr');
  op(h.seg, 'deleteWord');
  assert.deepEqual(
    h.deleted.map((d) => d.text),
    ['喜欢'],
  );
  op(h.seg, 'left', 'right', 'deleteWord');
  assert.deepEqual(
    h.deleted.map((d) => d.text),
    ['喜欢', '你好'],
  );
});

test('随机打字、移动、选、撤：选一次再撤回来总是原样', () => {
  let x = 20261225;
  const rnd = (n: number) => Math.floor(((x = (x * 48271) % 2147483647) / 2147483647) * n);
  const keys = ['wo', 'xi', 'hr', 'ni', 'hk', 'vh', 'sj', 'ka', 'fz', 'tm', 'qi', 'x', 'h', 'n', ',', '7', ' ', 'zz'];
  const moves = ['left', 'right', 'wordLeft', 'start', 'end', 'deleteLeft', 'undoLock'] as const;
  /** 候选条开没开着、有没有提示可能转错的词不比：撤销前按过一次 C-g 收起来了 */
  const bare = { candidates: null, changes: undefined };
  let picks = 0;
  for (let round = 0; round < 400; round++) {
    const s = make().seg;
    for (let i = 0; i < 25 && !s.isClosed; i++) {
      const r = rnd(3) ? type(s, keys[rnd(keys.length)]!) : s.op({ op: moves[rnd(moves.length)]! });
      if (r.type !== 'state') break;
      const before = s.state();
      const bar = before.candidates;
      // 7 可能改上去了一处：接着选别的会先选定它，退回来时它还锁着（changes.test.ts 里测）
      if (before.changes?.some((c) => c.applied)) continue;
      if (!bar || bar.items.some((c) => c.kind === 'en') || rnd(2)) continue;
      const k = rnd(bar.items.length);
      s.key(String(k + 1));
      const after = s.state();
      assert.ok(show(after).includes(bar.items[k]!.kind === 'emoji' ? `${bar.items[k]!.text}|` : bar.items[k]!.text));
      if (!before.picking)
        assert.equal(after.units.length - after.cursor, before.units.length - before.cursor, '光标右边的不动');
      picks++;
      if (after.candidates) op(s, 'undoLock'); // 接着的那个词的候选，先收起
      assert.equal(s.state().candidates, null);
      const back = op(s, 'undoLock');
      assert.deepEqual({ ...back, ...bare }, { ...before, ...bare });
      if (!before.picking) assert.equal(back.candidates, null);
    }
  }
  assert.ok(picks > 500, String(picks));
});
