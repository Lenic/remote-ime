// 2026-12-22 试用后改的手感：M-b 按词左移（需求 5.2）、段尾空格接着打英文（5.3）、
// 段里切换中英时把字母转成中文、反引号引导符（第 8 节）。

import type { SegmentResult } from '../../src/segment/index.ts';

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { Segment } from '../../src/segment/index.ts';

import { cands, make, stateOf, type, view } from './fixtures.ts';

function committed(r: SegmentResult): string {
  if (r.type !== 'committed') throw new Error(`期望提交，实际是 ${r.type}`);
  return r.text;
}

const toggle = (seg: Segment) => stateOf(seg.op({ op: 'toggleLang' }));

/** 英文状态的段里打好 s，光标在末尾。 */
function english(s: string, before = ''): Segment {
  const { seg } = make();
  type(seg, before);
  toggle(seg);
  type(seg, s);
  return seg;
}

describe('5.2 M-b 按词左移', () => {
  test('一次到左边一个词的词首，到头不动；C-b 是一个字', () => {
    const { seg } = make();
    type(seg, 'woxihrnihk');
    assert.equal(view(seg), '我·喜欢·你好|');
    seg.op({ op: 'wordLeft' });
    assert.equal(view(seg), '我·喜欢·|你好');
    assert.equal(cands(seg)![0], '你好'); // 停在词首，第一个候选正好是整个词
    seg.op({ op: 'wordLeft' });
    assert.equal(view(seg), '我·|喜欢·你好');
    seg.op({ op: 'right' });
    assert.equal(view(seg), '我·喜|欢·你好');
    seg.op({ op: 'start' });
    seg.op({ op: 'wordLeft' });
    assert.equal(view(seg), '|我·喜欢·你好');
  });

  test('光标在词中间时先回到这个词的词首', () => {
    const { seg } = make();
    type(seg, 'woxihr');
    seg.op({ op: 'left' });
    assert.equal(view(seg), '我·喜|欢');
    seg.op({ op: 'wordLeft' });
    assert.equal(view(seg), '我·|喜欢');
    seg.op({ op: 'wordLeft' });
    assert.equal(view(seg), '|我·喜欢');
  });

  test('锁定的词也按词走', () => {
    const { seg } = make();
    type(seg, 'wovhsjfg');
    seg.op({ op: 'start' });
    seg.op({ op: 'right' });
    seg.op({ op: 'space' });
    assert.equal(view(seg), '我·[张三风]|');
    seg.op({ op: 'wordLeft' });
    assert.equal(view(seg), '我·|[张三风]');
  });

  test('跳过标点和空格；一串英文算一个词；没打完的键自己算一个', () => {
    const { seg } = make();
    type(seg, 'nihkwo,');
    assert.equal(view(seg), '你好·我，|');
    seg.op({ op: 'wordLeft' });
    assert.equal(view(seg), '你好·|我，');
    const b = english('node.js 24 ', 'wo');
    b.op({ op: 'wordLeft' });
    assert.equal(view(b), '我node.js |24 ');
    b.op({ op: 'wordLeft' });
    assert.equal(view(b), '我|node.js 24 ');
    b.op({ op: 'wordLeft' });
    assert.equal(view(b), '|我node.js 24 ');
    const c = make().seg;
    type(c, 'wox');
    c.op({ op: 'wordLeft' });
    assert.equal(view(c), '我|x');
    // 只有半角符号的一串也跳过；带字母、数字的算一个词
    const e = make().seg;
    type(e, 'wo-ni');
    e.op({ op: 'wordLeft' });
    assert.equal(view(e), '我-|你');
    e.op({ op: 'wordLeft' });
    assert.equal(view(e), '|我-你');
    const f = make().seg;
    type(f, 'wo5%ni');
    f.op({ op: 'wordLeft' });
    f.op({ op: 'wordLeft' });
    assert.equal(view(f), '我|5%你');
    // 段首的标点左边没有词了：到段首
    const d = make().seg;
    type(d, 'wo');
    d.op({ op: 'start' });
    type(d, '"');
    d.op({ op: 'wordLeft' });
    assert.equal(view(d), '|“我');
  });
});

