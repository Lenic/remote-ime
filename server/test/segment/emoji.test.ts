// emoji 候选（需求第 6 节“emoji 候选”，架构 4.3）：出在哪、怎么选、C-g 换回去、和锁定的词的关系、不学。

import type { SegmentOpName, SegmentState } from '../../src/segment/index.ts';

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { SentenceDecoder } from '../../src/engine/decoder.ts';
import { analyze } from '../../src/learn/learner.ts';
import { Segment } from '../../src/segment/index.ts';
import { TableGrammar } from '../engine/fixtures.ts';

import { cands, dict, make, stateOf, type, view } from './fixtures.ts';

const op = (s: Segment, ...ops: Exclude<SegmentOpName, 'pick'>[]): SegmentState => {
  let st = s.state();
  for (const o of ops) st = stateOf(s.op({ op: o }));
  return st;
};
const seg = (keys: string, opts = {}): Segment => {
  const { seg: s } = make({}, opts);
  type(s, keys);
  return s;
};
const pick = (s: Segment, text: string) => s.key(String(cands(s)!.indexOf(text) + 1));
/** 翻完所有页，每页的 emoji。 */
const emojiOfPages = (s: Segment): (string | undefined)[] => {
  const n = s.state().candidates!.pages;
  const out: (string | undefined)[] = [];
  for (let i = 0; i < n; i++) {
    const items = s.state().candidates!.items;
    const at = items.findIndex((c) => c.kind === 'emoji');
    if (at >= 0) assert.equal(at, items.length - 1, '在这一页的最后');
    out.push(items[at]?.text);
    op(s, 'pageNext');
  }
  return out;
};

describe('出在哪', () => {
  test('段尾：显示着的词的 emoji 在这一页最后，占一个单字的位置；默认不高亮', () => {
    const s = seg('wokafz');
    assert.equal(view(s), '我·咖啡|');
    assert.deepEqual(cands(s), ['卡费', '费', '飞', '非', '☕']);
    assert.equal(s.state().candidates!.highlight, -1);
    op(s, 'pageNext');
    assert.deepEqual(cands(s), ['肥', '🧾'], '挤掉的单字在下一页；候选里的词的 emoji 往后排');
  });

  test('光标左移以后也出，不在第一个，空格选的还是词', () => {
    const s = seg('wokafz');
    op(s, 'left', 'left');
    const c = s.state().candidates!;
    assert.equal(c.items[0]!.text, '咖啡');
    assert.equal(c.highlight, 0);
    assert.equal(c.items.at(-1)!.text, '☕');
    s.key(' ');
    assert.equal(view(s), '我·[咖啡]|');
  });

  test('挨着光标的几个字有 emoji 就出，长的排前面，不管分词；一页最多一个，页不够时剩下的不出', () => {
    const s = seg('nihktmqi');
    assert.equal(view(s), '你好·天气|');
    assert.deepEqual(emojiOfPages(s), ['🌈']);
    assert.deepEqual(emojiOfPages(seg('wokafz')), ['☕', '🧾']);
    const { deps } = make();
    const t = new Segment({ ...deps, emoji: (w) => (w === '三风' ? ['🏔️'] : w === '风' ? ['🌬️'] : []) });
    type(t, 'wovhsjfg');
    assert.equal(view(t), '我·张三风|');
    assert.deepEqual(emojiOfPages(t).filter(Boolean), ['🏔️'], '词里的单字不算');
  });

  test('候选里的单字的 emoji 从第二页起才放', () => {
    const { deps } = make();
    const t = new Segment({ ...deps, emoji: (w) => (w === '细' ? ['🪡'] : []) });
    type(t, 'xi');
    assert.deepEqual(emojiOfPages(t), [undefined, '🪡']);
    op(t, 'pagePrev', 'pageNext');
    pick(t, '🪡');
    assert.equal(view(t), '🪡|');
  });

  test('排得太后的单字不带 emoji', () => {
    const { deps } = make();
    const texts = Array.from({ length: 30 }, (_, i) => String.fromCodePoint(0x4e00 + i));
    const lexicon = {
      pairs: dict.pairs,
      maxSyllables: 1,
      lookup: (_: readonly string[], n: number) => texts.map((text, i) => ({ text, weight: -i })).slice(0, n),
    };
    const t = new Segment({
      ...deps,
      createDecoder: () => new SentenceDecoder(lexicon, new TableGrammar()),
      emoji: (w) => (w === texts[16] ? ['🎲'] : w === texts[17] ? ['🪨'] : []),
    });
    type(t, 'xi');
    assert.deepEqual(emojiOfPages(t).filter(Boolean), ['🎲'], '显示着的是 texts[0]，候选里第 16 个是 texts[16]');
  });

  test('往后猜的词、词中间的字不出 emoji', () => {
    assert.ok(cands(seg('tm'))!.includes('天气'));
    assert.deepEqual(emojiOfPages(seg('tm')).filter(Boolean), []);
    const s = seg('kafz');
    op(s, 'left');
    assert.deepEqual(emojiOfPages(s).filter(Boolean), []);
  });

  test('一个候选都没有时不出，emoji 不会是第一个', () => {
    const { deps } = make();
    const s = new Segment({ ...deps, emoji: (w) => (w === '行' ? ['👌'] : []) });
    type(s, 'x;');
    assert.equal(cands(s), null);
  });

  test('关掉开关、词库里没有 emoji 时和原来一样', () => {
    assert.deepEqual(cands(seg('wokafz', { emojiCandidates: false })), ['卡费', '费', '飞', '非', '肥']);
    const { deps } = make();
    const s = new Segment({ createDecoder: deps.createDecoder });
    type(s, 'wokafz');
    assert.deepEqual(cands(s), ['卡费', '费', '飞', '非', '肥']);
  });
});

