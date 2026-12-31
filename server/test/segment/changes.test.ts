// 可能转错的词（docs/requirements.md 第 6 节，架构 4.7）：最多提示四处，按 6 到 9 改上去、改回来，做别的就是选定；Tab 是接受建议。

import type { PlainOp, Segment } from '../../src/segment/index.ts';

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { Segment as Seg } from '../../src/segment/index.ts';

import { cands, make, stateOf, type, view } from './fixtures.ts';

type Start = Parameters<typeof make>[0];
type Opts = Parameters<typeof make>[1];

/** 小词库里“西环”比“喜欢”低 6.2 分，“卡费”比“咖啡”低得更多：放宽才提示。 */
const WIDE = { fixGap: 10 };
const ONE = { fixGap: 7 };

const op = (s: Segment, ...ops: PlainOp['op'][]) => {
  for (const o of ops) stateOf(s.op({ op: o } as PlainOp));
  return s.state();
};
const toggle = (s: Segment, ...indexes: number[]) => {
  for (const index of indexes) stateOf(s.op({ op: 'toggleChange', index }));
  return s.state();
};
/** 打 keys，再按 ops；每次都是新的一段。 */
const seg = (keys: string, ops: PlainOp['op'][] = [], opts: Opts = WIDE, start: Start = {}): Segment => {
  const { seg: s } = make(start, opts);
  type(s, keys);
  op(s, ...ops);
  return s;
};
/** 提示的几处，改上去了的前面加 *。 */
const shown = (s: Segment) => s.state().changes?.map((c) => (c.applied ? '*' : '') + c.text);
const locked = (s: Segment) => s.state().units.some((u) => u.lockId !== undefined);
const [XI, KA] = ['喜欢→西环', '咖啡→卡费'];

/** “我喜欢咖啡”，这两处都提示；返回段和两处各是第几个。 */
const two = (): { s: Segment; xi: number; ka: number } => {
  const s = seg('woxihrkafz');
  assert.equal(view(s), '我·喜欢·咖啡|');
  assert.ok([XI, KA].every((t) => shown(s)!.includes(t!)));
  return { s, xi: shown(s)!.indexOf(XI!) + 1, ka: shown(s)!.indexOf(KA!) + 1 };
};

