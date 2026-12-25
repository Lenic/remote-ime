// 需求第 7 节（标点）和第 8 节（中英文混输），加上架构 4.4 的提交规则。

import type { SegmentResult } from '../../src/segment/index.ts';

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { fullWidth, hasUnclosed, isPunctKey, openQuotes } from '../../src/segment/index.ts';

import { make, stateOf, type, view } from './fixtures.ts';

function committed(r: SegmentResult): string {
  if (r.type !== 'committed') throw new Error(`期望提交，实际是 ${r.type}`);
  return r.text;
}

describe('第 7 节 标点', () => {
  test('中文状态下标点输出全角，非结束标点留在段内', () => {
    const { seg } = make();
    const s = stateOf(type(seg, 'wo,ni:'));
    assert.equal(s.text, '我，你：');
    assert.deepEqual(
      s.units.map((u) => u.kind),
      ['hanzi', 'punct', 'hanzi', 'punct'],
    );
  });

  test('- * # + = % & @ | ~ 中文状态下也是半角，不切换中英，接着打还是中文', () => {
    for (const ch of '-*#+=%&@|~') {
      assert.equal(isPunctKey(ch), false, ch);
      const { seg } = make();
      const s = stateOf(type(seg, `wo${ch}ni`));
      assert.equal(s.units.map((u) => u.text).join(''), `我${ch}你`);
      assert.equal(s.lang, 'zh');
      assert.deepEqual(
        s.units.map((u) => u.kind),
        ['hanzi', 'en', 'hanzi'],
      );
    }
  });

  test('别的标点照旧转成全角', () => {
    const table = {
      ',': '，',
      ':': '：',
      ';': '；',
      '(': '（',
      ')': '）',
      '[': '【',
      ']': '】',
      '{': '『',
      '}': '』',
      '<': '《',
      '>': '》',
      _: '——',
      $: '￥',
      '/': '、',
    };
    for (const [ch, want] of Object.entries(table))
      assert.equal(stateOf(type(make().seg, `wo${ch}`)).text, `我${want}`);
  });

  test('句号、问号、感叹号、省略号提交整段并带上这个标点', () => {
    for (const [key, p] of [
      ['.', '。'],
      ['?', '？'],
      ['!', '！'],
      ['^', '……'],
    ] as const) {
      const { seg } = make();
      assert.equal(committed(type(seg, 'wo,ni' + key)), '我，你' + p);
    }
  });

  test('结束标点可配置', () => {
    const { seg } = make({}, { endPunct: ['。'] });
    assert.equal(type(seg, 'wo!').type, 'state');
    assert.equal(committed(seg.key('.')), '我！。');
  });

  test('引号左右交替', () => {
    const { seg } = make();
    type(seg, 'ni"wo"');
    assert.equal(seg.state().text, '你“我”');
    type(seg, "'ni'");
    assert.equal(seg.state().text, '你“我”‘你’');
  });

  test('没有段时按标点不开段：哪个标点都马上上屏', () => {
    for (const [ch, want] of Object.entries({
      ',': '，',
      ';': '；',
      ':': '：',
      '/': '、',
      '(': '（',
      '[': '【',
      '<': '《',
      '"': '“',
      "'": '‘',
      '.': '。',
    }))
      assert.equal(committed(make().seg.key(ch)), want);
    // 和配成不提交的结束标点无关；段里已经有字时照旧留在段里
    assert.equal(committed(make({}, { endPunct: [] }).seg.key('.')), '。');
    assert.equal(type(make().seg, 'wo,').type, 'state');
    // 反引号开了英文段、切回中文、还什么都没打，也算没有段
    const { seg } = make({ lang: 'en' });
    seg.op({ op: 'toggleLang' });
    assert.equal(committed(seg.key(',')), '，');
  });

  test('引号接着段前面的算：左引号已经上屏了，段里和单独打的下一个都是右引号', () => {
    const quote = (context: string, keys: string) => {
      const r = type(make({ context }).seg, keys);
      return r.type === 'committed' ? r.text : stateOf(r).text;
    };
    assert.equal(quote('他说“你好。', '"'), '”');
    assert.equal(quote('他说“', 'nihk"'), '你好”');
    assert.equal(quote('他说“你好。”', '"'), '“');
    assert.equal(quote('他说“你听过‘', "nihk'"), '你好’');
    assert.equal(quote('他说“你听过‘你好’', '"'), '”');
    assert.equal(quote('他说“你听过', "'"), '‘');
    assert.equal(quote('他说“你好\n', '"'), '“', '换了一行就重新算');
    assert.equal(openQuotes('“a‘b'), '“‘');
    assert.equal(openQuotes('it’s “a”'), '');
  });

  test('引号或括号没闭合时，里面的结束标点不提交；闭合后遇到下一个结束标点才提交', () => {
    const { seg } = make();
    assert.equal(type(seg, 'ni"wo.').type, 'state');
    assert.equal(type(seg, '"').type, 'state');
    assert.equal(committed(seg.key('.')), '你“我。”。');
    const b = make();
    assert.equal(type(b.seg, 'ni(wo!').type, 'state');
    assert.equal(committed(type(b.seg, ')!')), '你（我！）！');
    // 左半边在段前面、已经上屏了：不等它，句号照常提交
    assert.equal(committed(type(make({ context: '他说“' }).seg, 'wo.')), '我。');
  });

  test('光标不在段尾时，结束标点只插进去，不提交', () => {
    const { seg } = make();
    type(seg, 'woni');
    seg.op({ op: 'left' });
    assert.equal(seg.key('.').type, 'state');
    assert.equal(view(seg), '我。|你');
  });

  test('分号：跟在一个键后面是双拼的 ing，否则是全角分号', () => {
    const { seg } = make();
    type(seg, 'x;');
    assert.equal(seg.state().text, '行');
    type(seg, ';');
    assert.equal(seg.state().text, '行；');
  });

  test('全角表和配对检查', () => {
    assert.equal(fullWidth('a', []), null);
    assert.equal(fullWidth('"', ['“']), '”');
    assert.equal(fullWidth('"', ['“', '”']), '“');
    assert.equal(hasUnclosed(['《', '》']), false);
    assert.equal(hasUnclosed(['《', '“', '”']), true);
    assert.equal(hasUnclosed(['”']), false);
  });
});