describe('5.2 M-f 按词右移、M-d 删右边一个词、C-k 删到段尾', () => {
  const mixed = () => {
    const { seg } = make();
    type(seg, 'nihkwo,xihr');
    toggle(seg);
    type(seg, ' ab-c - ');
    toggle(seg);
    type(seg, 'n');
    seg.op({ op: 'start' });
    return seg;
  };
  const steps = (seg: Segment, op: 'wordRight' | 'deleteWordRight', n: number) =>
    Array.from({ length: n }, () => {
      seg.op({ op });
      return view(seg);
    });

  test('M-f 一次到下一个词的词首，跳过的和 M-b 一样，没有词了到段尾；到头不动', () => {
    assert.deepEqual(steps(mixed(), 'wordRight', 6), [
      '你好·|我，喜欢 ab-c - n',
      '你好·我，|喜欢 ab-c - n',
      '你好·我，喜欢 |ab-c - n',
      '你好·我，喜欢 ab-c - |n',
      '你好·我，喜欢 ab-c - n|',
      '你好·我，喜欢 ab-c - n|',
    ]);
    const { seg } = make();
    type(seg, 'nihk,');
    seg.op({ op: 'start' });
    seg.op({ op: 'right' });
    assert.deepEqual(steps(seg, 'wordRight', 1), ['你好，|'], '后面只有标点');
  });

  test('停下来就是选词；从词中间按到下一个词', () => {
    const { seg } = make();
    type(seg, 'woxihrnihk');
    seg.op({ op: 'start' });
    seg.op({ op: 'wordRight' });
    assert.equal(cands(seg)![0], '喜欢');
    seg.op({ op: 'right' });
    seg.op({ op: 'wordRight' });
    assert.equal(view(seg), '我·喜欢·|你好');
    assert.equal(cands(seg)![0], '你好');
  });

  test('M-d 从光标删到词尾，中间的标点空格一起删；删完了段就结束', () => {
    const seg = mixed();
    assert.deepEqual(steps(seg, 'deleteWordRight', 3), ['|我，喜欢 ab-c - n', '|，喜欢 ab-c - n', '| ab-c - n']);
    const { seg: s } = make();
    type(s, 'nihkwo');
    s.op({ op: 'start' });
    s.op({ op: 'right' });
    s.op({ op: 'deleteWordRight' });
    assert.equal(view(s), '你·|我', '在词中间只删后半个');
    s.op({ op: 'deleteWordRight' });
    assert.equal(view(s), '你|');
    const before = s.state();
    s.op({ op: 'deleteWordRight' });
    assert.deepEqual(s.state(), before, '段尾不起作用');
    s.op({ op: 'start' });
    assert.equal(s.op({ op: 'deleteToEnd' }).type, 'cancelled');
  });

  test('C-k 删到段尾；锁定的词删掉一半，剩下的还锁着', () => {
    const { seg } = make();
    type(seg, 'wovhsjfgnihk');
    seg.op({ op: 'start' });
    seg.op({ op: 'right' });
    seg.op({ op: 'space' });
    seg.op({ op: 'left' });
    seg.op({ op: 'deleteToEnd' });
    assert.equal(view(seg), '我·[张三]|');
    const before = seg.state();
    seg.op({ op: 'deleteToEnd' });
    assert.deepEqual(seg.state(), before, '段尾不起作用');
  });
});

