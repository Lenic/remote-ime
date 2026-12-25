// 段里的中英文跟着光标走（docs/requirements.md 第 8 节、docs/architecture.md 2.3，2026-12-22）：
// 移动光标或删除后按光标左边的字重新判断；看得见候选时数字和空格就是选候选，看不见就是打字。

import type { Lang, SegmentOp, SegmentResult, SegmentState } from '../../src/segment/index.ts';

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { Segment } from '../../src/segment/index.ts';

import { cands, make, stateOf, type, view } from './fixtures.ts';

const lang = (seg: Segment): Lang => seg.state().lang;
const op = (seg: Segment, ...ops: SegmentOp['op'][]): SegmentState => {
  let r: SegmentResult = { type: 'state', state: seg.state() };
  for (const o of ops) r = seg.op({ op: o } as SegmentOp);
  return stateOf(r);
};
/** 中文开始的段，依次打 s；其中的 ^ 是切换键（测试里不打省略号）。 */
function seg(s: string, start: Parameters<typeof make>[0] = {}): Segment {
  const h = make(start).seg;
  for (const ch of s) {
    if (ch === '^') h.op({ op: 'toggleLang' });
    else h.key(ch);
  }
  return h;
}

describe('试用时报的问题：段尾空格以后回到中文里，数字键选不了候选', () => {
  test('空格切成英文，删掉空格就回到中文', () => {
    const s = seg('nihk ');
    assert.equal(lang(s), 'en');
    assert.equal(op(s, 'deleteLeft').lang, 'zh');
    type(s, 'wo');
    assert.equal(view(s), '你好·我|');
  });

  test('不删空格，直接 M-b 回到前面的中文，数字键选候选', () => {
    const s = seg('woxihr ');
    op(s, 'wordLeft');
    assert.equal(view(s), '我·|喜欢 ');
    assert.equal(lang(s), 'zh');
    assert.equal(cands(s)![1], '西环');
    s.key('2');
    assert.equal(view(s), '我·[西环]| ');
    assert.equal(lang(s), 'zh');
  });

  test('回到段尾的空格后面又是英文，再打英文', () => {
    const s = seg('nihk ');
    op(s, 'start');
    assert.equal(lang(s), 'zh');
    assert.equal(op(s, 'end').lang, 'en');
    type(s, 'ok');
    assert.equal(s.state().text, '你好 ok');
  });
});

