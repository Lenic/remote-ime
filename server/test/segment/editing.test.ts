// 需求第 5 节：未确认段的显示和段内按键（5.1、5.2、5.5），每条需求一个或几个测试。

import type { SegmentOp } from '../../src/segment/index.ts';

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { SegmentClosedError } from '../../src/segment/index.ts';

import { cands, make, stateOf, type, view } from './fixtures.ts';

describe('5.1 显示', () => {
  test('未确认的文字显示为实时转换后的汉字，不显示拼音', () => {
    const { seg } = make();
    type(seg, 'wo');
    assert.equal(view(seg), '我|');
    type(seg, 'xihr');
    assert.equal(seg.state().text, '我喜欢');
  });

  test('双拼只敲了第一个键时显示这个字母', () => {
    const { seg } = make();
    const s = stateOf(type(seg, 'wox'));
    assert.deepEqual(
      s.units.map((u) => [u.kind, u.text]),
      [
        ['hanzi', '我'],
        ['pending', 'x'],
      ],
    );
    assert.equal(s.text, '我x');
  });

  test('词与词之间有分隔符，它不占位置，光标移动时跳过它', () => {
    const { seg } = make();
    const s = stateOf(type(seg, 'woxihr'));
    assert.equal(view(seg), '我·喜欢|');
    assert.equal(s.units.length, 3);
    assert.deepEqual(
      s.units.map((u) => !!u.sep),
      [false, true, false],
    );
    seg.op({ op: 'left' });
    seg.op({ op: 'left' });
    assert.equal(view(seg), '我·|喜欢');
    assert.equal(seg.state().cursor, 1);
  });

  test('不合法的两键原样显示两个字母', () => {
    const { seg } = make();
    const s = stateOf(type(seg, 'wozz'));
    assert.deepEqual(
      s.units.map((u) => [u.kind, u.text, u.keys]),
      [
        ['hanzi', '我', 'wo'],
        ['raw', 'zz', 'zz'],
      ],
    );
  });

  test('每个汉字带上它的两个双拼键（断线时客户端据此重建）', () => {
    const { seg } = make();
    assert.deepEqual(
      stateOf(type(seg, 'woxihr')).units.map((u) => u.keys),
      ['wo', 'xi', 'hr'],
    );
  });
});

describe('5.2 段内按键：光标', () => {
  test('M-f / M-b 右移 / 左移一个汉字，到头不动', () => {
    const { seg } = make();
    type(seg, 'woxihr');
    seg.op({ op: 'left' });
    assert.equal(view(seg), '我·喜|欢');
    seg.op({ op: 'right' });
    seg.op({ op: 'right' });
    assert.equal(view(seg), '我·喜欢|');
    for (let i = 0; i < 5; i++) seg.op({ op: 'left' });
    assert.equal(view(seg), '|我·喜欢');
  });

  test('C-a / C-e 跳到段首 / 段尾', () => {
    const { seg } = make();
    type(seg, 'woxihr');
    seg.op({ op: 'start' });
    assert.equal(seg.state().cursor, 0);
    seg.op({ op: 'end' });
    assert.equal(seg.state().cursor, 3);
  });

  test('光标在标点和英文上也是一次一个单元', () => {
    const { seg } = make();
    type(seg, 'wo,');
    seg.op({ op: 'toggleLang' });
    type(seg, 'ab');
    assert.equal(view(seg), '我，ab|');
    seg.op({ op: 'left' });
    assert.equal(view(seg), '我，a|b');
  });
});

