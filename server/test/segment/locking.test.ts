// 需求 5.3（空格、数字、回车）、5.4（锁定与撤销）和第 6 节（候选条），
// 加上架构 4.3 定下的锁定词细节。

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { Segment } from '../../src/segment/index.ts';

import { cands, make, show, stateOf, type, view } from './fixtures.ts';

/** “我张三风”，张三风已整个锁定，光标在段尾。 */
function zhangSanFengLocked() {
  const h = make();
  type(h.seg, 'wovhsjfg');
  h.seg.op({ op: 'start' });
  h.seg.op({ op: 'right' });
  h.seg.op({ op: 'space' });
  assert.equal(view(h.seg), '我·[张三风]|');
  return h;
}

describe('第 6 节 候选条', () => {
  test('光标左移后出现；回到段尾立即消失（段尾边打边出的在 tail.test.ts）', () => {
    const { seg } = make();
    type(seg, 'woxihr');
    seg.op({ op: 'left' });
    assert.ok(seg.state().candidates);
    seg.op({ op: 'right' });
    assert.equal(seg.state().candidates, null);
  });

  test('候选从光标右侧开始，第一个是最长的词，其余词在前、单字在后', () => {
    const { seg } = make();
    type(seg, 'woxihr');
    seg.op({ op: 'start' });
    seg.op({ op: 'right' });
    const c = seg.state().candidates!;
    assert.deepEqual(
      c.items.map((i) => [i.text, i.kind]),
      [
        ['喜欢', 'longest'],
        ['西环', 'word'],
        ['喜', 'char'],
        ['西', 'char'],
        ['系', 'char'],
      ],
    );
    assert.equal(c.pages, 2);
  });

  test('每页个数可配置，5 到 9 个', () => {
    const { seg } = make({}, { perPage: 7 });
    type(seg, 'woxihr');
    seg.op({ op: 'left' });
    seg.op({ op: 'left' });
    assert.equal(cands(seg)!.length, 7);
    assert.throws(() => make({}, { perPage: 4 }), RangeError);
  });

  test('光标右边是标点、英文或不合法的两键时不出候选条', () => {
    const { seg } = make();
    type(seg, 'wo,zz');
    seg.op({ op: 'left' });
    assert.equal(seg.state().candidates, null);
    seg.op({ op: 'left' });
    assert.equal(seg.state().candidates, null);
    seg.op({ op: 'left' });
    assert.ok(seg.state().candidates);
  });

  test('候选范围到下一个锁定词为止，不越过它', () => {
    const { seg } = make();
    type(seg, 'woxihr');
    seg.op({ op: 'start' });
    assert.ok(cands(seg)!.includes('我系'));
    seg.op({ op: 'right' });
    seg.op({ op: 'space' }); // 锁定“喜欢”
    seg.op({ op: 'start' });
    assert.deepEqual(cands(seg), ['我']);
  });
});

