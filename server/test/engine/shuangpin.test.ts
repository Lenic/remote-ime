import assert from 'node:assert/strict';
import { test } from 'node:test';

import { builtinScheme, parseLayout } from '../../src/engine/scheme.ts';
import { isShuangpinKey, PairTable, splitKeys } from '../../src/engine/shuangpin.ts';

test('两键到音节：lo 同时是 luo 和 lo', () => {
  const t = new PairTable(['luo', 'lo', 'a', 'ai', 'xi']);
  assert.deepEqual(t.syllables('lo'), ['luo', 'lo']);
  assert.deepEqual(t.syllables('xi'), ['xi']);
  assert.equal(t.syllables('zz'), undefined);
});

test('只认方案自己的打法，只收词库里有的音节', () => {
  const t = new PairTable(['a', 'ai']);
  assert.deepEqual(t.syllables('oa'), ['a']);
  assert.deepEqual(t.syllables('ol'), ['ai']);
  // 微软的零声母只有 o 开头的，aa、al、ai 都不是音节（2026-12-25 前收过前两种）
  for (const code of ['aa', 'al', 'ai', 'oe']) assert.equal(t.has(code), false, code);
});

test('两个键一组切开，末尾单个键是未完成的键', () => {
  assert.deepEqual(splitKeys('woxihr'), { pairs: ['wo', 'xi', 'hr'], pending: '' });
  assert.deepEqual(splitKeys('nihkx'), { pairs: ['ni', 'hk'], pending: 'x' });
  assert.deepEqual(splitKeys(''), { pairs: [], pending: '' });
});

test('双拼键是字母和分号', () => {
  assert.ok(isShuangpinKey('a'));
  assert.ok(isShuangpinKey(';'));
  assert.ok(!isShuangpinKey('A'));
  assert.ok(!isShuangpinKey('1'));
});

test('换一个方案：同样两个键是别的音节；自己写的布局里一个音节能有几种打法', () => {
  const sylls = ['a', 'ai', 'hao', 'hang', 'zhang'];
  const t = new PairTable(sylls, builtinScheme('flypy'));
  assert.deepEqual(t.syllables('hc'), ['hao']);
  assert.deepEqual(t.syllables('hh'), ['hang']);
  assert.equal(t.syllables('hk'), undefined);
  assert.deepEqual(t.syllables('ai'), ['ai']);
  assert.equal(t.syllables('ad'), undefined);
  const own = new PairTable(sylls, parseLayout('=O*\nzh=V\nang=H\nao=C\nai=D'));
  for (const code of ['ai', 'ad', 'od']) assert.deepEqual(own.syllables(code), ['ai'], code);
});