describe('5.2 段内按键：候选高亮和翻页', () => {
  // 光标在“喜”前：第一页 喜欢 西环 喜 西 系，第二页 洗 戏 细
  function atXi() {
    const h = make();
    type(h.seg, 'woxihr');
    h.seg.op({ op: 'left' });
    h.seg.op({ op: 'left' });
    return h;
  }

  test('C-f / C-b 在候选之间移动高亮，走到页边接着翻页', () => {
    const { seg } = atXi();
    assert.equal(seg.state().candidates!.highlight, 0);
    for (let i = 0; i < 4; i++) seg.op({ op: 'candNext' });
    assert.equal(seg.state().candidates!.highlight, 4);
    seg.op({ op: 'candNext' });
    assert.deepEqual([seg.state().candidates!.page, seg.state().candidates!.highlight], [1, 0]);
    seg.op({ op: 'candPrev' });
    assert.deepEqual([seg.state().candidates!.page, seg.state().candidates!.highlight], [0, 4]);
    seg.op({ op: 'start' });
    seg.op({ op: 'candPrev' });
    assert.deepEqual([seg.state().candidates!.page, seg.state().candidates!.highlight], [0, 0]);
  });

  test('C-f / C-b 不做文字选择：光标和文字都不变', () => {
    const { seg } = atXi();
    seg.op({ op: 'candNext' });
    assert.equal(view(seg), '我·|喜欢');
  });

  test('M-n / M-p 候选翻页，高亮回到页首，到头不动', () => {
    const { seg } = atXi();
    seg.op({ op: 'candNext' });
    seg.op({ op: 'pageNext' });
    assert.deepEqual(cands(seg), ['洗', '戏', '细']);
    assert.equal(seg.state().candidates!.highlight, 0);
    seg.op({ op: 'pageNext' });
    assert.equal(seg.state().candidates!.page, 1);
    seg.op({ op: 'pagePrev' });
    seg.op({ op: 'pagePrev' });
    assert.deepEqual(cands(seg), ['喜欢', '西环', '喜', '西', '系']);
  });

  test('候选条没显示时 C-f、M-n 不起作用', () => {
    const { seg } = make();
    type(seg, 'woxihr');
    seg.op({ op: 'undoLock' }); // 收起段尾的候选
    seg.op({ op: 'candNext' });
    seg.op({ op: 'pageNext' });
    assert.equal(view(seg), '我·喜欢|');
    assert.equal(seg.state().candidates, null);
  });

  test('移动光标后高亮和页码回到开头', () => {
    const { seg } = atXi();
    seg.op({ op: 'pageNext' });
    seg.op({ op: 'right' });
    seg.op({ op: 'left' });
    assert.deepEqual([seg.state().candidates!.page, seg.state().candidates!.highlight], [0, 0]);
  });
});

describe('5.2 段内按键：删字', () => {
  test('Backspace 删除光标前一个汉字', () => {
    const { seg } = make();
    type(seg, 'woxihr');
    seg.op({ op: 'deleteLeft' });
    assert.equal(view(seg), '我·喜|');
    seg.op({ op: 'start' });
    seg.op({ op: 'deleteLeft' });
    assert.equal(view(seg), '|我·喜');
  });

  test('Backspace 删掉只敲了一个键的字母', () => {
    const { seg } = make();
    type(seg, 'wox');
    seg.op({ op: 'deleteLeft' });
    assert.equal(view(seg), '我|');
  });

  test('C-d 删除光标后一个汉字', () => {
    const { seg } = make();
    type(seg, 'woxihr');
    seg.op({ op: 'start' });
    seg.op({ op: 'deleteRight' });
    assert.equal(seg.state().text, '喜欢');
    assert.equal(seg.state().cursor, 0);
    seg.op({ op: 'end' });
    seg.op({ op: 'deleteRight' });
    assert.equal(seg.state().text, '喜欢');
  });

  test('删光了段就结束，没有东西上屏', () => {
    const { seg } = make();
    type(seg, 'wo');
    assert.deepEqual(seg.op({ op: 'deleteLeft' }), { type: 'cancelled' });
    assert.ok(seg.isClosed);
    assert.throws(() => seg.key('a'), SegmentClosedError);
  });
});