describe('5.3 空格、数字、回车', () => {
  test('光标不在段尾时按 Space：选高亮的候选，锁定，光标到这个词的结尾', () => {
    const { seg } = make();
    type(seg, 'woxihrni');
    seg.op({ op: 'start' });
    seg.op({ op: 'right' });
    const s = stateOf(seg.op({ op: 'space' }));
    assert.equal(show(s), '我·[喜欢]·|你');
    assert.deepEqual(
      s.units.map((u) => !!u.lockStart),
      [false, true, false, false],
    );
  });

  test('移动高亮后按 Space 选高亮的那个', () => {
    const { seg } = make();
    type(seg, 'woxihr');
    seg.op({ op: 'left' });
    seg.op({ op: 'left' });
    seg.op({ op: 'candNext' });
    seg.op({ op: 'space' });
    assert.equal(view(seg), '我·[西环]|');
  });

  test('数字键选当前页对应的候选，效果同 Space', () => {
    const { seg } = make();
    type(seg, 'woxihr');
    seg.op({ op: 'left' });
    seg.op({ op: 'left' });
    seg.op({ op: 'pageNext' });
    seg.key('2');
    assert.equal(view(seg), '我·[戏]·|欢');
  });

  test('pick 操作和数字键一样；超出这一页的序号不起作用', () => {
    const { seg } = make();
    type(seg, 'woxihr');
    seg.op({ op: 'left' });
    seg.op({ op: 'left' });
    seg.op({ op: 'pick', index: 9 });
    seg.key('0');
    assert.equal(view(seg), '我·|喜欢');
    seg.op({ op: 'pick', index: 2 });
    assert.equal(view(seg), '我·[西环]|');
  });

  test('候选条没有显示时，数字键直接输入到段里', () => {
    const { seg } = make();
    type(seg, 'wo3');
    assert.deepEqual(
      seg.state().units.map((u) => [u.kind, u.text]),
      [
        ['hanzi', '我'],
        ['en', '3'],
      ],
    );
  });

  test('光标在段尾时按 Space 先输入空格，再按一次才提交，最后这个空格不上屏', () => {
    const { seg } = make();
    type(seg, 'woxihr');
    assert.equal(stateOf(seg.key(' ')).text, '我喜欢 ');
    const r = seg.key(' ');
    assert.equal(r.type, 'committed');
    assert.equal(r.type === 'committed' && r.text, '我喜欢');
    assert.ok(seg.isClosed);
  });

  test('Enter 在任何位置都提交整段', () => {
    const { seg } = make();
    type(seg, 'woxihr');
    seg.op({ op: 'start' });
    const r = seg.op({ op: 'commit' });
    assert.deepEqual(r.type === 'committed' && r.text, '我喜欢');
  });

  test('光标移到段尾不会自动提交，继续打字延长这一段，途中的锁定保留', () => {
    const { seg } = make();
    type(seg, 'woxihr');
    seg.op({ op: 'left' });
    seg.op({ op: 'left' });
    seg.op({ op: 'space' });
    assert.equal(seg.isClosed, false);
    type(seg, 'ni');
    assert.equal(view(seg), '我·[喜欢]·你|');
  });

  test('只打了一个键就提交：字母原样上屏', () => {
    const { seg } = make();
    type(seg, 'wox');
    const r = seg.op({ op: 'commit' });
    assert.equal(r.type === 'committed' && r.text, '我x');
  });
});

