// macOS 客户端（clients/macos）的测试从这里跑，跟着 pnpm test 一起：
//
//   swift test  Swift 单元测试（假连接、手动拨的时钟），加上连真的服务端的测试：状态机的端到端测试、
//               候选条面板加载服务端的页面画候选。这里起一个用小样本数据的服务端，用环境变量把地址和密码交给 swift test。
//               状态机在 clients/core，和 iOS 客户端共用，它的测试也在这里跑
//
// 只在 macOS 上跑；没有 swift 时跳过。CI 的 macOS 任务设 REMOTE_IME_MACOS_E2E=1：这时缺了算失败，不跳过。
// 输入法装进系统以后在各个应用里的表现（截键、marked text、上屏）CI 测不了，要在真的 Mac 上试。

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { startServer } from '../../server/src/net/index.ts';
import { openTestCore, PASSWORD } from '../../server/test/net/fixtures.ts';

const required = process.env.REMOTE_IME_MACOS_E2E === '1';
const pkgDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'clients', 'macos');
const isMac = process.platform === 'darwin';
const hasSwift = isMac && !spawnSync('swift', ['--version']).error;
if (required && !hasSwift) throw new Error('找不到 swift（要在 macOS 上装 Xcode 或命令行工具）');

/** 异步跑一个命令（服务端在这个进程里，不能用 spawnSync 卡住它），返回退出码和全部输出。 */
function run(
  cmd: string,
  args: string[],
  env: Record<string, string> = {},
  cwd = pkgDir,
): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { cwd, env: { ...process.env, ...env } });
    let output = '';
    p.stdout.on('data', (d) => (output += d));
    p.stderr.on('data', (d) => (output += d));
    p.on('close', (code) => resolve({ code, output }));
  });
}

describe('macOS 客户端', { skip: hasSwift ? false : isMac ? '找不到 swift' : '不是 macOS' }, () => {
  test('swift test：单元测试、连真的服务端的端到端测试和候选条', { timeout: 15 * 60_000 }, async () => {
    const tc = openTestCore();
    const server = await startServer({ core: tc.core, config: tc.config, port: 0, log: () => {} });
    try {
      const env = { REMOTE_IME_TEST_URL: `ws://127.0.0.1:${server.port}`, REMOTE_IME_TEST_PASSWORD: PASSWORD };
      // 两个包一起编译；macOS 的测试里有量动画快慢的，等 core 的跑完再跑，免得抢机器
      const [core, build] = await Promise.all([
        run('swift', ['test'], env, join(pkgDir, '..', 'core')),
        run('swift', ['build', '--build-tests'], env),
      ]);
      assert.equal(core.code, 0, core.output);
      assert.equal(build.code, 0, build.output);
      const macos = await run('swift', ['test'], env);
      assert.equal(macos.code, 0, macos.output);
      const output = core.output + macos.output;
      // 端到端测试真的跑了，没有因为缺环境变量跳过
      assert.match(output, /E2ETests testAgainstRealServer\]' passed/, output);
      assert.doesNotMatch(output, /E2ETests testAgainstRealServer\]' skipped/, output);
      assert.match(output, /CandidatePanelTests testRendersCandidatesFromServerPage\]' passed/, output);
      assert.match(output, /SegmentInPanelTests testSegmentRow\]' passed/, output);
      assert.match(output, /BarFollowTests testStaysWhileTypingThenGlides\]' passed/, output);
      assert.match(output, /GlassPanelTests testGlassUnderBar\]' passed/, output);
      // CI 上有一台系统够新的：液态玻璃真的测到了，没有退回去
      if (process.env.REMOTE_IME_GLASS_E2E === '1') assert.match(output, /液态玻璃：这个系统和 SDK 有/, output);
      // 这个版本的系统读剪贴板时问不问，留在 CI 的日志里查
      for (const line of output.match(/^系统剪贴板.*$/gm) ?? []) console.log(line);
    } finally {
      await server.close();
      tc.close();
    }
  });

  // 只在 CI 上：要先跑过 build.sh，跑的时候屏幕上会闪候选条
  test(
    '--bar-test：每种样子都量得出数字',
    { skip: process.env.CI === 'true' ? false : '只在 CI 上跑', timeout: 3 * 60_000 },
    async () => {
      const tc = openTestCore();
      const server = await startServer({ core: tc.core, config: tc.config, port: 0, log: () => {} });
      try {
        // 命令行里的 -serverURL 只管这一次，不写进偏好设置
        const { code, output } = await run(join(pkgDir, 'build/RemoteIme.app/Contents/MacOS/RemoteIme'), [
          '-serverURL',
          `ws://127.0.0.1:${server.port}`,
          '--bar-test',
        ]);
        console.log(output);
        assert.equal(code, 0, output);
        assert.match(output, /^macOS \| \d+ \| \d+ \| [\d.]+% \| [\d.]+% \| /m);
        assert.match(output, /^液态玻璃 \| (\d+ \| |这里用不了玻璃)/m);
      } finally {
        await server.close();
        tc.close();
      }
    },
  );
});
