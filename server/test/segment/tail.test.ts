// 段尾的中文候选（需求第 6 节“在段尾边打边出”，架构 4.3）：什么时候出、数字怎么选、往后猜的词、C-g。

import type { SegmentOpName, SegmentState } from '../../src/segment/index.ts';

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { Segment } from '../../src/segment/index.ts';

import { cands, make, show, stateOf, type, view } from './fixtures.ts';

const op = (s: Segment, ...ops: Exclude<SegmentOpName, 'pick'>[]): SegmentState => {
  let st = s.state();
  for (const o of ops) st = stateOf(s.op({ op: o }));
  return st;
};
const seg = (keys: string, opts = {}, table = {}): Segment => {
  const { seg: s } = make({}, opts, table);
  type(s, keys);
  return s;
};

describe('段尾边打边出', () => {
  test('打完一个音节就出，默认不高亮；和显示的一样的不出，词在前、单字在后', () => {
    const s = seg('woxihr');
    assert.equal(view(s), '我·喜欢|');
    const c = s.state().candidates!;
    assert.equal(c.highlight, -1);
    assert.equal(c.dismiss, undefined);
    assert.deepEqual(
      c.items.map((i) => [i.text, i.kind]),
      [
        ['西环', 'word'],
        ['换', 'char'],
      ],
    );
  });

  test('只打了声母、段里没有汉字时不出', () => {
    assert.equal(cands(seg('w')), null);
    assert.equal(cands(seg('wo,')), null);
    assert.equal(cands(seg('wo,n')), null);
    assert.ok(cands(seg('wo,ni')));
  });

  test('不选时空格、回车、标点和原来一样', () => {
    const s = seg('woxihr');
    assert.equal(show(stateOf(s.key(' '))), '我·喜欢 |');
    assert.deepEqual(s.key(' ').type, 'committed');
    const e = seg('woxihr').op({ op: 'commit' });
    assert.equal(e.type === 'committed' && e.text, '我喜欢');
    const p = seg('woxihr').key('.');
    assert.equal(p.type === 'committed' && p.text, '我喜欢。');
  });

  test('数字直接选，锁定，光标留在段尾，候选收起；接着打字再出', () => {
    const s = seg('woxihr');
    s.key('1');
    assert.equal(view(s), '我·[西环]|');
    assert.equal(cands(s), null);
    type(s, 'ni');
    assert.equal(view(s), '我·[西环]·你|');
    assert.ok(cands(s));
    assert.ok(!cands(s)!.some((t) => t.startsWith('环')), '不越过锁定的词');
  });

  test('C-f 移到候选上，空格选它；第一个上按 C-b 回到没有高亮；接着打字高亮就没了', () => {
    const s = seg('woxihr');
    assert.equal(op(s, 'candNext').candidates!.highlight, 0);
    assert.equal(op(s, 'candPrev').candidates!.highlight, -1);
    op(s, 'candNext');
    type(s, 'n');
    assert.equal(s.state().candidates!.highlight, -1);
    const t = seg('woxihr');
    op(t, 'candNext');
    t.key(' ');
    assert.equal(view(t), '我·[西环]|');
  });

  test('在词里只换最后一个字：整个词一起锁定，词的边界不变', () => {
    const s = seg('wovhsjfg');
    assert.equal(view(s), '我·张三风|');
    s.key(String(cands(s)!.indexOf('丰') + 1));
    assert.equal(view(s), '我·[张三丰]|');
    assert.deepEqual(
      s.state().units.map((u) => !!u.edited),
      [false, false, false, true],
    );
  });

  test('超过候选个数的数字照常输入；正在打英文时不出', () => {
    const s = seg('woxihr');
    s.key('9');
    assert.equal(s.state().text, '我喜欢 9');
    const t = seg('woxihr');
    assert.equal(op(t, 'toggleLang').candidates, null);
    t.key('1');
    assert.equal(t.state().text, '我喜欢 1');
  });

  test('光标移走再回到段尾、重连以后先不出，打完一个音节再出', () => {
    const s = seg('woxihr');
    assert.equal(op(s, 'left', 'right').candidates, null);
    type(s, 'n');
    assert.equal(cands(s), null);
    type(s, 'i');
    assert.ok(cands(s));
    const st = seg('woxihr').state();
    const r = Segment.resume(make().deps, { lang: st.lang, cursor: st.cursor, units: st.units });
    assert.equal(cands(r), null);
  });

  test('可以关掉；关掉后光标左移照样出', () => {
    const s = seg('woxihr', { chineseCandidates: false });
    assert.equal(cands(s), null);
    s.key('1');
    assert.equal(s.state().text, '我喜欢 1');
    const t = seg('woxihr', { chineseCandidates: false });
    assert.ok(op(t, 'left').candidates);
  });

  test('字母转成中文以后也出', () => {
    const { seg: s } = make({ lang: 'en' });
    type(s, 'woxihr');
    assert.ok(op(s, 'toggleLang').candidates);
    assert.equal(view(s), '我·喜欢|');
  });

  test('不合法的两键后面不出', () => {
    assert.equal(cands(seg('wozz')), null);
  });
});

