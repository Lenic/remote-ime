// 粘贴进段里（docs/requirements.md 5.7）：整块保留、不提交、不学，中英文和候选照旧，太长时缩着显示。

import type { SegmentResult, SegmentStart, SegmentState } from '../../src/segment/index.ts';

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  cleanPaste,
  committedContext,
  committedText,
  MAX_PASTE_CHARS,
  redactState,
  Segment,
  shownPaste,
} from '../../src/segment/index.ts';

import { cands, make, stateOf, type, view } from './fixtures.ts';

const seg = (keys = '', start: SegmentStart = {}): Segment => {
  const { seg: s } = make(start);
  type(s, keys);
  return s;
};
const committed = (r: SegmentResult): string => {
  assert.equal(r.type, 'committed');
  return (r as Extract<SegmentResult, { type: 'committed' }>).text;
};

describe('粘贴', () => {
  test('插在光标处，是一个单元；里面有结束标点也不提交，标点原样', () => {
    const s = seg('ni');
    const st = stateOf(s.paste('对吗?好。真的！'));
    assert.deepEqual(
      st.units.map((u) => [u.kind, u.text]),
      [
        ['hanzi', '你'],
        ['paste', '对吗?好。真的！'],
      ],
    );
    assert.equal(st.cursor, 2);
    assert.equal(st.text, '你对吗?好。真的！');
    type(s, 'hk');
    assert.equal(committed(s.op({ op: 'commit' })), '你对吗?好。真的！好');
  });

  test('粘完再打结束标点照常提交；粘进来的没配对的引号括号不算没闭合', () => {
    const s = seg('ni');
    s.paste('“（foo');
    assert.equal(committed(s.key('.')), '你“（foo。');
    // 自己打的引号没闭合时照旧不提交
    const q = seg('ni"');
    q.paste('好。');
    assert.equal(q.key('.').type, 'state');
    assert.equal(committed(type(q, '".')), '你“好。。”。');
  });

  test('在空的英文段（只有引导符）里也能粘', () => {
    const s = seg('', { lang: 'en' });
    const st = stateOf(s.paste('foo'));
    assert.equal(st.text, 'foo');
    assert.equal(st.leader, undefined);
    assert.equal(st.lang, 'en');
  });

  test('M-b 一次跳过整块，M-f、← 也一样；退格、C-d 一次删掉整块', () => {
    const s = seg('ni');
    s.paste('one two。three');
    type(s, 'hk');
    s.op({ op: 'wordLeft' });
    assert.equal(view(s), '你one two。three|好');
    s.op({ op: 'wordLeft' });
    assert.equal(view(s), '你|one two。three好');
    s.op({ op: 'right' });
    s.op({ op: 'left' });
    assert.equal(view(s), '你|one two。three好');
    s.op({ op: 'deleteRight' });
    assert.equal(s.state().text, '你好');
    s.paste('x\ny');
    s.op({ op: 'deleteLeft' });
    assert.equal(s.state().text, '你好');
    assert.equal(s.state().cursor, 1);
  });

  test('只有这一块时删掉它，段就结束了', () => {
    const s = seg('', { lang: 'en' });
    s.paste('foo');
    assert.equal(s.op({ op: 'deleteLeft' }).type, 'cancelled');
  });

  test('不改变接下来打中文还是英文，移走再回来也一样', () => {
    const zh = seg('ni');
    assert.equal(stateOf(zh.paste('README.md')).lang, 'zh');
    zh.op({ op: 'start' });
    assert.equal(stateOf(zh.op({ op: 'end' })).lang, 'zh');
    const en = seg('ni ab');
    assert.equal(stateOf(en.paste('你好')).lang, 'en');
    en.op({ op: 'start' });
    assert.equal(stateOf(en.op({ op: 'end' })).lang, 'en');
    // 段首就是这一块：看段是怎么开始的
    const first = seg('ni');
    first.op({ op: 'start' });
    first.paste('foo');
    assert.equal(first.state().lang, 'zh');
  });

  test('粘在一个词中间：词从那里断开，删掉就连回去', () => {
    const s = seg('woxihr');
    s.op({ op: 'left' });
    assert.equal(view(s), '我·喜|欢');
    s.paste('X');
    // 左边只剩“我xi”，正好是系统词“我系”
    assert.equal(view(s), '我系X|欢');
    s.op({ op: 'deleteLeft' });
    assert.equal(view(s), '我·喜|欢');
  });

  test('锁定的词中间粘：两半都还锁着，不会变', () => {
    const s = seg('woxihr');
    s.op({ op: 'wordLeft' });
    s.key('2'); // 西环
    s.op({ op: 'left' });
    s.paste('X');
    assert.equal(s.state().text, '我西 X 环');
    assert.deepEqual(
      s.state().units.map((u) => u.lockId !== undefined),
      [false, true, false, true],
    );
  });

  test('没打完的键留在它左边；右边重新起一个音节', () => {
    const s = seg('nih');
    s.paste('X');
    type(s, 'hk');
    assert.deepEqual(
      s.state().units.map((u) => u.text),
      ['你', 'h', 'X', '好'],
    );
  });

  test('候选：刚粘完没有，接着打字就有；光标在它左边的字上照常出，空格选高亮的', () => {
    const s = seg('ni');
    s.paste('foo');
    assert.equal(cands(s), null);
    type(s, 'xihr');
    assert.equal(cands(s)![0], '西环');
    s.op({ op: 'start' });
    assert.equal(cands(s)![0], '你');
    s.key(' ');
    assert.equal(view(s), '[你]|foo喜欢');
    // 光标右边是这一块：没有候选，空格就是插入空格（2026-12-25 Lenic 定），退格能删掉
    assert.equal(cands(s), null);
    s.key(' ');
    assert.equal(view(s), '[你] |foo喜欢');
    s.op({ op: 'deleteLeft' });
    s.op({ op: 'right' });
    assert.equal(view(s), '[你]foo|喜欢');
  });

  test('粘进来的汉字当右边的字的上下文，里面的标点英文不算', () => {
    const table = { '天|起': 20 };
    const plain = make({}, {}, table).seg;
    assert.equal(stateOf(type(plain, 'qi')).text, '气');
    const { seg: s } = make({}, {}, table);
    s.paste('今天 foo。');
    assert.equal(stateOf(type(s, 'qi')).text, '今天 foo。起');
  });

  test('转成中文时不越过它：左边的字母不跟着转，它也原样', () => {
    const s = seg('', { lang: 'en' });
    type(s, 'ni');
    s.paste('hk');
    type(s, 'hk');
    const st = stateOf(s.op({ op: 'toggleLang' }));
    assert.equal(st.units.map((u) => u.text).join(''), 'nihk好');
    assert.equal(
      stateOf(s.op({ op: 'toggleLang' }))
        .units.map((u) => u.text)
        .join(''),
      'nihkhk',
    );
  });

  test('选英文候选、撤销锁定都不碰它', () => {
    const s = seg('', { lang: 'en' });
    s.paste('foo ');
    type(s, 'wi');
    s.key('1');
    assert.equal(s.state().text, 'foo window');
    s.op({ op: 'undoLock' });
    assert.equal(s.state().text, 'foo wi');
  });

  test('空的、只有控制字符的：段不变', () => {
    const s = seg('ni');
    const before = s.state();
    assert.deepEqual(stateOf(s.paste('')), before);
    assert.deepEqual(stateOf(s.paste('\x1b\0')), before);
  });

  test('一段里加起来有上限：超过时抛错，段不变', () => {
    const s = seg('ni');
    s.paste('好'.repeat(MAX_PASTE_CHARS - 1));
    const before = s.state();
    assert.throws(() => s.paste('ab'), RangeError);
    assert.deepEqual(s.state(), before);
    assert.equal(stateOf(s.paste('😀')).units.length, 3); // 按码点数，一个 emoji 算一个
  });

  test('词库里不留：整块不学，两边的词也不连成搭配', () => {
    const { seg: s, learner, store } = make();
    type(s, 'woxihr');
    s.paste('zebra天气');
    type(s, 'wo');
    const r = s.op({ op: 'commit' }) as Extract<SegmentResult, { type: 'committed' }>;
    const receipt = learner.learn(r.units);
    const words = [...store.allWords()].map((w) => [w.text, w.count]);
    assert.deepEqual(
      words.sort(),
      [
        ['我', 2],
        ['喜欢', 1],
      ].sort(),
    );
    assert.deepEqual(
      store.snapshot().pairs.map((p) => p.prev + p.next),
      ['我喜欢'],
    );
    assert.ok(!JSON.stringify(receipt).includes('zebra'), '回执里也不留');
    // 退格撤回仍按上屏的字数算：删掉最后的“我”，再连这一块一起删掉
    const count = (text: string) => [...store.allWords()].find((w) => w.text === text)?.count;
    learner.undo(receipt, 1);
    assert.equal(count('我'), 1);
    learner.undo(receipt, 1 + 7);
    assert.equal(count('喜欢'), 1);
    learner.undo(receipt, 1 + 7 + 1 + 1); // 中间还有自动加的空格
    assert.equal(count('喜欢'), undefined);
  });
});

