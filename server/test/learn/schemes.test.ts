// 换双拼方案（core.ts 的 typing）：词库、学到的词各方案共用，段里的键按这一段的方案算。

import type { BuiltinScheme, Scheme } from '../../src/engine/index.ts';

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';

import { openCore } from '../../src/core.ts';
import { builtinScheme, parseLayout } from '../../src/engine/index.ts';
import { Segment } from '../../src/segment/index.ts';
import { tempDir, writeGram, writeSysDict } from '../engine/fixtures.ts';
import { cands, stateOf, type, view } from '../segment/fixtures.ts';

import { pickText, WORDS } from './fixtures.ts';

const t = tempDir();
writeSysDict(join(t.dir, 'sysdict.db'), {
  words: [...WORDS, ['xing', '行', 100], ['che', '车', 100], ['ai', '爱', 100], ['xi ai', '喜爱', 50]],
  maxSyllables: 3,
  gramFile: 'test.gram',
});
writeGram(join(t.dir, 'test.gram'), { 我喜欢: 0 });
const core = openCore({ dataDir: t.dir, userDb: ':memory:', persist: false });
after(() => {
  core.close();
  t.cleanup();
});

const open = (scheme: Scheme) => new Segment(core.typing(scheme).segmentDeps);
const seg = (id: BuiltinScheme) => open(builtinScheme(id));

