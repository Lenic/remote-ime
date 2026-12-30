// 段里怎么用小模型的打分（docs/architecture.md 4.8）：换成它挑的那句，锁定的不动，等不及时不来回变。

import type { Question } from '../../src/segment/index.ts';

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { Segment } from '../../src/segment/index.ts';

import { cands, make, stateOf, type, view } from './fixtures.ts';

/** 每个字的概率：喜欢里面这几个词的，别的一样。 */
const likes =
  (...words: string[]) =>
  (q: Question) =>
    q.texts.map((t) => words.filter((w) => t.includes(w)).length * 5 - Array.from(t).length);

/** 问到没有要问的为止；返回问过的。 */
function settle(seg: Segment, model: (q: Question) => number[]): Question[] {
  const asked: Question[] = [];
  for (let q = seg.ask(); q; q = seg.ask()) {
    asked.push(q);
    seg.answer(q, model(q));
  }
  return asked;
}

/** 前面有字；没有字时单独一个词不问模型。 */
const open = (longContext = '上文', opts: Parameters<typeof make>[1] = {}) => make({ longContext }, opts).seg;

describe('让小模型挑整句', () => {
  test('没有小模型时不问，照引擎的', () => {
    const { seg } = make();
    type(seg, 'xihr');
    assert.equal(seg.ask(), null);
    assert.equal(view(seg), '喜欢|');
  });

  test('先照引擎的，模型答了换成它挑的；只打了半个字不用再问', () => {
    const seg = open('以前打的，');
    type(seg, 'woxihr');
    assert.equal(view(seg), '我·喜欢|');
    const [q] = settle(seg, likes('西环'));
    assert.equal(q!.context, '以前打的，');
    assert.ok(q!.texts.includes('我喜欢') && q!.texts.includes('我西环'));
    assert.equal(view(seg), '我·西环|');
    type(seg, 'k');
    assert.equal(seg.ask(), null);
    assert.equal(view(seg), '我·西环k|');
    // 候选也照换过的出：已经在段里的不重复
    assert.ok(cands(seg)!.includes('喜欢') && !cands(seg)!.includes('西环'));
  });

  test('单独一个词、这一行前面没有字：照引擎的，不问；接着打成两个词，或者前面有字，才问', () => {
    for (const above of ['', '上一条消息。\n']) {
      const seg = open(above, { fixGap: 10 });
      type(seg, 'xihr');
      assert.equal(seg.ask(), null);
      assert.equal(view(seg), '喜欢|');
      assert.equal(seg.state().changes?.[0]?.text, '喜欢→西环', '改法照引擎的提示');
      type(seg, 'kafz');
      assert.ok(seg.ask());
      settle(seg, likes('西环'));
      assert.match(view(seg), /^西环/);
    }
    // 段里前面有字也算
    const seg = open('');
    type(seg, 'kafz,xihr');
    assert.deepEqual(
      settle(seg, likes('西环')).map((q) => q.context),
      ['咖啡，'],
    );
  });

  test('锁定的词每一种转法里都一样，模型改不了', () => {
    const seg = open();
    type(seg, 'xihr');
    stateOf(seg.op({ op: 'pick', index: cands(seg)!.indexOf('西环') + 1 }));
    assert.equal(view(seg), '[西环]|');
    type(seg, 'kafz');
    const asked = settle(seg, likes('喜欢', '卡费'));
    assert.ok(asked.length && asked.every((q) => q.texts.every((t) => t.startsWith('西环'))));
    assert.equal(view(seg), '[西环]·卡费|');
  });

  test('没等到就先打下一个字：已经看到的字不变回去；晚到的回答下一个字用', () => {
    const seg = open();
    type(seg, 'xihr');
    settle(seg, likes('西环'));
    type(seg, 'kafz');
    const q = seg.ask()!;
    assert.equal(view(seg), '西环·咖啡|', '等着的时候，前面不变回“喜欢”');
    seg.giveUp();
    assert.equal(seg.ask(), null, '这一次不再问');
    seg.answerLate(q, likes('喜欢', '卡费')(q));
    assert.equal(view(seg), '西环·咖啡|', '已经给人看了，不换');
    type(seg, 'n');
    assert.equal(view(seg), '喜欢·卡费n|');
  });

  test('看到的是哪一句，上屏的就是哪一句：晚到的回答不会在提交时偷偷换掉', () => {
    for (const end of [(s: Segment) => s.key('.'), (s: Segment) => s.op({ op: 'commit' })]) {
      const seg = open();
      type(seg, 'xihr');
      const q = seg.ask()!;
      seg.giveUp();
      seg.answerLate(q, likes('西环')(q));
      const r = end(seg);
      assert.ok(r.type === 'committed' && r.text.startsWith('喜欢'));
    }
  });

  test('给模型看的上文带标点和英文，不带粘贴的内容；前面一串定了再问后面一串', () => {
    const seg = open('上文。');
    type(seg, 'xihr');
    seg.paste('机密');
    type(seg, ',kafz');
    const asked = settle(seg, likes('西环', '卡费'));
    assert.deepEqual(
      asked.map((q) => q.context),
      ['上文。', '上文。西环，'],
    );
    assert.ok(!JSON.stringify(asked).includes('机密'));
    assert.match(view(seg), /卡费\|$/);
  });

  test('6 到 9 的改法跟着模型挑的那句：写的是从现在显示的改成别的；还没答时不提示', () => {
    const seg = open('上文', { fixGap: 10 });
    type(seg, 'xihr');
    assert.equal(seg.state().changes, undefined);
    settle(seg, likes('西环'));
    assert.equal(seg.state().changes?.[0]?.text, '西环→喜欢');
    stateOf(seg.op({ op: 'toggleChange', index: 1 }));
    assert.equal(seg.state().text, '喜欢');
    assert.equal(seg.ask(), null, '试着改的时候不问，免得显示的又变');
    // 接着打就是选定：锁住，模型不再动它
    type(seg, 'kafz');
    settle(seg, likes('西环', '卡费'));
    assert.equal(view(seg), '[喜欢]·卡费|');
  });

  test('模型中途停了：回到引擎的，不再问', () => {
    const seg = open();
    type(seg, 'xihr');
    settle(seg, likes('西环'));
    seg.dropJudge();
    assert.equal(seg.ask(), null);
    assert.equal(view(seg), '喜欢|');
  });

  test('重连：照副本里显示的先出，不当成你改过的', () => {
    const { deps } = make();
    const units = [
      { kind: 'hanzi' as const, text: '西', keys: 'xi' },
      { kind: 'hanzi' as const, text: '环', keys: 'hr' },
    ];
    const seg = Segment.resume(deps, { lang: 'zh', cursor: 2, units, longContext: '上文' });
    assert.equal(view(seg), '西环|');
    assert.ok(seg.ask());
  });
});