describe('5.4 锁定与撤销', () => {
  test('锁定的字以后重新转换时永远不变', () => {
    const { seg } = make({}, {}, { '我|喜': 50 });
    type(seg, 'woxi');
    assert.equal(seg.state().text, '我喜');
    seg.op({ op: 'left' });
    seg.key('2'); // 选第二个候选“西”
    assert.equal(view(seg), '我·[西]|');
    type(seg, 'hrxihr');
    assert.equal(seg.state().units[1]!.text, '西');
  });

  test('在词首选单字只锁这一个字，右边按新内容重新转换', () => {
    const { seg } = make();
    type(seg, 'woxihr');
    seg.op({ op: 'left' });
    seg.op({ op: 'left' });
    seg.key('4'); // 西
    assert.equal(view(seg), '我·[西]·|欢');
    assert.equal(seg.state().units[2]!.lockId, undefined);
  });

  test('在词中间选单字：只换这个字，词的边界不变，整个词锁定', () => {
    const { seg } = make();
    type(seg, 'woxihr');
    seg.op({ op: 'left' });
    assert.deepEqual(cands(seg), ['欢', '换']);
    const s = stateOf(seg.key('2'));
    assert.equal(show(s), '我·[喜换]|');
    assert.deepEqual(
      s.units.map((u) => [u.lockId, !!u.lockStart, !!u.edited, !!u.sep]),
      [
        [undefined, false, false, false],
        [1, true, false, true],
        [1, false, true, false],
      ],
    );
  });

  test('张三风改一个字成张三丰：显示仍是一个词', () => {
    const { seg } = make();
    type(seg, 'wovhsjfg');
    assert.equal(view(seg), '我·张三风|');
    seg.op({ op: 'left' });
    seg.key('2'); // 丰
    assert.equal(view(seg), '我·[张三丰]|');
  });

  test('在锁定词中间选多字候选：左边部分仍锁定，成为单独的词', () => {
    const { seg } = zhangSanFengLocked();
    seg.op({ op: 'left' });
    seg.op({ op: 'left' });
    assert.equal(cands(seg)![0], '三峰');
    seg.op({ op: 'space' });
    assert.equal(view(seg), '我·[张]·[三峰]|');
  });

  test('在锁定词开头重新选：候选范围包括这个词，选短词时右边剩下的字解除锁定', () => {
    const { seg } = zhangSanFengLocked();
    seg.op({ op: 'start' });
    seg.op({ op: 'right' });
    assert.deepEqual(cands(seg), ['张三风', '张三', '张', '章']);
    seg.key('2');
    assert.equal(view(seg), '我·[张三]·|风');
    assert.equal(seg.state().units[3]!.lockId, undefined);
  });

  test('在锁定词里删字：剩下的字不变，仍是一个锁定词', () => {
    const { seg } = zhangSanFengLocked();
    seg.op({ op: 'left' });
    seg.op({ op: 'deleteLeft' });
    assert.equal(view(seg), '我·[张|风]');
  });

  test('在锁定词里插键：已有的字不变，只有插进来的音节重新解码', () => {
    const { seg } = zhangSanFengLocked();
    seg.op({ op: 'start' });
    seg.op({ op: 'right' });
    seg.op({ op: 'right' });
    type(seg, 'xi');
    assert.equal(seg.state().text, '我张喜三风');
    const u = seg.state().units;
    assert.deepEqual(
      u.map((x) => x.lockId),
      [undefined, 1, undefined, 1, 1],
    );
  });

  test('C-g 按锁定时间倒序逐个撤销，词和光标恢复到选之前的样子', () => {
    const { seg } = make();
    type(seg, 'woxihrni');
    seg.op({ op: 'start' });
    seg.op({ op: 'right' });
    seg.key('4'); // 西，光标到“西”后
    assert.equal(view(seg), '我·[西]·|欢·你');
    seg.op({ op: 'start' });
    seg.op({ op: 'space' }); // 我
    assert.equal(view(seg), '[我]·|[西]·欢·你');
    seg.op({ op: 'end' });
    seg.op({ op: 'undoLock' });
    assert.equal(view(seg), '|我·[西]·欢·你');
    // 又回到选词：候选显示着，先收起它，再按才撤下一个
    assert.equal(cands(seg)![0], '我');
    seg.op({ op: 'undoLock' });
    assert.equal(cands(seg), null);
    assert.equal(view(seg), '|我·[西]·欢·你');
    seg.op({ op: 'undoLock' });
    assert.equal(view(seg), '我·|喜欢·你');
    seg.op({ op: 'undoLock' });
    seg.op({ op: 'undoLock' }); // 没有锁定了：不起作用
    assert.equal(view(seg), '我·|喜欢·你');
  });

  test('C-g 撤销一次拆开锁定词的选择：拆开的词恢复原样', () => {
    const { seg } = zhangSanFengLocked();
    seg.op({ op: 'left' });
    seg.op({ op: 'left' });
    seg.op({ op: 'space' });
    assert.equal(view(seg), '我·[张]·[三峰]|');
    seg.op({ op: 'undoLock' });
    assert.equal(view(seg), '我·[张|三风]');
    seg.op({ op: 'start' });
    seg.op({ op: 'right' });
    seg.key('2'); // 张三，风解锁
    seg.op({ op: 'undoLock' }); // 收起“风”的候选
    seg.op({ op: 'undoLock' });
    assert.equal(view(seg), '我·|[张三风]');
  });

  test('C-g 跳过已经被删光的锁定', () => {
    const { seg } = make();
    type(seg, 'woxihr');
    seg.op({ op: 'start' });
    seg.op({ op: 'space' }); // 锁“我”
    seg.op({ op: 'space' }); // 锁“喜欢”
    seg.op({ op: 'deleteLeft' });
    seg.op({ op: 'deleteLeft' });
    seg.op({ op: 'undoLock' });
    assert.equal(view(seg), '|我');
  });

  test('连按两次 C-g（客户端判断间隔）发 cancel：取消整段', () => {
    const { seg } = make();
    type(seg, 'woxihr');
    assert.deepEqual(seg.op({ op: 'cancel' }), { type: 'cancelled' });
    assert.ok(seg.isClosed);
  });

  test('只用 M-f / M-b 走过、没选过的字不锁定，之后照常随整句改变', () => {
    const { seg } = make();
    type(seg, 'woxi');
    seg.op({ op: 'left' });
    seg.op({ op: 'right' });
    type(seg, 'hr');
    assert.equal(view(seg), '我·喜欢|');
    assert.ok(seg.state().units.every((u) => u.lockId === undefined));
  });
});

