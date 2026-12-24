import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { encodeChars, Octagram, WANXIANG_GRAMMAR } from '../../src/engine/gram.ts';

import { tempDir, writeGram } from './fixtures.ts';

const { dir, cleanup } = tempDir();
after(cleanup);

// 值照 octagram：int(log(次数) * 10000)
const v = (count: number) => Math.round(Math.log(count) * 10000);
const ENTRIES = {
  我喜欢: v(1e6),
  我喜: v(2e5),
  喜欢$: v(5e8),
  天气好: v(3e6),
  气好: v(8e5),
};
const gramPath = join(dir, 'test.gram');
writeGram(gramPath, ENTRIES);

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);
const P = WANXIANG_GRAMMAR;

test('常用汉字编成两个字节，ASCII 一个字节', () => {
  assert.deepEqual(encodeChars(['我']), [0x62 + 0x40, 0x11]);
  assert.deepEqual(encodeChars(['$']), [0x24]);
  assert.deepEqual(encodeChars(['\u4e00']), [0xe1, 0x4e + 0x40]);
  // 不在常用区的字变长编码
  assert.equal(encodeChars(['😀'])[0]! & 0xe0, 0xe0);
});

for (const load of ['fd', 'buffer'] as const) {
  test(`查搭配分数（${load}）`, () => {
    // 页缓存只放 2 页，逼着按需读来回换页
    const g = new Octagram(gramPath, { load, cacheBytes: 128, pageBytes: 64 });
    try {
      // 前文“我”接“喜欢”：最长的匹配是“我喜欢”
      const [mid, rear] = g.query('我', '喜欢');
      near(mid, ENTRIES['我喜欢'] / 10000 + P.collocationPenalty);
      // 句尾：“喜欢$”的分数加句尾惩罚，比不在句尾的高就取它
      near(rear, ENTRIES['喜欢$'] / 10000 + P.rearPenalty);
      assert.ok(rear > mid);
      // 上下文从后往前截：“天”+“气好”和“气好”里取最高
      const [m2] = g.query('今天', '气好');
      near(m2, ENTRIES['天气好'] / 10000 + P.collocationPenalty);
      // 没有搭配
      assert.deepEqual(g.query('你', '好'), [P.nonCollocationPenalty, P.nonCollocationPenalty]);
      // 没有上下文
      assert.deepEqual(g.query('', '喜欢'), [P.nonCollocationPenalty, P.nonCollocationPenalty]);
    } finally {
      g.close();
    }
  });
}

test('不是语法模型的文件直接报错', () => {
  const bad = join(dir, 'bad.gram');
  writeFileSync(bad, Buffer.alloc(64));
  assert.throws(() => new Octagram(bad), /不是 octagram/);
});
