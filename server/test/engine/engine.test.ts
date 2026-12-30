import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { openEngine, paginate, splitKeys } from '../../src/engine/index.ts';

import { tempDir, writeSysDict } from './fixtures.ts';

const { dir, cleanup } = tempDir();
after(cleanup);

test('从数据目录打开词库，解码出整句和候选页', () => {
  writeSysDict(join(dir, 'sysdict.db'), { maxSyllables: 3 });
  const engine = openEngine(dir);
  try {
    const d = engine.createDecoder();
    for (const p of splitKeys('woxihr').pairs) d.push(p);
    assert.equal(d.decode().text, '我喜欢');
    assert.equal(paginate(d.candidates(1))[0]![0]!.text, '喜欢');
  } finally {
    engine.close();
  }
});
