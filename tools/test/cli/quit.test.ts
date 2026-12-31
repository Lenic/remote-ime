// 画面模式要真的终端才进得去，用 python3 的 pty 开一个：不管密码怎么给，按 C-c 都能退出。

import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, test } from 'node:test';
import { promisify } from 'node:util';

const CLI = resolve(import.meta.dirname, '../../src/cli.ts');
const noPython = spawnSync('python3', ['-c', 'import pty']).status !== 0;

/** 开终端跑 argv；屏幕上出现 waits 里的一个，就按对应的键。15 秒没退出算失败。 */
const PTY = `
import json, os, pty, select, signal, sys, time
argv, steps = json.loads(sys.argv[1]), json.loads(sys.argv[2])
pid, fd = pty.fork()
if pid == 0:
    os.execvp(argv[0], argv)
seen, end = b'', time.time() + 15
while time.time() < end:
    if select.select([fd], [], [], 0.1)[0]:
        try:
            seen += os.read(fd, 65536)
        except OSError:
            pass
    if steps and steps[0][0].encode() in seen:
        seen = b''
        os.write(fd, steps.pop(0)[1].encode())
    if os.waitpid(pid, os.WNOHANG)[0]:
        print('退出了' if not steps else '太早退出')
        sys.exit(0)
os.kill(pid, signal.SIGKILL)
print('没退出')
`;

async function run(password: string | undefined, steps: [string, string][]): Promise<string> {
  const env = { ...process.env };
  delete env.REMOTE_IME_PASSWORD;
  if (password) env.REMOTE_IME_PASSWORD = password;
  // 9 端口上没有服务端：能不能退出和连没连上无关
  const argv = [process.execPath, CLI, '--url', 'ws://127.0.0.1:9', '--no-log-file', '--receive', '测试手机'];
  const { stdout } = await promisify(execFile)('python3', ['-c', PTY, JSON.stringify(argv), JSON.stringify(steps)], {
    env,
  });
  return stdout.trim();
}

describe('命令行模拟客户端按 C-c 退出', { skip: noPython && '没有 python3' }, () => {
  const screen = '\x1b[?1049h';
  test('手动输的密码', async () => {
    const steps: [string, string][] = [
      ['的密码：', 'long-enough\r'],
      [screen, '\x03'],
    ];
    assert.equal(await run(undefined, steps), '退出了');
  });
  test('环境变量给的密码', async () => {
    assert.equal(await run('long-enough', [[screen, '\x03']]), '退出了');
  });
});
