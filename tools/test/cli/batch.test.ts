// pnpm cli --keys：不进画面跑一串键，日志打到标准输出，也写进日志文件（tools/src/cli.ts）。

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { loadCertificate, setPassword, startServer } from '../../../server/src/net/index.ts';
import { openTestCore, PASSWORD } from '../../../server/test/net/fixtures.ts';

const cli = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));
const tc = openTestCore();
const server = await startServer({ core: tc.core, config: tc.config, port: 0, log: () => {} });
const dir = mkdtempSync(join(tmpdir(), 'cli-batch-'));
after(async () => {
  await server.close();
  tc.close();
  rmSync(dir, { recursive: true, force: true });
});

const run = (args: string[]) =>
  promisify(execFile)(process.execPath, [cli, '--url', `ws://127.0.0.1:${server.port}`, ...args], {
    env: { ...process.env, REMOTE_IME_PASSWORD: PASSWORD },
    timeout: 20_000,
  });

test('按完键、查完、打印文档就退出；日志同时写进文件', async () => {
  const log = join(dir, 'cli.log');
  const { stdout, stderr } = await run(['--log-file', log, '--keys', 'nihkwo C-a SPC RET', '--query', 'learned']);
  assert.match(stdout, /^已连接 /m);
  assert.match(stdout, /^SPC → \[你好\]·\|我/m);
  assert.match(stdout, /^RET → 上屏「你好我」/m);
  assert.match(stdout, /^\? learned\n {2}segId: s1/m);
  assert.match(stdout, /^文档："你好我"$/m);
  assert.match(stderr, /日志另写到 .*cli\.log/);
  const file = readFileSync(log, 'utf8');
  assert.match(file, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3} ==== pnpm cli 开始/m);
  assert.match(file, /^\S+ \S+ RET → 上屏「你好我」/m);
  assert.match(file, /^\S+ \S+ 文档："你好我"$/m);
});

test('--no-log-file 不写文件；密码错时报原因、退出码 1', async () => {
  const { stderr } = await run(['--no-log-file', '--keys', 'ni']);
  assert.doesNotMatch(stderr, /日志另写到/);
  await assert.rejects(
    promisify(execFile)(
      process.execPath,
      [cli, '--url', `ws://127.0.0.1:${server.port}`, '--no-log-file', '--keys', 'ni'],
      {
        env: { ...process.env, REMOTE_IME_PASSWORD: 'wrong-pw' },
        timeout: 20_000,
      },
    ),
    (err: { code?: number; stderr?: string }) => err.code === 1 && /登录失败/.test(err.stderr ?? ''),
  );
});

test('--help 列出全部参数、--keys 的写法、按键和查询，不连服务端', async () => {
  const { stdout } = await promisify(execFile)(process.execPath, [cli, '--help'], { timeout: 20_000 });
  for (const s of [
    '--url',
    '--no-context',
    '--app',
    '--log-file',
    '--no-log-file',
    '--keys',
    '--query',
    '<sleep:600>',
    'M-S-d',
    'C-q',
    'word <双拼编码|汉字>',
    'learned',
  ]) {
    assert.ok(stdout.includes(s), `说明里没有 ${s}`);
  }
});

test('--fingerprint：核对证书的指纹再登录；对不上就不连，退出码 1', async () => {
  const other = openTestCore();
  const password = 'long-enough-password';
  setPassword(other.core.store, password);
  const certificate = loadCertificate(dir);
  const lan = await startServer({ ...other, port: 0, remote: { port: 0, certificate }, log: () => {} });
  const { urls, port } = lan.remote!;
  const go = (fingerprint: string) =>
    promisify(execFile)(
      process.execPath,
      [
        cli,
        ...['--url', urls[0] ?? `wss://127.0.0.1:${port}`, '--fingerprint', fingerprint],
        ...['--no-log-file', '--keys', 'nihk RET'],
      ],
      { env: { ...process.env, REMOTE_IME_PASSWORD: password }, timeout: 20_000 },
    );
  try {
    assert.match((await go(certificate.fingerprint)).stdout, /^文档："你好"$/m);
    await assert.rejects(
      go('AB'.repeat(32)),
      (err: { code?: number; stderr?: string }) => err.code === 1 && /证书指纹对不上/.test(err.stderr ?? ''),
    );
  } finally {
    await lan.close();
    other.close();
  }
});
