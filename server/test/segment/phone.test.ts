// 手机键盘用的几件事（docs/architecture.md 1.4、3.1）：点段里的词、键上写什么就是什么、落点只留在内存里。

import type { Segment, SegmentStart, SegmentState } from '../../src/segment/index.ts';

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { make, type } from './fixtures.ts';

const createSegment = (start?: SegmentStart) => make(start).seg;
const shown = (s: SegmentState) => s.units.map((u) => u.text).join('');

describe('点段里的词', () => {
  const open = () => {
    const s = createSegment();
    type(s, 'woxihrnihk'); // 我 喜欢 你好
    return s;
  };
  const go = (s: Segment, index: number) => {
    const r = s.op({ op: 'toWord', index });
    assert.equal(r.type, 'state');
    return s.state();
  };

  test('点词里哪个字都到词首，出这个词的候选，选了接着是下一个词', () => {
    const s = open();
    assert.equal(shown(s.state()), '我喜欢你好');
    for (const index of [2, 3]) {
      const st = go(s, index);
      assert.equal(st.cursor, 1);
      assert.equal(st.picking, true);
      assert.equal(st.candidates?.items[0]?.text, '喜欢');
      assert.equal(st.candidates?.highlight, 0);
    }
    s.op({ op: 'pick', index: 1 });
    assert.equal(s.state().cursor, 3);
    assert.equal(go(s, 1).cursor, 0);
    s.op({ op: 'end' });
    assert.equal(s.state().cursor, 5);
    assert.equal(s.state().picking, undefined);
  });

  test('收起候选以后再点同一个词，候选又出来，从第一页开始', () => {
    const s = open();
    go(s, 2);
    s.op({ op: 'undoLock' });
    assert.equal(s.state().picking, undefined);
    const st = go(s, 2);
    assert.equal(st.picking, true);
    assert.equal(st.candidates?.page, 0);
  });

  test('英文、标点、粘贴的也能点', () => {
    const s = createSegment();
    type(s, 'wo');
    s.key(',');
    s.op({ op: 'toggleLang' });
    type(s, 'ab cd');
    s.paste('一块');
    assert.equal(shown(s.state()), '我，ab cd一块');
    assert.equal(go(s, 2).cursor, 1);
    assert.equal(go(s, 4).cursor, 2);
    assert.equal(go(s, 5).cursor, 4);
    assert.equal(go(s, 7).cursor, 5);
    assert.equal(go(s, 8).cursor, 7);
    assert.throws(() => s.op({ op: 'toWord', index: 9 }), RangeError);
    assert.throws(() => s.op({ op: 'toWord', index: 0 }), RangeError);
  });
});

describe('键上写什么就是什么', () => {
  test('数字永远是数字，候选和改法开着也不选', () => {
    const s = createSegment();
    type(s, 'nihk');
    s.op({ op: 'start' });
    assert.ok(s.state().candidates);
    s.key('1', { literal: true });
    assert.equal(shown(s.state()), '1你好');
  });

  test('半角符号不换成全角；全角标点直接是它，数字后面也是', () => {
    const s = createSegment();
    type(s, 'wo');
    for (const ch of '3./') s.key(ch, { literal: true });
    s.key('”');
    s.key('——');
    s.key('，');
    assert.equal(shown(s.state()), '我3./”——，');
    s.key('3', { literal: true });
    const r = s.key('。');
    assert.equal(r.type === 'committed' && r.text, '我 3./”——，3。', '结束标点照样提交整段');
  });

  test('长按出来的二级符号夹在汉字中间：原样，两边不加空格', () => {
    for (const ch of ['四', '①', '₽', '°', '⋯', '「', '２']) {
      const s = createSegment();
      type(s, 'wo');
      s.key(ch, { literal: true });
      type(s, 'ni');
      assert.equal(shown(s.state()), `我${ch}你`);
      const r = s.op({ op: 'commit' });
      assert.equal(r.type === 'committed' && r.text, `我${ch}你`);
    }
  });

  test('中文里按了半角符号，删掉后面的字，接着打的还是中文', () => {
    const s = createSegment();
    type(s, 'wo');
    s.key('/', { literal: true });
    type(s, 'n');
    s.op({ op: 'deleteLeft' });
    assert.equal(s.state().lang, 'zh');
  });

  test('英文状态下按全角标点也是它', () => {
    const s = createSegment({ lang: 'en' });
    type(s, 'a');
    s.key('，');
    assert.deepEqual(
      s.state().units.map((u) => u.kind),
      ['en', 'punct'],
    );
  });
});

test('落点只留在段里：不影响转换，也不在发给客户端的内容里', () => {
  const near = { key: 'o', gap: 0.2 };
  const s = createSegment({ keys: 'n', near });
  s.key('i', { near: { key: 'u', gap: 0.1 } });
  s.key('h', { near });
  const plain = createSegment();
  type(plain, 'nih');
  assert.deepEqual(s.state(), plain.state());
  assert.ok(!JSON.stringify(s.state()).includes('near'));
  const { items } = s as unknown as { items: { near?: unknown }[] };
  assert.deepEqual(
    items.map((i) => i.near),
    [[near, { key: 'u', gap: 0.1 }], near],
  );
});
