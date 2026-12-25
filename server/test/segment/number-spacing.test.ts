// 数字后面的标点（docs/requirements.md 第 7 节）和自动加空格（第 8 节），实现见 docs/architecture.md 2.4，2026-12-22。

import type { SegmentOptions, SegmentResult, SegmentStart, Unit } from '../../src/segment/index.ts';

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { committedText, Segment } from '../../src/segment/index.ts';

import { make as open, stateOf, type } from './fixtures.ts';

/** 汉字后面直接打数字：段尾的候选关掉，数字就不会去选词（开着时先按 C-g 收起，见 tail.test.ts）。 */
const make = (start: SegmentStart = {}, opts: Partial<SegmentOptions> = {}) =>
  open(start, { chineseCandidates: false, ...opts });

function committed(r: SegmentResult): string {
  if (r.type !== 'committed') throw new Error(`期望提交，实际是 ${r.type}`);
  return r.text;
}
/** 显示的文字（不含自动加的空格）。 */
const shown = (seg: Segment): string =>
  seg
    .state()
    .units.map((u) => u.text)
    .join('');
const enter = (seg: Segment): string => committed(seg.op({ op: 'commit' }));
/** 中文状态下依次打 s 再按回车上屏的文字。 */
const typed = (s: string): string => {
  const { seg } = make();
  type(seg, s);
  return enter(seg);
};

describe('第 7 节 数字后面的逗号和冒号', () => {
  test('先出全角，右边接着打数字才变成半角', () => {
    const { seg } = make();
    type(seg, 'wo10:');
    assert.equal(shown(seg), '我10：');
    type(seg, '3');
    assert.equal(shown(seg), '我10:3');
    assert.equal(seg.state().lang, 'zh');
    type(seg, '0');
    assert.equal(enter(seg), '我 10:30');
    assert.equal(typed('1,000,000'), '1,000,000');
  });

  test('右边是汉字、字母、别的标点，或者直接回车：全角', () => {
    assert.equal(typed('wo5:ni'), '我 5：你');
    assert.equal(typed('wo5:'), '我 5：');
    assert.equal(typed('wo3,ni'), '我 3，你');
    assert.equal(typed('3,A'), '3，A');
    assert.equal(typed('3:"'), '3：“');
  });

  test('左边不是数字：全角，右边打数字也不变', () => {
    assert.equal(typed('wo5%:ni'), '我 5%：你');
    assert.equal(typed('wo5%:3'), '我 5%：3');
    assert.equal(typed('wo,3'), '我，3');
  });

  test('只看现在的左右两边：删掉一边的数字变回全角，补上又是半角', () => {
    const { seg } = make();
    type(seg, 'wo10:3');
    seg.op({ op: 'deleteLeft' });
    assert.equal(shown(seg), '我10：');
    assert.equal(seg.state().lang, 'zh');
    type(seg, '45');
    assert.equal(shown(seg), '我10:45');
    // 在中间插进汉字、再删掉
    seg.op({ op: 'left' });
    seg.op({ op: 'left' });
    type(seg, 'ni');
    assert.equal(shown(seg), '我10：你45');
    seg.op({ op: 'deleteLeft' });
    assert.equal(shown(seg), '我10:45');
    // 删左边的数字
    seg.op({ op: 'start' });
    seg.op({ op: 'deleteRight' });
    seg.op({ op: 'deleteRight' });
    seg.op({ op: 'deleteRight' });
    assert.equal(shown(seg), '：45');
    // 在两个数字中间打逗号
    const b = make().seg;
    type(b, '10');
    b.op({ op: 'left' });
    type(b, ',');
    assert.equal(shown(b), '1,0');
    assert.equal(b.state().cursor, 2);
  });

  test('英文状态下打的不动', () => {
    const { seg } = make({ lang: 'en' });
    type(seg, 'a[1,2');
    seg.op({ op: 'deleteLeft' });
    assert.equal(shown(seg), 'a[1,');
    type(seg, 'x');
    assert.equal(shown(seg), 'a[1,x');
  });

  test('重连重建以后还是这样：中文里的变回全角，英文里的不动', () => {
    const rebuild = (s: Segment) => {
      const st = s.state();
      return Segment.resume(make().deps, { lang: st.lang, cursor: st.cursor, units: st.units });
    };
    const { seg } = make();
    type(seg, 'wo10:3');
    const z = rebuild(seg);
    assert.equal(shown(z), '我10:3');
    z.op({ op: 'deleteLeft' });
    assert.equal(shown(z), '我10：');
    const e = make({ lang: 'en' }).seg;
    type(e, 'a[1,2');
    const r = rebuild(e);
    r.op({ op: 'deleteLeft' });
    assert.equal(shown(r), 'a[1,');
  });
});

