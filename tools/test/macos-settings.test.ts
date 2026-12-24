// macOS 客户端的服务端密码存在偏好设置里：重新编译（程序内容变了）以后照样读得到，不碰钥匙串。
// 以前存在钥匙串里，重新编译后系统弹框等人输入，和输入法互相等，整个键盘卡死（clients/macos/README.md 1.4 节）。
//
// 会改这个用户的偏好设置，所以只在 CI 的 macOS 任务里跑（REMOTE_IME_MACOS_E2E=1 而且 CI=true）。
// 要先跑过 clients/macos/build.sh。

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const enabled = process.platform === 'darwin' && process.env.REMOTE_IME_MACOS_E2E === '1' && process.env.CI === 'true';
const built = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'clients', 'macos', 'build', 'RemoteIme.app');
const DOMAIN = 'com.github.lenic.inputmethod.RemoteIme';
const PLIST = join(homedir(), 'Library', 'Preferences', `${DOMAIN}.plist`);

function ok(cmd: string, args: string[], input?: string): string {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 30_000, input });
  assert.equal(r.error, undefined, `${cmd} ${args.join(' ')}：${r.error?.message}`);
  assert.equal(r.status, 0, `${cmd} ${args.join(' ')}\n${r.stdout}${r.stderr}`);
  return r.stdout + r.stderr;
}

describe('macOS 客户端的服务端密码', { skip: enabled ? false : '只在 CI 的 macOS 任务里跑' }, () => {
  const dir = enabled ? mkdtempSync(join(tmpdir(), 'remote-ime-settings-')) : '';
  const bin = (app: string) => join(app, 'Contents', 'MacOS', 'RemoteIme');
  // 和输入法一样经系统读，不直接读文件：系统什么时候把偏好设置写进文件没有准数，机器忙时会超过 10 秒
  const stored = () =>
    JSON.parse(
      ok('plutil', ['-extract', 'serverPasswords', 'json', '-o', '-', '-'], ok('defaults', ['export', DOMAIN, '-'])),
    );

  after(() => {
    if (!enabled) return;
    spawnSync('defaults', ['delete', DOMAIN]);
    rmSync(dir, { recursive: true, force: true });
  });

  test('一个地址一个密码，重新编译的程序接着用同一份，文件只有自己能读', async () => {
    ok(bin(built), ['--set-password'], 'secret-1\n');
    // 改一点内容再签名：等于重新编译了一次
    const rebuilt = join(dir, 'RemoteIme.app');
    cpSync(built, rebuilt, { recursive: true });
    writeFileSync(join(rebuilt, 'Contents', 'Resources', 'build-id.txt'), 'rebuilt');
    ok('codesign', ['--force', '--sign', '-', rebuilt]);
    ok(bin(rebuilt), ['--set-server', 'ws://127.0.0.1:9']);
    ok(bin(rebuilt), ['--set-password'], 'secret-2\n');
    assert.deepEqual(stored(), { 'ws://127.0.0.1:17321': 'secret-1', 'ws://127.0.0.1:9': 'secret-2' });
    // 文件过一会儿才有
    for (let i = 0; i < 150 && !existsSync(PLIST); i++) await new Promise((r) => setTimeout(r, 200));
    assert.equal((statSync(PLIST).mode & 0o777).toString(8), '600');
  });

  test('程序里没有钥匙串调用', () => {
    const symbols = ok('nm', ['-u', bin(built)]);
    assert.match(symbols, /_OBJC_CLASS_\$_/, '列得出引用的符号');
    assert.doesNotMatch(symbols, /_SecItem|_SecKeychain/);
  });
});