describe('提交时带上锁定信息（第 5 个 PR 学习用）', () => {
  test('units 里有每个字的锁定词和改过的字', () => {
    const { seg } = make();
    type(seg, 'woxihr');
    seg.op({ op: 'left' });
    seg.key('2');
    const r = seg.op({ op: 'commit' });
    assert.equal(r.type, 'committed');
    if (r.type !== 'committed') return;
    assert.equal(r.text, '我喜换');
    assert.deepEqual(
      r.units.map((u) => [u.text, u.keys, u.lockId, !!u.edited]),
      [
        ['我', 'wo', undefined, false],
        ['喜', 'xi', 1, false],
        ['换', 'hr', 1, true],
      ],
    );
  });
});

describe('断线重连：用客户端的副本重建这一段', () => {
  test('重建后显示一样，锁定还在，C-g 按原来的先后撤销', () => {
    const a = make();
    type(a.seg, 'woxihrni');
    a.seg.op({ op: 'start' });
    a.seg.op({ op: 'right' });
    a.seg.key('2'); // 西环
    a.seg.op({ op: 'start' });
    a.seg.op({ op: 'space' }); // 我
    type(a.seg, 'x');
    const s = a.seg.state();
    const seg = Segment.resume(make().deps, { lang: s.lang, cursor: s.cursor, units: s.units });
    assert.equal(show(seg.state()), show(s));
    assert.equal(show(s), '[我]x|[西环]·你');
    seg.op({ op: 'undoLock' }); // 先撤“我”（后锁的），重建的段不知道选之前光标在哪，光标不动
    assert.equal(show(seg.state()), '我x|[西环]·你');
    seg.op({ op: 'undoLock' });
    assert.equal(show(seg.state()), '我x|喜欢·你');
  });

  test('锁定过一个词，再回到段首打新的一串：新打的字照常显示、上屏', () => {
    // 段首多出一串后，原来给“你好”用的解码器改给新的一串用；它不能还记着“你好”锁着时的结果
    const { seg } = make();
    type(seg, 'OKnihk');
    seg.op({ op: 'start' });
    seg.op({ op: 'right' });
    seg.op({ op: 'right' });
    seg.key('1');
    assert.equal(view(seg), 'OK[你好]|');
    seg.op({ op: 'start' });
    type(seg, 'niwo');
    assert.equal(view(seg), '你·我|OK[你好]');
    const r = seg.op({ op: 'commit' });
    assert.equal(r.type === 'committed' && r.text, '你我 OK 你好');
  });

  test('副本不对时报错', () => {
    const { deps } = make();
    assert.throws(
      () => Segment.resume(deps, { lang: 'zh', cursor: 0, units: [{ kind: 'hanzi', text: '我' }] }),
      RangeError,
    );
    assert.throws(
      () => Segment.resume(deps, { lang: 'zh', cursor: 5, units: [{ kind: 'hanzi', text: '我', keys: 'wo' }] }),
      RangeError,
    );
  });
});