describe('可能转错的词：改上去、改回来', () => {
  test('两处各改各的，能同时改，也能单独改回来；列出来的顺序和文字不变', () => {
    const { s, xi, ka } = two();
    const before = s.state();
    const list = shown(s)!;
    const marked = (...on: number[]) => list.map((t, i) => (on.includes(i + 1) ? `*${t}` : t));
    toggle(s, xi);
    assert.equal(view(s), '我·西环·咖啡|');
    assert.deepEqual(shown(s), marked(xi));
    toggle(s, ka);
    assert.equal(view(s), '我·西环·卡费|');
    assert.deepEqual(shown(s), marked(xi, ka));
    toggle(s, xi);
    assert.equal(view(s), '我·喜欢·卡费|');
    assert.deepEqual(shown(s), marked(ka));
    assert.deepEqual(toggle(s, ka), before);
  });

  test('改着的时候什么都没锁定，候选条、光标、中英文都不动', () => {
    const s = seg('nihkxi');
    const before = s.state();
    const st = toggle(s, 1);
    assert.ok(!locked(s));
    assert.deepEqual(st.candidates, { ...before.candidates, dismiss: true });
    assert.equal(st.cursor, before.cursor);
    assert.equal(st.lang, before.lang);
    assert.equal(st.text, '你好西', '断线时照显示的上屏');
  });

  test('几处可以都改；数字接在一页候选后面，按数字和切换第几处一样', () => {
    const s = seg('woxihrkafz', [], { fixGap: 30 });
    const list = s.state().changes!;
    assert.deepEqual(
      list.map((c) => c.digit),
      [6, 7, 8, 9].slice(0, list.length),
    );
    assert.ok(list.length > 2);
    for (const { digit, text } of list) {
      const [a, b] = [seg('woxihrkafz', [], { fixGap: 30 }), seg('woxihrkafz', [], { fixGap: 30 })];
      a.key(String(digit));
      toggle(b, digit - 5);
      assert.deepEqual(a.state(), b.state(), text);
      a.key(String(digit));
      assert.deepEqual(a.state(), s.state(), text);
    }
  });

  test('一页候选多了，剩几个数字就提示几处；都占了就不提示', () => {
    const digits = (perPage: number) =>
      seg('woxihrkafz', [], { fixGap: 30, perPage })
        .state()
        .changes?.map((c) => c.digit);
    assert.deepEqual(digits(7), [8, 9]);
    assert.deepEqual(digits(8), [9]);
    assert.equal(digits(9), undefined);
  });

  test('两处碰到同一个字：改上一处，另一处就改回来', () => {
    const s = seg('nihkxi');
    assert.deepEqual(shown(s)!.slice(0, 2), ['喜→西', '喜→系']);
    toggle(s, 1, 2);
    assert.deepEqual(shown(s)!.slice(0, 2), ['喜→西', '*喜→系']);
    assert.equal(view(s), '你好·系|');
  });

  test('同一个词出现两次、都要这样改：合成一处，一起改', () => {
    const s = seg('woxihrwoxihr', [], ONE);
    assert.deepEqual(shown(s), ['喜欢→西环 ×2']);
    toggle(s, 1);
    assert.equal(view(s), '我·西环·我·西环|');
  });

  test('前面几处一起改就能得到的不单列，位置让给下一处；只改得到一部分的照列', () => {
    /** 让“不行·巧”比“步行桥”高的分数；数字越小“步行桥”越占先。 */
    const at = (keys: string, v: number) => {
      const bonus = v + 6;
      const table = { '不行|巧': bonus, '不行|桥': bonus, '不幸|巧': bonus, '不幸|桥': bonus };
      const { seg: s } = make({}, { fixGap: 4 }, table);
      type(s, keys);
      return s;
    };
    const s = at('wobux;qc', 3);
    assert.equal(s.state().text, '我不行巧');
    assert.deepEqual(shown(s), ['巧→桥', '不行→不幸', '不行巧→步行桥'], '没有“不行巧→不幸桥”');
    assert.equal(toggle(s, 1, 2).text, '我不幸桥');
    // 两处都一样：×2 的也算
    assert.deepEqual(shown(at('wobux;qcwobux;qc', 3)), ['巧→桥 ×2', '不行→不幸 ×2', '不行巧→步行桥 ×2']);
    // “不行→不幸 ×2”会连后面那个也改掉，只改前面这处就得单列
    const some = at('wobux;qcwobux;', 3);
    assert.deepEqual(shown(some), ['巧→桥', '不行→不幸 ×2', '不行巧→不幸桥', '不行巧→步行桥']);
    assert.equal(toggle(some, 3).text, '我不幸桥我不行');
    // 大的在前、小的在后：小的能单独改，都留着
    assert.deepEqual(shown(at('wobux;qc', 1)), ['步行桥→不行巧', '步行→不行', '步行桥→不幸巧', '步行→不幸']);
  });

  test('逗号隔开的几截放在一起找；只打了下一个字的第一个键时照样能改', () => {
    const s = seg('woxihr,nihkw', [], ONE);
    assert.deepEqual(shown(s), [XI]);
    toggle(s, 1);
    assert.equal(view(s), '我·西环，你好w|');
  });

  test('没有这一处：什么都不做', () => {
    for (const s of [seg('woxihr', [], { fixGap: 2 }), seg('w'), seg('')]) {
      const before = s.state();
      assert.equal(before.changes, undefined);
      assert.deepEqual(toggle(s, 1, 2), before);
    }
    const s = seg('woxihr', [], ONE);
    const before = s.state();
    assert.deepEqual(toggle(s, 2, 9), before);
  });

  test('只提示分数接近的，0 是关掉', () => {
    assert.equal(shown(seg('woxihrnihk', [], { fixGap: 6 })), undefined);
    assert.equal(shown(seg('ka', [], { fixGap: 1 }))?.[0], '卡→咖');
    assert.equal(shown(seg('ka', [], { fixGap: 0 })), undefined);
  });

  test('打英文、出着补全时先不提示，也改不了；补全没了再出来', () => {
    const s = seg('woxihr wi', [], ONE);
    assert.ok(cands(s));
    assert.equal(shown(s), undefined);
    assert.equal(toggle(s, 1).text, '我喜欢 wi');
    op(s, 'accept');
    assert.equal(s.state().text, '我喜欢 window');
    assert.equal(shown(s), undefined);
    op(s, 'wordLeft', 'wordLeft', 'end', 'deleteLeft');
    type(s, ' ');
    assert.equal(shown(s), undefined);
  });

  test('刚打的是英文、数字、空格：不提示，按数字就是数字；删回中文、打标点、移回去再出来', () => {
    for (const tail of ['1', 'A', ' ', '3.', '-']) {
      const s = seg('woxihr', ['undoLock'], ONE); // 收起候选，数字才是数字
      type(s, tail);
      assert.equal(shown(s), undefined, tail);
      s.key('6');
      assert.ok(s.state().text.endsWith('6'), tail);
      op(s, ...Array(tail.length + 1).fill('deleteLeft'));
      assert.deepEqual(shown(s), [XI], tail);
    }
    assert.deepEqual(shown(seg('woxihr,', [], ONE)), [XI]);
    assert.deepEqual(shown(seg('woxihr,nihk ', ['wordLeft'], ONE)), [XI]);
  });
});

