import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { entryWeight, SysDict } from '../../src/engine/sysdict.ts';
import { tempDir, writeSysDict } from './fixtures.ts';

const { dir, cleanup } = tempDir();
after(cleanup);

const path = join(dir, 'sysdict.db');
writeSysDict(path, { maxSyllables: 3 });

test('按双拼两键查词，分数从高到低', () => {
  const d = new SysDict(path);
  try {
    assert.deepEqual(d.lookup(['xi', 'hr'], 8).map((e) => e.text), ['喜欢', '西环']);
    assert.equal(d.lookup(['xi', 'hr'], 1).length, 1);
    assert.equal(d.lookup(['xi'], 8)[0]!.weight, entryWeight(500));
    assert.equal(d.maxSyllables, 3);
  } finally {
    d.close();
  }
});

test('lo 对两个读音，两个都查，同一个词取分数高的', () => {
  const d = new SysDict(path);
  try {
    const got = d.lookup(['lo'], 8);
    assert.deepEqual(got.map((e) => e.text), ['罗', '咯']);
    assert.equal(got[1]!.weight, entryWeight(50));
  } finally {
    d.close();
  }
});

test('不合法的两键和太长的编码查不到', () => {
  const d = new SysDict(path);
  try {
    assert.deepEqual(d.lookup(['zz'], 8), []);
    assert.deepEqual(d.lookup(['vh', 'uj', 'fg', 'fg'], 8), []);
    assert.deepEqual(d.lookup([], 8), []);
  } finally {
    d.close();
  }
});

test('词频为 0 时照 librime 用 DBL_EPSILON', () => {
  assert.ok(Number.isFinite(entryWeight(0)));
  assert.ok(entryWeight(0) < entryWeight(1));
});

test('旧库的 meta 里没有 max_syllables 时现算', () => {
  const old = join(dir, 'old.db');
  writeSysDict(old);
  const d = new SysDict(old);
  try {
    assert.equal(d.maxSyllables, 3);
  } finally {
    d.close();
  }
});

test('表结构版本不对就拒绝', () => {
  const bad = join(dir, 'v2.db');
  writeSysDict(bad, { schemaVersion: '2' });
  assert.throws(() => new SysDict(bad), /表结构版本是 2/);
});