test('整段只有这一个词时直接显示它（架构 4.2），带出它的 emoji，同音词的排在后面', () => {
  const s = seg('kafz');
  assert.equal(view(s), '咖啡|');
  assert.ok(cands(s)!.includes('卡费'));
  assert.deepEqual(emojiOfPages(s), ['☕', '🧾']);
});

describe('选 emoji', () => {
  test('段尾：换掉那个词，光标还在段尾，接着打中文；上屏的是 emoji，两边不加空格，不学', () => {
    const s = seg('wokafz');
    pick(s, '☕');
    assert.equal(view(s), '我☕|');
    assert.equal(cands(s), null);
    type(s, 'nihkxihr');
    assert.equal(view(s), '我☕你好·喜欢|');
    const r = s.op({ op: 'commit' });
    assert.ok(r.type === 'committed');
    assert.equal(r.text, '我☕你好喜欢');
    assert.deepEqual(
      r.units.map((u) => u.kind),
      ['hanzi', 'emoji', 'hanzi', 'hanzi', 'hanzi', 'hanzi'],
    );
    const a = analyze(r.units);
    assert.deepEqual(a.newWords, []);
    assert.deepEqual(
      a.runs.map((x) => x.map((w) => w.text)),
      [['我'], ['你好', '喜欢']],
    );
  });

  test('C-g 换回那个词，候选收着，再打数字就是数字', () => {
    const s = seg('wokafz');
    pick(s, '☕');
    assert.equal(op(s, 'undoLock').candidates, null);
    assert.equal(view(s), '我·咖啡|');
    s.key('5');
    assert.equal(s.state().text, '我咖啡 5');
  });

  test('打了一半的键留在后面', () => {
    const s = seg('wokafzx');
    pick(s, '☕');
    assert.equal(view(s), '我☕x|');
    op(s, 'undoLock');
    assert.equal(view(s), '我·咖啡x|');
  });

  test('段中间：光标到 emoji 后面，C-g 停回那个词前面', () => {
    const s = seg('kafzwo');
    op(s, 'start');
    pick(s, '☕');
    assert.equal(view(s), '☕|我');
    op(s, 'undoLock'); // 收起“我”的候选
    op(s, 'undoLock');
    assert.equal(view(s), '|咖啡·我');
  });

  test('先锁定这个词，回到它前面再选 emoji；C-g 先换回锁定的词，再按撤销锁定', () => {
    const s = seg('wokafz');
    pick(s, '卡费');
    assert.equal(view(s), '我·[卡费]|');
    op(s, 'wordLeft');
    pick(s, '🧾');
    assert.equal(view(s), '我🧾|');
    op(s, 'undoLock');
    assert.equal(view(s), '我·|[卡费]');
    op(s, 'undoLock'); // 又回到选词，先收起候选
    op(s, 'undoLock');
    assert.equal(view(s), '我·咖啡|');
  });

  test('不盖住锁定的词', () => {
    const s = seg('nihk');
    op(s, 'start');
    s.key(' ');
    assert.equal(view(s), '[你好]|');
    type(s, 'tmqi');
    assert.equal(cands(s)!.at(-1), '⛅', '不是“你好天气”的 🌈');
  });

  test('几个码点的 emoji 是一项：退格整个删，左移跳过整个，M-b 不停在它前面', () => {
    const { deps } = make();
    const s = new Segment({ ...deps, emoji: (w) => (w === '天气' ? ['☀️'] : []) });
    type(s, 'wotmqi');
    pick(s, '☀️');
    assert.equal(view(s), '我☀️|');
    op(s, 'left');
    assert.equal(view(s), '我|☀️');
    op(s, 'end', 'wordLeft');
    assert.equal(view(s), '|我☀️');
    op(s, 'end', 'deleteLeft');
    assert.equal(view(s), '我|');
  });

  test('删掉以后 C-g 不会把它变回来', () => {
    const s = seg('wokafz');
    pick(s, '☕');
    op(s, 'deleteLeft', 'undoLock');
    assert.equal(view(s), '我|');
  });

  test('重连后还在，光标在它后面是中文', () => {
    const { deps } = make();
    const s = seg('wokafz');
    pick(s, '☕');
    const st = s.state();
    const r = Segment.resume(deps, { lang: st.lang, cursor: st.cursor, units: st.units });
    assert.equal(view(r), '我☕|');
    type(r, 'ni');
    assert.equal(view(r), '我☕你|');
  });
});
