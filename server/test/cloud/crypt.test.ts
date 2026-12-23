// 上传前的加密（server/src/cloud/crypt.ts）。

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';

import { SALT_BYTES, Sealer, SealError } from '../../src/cloud/crypt.ts';

const text = Buffer.from('张三丰 喜欢');

test('同一个口令在两台电脑上（盐不同）互相打得开；密文里看不到原文，每次都不同', async () => {
  const a = new Sealer('correct horse battery', randomBytes(SALT_BYTES));
  const b = new Sealer('correct horse battery', randomBytes(SALT_BYTES));
  const file = await a.seal('x/1', text);
  assert.deepEqual(await b.open('x/1', file), text);
  assert.ok(!file.includes(text.subarray(0, 6)));
  assert.notDeepEqual(await a.seal('x/1', text), file);
});

test('口令不对、改过一个字节、换了名字、截断、不是我们的文件：都打不开', async () => {
  const a = new Sealer('correct horse battery', randomBytes(SALT_BYTES));
  const file = await a.seal('x/1', text);
  await assert.rejects(new Sealer('wrong horse battery', randomBytes(SALT_BYTES)).open('x/1', file), SealError);
  await assert.rejects(a.open('x/2', file), SealError);
  for (const at of [10, 30, 40, file.length - 1]) {
    const bad = Buffer.from(file);
    bad[at]! ^= 1;
    await assert.rejects(a.open('x/1', bad), SealError, `第 ${at} 字节`);
  }
  await assert.rejects(a.open('x/1', file.subarray(0, -1)), SealError);
  await assert.rejects(a.open('x/1', Buffer.from('hello')), /不是 remote-ime 加密的文件/);
  const newer = Buffer.from(file);
  newer[8] = 2;
  await assert.rejects(a.open('x/1', newer), /先更新服务端/);
});