describe('第 7 节 数字后面的句号', () => {
  test('第一次是英文点，不提交；接着打数字、汉字都留着', () => {
    const { seg } = make();
    assert.equal(type(seg, 'wo3.').type, 'state');
    type(seg, '14');
    assert.equal(shown(seg), '我3.14');
    const b = make().seg;
    type(b, '1.nihk');
    assert.equal(shown(b), '1.你好');
  });

  test('紧接着再按一次换成“。”，像平常的句号一样提交', () => {
    assert.equal(committed(type(make().seg, 'wo3..')), '我 3。');
    assert.equal(committed(type(make().seg, 'wo3.14..')), '我 3.14。');
  });

  test('引号没闭合、光标不在段尾时，只替换不提交；结束标点的配置照样管用', () => {
    const { seg } = make();
    assert.equal(type(seg, 'wo"3..').type, 'state');
    assert.equal(shown(seg), '我“3。');
    const b = make().seg;
    type(b, '3ni');
    b.op({ op: 'left' });
    assert.equal(type(b, '..').type, 'state');
    assert.equal(shown(b), '3。你');
    const c = make({}, { endPunct: ['？'] }).seg;
    assert.equal(type(c, '3..').type, 'state');
    assert.equal(shown(c), '3。');
  });

  test('不是数字后面的点、英文状态下都不替换', () => {
    const { seg } = make({ lang: 'en' });
    type(seg, '3..');
    assert.equal(shown(seg), '3..');
    assert.equal(committed(type(make().seg, 'wo.')), '我。');
  });
});

describe('第 8 节 自动加空格', () => {
  test('数字、字母和符号连成的一串，挨着汉字的两边都加', () => {
    assert.equal(typed('wo5%tm'), '我 5% 天');
    assert.equal(typed('wo3-5tm'), '我 3-5 天');
    assert.equal(typed('wo10:30qi'), '我 10:30 气');
    assert.equal(typed('wo12tm22qi'), '我 12 天 22 气');
    assert.equal(typed('1.nihk'), '1. 你好');
    const { seg } = make();
    type(seg, 'wo');
    seg.op({ op: 'toggleLang' });
    type(seg, 'c++');
    seg.op({ op: 'toggleLang' });
    type(seg, 'hk');
    assert.equal(enter(seg), '我 c++ 好');
  });

  test('单独一个 - + = & | 夹在两个汉字中间：两边都加', () => {
    for (const ch of '-+=&|') assert.equal(typed(`wo${ch}ni`), `我 ${ch} 你`);
    assert.equal(typed('wo-ni-hk'), '我 - 你 - 好');
    assert.equal(spaced('六合彩-七尾'), '六合彩 - 七尾');
  });

  test('只有一边是汉字、已经有空格：单独的符号不加', () => {
    for (const s of ['-你', '你-', '你-，好', '你，-好', '你 -好', '你- 好', '你 - 好', '- 你好'])
      assert.equal(spaced(s), s);
  });

  test('别的单独的符号、连着的几个符号：不加', () => {
    for (const ch of '*#%@~') assert.equal(typed(`wo${ch}ni`), `我${ch}你`);
    for (const s of ['我--你', '我==你', '我->你', '我/你', '我_你', '这是*重点*吗', '这是**重点**吗'])
      assert.equal(spaced(s), s);
  });

  const u = (s: string): Unit[] =>
    Array.from(s).map((ch) => ({
      kind: /\p{Script=Han}/u.test(ch) ? 'hanzi' : /[ -~]/.test(ch) ? 'en' : 'punct',
      text: ch,
    }));
  const spaced = (s: string): string => committedText(u(s), true).text;

  test('挨着中文标点不加', () => {
    for (const p of '，。；：？！、（）【】『』《》“”‘’￥') assert.equal(spaced(`我${p}5%${p}你`), `我${p}5%${p}你`, p);
    for (const p of ['——', '……']) {
      const units: Unit[] = [
        ...u('我'),
        { kind: 'punct', text: p },
        ...u('c++'),
        { kind: 'punct', text: p },
        ...u('你'),
      ];
      assert.equal(committedText(units, true).text, `我${p}c++${p}你`);
    }
    assert.equal(typed('wo5%,ni'), '我 5%，你');
  });

  test('自己打的空格不删，也不再多加', () => {
    for (const s of ['我 5% 你', '我  5%  你', '我 你', ' 5% ']) assert.equal(spaced(s), s);
    assert.equal(spaced('我 5%你'), '我 5% 你');
  });

  test('一头是连接用的符号、括号的里面或引号：那一头不加', () => {
    const table: Record<string, string> = {
      '价格=5元': '价格=5 元',
      '3~五天': '3~五天',
      '数量*5': '数量*5',
      'and/或': 'and/或',
      '我&me': '我&me',
      '文件.txt': '文件.txt',
      '你:ok': '你:ok',
      'foo(你好)': 'foo(你好)',
      '用`npm`装': '用`npm`装',
      '他说"ok"了': '他说"ok"了',
      'x=我': 'x=我',
    };
    for (const [s, want] of Object.entries(table)) assert.equal(spaced(s), want);
  });

  test('属于这一串的符号：照样加', () => {
    const table: Record<string, string> = {
      '问题#1很多': '问题 #1 很多',
      '请@lenic看': '请 @lenic 看',
      '用C#写': '用 C# 写',
      花了$5吗: '花了 $5 吗',
      '我(foo)你': '我 (foo) 你',
      '选[1]和': '选 [1] 和',
      '18+的': '18+ 的',
      '三-5天': '三 -5 天',
      '3-五天': '3- 五天',
      '温度-5度': '温度 -5 度',
      '涨了+5%了': '涨了 +5% 了',
      '参数--help很长': '参数 --help 很长',
    };
    for (const [s, want] of Object.entries(table)) assert.equal(spaced(s), want);
  });

  test('关掉配置就都不加', () => {
    const { seg } = make({}, { autoSpace: false });
    type(seg, 'wo5%tm');
    assert.equal(seg.state().text, '我5%天');
    assert.equal(enter(seg), '我5%天');
    const lone = make({}, { autoSpace: false }).seg;
    type(lone, 'wo-ni');
    assert.equal(enter(lone), '我-你');
  });

  test('ends：每个单元结束的位置算上它前面加的空格', () => {
    const { text, ends } = committedText(u('我5%你'), true);
    assert.equal(text, '我 5% 你');
    assert.deepEqual(ends, [1, 3, 4, 6]);
    assert.deepEqual(committedText(u('我-你'), true).ends, [1, 3, 5]);
  });

  test('还没上屏时的 text 也带上单独符号两边的空格（断线、失去焦点时客户端按它上屏）', () => {
    const { seg } = make();
    type(seg, 'wo-');
    assert.equal(seg.state().text, '我-');
    type(seg, 'ni');
    assert.equal(seg.state().text, '我 - 你');
  });
});

