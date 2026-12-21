// 服务端核心（server/src/core.ts）：引擎、用户词库和学习接成段状态机的依赖，从开段到学习走一遍。

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';

import { openCore } from '../../src/core.ts';
import { Segment } from '../../src/segment/index.ts';
import { tempDir, writeGram, writeSysDict } from '../engine/fixtures.ts';
import { stateOf, type, view } from '../segment/fixtures.ts';
import { pickText, WORDS } from './fixtures.ts';

function dataDir(): { dir: string; cleanup: () => void } {
  const t = tempDir();
  writeSysDict(join(t.dir, 'sysdict.db'), { words: WORDS, maxSyllables: 3, gramFile: 'test.gram' });
  writeGram(join(t.dir, 'test.gram'), { 我喜欢: 0 });
  return t;
}

function commit(seg: Segment) {
  const r = seg.op({ op: 'commit' });
  if (r.type !== 'committed') throw new Error(r.type);
  return r;
}

const after: (() => void)[] = [];

describe('服务端核心', () => {
  test('开段、改字、提交学习、M-S-d 删词，都落进数据目录的 user.db；关闭时写回并做当天的备份', () => {
    const { dir, cleanup } = dataDir();
    try {
      const core = openCore({ dataDir: dir, persist: { now: () => new Date(2026, 11, 21) } });
      after.push(() => core.close());
      let seg = new Segment(core.segmentDeps);
      type(seg, 'wovhsjfg');
      pickText(seg, 3, '丰');
      const r = commit(seg);
      const receipt = core.learn(r.units);
      assert.ok(core.store.snapshot().words.some((w) => w.text === '张三丰' && w.made));

      seg = new Segment(core.segmentDeps);
      assert.equal(stateOf(type(seg, 'wovhsjfg')).text, '我张三丰');
      seg.op({ op: 'left' });
      seg.op({ op: 'deleteWord' });
      assert.equal(view(seg), '我·张三|风');
      assert.ok(!core.store.snapshot().words.some((w) => w.text === '张三丰'));

      core.undoLearn(receipt, 4);
      assert.deepEqual(core.store.snapshot().words, []);
      core.close();
      assert.ok(existsSync(join(dir, 'user.db')));
      assert.ok(existsSync(join(dir, 'backups', 'user-2026-12-21.db')));
    } finally {
      for (const f of after.splice(0)) f();
      cleanup();
    }
  });

  test('user.db 可以只放内存，不写库也不备份', () => {
    const { dir, cleanup } = dataDir();
    try {
      const core = openCore({ dataDir: dir, userDb: ':memory:' });
      const seg = new Segment(core.segmentDeps);
      type(seg, 'woxihr');
      core.learn(commit(seg).units);
      assert.equal(core.store.snapshot().words.length, 2);
      core.close();
      assert.ok(!existsSync(join(dir, 'user.db')));
      assert.ok(!existsSync(join(dir, 'backups')));
    } finally {
      cleanup();
    }
  });

  test('系统数据打不开时，已经打开的 user.db 也会关上', () => {
    const { dir, cleanup } = tempDir();
    try {
      assert.throws(() => openCore({ dataDir: dir, persist: false }));
    } finally {
      cleanup();
    }
  });
});
