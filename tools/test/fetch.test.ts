import type { AddressInfo } from 'node:net';

import type { DataFile } from '../src/wanxiang.ts';

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';

import { checkFiles, fetchFiles, formatSize, sha256File } from '../src/fetch.ts';

// 本机起一个 HTTP 服务充当下载源，不连外网
const bodies: Record<string, string> = {
  '/a.txt': 'hello\n',
  '/b.txt': '万象\n',
};
let requests: string[] = [];
const server = createServer((req, res) => {
  requests.push(req.url ?? '');
  if (req.url === '/cut.txt') {
    // 说好 100 字节，只给 4 个就断开
    res.writeHead(200, { 'content-length': '100' });
    res.write('half', () => res.destroy());
    return;
  }
  const body = bodies[req.url ?? ''];
  if (body === undefined) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200).end(body);
});
let base = '';
before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

const tmp = mkdtempSync(join(tmpdir(), 'remote-ime-fetch-'));
after(() => rmSync(tmp, { recursive: true, force: true }));
let dir = '';
let n = 0;
beforeEach(() => {
  dir = join(tmp, String(n++));
  requests = [];
});

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const file = (path: string, override: Partial<DataFile> = {}): DataFile => {
  const body = bodies[path] ?? '';
  return { name: path.slice(1), url: base + path, sha256: sha(body), size: Buffer.byteLength(body), ...override };
};

test('下载清单里的文件，校验通过后放进目录', async () => {
  const files = [file('/a.txt'), file('/b.txt')];
  const r = await fetchFiles(files, dir);
  assert.deepEqual(r, { downloaded: ['a.txt', 'b.txt'], kept: [], changed: [] });
  assert.equal(readFileSync(join(dir, 'b.txt'), 'utf8'), '万象\n');
  assert.deepEqual(await checkFiles(files, dir), []);
});

test('已有且哈希对得上的文件不重下', async () => {
  const files = [file('/a.txt'), file('/b.txt')];
  await fetchFiles(files, dir);
  requests = [];
  const r = await fetchFiles(files, dir);
  assert.deepEqual(r, { downloaded: [], kept: ['a.txt', 'b.txt'], changed: [] });
  assert.deepEqual(requests, []);
});

test('已有但内容不对的文件重新下载', async () => {
  const files = [file('/a.txt')];
  await fetchFiles(files, dir);
  writeFileSync(join(dir, 'a.txt'), 'tampered');
  assert.deepEqual(await checkFiles(files, dir), ['a.txt']);
  const r = await fetchFiles(files, dir);
  assert.deepEqual(r.downloaded, ['a.txt']);
  assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'hello\n');
});

test('哈希对不上时报错，不留文件也不留 .part', async () => {
  const files = [file('/a.txt', { sha256: sha('something else') })];
  await assert.rejects(fetchFiles(files, dir), /a\.txt 和固定版本不一致/);
  assert.ok(!existsSync(join(dir, 'a.txt')));
  assert.ok(!existsSync(join(dir, 'a.txt.part')));
});

test('大小对不上时报错', async () => {
  await assert.rejects(fetchFiles([file('/a.txt', { size: 999 })], dir), /下载到 6 字节/);
});

test('HTTP 出错时报错，说明是哪个文件、哪个地址，不留文件', async () => {
  await assert.rejects(
    fetchFiles([file('/missing.txt')], dir),
    /下载 missing\.txt 没成功：HTTP 404.*\n.*\/missing\.txt/,
  );
  assert.ok(!existsSync(join(dir, 'missing.txt.part')));
});

test('下到一半断了时报错，不留文件', async () => {
  await assert.rejects(fetchFiles([file('/cut.txt')], dir), /下载 cut\.txt 没成功：/);
  assert.ok(!existsSync(join(dir, 'cut.txt')));
  assert.ok(!existsSync(join(dir, 'cut.txt.part')));
});

test('以前固定过的版本接着用，不重下', async () => {
  const old = file('/a.txt');
  await fetchFiles([old], dir);
  requests = [];
  // 固定版本换成了新的，硬盘上还是旧的
  const files = [file('/a.txt', { sha256: sha('newer'), olderSha256: [old.sha256] })];
  assert.deepEqual(await checkFiles(files, dir), []);
  assert.deepEqual(await fetchFiles(files, dir), { downloaded: [], kept: ['a.txt'], changed: [] });
  assert.deepEqual(requests, []);
});

test('上游换过的文件：检查过能用就收下，再跑不重下', async () => {
  const checked: string[] = [];
  const files = [
    file('/a.txt', {
      sha256: sha('pinned'),
      size: 6000,
      acceptChanged: (p) => void checked.push(readFileSync(p, 'utf8')),
    }),
  ];
  const changed = [{ name: 'a.txt', sha256: sha('hello\n') }];
  assert.deepEqual(await fetchFiles(files, dir), { downloaded: ['a.txt'], kept: [], changed });
  assert.deepEqual(checked, ['hello\n']);
  assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'hello\n');
  assert.deepEqual(await checkFiles(files, dir), []);

  requests = [];
  assert.deepEqual(await fetchFiles(files, dir), { downloaded: [], kept: ['a.txt'], changed });
  assert.deepEqual(requests, []);

  // 收下以后坏了的，认得出来，重新下载
  writeFileSync(join(dir, 'a.txt'), 'hell');
  assert.deepEqual(await checkFiles(files, dir), ['a.txt']);
  assert.deepEqual((await fetchFiles(files, dir)).downloaded, ['a.txt']);

  // 后来固定到了这一份：照用，不再算换过的
  assert.deepEqual(await fetchFiles([file('/a.txt')], dir), { downloaded: [], kept: ['a.txt'], changed: [] });
});

test('上游换过的文件检查不过时报错，原来的文件不动', async () => {
  const files = [
    file('/a.txt', {
      sha256: sha('pinned'),
      acceptChanged: () => {
        throw new Error('读不懂');
      },
    }),
  ];
  mkdirSync(dir);
  writeFileSync(join(dir, 'a.txt'), 'before');
  await assert.rejects(fetchFiles(files, dir), /a\.txt 和固定版本不一致，而且不能用：读不懂/);
  assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'before');
  assert.ok(!existsSync(join(dir, 'a.txt.part')));
  assert.ok(!existsSync(join(dir, 'a.txt.sha256')));
});

test('缺文件时 checkFiles 列出来', async () => {
  assert.deepEqual(await checkFiles([file('/a.txt')], dir), ['a.txt']);
  assert.equal(await sha256File(join(dir, 'nope')), null);
});

test('formatSize', () => {
  assert.equal(formatSize(383924268), '366.1 MB');
  assert.equal(formatSize(8189), '8.0 KB');
  assert.equal(formatSize(12), '12 B');
});
