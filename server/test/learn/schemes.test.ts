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

  test('往后猜的词：剩下的音节用这个方案的键；零声母的几种打法都对得上', () => {
    const s = seg('jiajia');
    type(s, 'vgsf');
    const i = cands(s)!.indexOf('张三风');
    assert.ok(i >= 0, String(cands(s)));
    const units = stateOf(s.op({ op: 'pick', index: i + 1 })).units;
    assert.deepEqual(units.map((u) => u.keys).join(' '), 'vg sf ft');

    // 自造词的下一个音节是 ai：首键打 a 或 o 都算
    core.store.putWord({ pinyin: 'zhang ai', text: '张爱', count: 1, last: 0, made: true });
    for (const first of ['a', 'o']) {
      const q = seg('ziranma');
      type(q, `vh${first}`);
      assert.ok(cands(q)!.includes('张爱'), `${first}：${cands(q)}`);
    }
    core.store.deleteWord('zhang ai', '张爱');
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
