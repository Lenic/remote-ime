// S3 客户端（server/src/cloud/s3.ts）：签名、存取列删、出错时说得出原因。

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';

import { S3, S3Error, signRequest } from '../../src/cloud/s3.ts';

import { FakeR2 } from './fake-r2.ts';

test('签名和 AWS 文档里的例子一致', () => {
  // https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html
  const target = {
    endpoint: 'https://examplebucket.s3.amazonaws.com',
    bucket: '',
    accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
    secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  };
  const now = new Date('2013-05-24T00:00:00Z');
  const signature = (method: string, path: string, body: string, extra?: Record<string, string>) =>
    /Signature=(\w+)$/.exec(
      signRequest(target, method, new URL(path, target.endpoint), body, now, extra, 'us-east-1').authorization!,
    )![1];
  assert.equal(
    signature('GET', '/test.txt', '', { range: 'bytes=0-9' }),
    'f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
  );
  assert.equal(
    signature('GET', '/?max-keys=2&prefix=J', ''),
    '34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7',
  );
  assert.equal(
    signature('PUT', '/test%24file.text', 'Welcome to Amazon S3.', {
      date: 'Fri, 24 May 2013 00:00:00 GMT',
      'x-amz-storage-class': 'REDUCED_REDUNDANCY',
    }),
    '98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd',
  );
});

describe('对着假的 R2', () => {
  let r2: FakeR2;
  let s3: S3;
  before(async () => {
    r2 = await FakeR2.start();
  });
  after(() => r2.stop());
  beforeEach(() => {
    r2.objects.clear();
    r2.fail = null;
    s3 = new S3(r2.target);
  });

  test('存、取、列、删；没有的是 null；一页装不下时接着列', async () => {
    const body = Buffer.from([0, 255, 1, 2]);
    const etag = await s3.put("a/b c+d'(1)", body);
    assert.deepEqual(await s3.get("a/b c+d'(1)"), { body, etag });
    assert.equal(await s3.get('a/none'), null);
    for (let i = 0; i < 7; i++) await s3.put(`p/${i}`, Buffer.alloc(i));
    r2.pageSize = 3;
    const got = await s3.list('p/');
    r2.pageSize = 1000;
    assert.deepEqual(
      got.map((o) => [o.key, o.size]),
      Array.from({ length: 7 }, (_, i) => [`p/${i}`, i]),
    );
    assert.ok(Math.abs(got[0]!.at - Date.now()) < 5000);
    assert.equal((await s3.list("a/b c+d'"))[0]!.etag, etag);
    await s3.delete('p/3');
    assert.ok(!r2.objects.has('p/3'));
  });

  test('对象太大：读到上限就停，不会整个读进内存', async () => {
    await s3.put('big', Buffer.alloc(300_000));
    assert.equal((await s3.get('big', 300_000))!.body.length, 300_000);
    await assert.rejects(s3.get('big', 299_999), (e) => e instanceof S3Error && e.code === 'TooLarge');
  });

  test('先看云上的再写：不是想的那个就不写', async () => {
    const first = await s3.put('k', Buffer.from('1'), null);
    const taken = (e: unknown) => e instanceof S3Error && e.status === 412;
    await assert.rejects(s3.put('k', Buffer.from('2'), null), taken);
    const second = await s3.put('k', Buffer.from('2'), first);
    await assert.rejects(s3.put('k', Buffer.from('3'), first), taken);
    assert.equal((await s3.get('k'))!.body.toString(), '2');
    assert.equal((await s3.get('k'))!.etag, second);
  });

  test('出错时说得出该看哪里', async () => {
    const fails = (s: S3, re: RegExp, status: number) =>
      assert.rejects(s.list(''), (e) => e instanceof S3Error && re.test(e.message) && e.status === status);
    await fails(new S3({ ...r2.target, accessKeyId: 'other' }), /密钥.*填错/, 403);
    await fails(new S3({ ...r2.target, secretAccessKey: 'other' }), /密钥.*填错/, 403);
    await fails(new S3({ ...r2.target, bucket: 'other' }), /没有这个存储桶/, 404);
    await assert.rejects(new S3({ ...r2.target, bucket: 'other' }).get('x'), /没有这个存储桶/, '不能当成没有这个对象');
    r2.fail = () => [403, 'AccessDenied'];
    await fails(s3, /没有权限/, 403);
    r2.fail = () => [503, 'SlowDown'];
    await fails(s3, /503 SlowDown/, 503);
    r2.fail = () => 'drop';
    await fails(s3, /连不上 R2/, 0);
    await fails(new S3({ ...r2.target, endpoint: 'http://127.0.0.1:9999' }), /连不上 R2（ECONNREFUSED）/, 0);
  });

  test('一直不回应：到时间就放弃', async () => {
    const hang = (_: unknown, init?: RequestInit) =>
      new Promise<Response>((_ok, fail) => init!.signal!.addEventListener('abort', () => fail(init!.signal!.reason)));
    await assert.rejects(new S3(r2.target, { fetch: hang as typeof fetch, timeoutMs: 20 }).list(''), /太久没有回应/);
  });
});
