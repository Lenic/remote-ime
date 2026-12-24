import assert from 'node:assert/strict';
import { test } from 'node:test';

import { encodeSyllable, isShuangpinKey, PairTable, splitKeys, takesSemicolon } from '../../src/engine/shuangpin.ts';

test('全拼音节转微软双拼两键', () => {
  const cases: [string, string][] = [
    ['zhuang', 'vd'],
    ['chi', 'ii'],
    ['shi', 'ui'],
    ['xiong', 'xs'],
    ['ying', 'y;'],
    ['lv', 'ly'],
    ['nve', 'nt'],
    ['jue', 'jt'],
    ['ju', 'ju'],
    ['er', 'or'],
    ['a', 'oa'],
    ['ai', 'ol'],
    ['ang', 'oh'],
    ['ou', 'ob'],
    ['o', 'oo'],
    ['luo', 'lo'],
    ['lo', 'lo'],
    ['xian', 'xm'],
    ['kuai', 'ky'],
  ];
  for (const [py, keys] of cases) assert.equal(encodeSyllable(py), keys, py);
});

test('不认识的音节返回 null', () => {
  assert.equal(encodeSyllable('zhx'), null);
  assert.equal(encodeSyllable('b'), null);
  assert.equal(encodeSyllable('m'), null);
});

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

test('分号只能跟在能拼 ing 的声母后面', () => {
  for (const c of 'abcdefghijklmnopqrstuvwxyz') {
    const ini = { v: 'zh', i: 'ch', u: 'sh' }[c] ?? c;
    const real = ['b', 'p', 'm', 'd', 't', 'n', 'l', 'j', 'q', 'x', 'y'].includes(ini);
    assert.equal(takesSemicolon(c), real, c);
    if (real) assert.equal(encodeSyllable(`${ini}ing`), `${c};`);
  }
  assert.equal(takesSemicolon(''), false);
});