describe('自动加空格', () => {
  const text = (left: string, paste: string, right: string) => {
    const s = seg(left);
    s.paste(paste);
    type(s, right);
    return s.state().text;
  };

  test('看它两头的字，和打出来的一样；里面不动', () => {
    assert.equal(text('ni', 'foo', 'hk'), '你 foo 好');
    assert.equal(text('ni', '用foo吧', 'hk'), '你用foo吧好');
    assert.equal(text('ni', 'https://a.cn/x', 'hk'), '你 https://a.cn/x 好');
    assert.equal(text('ni', '(foo)', 'hk'), '你 (foo) 好');
    assert.equal(text('ni', '好foo', 'hk'), '你好foo 好');
    assert.equal(text('ni', ' foo\n', 'hk'), '你 foo\n好');
    assert.equal(text('ni', '-', 'hk'), '你 - 好');
    assert.equal(text('ni', '=', 'hk'), '你 = 好');
  });

  test('和旁边打的字母数字算一串；粘进来的汉字挨着打的英文也加', () => {
    const s = seg('ni');
    s.op({ op: 'toggleLang' });
    type(s, 'v');
    s.paste('1.2');
    assert.equal(s.state().text, '你 v1.2');
    type(s, 'x');
    s.paste('好');
    assert.equal(s.state().text, '你 v1.2x 好');
  });

  test('关掉时不加', () => {
    const { seg: s } = make({}, { autoSpace: false });
    type(s, 'ni');
    s.paste('foo');
    assert.equal(s.state().text, '你foo');
  });
});