describe('候选条还没显示时按的键（unseen）', () => {
  test('数字就是数字，不选候选；看得见时照旧选', () => {
    const s = seg('woxihr');
    s.key('1', true);
    assert.equal(s.state().text, '我喜欢 1');
    const t = seg('woxihr');
    t.key('1');
    assert.equal(view(t), '我·[西环]|');
  });

  test('一口气打“12月22日”这样的：汉字后面接着打数字不用先按 C-g', () => {
    const s = seg('');
    for (const ch of '1wo2wo') s.key(ch, true);
    assert.equal(s.state().text, '1 我 2 我');
  });

  test('C-g 不用先收起候选，直接撤销锁定；候选也跟着收起，打完下一个音节再出', () => {
    const s = seg('woxihr');
    s.key('1');
    type(s, 'ni');
    assert.equal(view(s), '我·[西环]·你|');
    const st = stateOf(s.op({ op: 'undoLock' }, true));
    assert.equal(show(st), '我·喜欢·你|');
    assert.equal(st.candidates, null);
    type(s, 'wo');
    assert.ok(cands(s));
    // 看得见时照旧先收起
    const t = seg('woxihr');
    t.key('1');
    type(t, 'ni');
    assert.equal(show(op(t, 'undoLock')), '我·[西环]·你|');
  });

  test('没有可撤的锁定时，C-g 就是不要候选了', () => {
    const s = seg('woxihr');
    const st = stateOf(s.op({ op: 'undoLock' }, true));
    assert.equal(st.candidates, null);
    assert.equal(show(st), '我·喜欢|');
  });

  test('M-n 只是叫出来，不翻页；看见了再按才翻；C-f 高亮第一个', () => {
    const s = seg('xi');
    assert.equal(stateOf(s.op({ op: 'pageNext' }, true)).candidates!.page, 0);
    assert.equal(op(s, 'pageNext').candidates!.page, 1);
    const t = seg('woxihr');
    assert.equal(stateOf(t.op({ op: 'candNext' }, true)).candidates!.highlight, 0);
  });

  test('高亮了的、光标左移以后的候选条不用等，连着按得快也照看得见算', () => {
    const s = seg('woxihr');
    op(s, 'candNext');
    s.key('2', true);
    assert.equal(view(s), '我·[喜换]|');
    const t = seg('woxihr');
    op(t, 'wordLeft');
    assert.ok(cands(t));
    t.key('1', true);
    assert.equal(view(t), '我·[喜欢]|');
  });
});

describe('往后猜的词', () => {
  test('刚开头只有一个音节：猜以它开头的词，单字留在后面', () => {
    const c = seg('ni').state().candidates!;
    assert.deepEqual(
      c.items.map((i) => [i.text, i.kind]),
      [['你好', 'guess']],
    );
    assert.deepEqual(cands(seg('xi')), ['喜欢', '西环', '西', '系', '洗']);
    assert.deepEqual(cands(seg('vh')), ['张三风', '张三', '章']);
  });

  test('选中后还没打的音节接上，一起锁定；编码是词库里的读音，能再改', () => {
    const s = seg('ni');
    s.key('1');
    const st = s.state();
    assert.equal(show(st), '[你好]|');
    assert.deepEqual(
      st.units.map((u) => u.keys),
      ['ni', 'hk'],
    );
    assert.ok(!st.units.some((u) => u.edited), '不算改过的字，不会当成新词');
    type(s, 'wo');
    assert.equal(view(s), '[你好]·我|');
  });

  test('C-g 撤回到原来的编码，候选收着，接着打数字就行', () => {
    const s = seg('ni');
    s.key('1');
    assert.equal(show(op(s, 'undoLock')), '你|');
    assert.equal(cands(s), null);
    s.key('1');
    assert.equal(s.state().text, '你 1');
  });

  test('猜的词选了以后又接着打，再撤：只拿掉多出来的音节', () => {
    const s = seg('ni');
    s.key('1');
    type(s, 'wo');
    assert.equal(show(op(s, 'undoLock', 'undoLock')), '你·我|');
  });

  test('猜的词多出来的字删掉一个再撤：剩下的多出来的也拿掉，不出错', () => {
    const s = seg('vh');
    s.key('1');
    assert.equal(view(s), '[张三风]|');
    op(s, 'deleteLeft');
    assert.equal(show(op(s, 'undoLock')), '张|');
  });

  test('以光标结尾的词排在猜的词前面，够三个就不猜', () => {
    const s = seg('woxi', {}, { '我|喜': 10 });
    assert.equal(view(s), '我·喜|');
    assert.deepEqual(cands(s), ['我系', '喜欢', '西环', '西', '系']);
    assert.deepEqual(
      s.state().candidates!.items.map((i) => i.kind),
      ['word', 'guess', 'guess', 'char', 'char'],
    );
  });
});