describe('5.3 段尾的空格', () => {
  test('空格出现在段尾，接下来打的是英文，英文单词之间也只要一个空格', () => {
    const { seg } = make();
    type(seg, 'wo');
    const s = stateOf(seg.key(' '));
    assert.equal(s.text, '我 ');
    assert.equal(s.lang, 'en');
    type(seg, 'hello world');
    assert.equal(seg.state().text, '我 hello world');
    seg.key(' ');
    assert.equal(committed(seg.op({ op: 'space' })), '我 hello world');
  });

  test('回车照显示的上屏，带着最后的空格', () => {
    const { seg } = make();
    type(seg, 'wo ');
    assert.equal(committed(seg.op({ op: 'commit' })), '我 ');
  });

  test('段尾已经是空格时，切回中文以后按空格也是提交', () => {
    const { seg } = make();
    type(seg, 'wo hi ');
    assert.equal(toggle(seg).lang, 'zh');
    assert.equal(committed(seg.key(' ')), '我 hi');
  });

  test('只去掉最后那一个空格；提交的单元里也没有它', () => {
    const { seg } = make();
    type(seg, 'wo a');
    seg.op({ op: 'left' });
    seg.key(' ');
    seg.op({ op: 'end' });
    const r = type(seg, '  ');
    assert.equal(committed(r), '我  a');
    assert.ok(r.type === 'committed' && r.units.at(-1)!.text === 'a');
  });

  test('光标不在段尾时还是选候选，选完到了段尾再按才是空格', () => {
    const { seg } = make();
    type(seg, 'woxihr');
    seg.op({ op: 'wordLeft' });
    assert.equal(stateOf(seg.key(' ')).lang, 'zh');
    assert.equal(view(seg), '我·[喜欢]|');
    seg.key(' ');
    assert.equal(view(seg), '我·[喜欢] |');
  });
});