describe('重连', () => {
  const resume = (st: SegmentState) =>
    Segment.resume(make().deps, {
      lang: st.lang,
      cursor: st.cursor,
      units: st.units.map(({ kind, text, keys }) => ({ kind, text, ...(keys ? { keys } : {}) })),
    });

  test('用副本重建：全文还在，缩着显示的也一样', () => {
    const s = seg('ni');
    s.paste(`第一行\n${'x'.repeat(200)}\n最后一行`);
    type(s, 'hk');
    const st = s.state();
    assert.deepEqual(resume(st).state().units, st.units);
    assert.equal(resume(st).state().text, st.text);
  });

  test('空的一块不合法', () => {
    assert.throws(
      () => resume({ units: [{ kind: 'paste', text: '' }], cursor: 0, lang: 'zh', candidates: null, text: '' }),
      RangeError,
    );
  });
});

describe('显示、整理、日志', () => {
  test('开头和结尾各 5 个汉字宽，中间三个点，前后加符号；上屏的仍是全文', () => {
    const long = `${'开'.repeat(20)}${'中'.repeat(100)}${'尾'.repeat(20)}`;
    assert.equal(shownPaste(long), '[开开开开开...尾尾尾尾尾]');
    assert.equal(shownPaste('const total = items.length;'), '[const tota...ms.length;]');
    // 中英文混着：按宽度算，放不下半个汉字就少一列
    assert.equal(shownPaste('a今天下午三点在二楼的会议室碰头b'), '[a今天下午...议室碰头b]');
    const s = seg('ni');
    s.paste(long);
    assert.equal(s.state().units[1]!.shown, shownPaste(long));
    assert.equal(committed(s.op({ op: 'commit' })), `你${long}`);
  });

  test('缩了不会更短时整个画出来', () => {
    assert.equal(shownPaste('foo'), '[foo]');
    assert.equal(shownPaste('x'.repeat(23)), `[${'x'.repeat(23)}]`);
    assert.equal(shownPaste('x'.repeat(24)), `[${'x'.repeat(10)}...${'x'.repeat(10)}]`);
    assert.equal(shownPaste('好'.repeat(11)), `[${'好'.repeat(11)}]`);
    assert.equal(shownPaste('好'.repeat(12)), '[好好好好好...好好好好好]');
  });

  test('前后的符号可以换，只管显示', () => {
    const { seg: s } = make({}, { pasteMarks: ['«', '»'] });
    type(s, 'ni');
    s.paste('foo');
    const st = s.state();
    assert.equal(st.units[1]!.shown, '«foo»');
    assert.equal(st.text, '你 foo');
  });

  test('换行画成 ⏎，段里永远是一行', () => {
    assert.equal(shownPaste('a\nb'), '[a⏎b]');
    assert.equal(shownPaste('a\tb'), '[a b]');
    assert.equal(shownPaste(`function a() {\n${'  x();\n'.repeat(20)}  return 1;\n}`), '[function a...eturn 1;⏎}]');
    assert.ok(!/[\n\t]/.test(shownPaste('\n\t'.repeat(100))));
  });

  test('emoji 不会从中间切开', () => {
    assert.equal(shownPaste('🙆‍♂️'.repeat(31)), `[${'🙆‍♂️'.repeat(5)}...${'🙆‍♂️'.repeat(5)}]`);
  });

  test('换行统一，去掉控制字符，别的原样', () => {
    assert.equal(cleanPaste('a\r\nb\rc\td\x1b[31m\x00\x7fé 　'), 'a\nb\nc\td[31mé 　');
  });

  test('日志和上下文里没有内容，字数对得上', () => {
    const s = seg('ni');
    s.paste('hunter2密码');
    type(s, 'hk');
    const st = s.state();
    const red = redactState(st);
    assert.equal(red.text, '你〔粘贴 9 字〕好');
    assert.ok(!JSON.stringify(red).includes('hunter2'));
    assert.equal(redactState(seg('ni').state()).text, '你');
    const ctx = committedContext(st.units, true);
    assert.equal(ctx, `你 ${'\ufffc'.repeat(9)}好`);
    assert.equal(Array.from(ctx).length, Array.from(committedText(st.units, true).text).length);
  });
});
