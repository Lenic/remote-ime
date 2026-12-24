import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { openEngine, paginate, splitKeys } from '../../src/engine/index.ts';

import { tempDir, writeGram, writeSysDict } from './fixtures.ts';

const { dir, cleanup } = tempDir();
after(cleanup);

test('从数据目录打开词库和语法模型（位置记在 meta 里），解码出整句和候选页', () => {
  writeSysDict(join(dir, 'sysdict.db'), { maxSyllables: 3, gramFile: 'wanxiang/test.gram' });
  // 一条很强的搭配：前面是“我”时接“西环”
  writeGram(join(dir, 'wanxiang', 'test.gram'), { 我西环: Math.round(Math.log(1e9) * 10000) });
  for (const load of ['fd', 'buffer'] as const) {
    const engine = openEngine(dir, { gram: { load } });
    try {
      const d = engine.createDecoder();
      for (const p of splitKeys('woxihr').pairs) d.push(p);
      assert.equal(d.decode().text, '我西环');
      const pages = paginate(d.candidates(1));
      assert.equal(pages[0]![0]!.text, '西环');
    } finally {
      engine.close();
    }
  }
});

test('meta 里没有语法模型位置、或语法模型文件不在就报错', () => {
  const a = join(dir, 'no-meta');
  writeSysDict(join(a, 'sysdict.db'), { gramFile: null });
  assert.throws(() => openEngine(a), /gram_file/);
  const b = join(dir, 'no-file');
  writeSysDict(join(b, 'sysdict.db'), { gramFile: 'missing.gram' });
  assert.throws(() => openEngine(b), /ENOENT/);
});