describe('第 8 节 段里切换中英时转换字母', () => {
  test('光标左边紧挨着字母：转成中文并切到中文；再按一次还原成字母，留在中文', () => {
    const { seg } = make();
    type(seg, 'wo nihk');
    assert.equal(seg.state().text, '我 nihk');
    let s = toggle(seg);
    assert.equal(s.text, '我 你好');
    assert.equal(s.lang, 'zh');
    s = toggle(seg);
    assert.equal(s.text, '我 nihk');
    assert.equal(s.lang, 'zh');
    type(seg, 'tmqi'); // 还原后可以接着打中文
    assert.equal(seg.state().text, '我 nihk 天气');
    assert.equal(toggle(seg).lang, 'en');
  });

  test('转换以后按过别的键，再按就只是切换', () => {
    const seg = english('nihk');
    toggle(seg);
    seg.op({ op: 'candNext' });
    const s = toggle(seg);
    assert.equal(s.text, '你好');
    assert.equal(s.lang, 'en');
  });

  test('不管英文是怎么开始的都一样：自己切的、反引号开的也转换', () => {
    assert.equal(toggle(english('nihk', 'wo')).text, '我你好');
    const { seg } = make({ lang: 'en' });
    type(seg, 'nihk');
    assert.equal(toggle(seg).text, '你好');
  });

  test('光标左边是空格、数字、别的符号时只切换', () => {
    for (const s of ['hello ', 'a1', 'c++', 'a/', '100%', 'snake_', 'ok~', '`code`']) {
      const seg = english(s);
      const st = toggle(seg);
      assert.equal(st.text, s);
      assert.equal(st.lang, 'zh');
    }
  });

  test('往左到空格、数字、符号、汉字的右边为止', () => {
    for (const [s, want] of [
      ['hello nihk', 'hello 你好'],
      ['3nihk', '3 你好'],
      ['a-nihk', 'a- 你好'],
      ['a/nihk', 'a/你好'],
      ["it's nihk", "it's 你好"],
    ] as const) {
      assert.equal(toggle(english(s)).text, want);
    }
    assert.equal(toggle(english('nihk', 'wo')).text, '我你好');
  });

  test('只转光标左边的，右边的字母不动', () => {
    const seg = english('nihkwo');
    seg.op({ op: 'left' });
    seg.op({ op: 'left' });
    toggle(seg);
    assert.equal(view(seg), '你好|wo');
  });

  test('有大写字母的当英文单词，不转换', () => {
    const s = toggle(english('GitHub'));
    assert.equal(s.text, 'GitHub');
    assert.equal(s.lang, 'zh');
  });

  test('分号是合法音节的第二个键时算编码，否则是普通的英文分号，到它右边为止', () => {
    assert.equal(toggle(english('x;')).text, '行');
    assert.equal(toggle(english('x;nihk')).text, '行你好');
    assert.equal(toggle(english('ni;nihk')).text, 'ni；你好');
    assert.equal(toggle(english('x;;ni')).text, 'x;；你');
    // 分号紧挨着光标、又不在第二位：只转这个分号，左边的字母不动
    assert.equal(toggle(english('code;')).text, 'code；');
    // 在第二位、但和前一个键拼不成音节（g;）：也是普通的分号
    assert.equal(toggle(english('bug;')).text, 'bug；');
    assert.equal(toggle(english('bug;nihk')).text, 'bug；你好');
  });

  test('多转一个英文标点：react, 变成 react，，左边的英文不动；再按一次连标点一起还原', () => {
    const seg = english('react,');
    let s = toggle(seg);
    assert.equal(s.text, 'react，');
    assert.equal(s.lang, 'zh');
    s = toggle(seg);
    assert.equal(s.text, 'react,');
    assert.equal(s.lang, 'zh');
    assert.equal(toggle(english('react,nihk')).text, 'react，你好');
    assert.equal(toggle(english('ok,ni,nihk')).text, 'ok,ni，你好'); // 只多一个
    assert.equal(toggle(english('a,,')).text, 'a,，');
    // 前面的英文有大写字母不影响它后面的标点；标点后面的英文有大写字母就都不动
    assert.equal(toggle(english('React,')).text, 'React，');
    assert.equal(toggle(english('ok,Hi')).text, 'ok,Hi');
  });

  test('$ 转成 ￥，再按一次还原；和字母隔开的不动', () => {
    const seg = english('$');
    assert.equal(toggle(seg).text, '￥');
    assert.equal(toggle(seg).text, '$');
    assert.equal(toggle(english('$nihk')).text, '￥你好');
    assert.equal(toggle(english('$5')).text, '$5');
    assert.equal(toggle(english('$Name')).text, '$Name');
  });

  test('转出来的句号、问号、叹号不提交整段', () => {
    for (const [s, want] of [
      ['ok.', 'ok。'],
      ['ok?', 'ok？'],
      ['ok!', 'ok！'],
    ] as const) {
      const seg = english(s);
      assert.equal(toggle(seg).text, want);
      type(seg, 'nihk');
      assert.equal(committed(seg.op({ op: 'commit' })), `${want}你好`);
    }
  });

  test('数字后面的点不转；逗号、冒号右边也是数字才算数字的一部分，否则转', () => {
    assert.equal(toggle(english('3.')).text, '3.');
    assert.equal(toggle(english('3.nihk')).text, '3. 你好');
    const seg = english('10:nihk');
    assert.equal(toggle(seg).text, '10：你好');
    assert.equal(toggle(seg).text, '10:nihk'); // 再按一次还原
    const t = english('10:');
    assert.equal(toggle(t).text, '10：');
    assert.equal(stateOf(type(t, '30')).text, '10:30'); // 接着打数字又是半角
    const u = english('10:30');
    u.op({ op: 'left' });
    u.op({ op: 'left' });
    assert.equal(toggle(u).text, '10:30');
  });

  test('括号和引号：左边有没配对的半角的另一半就不转', () => {
    assert.equal(toggle(english('foo()')).text, 'foo()');
    assert.equal(toggle(english('"ok"')).text, '"ok"');
    assert.equal(toggle(english('react(')).text, 'react（');
    // 左半边在段前面同一行里也算
    const after = (context: string, text: string) => {
      const { seg } = make({ lang: 'en', context });
      type(seg, text);
      return toggle(seg).text;
    };
    assert.equal(after('say "hi', '"'), '"');
    assert.equal(after('foo(', ')'), ')');
    assert.equal(after('say "hi" ', '"'), '“');
    assert.equal(after('say "\nhi', '"'), '“');
    // 左半边是中文状态下打的全角
    const { seg } = make();
    type(seg, 'wo(');
    toggle(seg);
    type(seg, 'react)');
    assert.equal(toggle(seg).text, '我（react）');
    const q = make({ context: '他说“' }).seg;
    toggle(q);
    type(q, 'ok"');
    assert.equal(toggle(q).text, 'ok”');
  });

  test('打错的一组原样留着，其余照转，不会错开；最后单独一个键是没打完的键', () => {
    // 今天天气 → 这里用“你 天 气(qi 打成 qo) 好”
    const s = toggle(english('nitmqohkw'));
    assert.equal(s.text, '你天qo好w');
    assert.deepEqual(
      s.units.map((u) => u.kind),
      ['hanzi', 'hanzi', 'raw', 'hanzi', 'pending'],
    );
  });

  test('没打完的键后面接着打的英文，和它合起来算编码', () => {
    const { seg } = make();
    type(seg, 'wox');
    toggle(seg);
    type(seg, 'ihr');
    assert.equal(seg.state().text, '我xihr');
    assert.equal(toggle(seg).text, '我喜欢');
    assert.equal(toggle(seg).text, '我xihr');
    // 只有没打完的键、没有英文字母：没有要转换的，只切换
    const b = make().seg;
    type(b, 'wox');
    toggle(b);
    toggle(b);
    assert.equal(type(b, 'i').type, 'state');
    assert.equal(b.state().text, '我系');
  });

  test('转换的结果和在中文状态下打同样的键一样', () => {
    // 固定的伪随机串，覆盖合法、不合法的键和分号
    let x = 7;
    const rnd = (n: number) => (x = (x * 1103515245 + 12345) % 2147483648) % n;
    const good = ['wo', 'xi', 'hr', 'ni', 'hk', 'vh', 'sj', 'fg', 'tm', 'qi', 'x;', 'oa', 'qo', 'zz'];
    for (let i = 0; i < 200; i++) {
      let s = '';
      for (let k = 1 + rnd(8); k > 0; k--) s += good[rnd(good.length)]!;
      if (rnd(2)) s += 'abcxyz'[rnd(6)]!;
      const zh = make().seg;
      type(zh, s);
      const en = english(s);
      const got = toggle(en);
      const want = zh.state();
      assert.deepEqual(got, want, s);
    }
  });

  test('转换出来的字能照常移动、锁定、提交', () => {
    const { seg } = make();
    type(seg, 'wo ok woxihr');
    toggle(seg);
    seg.op({ op: 'wordLeft' });
    assert.equal(view(seg), '我 ok 我·|喜欢');
    seg.key(' ');
    assert.equal(committed(seg.op({ op: 'commit' })), '我 ok 我喜欢');
  });
});