describe('第 8 节 中英文混输', () => {
  test('单按 Shift 切换中英文，英文部分仍属于同一段', () => {
    const { seg } = make();
    type(seg, 'wo');
    seg.op({ op: 'toggleLang' });
    assert.equal(seg.state().lang, 'en');
    type(seg, 'hi ');
    seg.op({ op: 'toggleLang' });
    type(seg, 'ni');
    assert.deepEqual(
      seg.state().units.map((u) => u.kind),
      ['hanzi', 'en', 'en', 'en', 'hanzi'],
    );
    assert.equal(committed(seg.op({ op: 'commit' })), '我 hi 你');
  });

  test('英文和中文之间自动加空格可以关掉；已经有空格就不再加', () => {
    const { seg } = make({}, { autoSpace: false });
    type(seg, 'wo');
    seg.op({ op: 'toggleLang' });
    type(seg, 'Hi'); // 有大写字母，切回中文时不转换
    seg.op({ op: 'toggleLang' });
    type(seg, 'ni');
    assert.equal(committed(seg.op({ op: 'commit' })), '我Hi你');
    const b = make({ lang: 'en' });
    type(b.seg, 'hi ');
    b.seg.op({ op: 'toggleLang' });
    type(b.seg, 'wo');
    assert.equal(committed(b.seg.op({ op: 'commit' })), 'hi 我');
  });

  test('中文状态下按住 Shift 打字母：大写字母，不切换', () => {
    const { seg } = make();
    type(seg, 'woA');
    assert.equal(seg.state().lang, 'zh');
    assert.deepEqual(
      seg.state().units.map((u) => [u.kind, u.text]),
      [
        ['hanzi', '我'],
        ['en', 'A'],
      ],
    );
  });

  test('反引号开启的英文段：. 按字面输入，可以输入数字和空格', () => {
    const { seg } = make({ lang: 'en' });
    const s = stateOf(type(seg, 'node.js 24'));
    assert.equal(s.text, 'node.js 24');
    assert.ok(s.units.every((u) => u.kind === 'en'));
  });

  test('英文状态下段尾按 Space 输入空格，再按一次提交，末尾的空格去掉', () => {
    const { seg } = make({ lang: 'en' });
    type(seg, 'hi');
    assert.equal(seg.key(' ').type, 'state');
    assert.equal(seg.state().text, 'hi ');
    assert.equal(committed(seg.key(' ')), 'hi');
  });

  test('Enter 照显示的上屏，末尾的空格也带上', () => {
    const { seg } = make({ lang: 'en' });
    type(seg, 'a b');
    seg.op({ op: 'end' });
    seg.key(' ');
    assert.equal(committed(seg.op({ op: 'commit' })), 'a b ');
  });

  test('英文状态下段中间按 Space：右边是汉字（有候选条）就选候选，否则插一个空格', () => {
    const { seg } = make();
    type(seg, 'woxihr');
    seg.op({ op: 'toggleLang' });
    seg.op({ op: 'left' });
    seg.op({ op: 'left' });
    seg.key(' ');
    assert.equal(view(seg), '我·[喜欢]|');
    const b = make({ lang: 'en' });
    type(b.seg, 'ab');
    b.seg.op({ op: 'left' });
    b.seg.key(' ');
    assert.equal(b.seg.state().text, 'a b');
  });

  test('段内按反引号是输入反引号，不切换', () => {
    const { seg } = make();
    type(seg, 'wo`');
    assert.equal(seg.state().lang, 'zh');
    assert.deepEqual(seg.state().units.at(-1), { kind: 'en', text: '`' });
  });

  test('光标右边是标点、英文时没有候选，按 Space 就是输入空格', () => {
    for (const [keys, want] of [
      ['wo,', '我 |，'],
      ['woA', '我 |A'],
    ] as const) {
      const { seg } = make();
      type(seg, keys);
      seg.op({ op: 'left' });
      assert.equal(seg.key(' ').type, 'state');
      assert.equal(view(seg), want);
    }
  });

  test('数字和汉字挨着时也自动加空格', () => {
    const { seg } = make();
    type(seg, 'wo3');
    assert.equal(committed(seg.op({ op: 'commit' })), '我 3');
  });
});