describe('可能转错的词：6 到 9 什么时候是数字', () => {
  test('紧接着打字按的、没画出来的、没有这一处的：照打', () => {
    const literal = (act: (s: Segment) => void) => {
      const s = seg('woxihr', [], ONE);
      act(s);
      assert.equal(s.state().text, '我喜欢 6'.replace(' ', s.state().text.includes(' ') ? ' ' : ''));
      assert.equal(s.state().units.at(-1)!.text, '6');
    };
    literal((s) => s.key('6', { unseen: true }));
    literal((s) => s.key('6', { hidden: true }));
    const s = seg('woxihr', [], ONE);
    s.key('7');
    assert.equal(s.state().units.at(-1)!.text, '7');
  });

  test('刚改过一处：紧接着按别的数字也算，不用等', () => {
    const { s, xi, ka } = two();
    s.key(String(xi + 5));
    s.key(String(ka + 5), { unseen: true });
    assert.equal(view(s), '我·西环·卡费|');
    s.key(String(xi + 5), { unseen: true });
    s.key(String(ka + 5), { unseen: true });
    assert.equal(view(s), '我·喜欢·咖啡|');
    s.key(String(ka + 5), { unseen: true });
    assert.equal(view(s), '我·喜欢·卡费|');
    type(s, 'ni');
    s.key('6', { unseen: true });
    assert.equal(s.state().units.at(-1)!.text, '6');
  });

  test('光标在段中间：按得再快也是改；没有这一处的照旧不起作用', () => {
    const s = seg('woxihrkafz', ['wordLeft'], ONE);
    assert.deepEqual(shown(s), [XI]);
    s.key('6', { unseen: true });
    assert.equal(view(s), '我·西环·|咖啡');
    s.key('6', { unseen: true });
    const before = s.state();
    s.key('7');
    s.key('6', { hidden: true });
    assert.deepEqual(s.state(), before);
  });
});