describe('5.2 段内按键：M-S-d 删词', () => {
  test('删光标所在的词：从词库删掉，按删除后的词库重新显示，不再出现在候选里', () => {
    const { seg, deleted } = make();
    type(seg, 'woxihr');
    seg.op({ op: 'left' });
    seg.op({ op: 'left' });
    assert.ok(cands(seg)!.includes('喜欢'));
    seg.op({ op: 'deleteWord' });
    assert.deepEqual(deleted, [{ text: '喜欢', pairs: ['xi', 'hr'] }]);
    assert.equal(view(seg), '我·|西环');
    assert.ok(!cands(seg)!.includes('喜欢'));
  });

  test('以分隔符为界：光标在词中间也删整个词；光标在段尾时删左边的词', () => {
    const a = make();
    type(a.seg, 'woxihr');
    a.seg.op({ op: 'left' });
    a.seg.op({ op: 'deleteWord' });
    assert.deepEqual(
      a.deleted.map((w) => w.text),
      ['喜欢'],
    );
    const b = make();
    type(b.seg, 'woxihr');
    b.seg.op({ op: 'deleteWord' });
    assert.deepEqual(
      b.deleted.map((w) => w.text),
      ['喜欢'],
    );
  });

  test('单字不从词库删', () => {
    const { seg, deleted } = make();
    type(seg, 'woxihr');
    seg.op({ op: 'start' });
    seg.op({ op: 'deleteWord' });
    assert.deepEqual(deleted, []);
    assert.equal(view(seg), '|我·喜欢');
  });

  test('锁定的词删掉后解除锁定', () => {
    const { seg } = make();
    type(seg, 'woxihr');
    seg.op({ op: 'left' });
    seg.op({ op: 'left' });
    seg.op({ op: 'space' });
    assert.equal(view(seg), '我·[喜欢]|');
    seg.op({ op: 'deleteWord' });
    assert.equal(view(seg), '我·西环|');
  });

  test('段里别处没锁定的同一个词也随重新解码换掉，锁定的不变', () => {
    const { seg } = make();
    type(seg, 'xihr');
    seg.op({ op: 'start' });
    seg.op({ op: 'space' }); // 锁定第一个“喜欢”
    seg.op({ op: 'end' });
    type(seg, 'woxihrwoxihr');
    assert.equal(seg.state().text, '喜欢我喜欢我喜欢');
    seg.op({ op: 'left' });
    seg.op({ op: 'deleteWord' });
    assert.equal(seg.state().text, '喜欢我西环我西环');
  });
});

describe('5.2 其他按键被屏蔽', () => {
  test('Tab 和别的控制字符不起作用', () => {
    const { seg } = make();
    type(seg, 'wo');
    seg.key('\t');
    seg.key('\n');
    assert.equal(view(seg), '我|');
  });

  test('不认识的操作报错，交给连接层回 error', () => {
    const { seg } = make();
    type(seg, 'wo');
    assert.throws(() => seg.op({ op: 'nope' } as unknown as SegmentOp), RangeError);
  });
});

describe('5.5 光标在段中间时', () => {
  test('在光标处打字：音节插在光标处，和左边的字一起解码', () => {
    const { seg } = make();
    type(seg, 'wohr');
    seg.op({ op: 'left' });
    type(seg, 'xi');
    assert.equal(view(seg), '我·喜|欢');
  });

  test('在光标处只敲一个键：显示字母，第二个键和它合成音节', () => {
    const { seg } = make();
    type(seg, 'wohr');
    seg.op({ op: 'left' });
    type(seg, 'x');
    assert.equal(seg.state().text, '我x欢');
    type(seg, 'i');
    assert.equal(seg.state().text, '我喜欢');
  });

  test('候选只看光标左边的上下文', () => {
    const { seg } = make({}, {}, { '我|西': 30 });
    type(seg, 'woxihr');
    seg.op({ op: 'left' });
    seg.op({ op: 'left' });
    const s = seg.state().candidates!;
    assert.equal(s.items[0]!.text, '喜欢'); // 第一个永远是最长词
    assert.equal(s.items.find((c) => c.kind === 'char')!.text, '西');
  });
});

describe('上下文', () => {
  test('段左侧的上下文影响第一个词', () => {
    const plain = make({}, {}, { '天|起': 20 });
    type(plain.seg, 'qi');
    assert.equal(plain.seg.state().text, '气');
    const ctx = make({ context: '今天' }, {}, { '天|起': 20 });
    type(ctx.seg, 'qi');
    assert.equal(ctx.seg.state().text, '起');
  });

  test('标点后面的字用标点前面的汉字当上下文', () => {
    const { seg } = make({}, {}, { '天|起': 20 });
    type(seg, 'tm,qi');
    assert.equal(seg.state().text, '天，起');
  });

  test('M-j 的初始编码直接转成段里的字', () => {
    const { seg } = make({ keys: 'woxihr' });
    assert.equal(view(seg), '我·喜欢|');
  });
});