describe('让小模型排候选', () => {
  /** 打好 woxihr，光标移到“喜欢”前面，要的都答了。 */
  const back = (model: (q: Question) => number[]) => {
    const seg = open();
    type(seg, 'woxihr');
    settle(seg, likes('喜欢'));
    seg.op({ op: 'wordLeft' });
    return { seg, asked: settle(seg, model) };
  };

  test('光标移回去：给的是前面的字加上每个候选，词和单字各排各的；还没答时照引擎的顺序', () => {
    const { seg, asked } = back(likes('喜欢'));
    assert.equal(asked.length, 1);
    assert.equal(asked[0]!.context, '上文');
    assert.ok(['我喜欢', '我西环', '我喜', '我细'].every((t) => asked[0]!.texts.includes(t)));
    assert.equal(view(seg), '我·|喜欢');
    assert.deepEqual(cands(back(likes('西环', '细')).seg), ['西环', '喜欢', '细', '喜', '西']);
  });

  test('没等到就定住照引擎的，晚到的不换眼前的顺序；挪开再回来才用上', () => {
    const seg = open();
    type(seg, 'woxihr');
    settle(seg, likes('喜欢'));
    seg.op({ op: 'wordLeft' });
    const plain = cands(seg);
    const q = seg.ask()!;
    seg.giveUp();
    assert.equal(seg.ask(), null);
    seg.answerLate(q, likes('西环', '细')(q));
    assert.deepEqual(cands(seg), plain);
    seg.op({ op: 'candNext' });
    assert.deepEqual(cands(seg), plain, '移动高亮也不换');
    seg.op({ op: 'start' });
    settle(seg, likes('我'));
    seg.op({ op: 'wordRight' });
    assert.equal(cands(seg)![0], '西环');
  });

  test('打字时：和挑整句合成一次问；排的是光标左边的候选', () => {
    const seg = open();
    type(seg, 'xi');
    const q = seg.ask()!;
    assert.equal(q.context, '上文');
    assert.ok(q.texts.includes('喜') && q.texts.includes('细'));
    seg.answer(
      q,
      likes('喜')(q).map((s, i) => (q.texts[i] === '细' ? s + 4 : s)),
    );
    assert.equal(seg.ask(), null, '不用再问一次');
    assert.equal(view(seg), '喜|');
    assert.equal(cands(seg)!.filter((t) => Array.from(t).length === 1)[0], '细');
  });

  test('答完以后前面换了几个字：候选用一起问时的分数，不再问一次', () => {
    const seg = open();
    type(seg, 'xihr');
    settle(seg, likes('喜欢'));
    type(seg, 'ka');
    const q = seg.ask()!;
    seg.answer(q, likes('西环', '咖')(q));
    assert.match(view(seg), /^西环/);
    assert.equal(seg.ask(), null);
  });

  test('往后猜的词也由它挑', () => {
    const seg = open();
    type(seg, 'bu');
    settle(seg, likes('不幸'));
    assert.equal(cands(seg)![0], '不幸');
  });

  test('光标在段首、这一行前面又没有字：没有依据，不问，照引擎的', () => {
    const seg = open('上一条消息。\n');
    type(seg, 'xihr');
    seg.op({ op: 'start' });
    assert.equal(seg.ask(), null);
    assert.equal(cands(seg)![0], '喜欢');
  });
});