describe('移动或删除以后看光标左边', () => {
  /** 光标从段尾用 ← 走到第 n 个单元前面。 */
  const at = (s: Segment, n: number): Lang => {
    while (s.state().cursor > n) op(s, 'left');
    return lang(s);
  };

  test('汉字、全角标点、没打完的键是中文；字母、空格、半角符号是英文', () => {
    // 我 ， 你 空格 o k - x（x 是没打完的键）
    const s = seg('wo,ni ok-^x');
    assert.equal(s.state().text, '我，你 ok-x');
    op(s, 'start');
    const want: Lang[] = ['zh', 'zh', 'zh', 'zh', 'en', 'en', 'en', 'en', 'zh'];
    assert.equal(lang(s), want[0]);
    for (let i = 1; i < want.length; i++) assert.equal(op(s, 'right').lang, want[i], `第 ${i} 个单元后面`);
  });

  test('数字跳过去看前面；3.14、10:30 里的点和冒号算数字的一部分', () => {
    for (const [s, want] of [
      ['wo3', 'zh'],
      ['wo3.14', 'zh'],
      ['wo10:30', 'zh'],
      ['wo ok3', 'en'],
      ['wo 24', 'en'],
      ['wo^v2.', 'en'],
    ] as const) {
      const g = seg(s);
      op(g, 'left', 'end');
      assert.equal(lang(g), want, s);
    }
    // 停在数字中间也一样
    assert.equal(at(seg('wo3.14'), 3), 'zh');
    assert.equal(at(seg('wo3.14'), 2), 'zh');
    // 不是数字后面的点：英文符号
    assert.equal(at(seg('wo^a.b'), 3), 'en');
  });

  test('中文里也用半角的符号和数字一样跳过：5%、3-5 后面还是中文，c++ 后面还是英文', () => {
    for (const [s, want] of [
      ['wo5%', 'zh'],
      ['wo3-5', 'zh'],
      ['wo-', 'zh'],
      ['wo^c++', 'en'],
      ['wo ok-', 'en'],
      ['wo -', 'en'],
      ['wo^a/b/', 'en'],
      ['wo^x_', 'en'],
    ] as const) {
      const g = seg(s);
      op(g, 'left', 'end');
      assert.equal(lang(g), want, s);
    }
    // 打错一个字母马上删掉，还能接着打中文
    const t = seg('wo5%x');
    assert.equal(op(t, 'deleteLeft').lang, 'zh');
    type(t, 'ni');
    assert.equal(t.state().text, '我 5% 你');
  });

  test('段首：中文开始的段是中文，反引号开始的是英文；Emacs 的 M-j 转来的算中文开始', () => {
    assert.equal(op(seg('nihk'), 'start').lang, 'zh');
    assert.equal(op(seg('nihk', { keys: 'wo' }), 'start').lang, 'zh');
    const e = seg('hi', { lang: 'en' });
    assert.equal(op(e, 'start').lang, 'en');
    // 反引号开始、里面切过中文，段首还是英文
    const f = seg('hi ^nihk', { lang: 'en' });
    assert.equal(f.state().text, 'hi 你好');
    assert.equal(lang(f), 'zh');
    assert.equal(op(f, 'start').lang, 'en');
    // 段首是数字：跳过数字就到了段首
    const n = seg('24', { lang: 'en' });
    op(n, 'left');
    assert.equal(lang(n), 'en');
  });

  test('删除以后也看左边：退格、C-d 都算', () => {
    const s = seg('ni hi');
    assert.equal(op(s, 'deleteLeft').lang, 'en');
    assert.equal(op(s, 'deleteLeft').lang, 'en'); // 左边是空格
    assert.equal(op(s, 'deleteLeft').lang, 'zh');
    const d = seg('nihk^');
    op(d, 'left');
    d.op({ op: 'toggleLang' });
    assert.equal(lang(d), 'en');
    assert.equal(op(d, 'deleteRight').lang, 'zh');
  });

  test('没挪动、没删掉东西就不重新判断', () => {
    const s = seg('ni^');
    assert.equal(lang(s), 'en');
    for (const o of ['end', 'right', 'deleteRight', 'candNext', 'pageNext', 'undoLock', 'deleteWord'] as const) {
      assert.equal(op(s, o).lang, 'en', o);
    }
  });

  test('C-g 撤销把光标带回去，也按那里判断', () => {
    const s = seg('ni ok ^wo');
    op(s, 'left');
    assert.equal(lang(s), 'en'); // 左边是空格
    s.key('1');
    assert.equal(lang(s), 'zh');
    op(s, 'undoLock');
    assert.equal(view(s), '你 ok |我');
    assert.equal(lang(s), 'en');
    assert.ok(cands(s));
  });
});

describe('打字不改变中英文', () => {
  test('手动切换以后一直有效，直到移动光标', () => {
    const s = seg('hello ^nihk,wo', { lang: 'en' });
    assert.equal(s.state().text, 'hello 你好，我');
    assert.equal(lang(s), 'zh');
    const e = seg('wo^ab3c,d');
    assert.equal(e.state().text, '我 ab3c,d');
    assert.equal(lang(e), 'en');
  });

  test('中文状态下打大写字母、数字，接着还是中文', () => {
    const s = seg('woA3ni');
    assert.equal(s.state().text, '我 A3 你');
    assert.equal(lang(s), 'zh');
  });

  test('转换完再按一次还原成字母，仍留在中文；移动以后按左边的字母算，是英文', () => {
    const s = seg('wo nihk^');
    assert.equal(s.state().text, '我 你好');
    assert.equal(op(s, 'toggleLang').text, '我 nihk');
    assert.equal(lang(s), 'zh');
    op(s, 'left', 'end');
    assert.equal(lang(s), 'en');
    assert.equal(op(s, 'toggleLang').text, '我 你好'); // 还能再转
  });
});