describe('第 8 节 反引号引导符', () => {
  test('段里还没有内容时显示，打了第二个字符就没有了，也不上屏', () => {
    const { seg } = make({ lang: 'en' });
    let s = seg.state();
    assert.equal(s.leader, '`');
    assert.equal(s.text, '');
    assert.deepEqual(s.units, []);
    s = stateOf(type(seg, 'h'));
    assert.equal(s.leader, undefined);
    assert.equal(committed(seg.op({ op: 'commit' })), 'h');
    assert.equal(committed(make({ lang: 'en' }).seg.op({ op: 'commit' })), '');
  });

  test('第二个还是反引号：留下来当普通字符', () => {
    const { seg } = make({ lang: 'en' });
    type(seg, '`code`');
    assert.equal(seg.state().text, '`code`');
    assert.equal(committed(seg.op({ op: 'commit' })), '`code`');
  });

  test('只有引导符时按退格：删掉引导符，段结束', () => {
    const { seg } = make({ lang: 'en' });
    assert.equal(seg.op({ op: 'deleteLeft' }).type, 'cancelled');
    assert.ok(seg.isClosed);
  });

  test('跟着配置 englishKey；中文段没有引导符；重连重建后还在', () => {
    assert.equal(make({ lang: 'en' }, { englishKey: '\\' }).seg.state().leader, '\\');
    assert.equal(make().seg.state().leader, undefined);
    const { deps } = make();
    assert.equal(Segment.resume(deps, { lang: 'en', cursor: 0, units: [] }).state().leader, '`');
  });
});

describe('初始编码里的分号（Emacs 的 M-j）', () => {
  test('是音节的第二个键就算编码，否则原样留下，不丢字', () => {
    assert.equal(make({ keys: 'x;ni' }).seg.state().text, '行你');
    assert.equal(make({ keys: 'x;;ni' }).seg.state().text, '行;你');
  });
});