describe('换双拼方案', () => {
  test('同一句话用各自的键打出来', () => {
    const keys: Record<BuiltinScheme, string> = {
      mspy: 'woxihrvhsjfg',
      flypy: 'woxihrvhsjfg',
      ziranma: 'woxihrvhsjfg',
      sogou: 'woxihrvhsjfg',
      abc: 'woxihpahsjfg',
      ziguang: 'woxihlussrft',
      jiajia: 'woxihcvgsfft',
    };
    for (const [id, k] of Object.entries(keys) as [BuiltinScheme, string][])
      assert.equal(stateOf(type(seg(id), k)).text, '我喜欢张三风', id);
    // 每个字带的是自己方案的键
    const units = stateOf(type(seg('flypy'), 'nihc')).units;
    assert.deepEqual(
      units.map((u) => [u.text, u.keys]),
      [
        ['你', 'ni'],
        ['好', 'hc'],
      ],
    );
  });

  test('一个方案里学到的词，换了方案照样出；在新方案里删掉，旧方案里也没了', () => {
    const { learner } = core.typing(builtinScheme('mspy'));
    const a = seg('mspy');
    type(a, 'vhsjfg');
    pickText(a, 2, '丰');
    const r = a.op({ op: 'commit' });
    assert.ok(r.type === 'committed');
    const receipt = learner.learn(r.units);
    assert.ok(core.store.word('zhang san feng', '张三丰')?.made);

    assert.equal(stateOf(type(seg('jiajia'), 'vgsfft')).text, '张三丰');
    const b = seg('abc');
    assert.equal(stateOf(type(b, 'ahsjfg')).text, '张三丰');
    b.op({ op: 'deleteWord' });
    assert.equal(core.store.word('zhang san feng', '张三丰'), undefined);
    assert.equal(stateOf(type(seg('mspy'), 'vhsjfg')).text, '张三风');
    learner.undo(receipt, 3);
  });

  test('分号：小鹤里永远是标点，微软里跟在一个键后面是 ing', () => {
    const a = seg('flypy');
    type(a, 'xk;');
    assert.equal(a.state().text, '行；');
    type(a, 'n;');
    assert.equal(a.state().text, '行；n；');
    const b = seg('mspy');
    type(b, 'x;;');
    assert.equal(b.state().text, '行；');
  });

  test('段里把字母转成中文：分号在小鹤里是分隔，不会当成编码', () => {
    const text = (id: BuiltinScheme, letters: string) => {
      const s = new Segment(core.typing(builtinScheme(id)).segmentDeps, { lang: 'en', text: letters });
      return stateOf(s.op({ op: 'toggleLang' })).text;
    };
    assert.equal(text('mspy', 'nix;'), '你行');
    assert.equal(text('flypy', 'nihc'), '你好');
    assert.equal(text('flypy', 'x;nihc'), 'x；你好');
  });

  test('智能 ABC 的 a、e 是声母，不是零声母', () => {
    const s = seg('abc');
    assert.equal(stateOf(type(s, 'a')).units[0]?.kind, 'pending');
    assert.equal(stateOf(type(s, 'hee')).text, '张车');
  });

  test('往后猜的词：剩下的音节用这个方案的键，打了一半的键也按这个方案对', () => {
    const pickGuess = (scheme: BuiltinScheme | Scheme, keys: string, word: string) => {
      const s = typeof scheme === 'string' ? seg(scheme) : open(scheme);
      type(s, keys);
      const i = cands(s)!.indexOf(word);
      assert.ok(i >= 0, `${keys}：${cands(s)}`);
      return stateOf(s.op({ op: 'pick', index: i + 1 })).units.map((u) => u.keys ?? u.text);
    };
    // 三（san）在微软、小鹤里是 sj，拼音加加里是 sf；张：vh、vh、vg；风：fg、fg、ft
    assert.deepEqual(pickGuess('jiajia', 'vgsf', '张三风'), ['vg', 'sf', 'ft']);
    assert.deepEqual(pickGuess('abc', 'ahsj', '张三风'), ['ah', 'sj', 'fg']);

    // 下一个音节的声母：微软的 ch 是 i，紫光是 a，智能 ABC 是 e。对得上就用掉，对不上的留在后面
    core.store.putWord({ pinyin: 'zhang che', text: '张车', count: 1, last: 0, made: true });
    assert.deepEqual(pickGuess('mspy', 'vhi', '张车'), ['vh', 'ie']);
    assert.deepEqual(pickGuess('ziguang', 'usa', '张车'), ['us', 'ae']);
    assert.deepEqual(pickGuess('abc', 'ahe', '张车'), ['ah', 'ee']);
    assert.deepEqual(pickGuess('abc', 'ahi', '张车'), ['ah', 'ee', 'i']);
    core.store.deleteWord('zhang che', '张车');

    // 零声母的首键各家不一样：小鹤的爱是 ai，智能 ABC 是 ol，a 在那里是 zh
    core.store.putWord({ pinyin: 'zhang ai', text: '张爱', count: 1, last: 0, made: true });
    assert.deepEqual(pickGuess('flypy', 'vha', '张爱'), ['vh', 'ai']);
    assert.deepEqual(pickGuess('flypy', 'vho', '张爱'), ['vh', 'ai', 'o']);
    assert.deepEqual(pickGuess('abc', 'aho', '张爱'), ['ah', 'ol']);
    assert.deepEqual(pickGuess('abc', 'aha', '张爱'), ['ah', 'ol', 'a']);
    // 自己写的布局里一个音节能有几种打法，哪种开头都算
    const own = parseLayout('=O*\nzh=V\nang=H\nai=L');
    for (const first of ['a', 'o']) assert.equal(pickGuess(own, `vh${first}`, '张爱').length, 2, first);
    core.store.deleteWord('zhang ai', '张爱');
  });

  test('在段中间打字：候选和猜的词也用这个方案的键', () => {
    const s = seg('jiajia');
    type(s, 'womf');
    s.op({ op: 'left' });
    type(s, 'vgsf');
    const i = cands(s)!.indexOf('张三风');
    assert.ok(i >= 0, String(cands(s)));
    const st = stateOf(s.op({ op: 'pick', index: i + 1 }));
    assert.deepEqual(
      st.units.map((u) => u.keys),
      ['wo', 'vg', 'sf', 'ft', 'mf'],
    );
  });

  test('自己写的布局：打不出来的键原样显示', () => {
    const own = parseLayout('方案名称=我的\nzh=V\nang=H\nan=F\neng=T');
    assert.equal(stateOf(type(open(own), 'vhsfft')).text, '张三风');
    const s = open(own);
    type(s, 'vhqq');
    assert.equal(s.state().units[1]?.kind, 'raw');
    assert.equal(view(s).includes('qq'), true);
  });

  test('同一个方案只建一份', () => {
    assert.equal(core.typing(builtinScheme('flypy')), core.typing(builtinScheme('flypy')));
    assert.equal(core.typing(builtinScheme('mspy')).segmentDeps, core.segmentDeps);
    assert.notEqual(core.typing(builtinScheme('flypy')).dict, core.engine.dict);
  });
});