test('随机按键：state().text 总是现在按回车会上屏的文字；逗号、冒号是不是半角只看两边', () => {
  let x = 20261223;
  const rnd = (n: number) => Math.floor(((x = (x * 48271) % 2147483647) / 2147483647) * n);
  const keys = ['wo', 'ni', '1', '2', '3', '%', '-', '.', ',', ':', 'A', '('];
  const moves = ['left', 'right', 'start', 'end', 'deleteLeft', 'deleteRight', 'commit'] as const;
  let half = 0;
  for (let round = 0; round < 400; round++) {
    const { seg, deps } = make();
    let english = false; // 移动后在英文状态下打过逗号、冒号：那些不管
    for (let i = 0; i < 30; i++) {
      const before = seg.isClosed ? null : seg.state();
      if (!before) break;
      const key = rnd(10) < 7 ? keys[rnd(keys.length)]! : null;
      if (before.lang === 'en' && (key === ',' || key === ':')) english = true;
      const r = key ? type(seg, key) : seg.op({ op: moves[rnd(moves.length)]! });
      if (r.type !== 'state') break;
      const st = stateOf(r);
      st.units.forEach((unit, k) => {
        if (!/^[,:，：]$/.test(unit.text)) return;
        const digits = /^[0-9]$/.test(st.units[k - 1]?.text ?? '') && /^[0-9]$/.test(st.units[k + 1]?.text ?? '');
        if (digits || !english) assert.equal(unit.kind, digits ? 'en' : 'punct', st.text);
        if (digits) half++;
      });
      // 重建一份按回车，上屏的就是 text，去掉空格就是显示的字（这里没有打空格）
      const copy = Segment.resume(deps, { lang: st.lang, cursor: st.cursor, units: st.units });
      assert.equal(enter(copy), st.text);
      assert.equal(st.text.replaceAll(' ', ''), st.units.map((unit) => unit.text).join(''));
    }
  }
  assert.ok(half > 50, String(half));
});