describe('只打了下一个音节的声母', () => {
  test('候选条不收起，猜的词只留对得上的', () => {
    const s = seg('xi');
    assert.deepEqual(cands(s), ['喜欢', '西环', '西', '系', '洗']);
    s.key('h');
    assert.deepEqual(cands(s), ['喜欢', '西环', '西', '系', '洗']);
    const t = seg('xi');
    t.key('n');
    assert.deepEqual(cands(t)!.slice(0, 2), ['西', '系']);
  });

  test('选猜的词：用掉打了一半的键，撤销时还回来', () => {
    const s = seg('xih');
    s.key('1');
    assert.equal(view(s), '[喜欢]|');
    assert.equal(show(op(s, 'undoLock')), '喜h|');
    s.key('r');
    assert.equal(s.state().text, '喜欢');
  });

  test('选前面的词或字：只换前面的，打了一半的键留在后面接着打', () => {
    const s = seg('xin');
    s.key('1');
    assert.equal(view(s), '[西]n|');
    assert.equal(cands(s), null);
    s.key('i');
    assert.equal(view(s), '[西]·你|');
    const t = seg('woxihrn');
    t.key('1');
    assert.equal(view(t), '我·[西环]n|');
    assert.equal(show(op(t, 'undoLock')), '我·喜欢n|');
  });
});

describe('C-g', () => {
  test('先取消高亮，再收起候选，再撤锁定；只有取消高亮不算连按', () => {
    const s = seg('xihr');
    s.key('1');
    type(s, 'ni');
    assert.equal(op(s, 'candNext').candidates!.dismiss, true);
    const st = op(s, 'undoLock');
    assert.equal(st.candidates!.highlight, -1);
    assert.equal(st.candidates!.dismiss, undefined);
    assert.equal(op(s, 'undoLock').candidates, null);
    assert.equal(view(s), '[西环]·你|');
    op(s, 'undoLock');
    assert.equal(view(s), '喜欢·你|');
  });

  test('收起后能接着打几位数字，打完下一个音节再出', () => {
    const s = seg('');
    type(s, '12xi');
    assert.ok(cands(s));
    op(s, 'undoLock');
    type(s, '22');
    assert.equal(cands(s), null);
    type(s, 'x');
    assert.equal(cands(s), null);
    type(s, 'i');
    assert.ok(cands(s));
    assert.match(s.state().text, /^12 . 22 .$/);
  });

  test('收起后删字、打声母都不冒出来', () => {
    const s = seg('woxihr');
    op(s, 'undoLock');
    s.key('2');
    assert.equal(op(s, 'deleteLeft').candidates, null);
    s.key('n');
    assert.equal(cands(s), null);
  });

  test('按错数字选了候选：撤销后正好回到选之前', () => {
    const s = seg('woxihr');
    const before = s.state();
    s.key('1');
    const after = op(s, 'undoLock');
    assert.deepEqual({ ...after, candidates: null }, { ...before, candidates: null });
    s.key('3');
    assert.equal(s.state().text, '我喜欢 3');
  });
});

test('M-S-d 照旧删光标左边的词，候选里也不再出', () => {
  const h = make();
  type(h.seg, 'woxihr');
  op(h.seg, 'deleteWord');
  assert.deepEqual(
    h.deleted.map((d) => d.text),
    ['喜欢'],
  );
  const s = new Segment(h.deps, {});
  type(s, 'xi');
  assert.deepEqual(cands(s)!.slice(0, 2), ['西环', '西']);
});

test('随机打字、选、撤：选一次再撤一次总是回到原样', () => {
  let x = 20261223;
  const rnd = (n: number) => Math.floor(((x = (x * 48271) % 2147483647) / 2147483647) * n);
  const keys = ['wo', 'xi', 'hr', 'ni', 'hk', 'vh', 'sj', 'fg', 'tm', 'qi', 'x', 'h', 'n', ',', '7', ' ', 'zz'];
  let picks = 0;
  for (let round = 0; round < 300; round++) {
    const s = make().seg;
    for (let i = 0; i < 20 && !s.isClosed; i++) {
      if (type(s, keys[rnd(keys.length)]!).type !== 'state') break;
      const before = s.state();
      const bar = before.candidates;
      if (!bar || rnd(2)) continue;
      const k = rnd(bar.items.length);
      const text = bar.items[k]!.text;
      s.key(String(k + 1));
      const after = s.state();
      assert.equal(after.cursor, after.units.length);
      const body = after.units
        .filter((u) => u.kind !== 'pending')
        .map((u) => u.text)
        .join('');
      assert.ok(body.endsWith(text), `${body} ${text}`);
      picks++;
      if (rnd(3))
        assert.deepEqual({ ...stateOf(s.op({ op: 'undoLock' })), candidates: null }, { ...before, candidates: null });
    }
  }
  assert.ok(picks > 300, String(picks));
});