describe('看得见候选就是选候选，看不见就是打字', () => {
  test('左边是空格、右边是汉字：算英文，但数字和空格仍选候选', () => {
    const s = seg('hello ^nihkwo', { lang: 'en' });
    op(s, 'wordLeft', 'wordLeft');
    assert.equal(view(s), 'hello |你好·我');
    assert.equal(lang(s), 'en');
    assert.ok(cands(s));
    s.key('1');
    assert.equal(view(s), 'hello [你好]·|我');
    assert.equal(lang(s), 'zh');
    op(s, 'wordLeft');
    assert.equal(lang(s), 'en');
    s.key(' ');
    assert.equal(view(s), 'hello [你好]·|我');
  });

  test('在那里直接打字母就是打英文：候选条收起，后面的空格、数字都原样输入', () => {
    const s = seg('hello ^nihkwo', { lang: 'en' });
    op(s, 'wordLeft', 'wordLeft');
    assert.ok(cands(s));
    type(s, 'big 2 ');
    assert.equal(view(s), 'hello big 2 |你好·我');
    assert.equal(cands(s), null);
    // 改打错的字母时候选条不冒出来，空格仍是空格
    op(s, 'deleteLeft', 'deleteLeft');
    assert.equal(cands(s), null);
    s.key(' ');
    assert.equal(view(s), 'hello big  |你好·我');
    // 挪一下光标再回来，候选条又出现
    op(s, 'right', 'left');
    assert.ok(cands(s));
    assert.equal(lang(s), 'en');
  });

  test('手动切成英文：候选条收起，数字和空格都原样输入；切回来还是在打字，挪了光标才又能选', () => {
    const s = seg('woxihr');
    op(s, 'wordLeft');
    assert.ok(cands(s));
    let st = op(s, 'toggleLang');
    assert.equal(st.lang, 'en');
    assert.equal(st.candidates, null);
    // 候选相关的操作都不起作用
    for (const o of ['candNext', 'candPrev', 'pageNext', 'pagePrev'] as const) assert.equal(op(s, o).candidates, null);
    s.op({ op: 'pick', index: 1 });
    assert.equal(view(s), '我·|喜欢');
    s.key('2');
    s.key(' ');
    assert.equal(s.state().text, '我 2 喜欢');
    st = op(s, 'toggleLang');
    assert.equal(st.lang, 'zh');
    assert.equal(st.candidates, null);
    op(s, 'left', 'right');
    s.key('1');
    assert.equal(view(s), '我2 [喜欢]|');
  });

  test('在汉字中间手动打了英文又删光：回到中文，候选条不冒出来', () => {
    const s = seg('nihk');
    op(s, 'left', 'toggleLang');
    s.key('a');
    assert.equal(lang(s), 'en');
    const st = op(s, 'deleteLeft');
    assert.equal(st.lang, 'zh');
    assert.equal(st.candidates, null);
  });
});

describe('重连后重建的段', () => {
  const rebuild = (s: Segment) => {
    const st = s.state();
    return Segment.resume(make().deps, { lang: st.lang, cursor: st.cursor, units: st.units });
  };

  test('段首按第一个单元猜，光标处的中英文照发回来的', () => {
    const e = rebuild(seg('hi ^ni', { lang: 'en' }));
    assert.equal(lang(e), 'zh');
    assert.equal(op(e, 'start').lang, 'en');
    const z = rebuild(seg('ni hi'));
    assert.equal(lang(z), 'en');
    assert.equal(op(z, 'start').lang, 'zh');
    assert.equal(rebuild(seg('', { lang: 'en' })).state().leader, '`');
  });

  test('断线前在汉字中间手动切成英文：重建后数字仍原样输入', () => {
    const s = seg('nihk');
    op(s, 'left', 'toggleLang');
    const r = rebuild(s);
    assert.equal(r.state().candidates, null);
    r.key('2');
    assert.equal(r.state().text, '你 2 好');
  });
});

