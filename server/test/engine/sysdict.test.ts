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
    assert.deepEqual(
      d.lookup(['xi', 'hr'], 8).map((e) => e.text),
      ['喜欢', '西环'],
    );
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
    assert.deepEqual(
      got.map((e) => e.text),
      ['罗', '咯'],
    );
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

test('往后猜：以打出来的音节开头、比它们长的词，词频高的在前，带着没打的音节', () => {
  const d = new SysDict(path);
  try {
    assert.deepEqual(d.complete(['vh'], 8), [
      { text: '张三', weight: entryWeight(1000), pinyin: 'zhang san', rest: ['sj'] },
      { text: '张三丰', weight: entryWeight(900), pinyin: 'zhang san feng', rest: ['sj', 'fg'] },
    ]);
    assert.deepEqual(
      d.complete(['vh', 'sj'], 8).map((c) => c.text),
      ['张三丰'],
    );
    assert.equal(d.complete(['vh'], 1).length, 1);
    // 下一个音节的第一个键；san 的键是 sj，shan 这类首键是 u 的不混进来
    assert.deepEqual(
      d.complete(['vh'], 8, 's').map((c) => c.text),
      ['张三', '张三丰'],
    );
    assert.deepEqual(d.complete(['vh'], 8, 'u'), []);
    assert.deepEqual(d.complete(['zz'], 8), []);
    assert.deepEqual(d.complete([], 8), []);
  } finally {
    d.close();
  }
});

test('emoji：按词查，顺序照词库；旧库没有这张表时没有 emoji，照样能打开', () => {
  const p = join(dir, 'emoji.db');
  writeSysDict(p, { emoji: { 天气: ['⛅', '☀️'] } });
  const d = new SysDict(p);
  const old = new SysDict(path);
  try {
    assert.equal(d.hasEmoji, true);
    assert.deepEqual(d.emoji('天气'), ['⛅', '☀️']);
    assert.deepEqual(d.emoji('天'), []);
    assert.equal(old.hasEmoji, false);
    assert.deepEqual(old.emoji('天气'), []);
  } finally {
    d.close();
    old.close();
  }
});