describe('Tab：接受建议', () => {
  test('和按 6 一样：改上第一处，再按改回来；有没有高亮都一样', () => {
    for (const ops of [[], ['candNext'], ['wordLeft', 'wordLeft']] as PlainOp['op'][][]) {
      const [a, b] = [seg('woxihrkafz', ops), seg('woxihrkafz', ops)];
      const before = a.state();
      op(a, 'accept');
      b.key('6');
      assert.deepEqual(a.state(), b.state());
      assert.ok(shown(a)![0]!.startsWith('*'));
      assert.deepEqual(op(a, 'accept'), before);
    }
  });

  test('没有改法：不起作用，不选候选', () => {
    for (const s of [seg('woxihr', [], { fixGap: 0 }), seg('woxihr', ['wordLeft'], { fixGap: 0 }), seg('w'), seg('')]) {
      const before = s.state();
      assert.deepEqual(op(s, 'accept'), before);
    }
  });

  test('出着英文补全：选第一个，有高亮就选高亮的；翻了页选这一页的', () => {
    const en = (...ops: PlainOp['op'][]) => op(seg('wi', ops, {}, { lang: 'en' }), 'accept').text;
    assert.equal(en(), 'window');
    assert.equal(en('candNext', 'candNext'), 'win');
    const s = seg('wi', ['pageNext'], {}, { lang: 'en' });
    const first = cands(s)![0];
    assert.equal(op(s, 'accept').text, first);
  });
});

describe('可能转错的词：做别的就是选定', () => {
  test('打字、标点、空格、移动光标、翻候选、粘贴、切换中英：先锁定，再做这件事', () => {
    const cases: [string, (s: Segment) => void, string][] = [
      ['打字', (s) => type(s, 'nihk'), '我·[西环]·你好|'],
      ['标点', (s) => type(s, ','), '我·[西环]，|'],
      ['空格', (s) => type(s, ' '), '我·[西环] |'],
      ['左移', (s) => op(s, 'wordLeft'), '我·|[西环]'],
      ['C-n', (s) => op(s, 'candNext'), '我·[西环]|'],
      ['粘贴', (s) => s.paste('a'), '我·[西环]a|'],
      ['中英', (s) => op(s, 'toggleLang'), '我·[西环]|'],
    ];
    for (const [name, act, want] of cases) {
      const s = seg('woxihr', [], ONE);
      toggle(s, 1);
      act(s);
      assert.equal(view(s), want, name);
      assert.ok(!shown(s)?.some((t) => t.startsWith('*')), name);
    }
  });

  test('回车、句号：照显示的上屏，改过的词当锁定的、改过的学', () => {
    const s = seg('woxihr', [], ONE);
    toggle(s, 1);
    const r = s.op({ op: 'commit' });
    assert.ok(r.type === 'committed');
    assert.equal(r.text, '我西环');
    assert.deepEqual(
      r.units.map((u) => [u.lockId !== undefined, !!u.edited]),
      [
        [false, false],
        [true, true],
        [true, true],
      ],
    );
    const t = seg('woxihr', [], ONE);
    toggle(t, 1);
    const dot = t.key('.');
    assert.ok(dot.type === 'committed' && dot.text === '我西环。');
  });

  test('改回来了再接着打：和没改过一样', () => {
    const s = seg('woxihr', [], ONE);
    toggle(s, 1, 1);
    type(s, 'nihk');
    assert.deepEqual(s.state(), seg('woxihrnihk', [], ONE).state());
  });

  test('选别的候选：改过的先锁定，选的还是看着的那个', () => {
    const s = seg('woxihr', [], ONE);
    toggle(s, 1);
    const at = cands(s)!.indexOf('换');
    assert.ok(at >= 0);
    s.key(String(at + 1));
    assert.equal(s.state().text, '我西换');
    op(s, 'undoLock');
    assert.equal(view(s), '我·[西环]|', '撤销的是后选的那个');
    const t = seg('woxihrkafz', ['wordLeft'], ONE);
    toggle(t, 1);
    t.key(' ');
    assert.equal(view(t), '我·[西环]·[咖啡]|', '有高亮时空格照旧选它');
  });

  test('选定以后重新找，锁定的不再提示', () => {
    const { s, xi } = two();
    toggle(s, xi);
    op(s, 'candNext');
    assert.ok(shown(s)!.includes(KA!) && !shown(s)!.some((t) => t.startsWith('喜')));
  });

  test('看到的是哪一句，选定的就是哪一句：别处要跟着变的，也照看到的锁住', () => {
    for (const keys of ['woxihrkafz', 'xihrwoxihr', 'kafznihkxi', 'tmqihkxihr', 'vhsjfgkafz']) {
      for (const back of [0, 1, 2]) {
        for (const indexes of [[1], [2], [1, 2]]) {
          const s = seg(keys, Array(back).fill('wordLeft'), { fixGap: 30 });
          const { text } = toggle(s, ...indexes);
          assert.equal(op(s, 'candNext').text, text, `${keys} ${back} ${indexes}`);
        }
      }
    }
  });
});