test('随机按键：规则处处成立', () => {
  // 照需求里的表另写一遍，不用状态机里的实现
  const expected = (s: SegmentState, start: Lang): Lang => {
    const left = s.units.slice(0, s.cursor);
    let text = left.map((u) => (u.kind === 'en' ? u.text : '中')).join('');
    text = text.replace(/([0-9][.,:]?|[-*#+=%&@|~])+$/, '');
    const last = text.at(-1);
    return last === undefined ? start : last === '中' ? 'zh' : 'en';
  };
  let x = 20261222;
  const rnd = (n: number) => Math.floor(((x = (x * 48271) % 2147483647) / 2147483647) * n);
  const keys = ['wo', 'xi', '%', '/', 'hr', 'ni', 'hk', 'nihk', 'xihr', 'w', ' ', ',', '1', '2', '3', 'A', '-', '.'];
  const moves = ['left', 'right', 'wordLeft', 'start', 'end', 'deleteLeft', 'deleteRight'] as const;
  let checked = 0;
  let picked = 0;
  for (let round = 0; round < 400; round++) {
    const start: Lang = rnd(4) ? 'zh' : 'en';
    const s = make({ lang: start }).seg;
    for (let i = 0; i < 40 && !s.isClosed; i++) {
      const before = s.state();
      const k = rnd(10);
      if (k < 6) {
        const ch = keys[rnd(keys.length)]!;
        const r = type(s, ch);
        if (r.type !== 'state') break;
        const bar = before.candidates;
        if (bar?.highlight === -1 && /[1-3]/.test(ch) && Number(ch) <= bar.items.length) {
          // 边打边出的：选了往后猜的词，段会变长；光标留在正在打的地方
          assert.ok(
            !r.state.units.some((u) => u.text === ch && !before.units.some((b) => b.text === ch)),
            '数字没有打进段里',
          );
          assert.equal(r.state.units.length - r.state.cursor, before.units.length - before.cursor);
          assert.equal(r.state.lang, 'zh');
          picked++;
        } else if (bar && bar.highlight >= 0 && /[ 1-3]/.test(ch)) {
          // 候选条显示着：段里的单元个数不变，没有多出字符；emoji 把一个词换成一个
          const emoji = bar.items[Number(ch) - 1]?.kind === 'emoji';
          assert.ok(emoji ? r.state.units.length <= before.units.length : r.state.units.length === before.units.length);
          // 候选不到 3 个时按 3 不起作用，中英文也不变
          assert.equal(r.state.lang, Number(ch) > bar.items.length ? before.lang : 'zh');
          picked++;
        } else if (/[1-3]/.test(ch)) {
          assert.equal(r.state.units.length, before.units.length + 1);
          assert.equal(r.state.lang, before.lang);
        } else if (ch !== ' ') {
          assert.equal(r.state.lang, before.lang, '打字不改变中英文');
        }
      } else if (k < 9) {
        const o = moves[rnd(moves.length)]!;
        const r = s.op({ op: o });
        if (r.type !== 'state') break;
        const moved = r.state.cursor !== before.cursor || r.state.units.length !== before.units.length;
        assert.equal(r.state.lang, moved ? expected(r.state, start) : before.lang, `${o}：${r.state.text}`);
        checked++;
      } else {
        const r = stateOf(s.op({ op: 'toggleLang' }));
        if (r.lang === 'en') assert.equal(r.candidates, null);
      }
    }
  }
  assert.ok(checked > 1000 && picked > 100, `${checked} ${picked}`);
});
