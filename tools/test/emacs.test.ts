// Emacs 客户端（clients/emacs）的测试从这里跑，跟着 pnpm test 一起：
//
//   字节编译  ime.el 编译时不能有警告
//   标点表    ime.el 里的和服务端的一致
//   单元测试  clients/emacs/test/ime-test.el：假连接，只需要 emacs
//   端到端    起一个用小样本数据的服务端，再起一个 Emacs 跑 clients/emacs/test/ime-e2e-test.el；
//             还需要 websocket 包
//   终端      同样连真的服务端，但在伪终端里跑 emacs -nw（clients/emacs/test/ime-tty-test.el），试鼠标点、拖、滚，swiper，和旧的候选有没有清掉；
//             swiper 那一个还需要 swiper 包，没有就跳过；都需要 util-linux 的 script，macOS 自带的 script 参数不一样，所以只在 Linux 上跑
//
// 本机没有 emacs 或 websocket 包时跳过对应的测试。CI 里装好了，并设 REMOTE_IME_EMACS_E2E=1：
// 这时缺了算失败，不跳过。Emacs 用 -Q 启动再 (package-initialize)，用 package.el 或系统包装（elpa-websocket）的 websocket 都能找到。

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { startServer } from '../../server/src/net/index.ts';
import { fullWidth } from '../../server/src/segment/punct.ts';
import { openTestCore, PASSWORD } from '../../server/test/net/fixtures.ts';

const EMACS = process.env.EMACS ?? 'emacs';
const required = process.env.REMOTE_IME_EMACS_E2E === '1';
const clientDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'clients', 'emacs');
// -Q 不读 Debian/Ubuntu 的 site-start，系统包装的 elpa-* 不在 package-directory-list 里，自己加上
const INIT =
  '(progn (require (quote package))' +
  ' (dolist (d (list "/usr/share/emacs/site-lisp/elpa" "/usr/share/emacs/site-lisp/elpa-src"))' +
  ' (when (file-directory-p d) (add-to-list (quote package-directory-list) d)))' +
  ' (package-initialize))';

const hasEmacs = !spawnSync(EMACS, ['--version']).error;
const hasWebsocket =
  hasEmacs && spawnSync(EMACS, ['-Q', '--batch', '--eval', `(progn ${INIT} (require (quote websocket)))`]).status === 0;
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
        '--eval',
        INIT,
        '--eval',
        '(setq byte-compile-error-on-warn t)',
        '-f',
        'batch-byte-compile',
        join(dir, 'ime.el'),
      ]);
      assert.equal(code, 0, output);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('ERT 单元测试（假连接）', async () => {
    const { code, output } = await runEmacs([
      '-L',
      clientDir,
      '-l',
      join(clientDir, 'test', 'ime-test.el'),
      '-f',
      'ert-run-tests-batch-and-exit',
    ]);
    assert.equal(code, 0, output);
    assert.match(output, /Ran \d+ tests, \d+ results as expected, 0 unexpected/, output);
  });

  test(
    '连真的服务端：打字上屏、连着打两段、候选、中英文和 M-j、标点、英文候选、连按两次 C-g、断线重连接着编辑、断线时回车上屏',
    { skip: hasWebsocket ? false : '找不到 websocket 包' },
    async () => {
      const tc = openTestCore();
      const server = await startServer({ core: tc.core, config: tc.config, port: 0, log: () => {} });
      try {
        const { code, output } = await runEmacs(
          [
            '--eval',
            INIT,
            '-L',
            clientDir,
            '-l',
            join(clientDir, 'test', 'ime-e2e-test.el'),
            '-f',
            'ert-run-tests-batch-and-exit',
          ],
          { REMOTE_IME_TEST_URL: `ws://127.0.0.1:${server.port}`, REMOTE_IME_TEST_PASSWORD: PASSWORD },
        );
        assert.equal(code, 0, output);
        assert.match(output, /Ran 15 tests, 15 results as expected, 0 unexpected/, output);
      } finally {
        await server.close();
        tc.close();
      }
    },
  );

  test('标点表和服务端的一致', async () => {
    // 打印字符的编号，不打印字符：Emacs 按什么编码输出要看机器的 locale
    const { code, output } = await runEmacs([
      '-L',
      clientDir,
      '-l',
      'ime',
      '--eval',
      '(princ (json-serialize (vconcat (mapcar (lambda (e) (vconcat (list (vector (car e)))' +
        ' (mapcar (function vconcat) (if (consp (cdr e)) (cdr e) (list (cdr e)))))) ime--punct))))',
    ]);
    assert.equal(code, 0, output);
    const client = (JSON.parse(output) as number[][][]).map((row) => {
      const [ch, ...full] = row.map((codes) => String.fromCodePoint(...codes));
      return [ch!, full] as const;
    });
    const server = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).flatMap((ch) => {
      const open = fullWidth(ch, []);
      if (open === null) return [];
      const close = fullWidth(ch, [open])!; // 引号有左右两个
      return [[ch, open === close ? [open] : [open, close]] as const];
    });
    assert.deepEqual(new Map(client), new Map(server));
  });

  const ttySkip = !hasWebsocket ? '找不到 websocket 包' : process.platform !== 'linux' ? '只在 Linux 上跑' : false;
  test(
    '终端里（emacs -nw 加 xterm-mouse-mode）：有段时点鼠标先上屏再移光标，拖选，滚轮照常滚；在 swiper 的搜索框里打中文和标点，文件名保持半角；旧的候选不留在屏幕上',
    { skip: ttySkip },
    async () => {
      const tc = openTestCore();
      const server = await startServer({ core: tc.core, config: tc.config, port: 0, log: () => {} });
      const dir = mkdtempSync(join(tmpdir(), 'remote-ime-tty-'));
      const out = join(dir, 'result.txt');
      try {
        const args = [
          EMACS,
          '-Q',
          '-nw',
          '--eval',
          INIT,
          '-L',
          clientDir,
          '-L',
          join(clientDir, 'test'),
          '-l',
          'ime-tty-test',
          '--eval',
          '(run-with-timer 0.2 nil (function ime-tty-run))',
        ];
        const quoted = args.map((a) => `'${a.replaceAll("'", `'\\''`)}'`).join(' ');
        const p = spawn('script', ['-qec', `stty rows 24 cols 80; exec ${quoted}`, '/dev/null'], {
          env: {
            ...process.env,
            TERM: 'linux',
            LC_ALL: 'C.UTF-8',
            SHELL: '/bin/sh',
            REMOTE_IME_TEST_URL: `ws://127.0.0.1:${server.port}`,
            REMOTE_IME_TEST_PASSWORD: PASSWORD,
            REMOTE_IME_TEST_OUT: out,
          },
          stdio: ['pipe', 'pipe', 'inherit'],
        });
        let screen = '';
        p.stdout.on('data', (d) => (screen += d));
        const timer = setTimeout(() => p.kill('SIGKILL'), 40_000);
        const code = await new Promise((resolve) => p.on('close', resolve));
        clearTimeout(timer);
        const result = existsSync(out)
          ? readFileSync(out, 'utf8')
          : `没有结果，屏幕最后的内容：${JSON.stringify(screen.slice(-3000))}`;
        assert.match(result, /Ran 8 tests, 0 unexpected/, result);
        assert.equal(code, 0, result);
      } finally {
        rmSync(dir, { recursive: true, force: true });
        await server.close();
        tc.close();
      }
    },
  );
});