describe('可能转错的词：光标移回段里', () => {
  test('正在选的那个词不提示，别处的照样；改了以后光标和候选都不动', () => {
    const s = seg('woxihrkafz', ['wordLeft']);
    assert.equal(view(s), '我·喜欢·|咖啡');
    assert.ok(shown(s)!.includes(XI!) && !shown(s)!.includes(KA!));
    op(s, 'wordLeft');
    assert.equal(view(s), '我·|喜欢·咖啡');
    assert.equal(shown(s)![0], KA);
    const items = cands(s);
    toggle(s, 1);
    assert.equal(view(s), '我·|喜欢·卡费');
    assert.equal(s.state().picking, true);
    assert.deepEqual(cands(s), items);
  });

  test('光标在词中间：整个词都算正在选的', () => {
    const s = seg('woxihr', ['left'], ONE);
    assert.equal(view(s), '我·喜|欢');
    assert.equal(shown(s), undefined);
  });
});

describe('可能转错的词：C-g', () => {
  test('改着的时候：从后改的起一处一处改回来，不收起候选，不算进连按两次', () => {
    const { s, xi, ka } = two();
    const before = s.state();
    toggle(s, ka, xi);
    assert.equal(s.state().candidates!.dismiss, true);
    op(s, 'undoLock');
    assert.equal(view(s), '我·喜欢·卡费|');
    assert.deepEqual(op(s, 'undoLock'), before);
  });

  test('选定以后和别的锁定一样，先收起候选，再按才撤销；一起选定的一起撤', () => {
    const { s, xi, ka } = two();
    toggle(s, xi, ka);
    type(s, 'xihr');
    assert.ok(cands(s));
    op(s, 'undoLock');
    assert.equal(cands(s), null);
    assert.ok(view(s).startsWith('我·[西环]·[卡费]'));
    op(s, 'undoLock');
    assert.ok(view(s).startsWith('我·喜欢·咖啡'));
  });

  test('收起候选时提示一起收起，只按一个键还不出，打完一个字再出', () => {
    const s = seg('kafzwoxihr', ['undoLock']);
    assert.equal(cands(s), null);
    assert.equal(shown(s), undefined);
    s.key('n');
    assert.equal(shown(s), undefined);
    s.key('i');
    assert.ok(shown(s));
  });

  test('只有提示、没有候选、也没有锁定时，按一下收起', () => {
    const s = seg('woxihr,', [], ONE);
    assert.equal(cands(s), null);
    assert.deepEqual(shown(s), [XI]);
    op(s, 'undoLock');
    assert.equal(shown(s), undefined);
    assert.equal(view(s), '我·喜欢，|');
  });
});

describe('可能转错的词：重连', () => {
  test('没改过：提示还在；改着的时候断线：照显示的留下，当作选定了', () => {
    const { seg: s, deps } = make({}, ONE);
    type(s, 'woxihrnihk');
    const again = () => {
      const { units, cursor, lang } = s.state();
      return Seg.resume(deps, { units, cursor, lang }, ONE);
    };
    const back = again();
    assert.deepEqual(shown(back), [XI]);
    assert.ok(!locked(back));
    toggle(s, 1);
    const applied = again();
    assert.equal(view(applied), '我·[西环]·你好|');
    op(applied, 'undoLock');
    assert.equal(view(applied), '我·喜欢·你好|');
  });
});
