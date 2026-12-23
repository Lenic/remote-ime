// Emacs 客户端（clients/emacs）的测试从这里跑，跟着 pnpm test 一起：
//
//   字节编译  ime.el 编译时不能有警告
//   单元测试  clients/emacs/test/ime-test.el：假连接，只需要 emacs
//   端到端    起一个用小样本数据的服务端，再起一个 Emacs 跑 clients/emacs/test/ime-e2e-test.el；
//             还需要 websocket 包
//
// 本机没有 emacs 或 websocket 包时跳过对应的测试。CI 里装好了，并设 REMOTE_IME_EMACS_E2E=1：
// 这时缺了算失败，不跳过。Emacs 用 -Q 启动再 (package-initialize)，用 package.el 或系统包装（elpa-websocket）的 websocket 都能找到。

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { startServer } from '../../server/src/net/index.ts';
import { openTestCore, PASSWORD } from '../../server/test/net/fixtures.ts';

const EMACS = process.env.EMACS ?? 'emacs';
const required = process.env.REMOTE_IME_EMACS_E2E === '1';
const clientDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'clients', 'emacs');
// -Q 不读 Debian/Ubuntu 的 site-start，系统包装的 elpa-* 不在 package-directory-list 里，自己加上
const INIT = '(progn (require (quote package))'
  + ' (dolist (d (list "/usr/share/emacs/site-lisp/elpa" "/usr/share/emacs/site-lisp/elpa-src"))'
  + ' (when (file-directory-p d) (add-to-list (quote package-directory-list) d)))'
  + ' (package-initialize))';

const hasEmacs = !spawnSync(EMACS, ['--version']).error;
const hasWebsocket = hasEmacs
  && spawnSync(EMACS, ['-Q', '--batch', '--eval', `(progn ${INIT} (require (quote websocket)))`]).status === 0;
if (required && !hasEmacs) throw new Error(`找不到 ${EMACS}`);
if (required && !hasWebsocket) throw new Error('Emacs 找不到 websocket 包');

/** 异步跑 Emacs（服务端在这个进程里，不能用 spawnSync 卡住它），返回退出码和全部输出。 */
function runEmacs(args: string[], env: Record<string, string> = {}): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve) => {
    const p = spawn(EMACS, ['-Q', '--batch', ...args], { env: { ...process.env, ...env } });
    let output = '';
    p.stdout.on('data', (d) => (output += d));
    p.stderr.on('data', (d) => (output += d));
    p.on('close', (code) => resolve({ code, output }));
  });
}

describe('Emacs 客户端', { skip: hasEmacs ? false : `找不到 ${EMACS}` }, () => {
  test('ime.el 字节编译没有警告', async () => {
    // 编译到临时目录，不在仓库里留 .elc
    const dir = mkdtempSync(join(tmpdir(), 'remote-ime-elc-'));
    try {
      cpSync(join(clientDir, 'ime.el'), join(dir, 'ime.el'));
      const { code, output } = await runEmacs([
        '--eval', INIT, '--eval', '(setq byte-compile-error-on-warn t)', '-f', 'batch-byte-compile', join(dir, 'ime.el'),
      ]);
      assert.equal(code, 0, output);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('ERT 单元测试（假连接）', async () => {
    const { code, output } = await runEmacs([
      '-L', clientDir, '-l', join(clientDir, 'test', 'ime-test.el'), '-f', 'ert-run-tests-batch-and-exit',
    ]);
    assert.equal(code, 0, output);
    assert.match(output, /Ran \d+ tests, \d+ results as expected, 0 unexpected/, output);
  });

  test('连真的服务端：打字上屏、连着打两段、候选、中英文和 M-j、英文候选、连按两次 C-g、断线重连接着编辑、断线时回车上屏', { skip: hasWebsocket ? false : '找不到 websocket 包' }, async () => {
    const tc = openTestCore();
    const server = await startServer({ core: tc.core, config: tc.config, port: 0, log: () => {} });
    try {
      const { code, output } = await runEmacs(
        ['--eval', INIT, '-L', clientDir, '-l', join(clientDir, 'test', 'ime-e2e-test.el'), '-f', 'ert-run-tests-batch-and-exit'],
        { REMOTE_IME_TEST_URL: `ws://127.0.0.1:${server.port}`, REMOTE_IME_TEST_PASSWORD: PASSWORD },
      );
      assert.equal(code, 0, output);
      assert.match(output, /Ran 9 tests, 9 results as expected, 0 unexpected/, output);
    } finally {
      await server.close();
      tc.close();
    }
  });
});
