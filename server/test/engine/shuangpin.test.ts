import assert from 'node:assert/strict';
import { test } from 'node:test';

import { builtinScheme } from '../../src/engine/scheme.ts';
import { isShuangpinKey, PairTable, splitKeys } from '../../src/engine/shuangpin.ts';

test('两键到音节：lo 同时是 luo 和 lo', () => {
  const t = new PairTable(['luo', 'lo', 'a', 'ai', 'xi']);
  assert.deepEqual(t.syllables('lo'), ['luo', 'lo']);
  assert.deepEqual(t.syllables('xi'), ['xi']);
  assert.equal(t.syllables('zz'), undefined);
});

test('接受雾凇兼容的零声母写法，只收词库里有的音节', () => {
  const t = new PairTable(['a', 'ai']);
  assert.deepEqual(t.syllables('oa'), ['a']);
  assert.deepEqual(t.syllables('aa'), ['a']);
  assert.deepEqual(t.syllables('al'), ['ai']);
  assert.equal(t.has('ee'), false);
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

test('换一个方案：同样两个键是别的音节；一个音节的几种打法都收', () => {
  const t = new PairTable(['a', 'ai', 'hao', 'hang', 'zhang'], builtinScheme('flypy'));
  assert.deepEqual(t.syllables('hc'), ['hao']);
  assert.deepEqual(t.syllables('hh'), ['hang']);
  assert.equal(t.syllables('hk'), undefined);
  assert.deepEqual(t.syllables('ai'), ['ai']);
  assert.deepEqual(t.syllables('ad'), ['ai']);
  assert.deepEqual(t.syllablesFrom('v'), ['zhang']);
  assert.deepEqual(t.syllablesFrom('a'), ['a', 'ai']);
});
