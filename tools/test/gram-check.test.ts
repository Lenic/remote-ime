import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { tempDir, writeGram } from '../../server/test/engine/fixtures.ts';
import { checkGram, PROBES } from '../src/gram-check.ts';
import { GRAM_FILE, WANXIANG_FILES } from '../src/wanxiang.ts';

const { dir, cleanup } = tempDir();
after(cleanup);

const gram = (name: string, probes: typeof PROBES): string => {
  const path = join(dir, name);
  writeGram(path, Object.fromEntries([...probes.map(([c, w]) => [c + w, 180000]), ['别的', 1]]));
  return path;
};

test('能用的语法模型：格式对，常用搭配查得到，缺几个也行', () => {
  checkGram(gram('all.gram', PROBES));
  checkGram(gram('half.gram', PROBES.slice(PROBES.length / 2)));
});

test('没下全的不收', () => {
  const data = readFileSync(gram('full.gram', PROBES));
  const cut = join(dir, 'cut.gram');
  writeFileSync(cut, data.subarray(0, data.length - 4));
  assert.throws(() => checkGram(cut), /不完整/);
});

test('不是语法模型的不收，比如代理给的网页', () => {
  const html = join(dir, 'page.gram');
  writeFileSync(html, '<!doctype html><title>请先登录</title><p>这是网络登录页，不是要下载的文件</p>');
  assert.throws(() => checkGram(html), /不是 octagram/);
  writeFileSync(html, '');
  assert.throws(() => checkGram(html), /太短/);
});

test('常用搭配大多查不到的不收', () => {
  assert.throws(() => checkGram(gram('few.gram', PROBES.slice(0, 2))), /查不到常用搭配（10 个里只有 2 个）/);
});

test('清单里只有语法模型允许和固定版本不一致', () => {
  assert.deepEqual(
    WANXIANG_FILES.filter((f) => f.acceptChanged).map((f) => f.name),
    [GRAM_FILE],
  );
});
