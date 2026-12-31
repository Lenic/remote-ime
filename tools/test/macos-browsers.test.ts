// macOS 客户端按域名定中英：开 GitHub 的 macOS 机器自带的浏览器，看读不读得到现在的网站
//（clients/macos/Tests/RemoteImeAXTests）。会开浏览器、按键盘，所以只在 CI 上跑。

import type { AddressInfo } from 'node:net';

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const pkgDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'clients', 'macos');
const run = process.env.REMOTE_IME_MACOS_E2E === '1' && process.platform === 'darwin';

describe('真的浏览器里读得到现在的网站', { skip: run ? false : '只在 CI 的 macOS 机器上跑' }, () => {
  const page = '<!doctype html><meta charset="utf-8"><title>试</title><textarea autofocus rows="5"></textarea>';
  // 远程打字的那个框（server/web/settings/typing.tsx）：不能编辑，靠 id 找它在屏幕哪里
  const box =
    '<!doctype html><meta charset="utf-8"><title>框</title><body style="margin:0;padding:50px 0 0 80px">' +
    '<div id="typing-box" role="application" aria-label="打字的框" tabindex="0" style="width:300px;height:40px">字</div>' +
    '<script>document.getElementById("typing-box").focus()</script>';
  const web = createServer((req, res) =>
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(req.url === '/box' ? box : page),
  );
  let dir = '';

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'remote-ime-pages-'));
    await new Promise<void>((resolve) => web.listen(0, resolve));
    const build = spawnSync('swift', ['build', '--build-tests'], { cwd: pkgDir, encoding: 'utf8' });
    assert.equal(build.status, 0, build.stdout + build.stderr);
  });
  after(() => {
    web.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // 一个浏览器跑一次，一个卡住了别的照样试
  for (const name of ['Safari', 'Chrome', 'Edge', 'Firefox']) {
    test(name, async () => {
      const log = join(dir, name);
      writeFileSync(log, '');
      const p = spawn('swift', ['test', '--skip-build', '--filter', `BrowserPagesTests/test${name}$`], {
        cwd: pkgDir,
        env: {
          ...process.env,
          REMOTE_IME_PAGES_PORT: String((web.address() as AddressInfo).port),
          REMOTE_IME_PAGES_LOG: log,
        },
      });
      // 每一步在 swift 里各有时限，加起来不到 4 分钟；这里只管整个卡死
      const timer = setTimeout(() => {
        // swift 起的 xctest 不会跟着它一起结束
        spawnSync('pkill', ['-9', 'xctest']);
        p.kill('SIGKILL');
      }, 240_000);
      let output = '';
      p.stdout.on('data', (d) => (output += d));
      p.stderr.on('data', (d) => (output += d));
      const code = await new Promise((resolve) => p.on('exit', resolve));
      clearTimeout(timer);
      const lines = readFileSync(log, 'utf8');
      console.log(lines);
      assert.equal(code, 0, lines + output);
      assert.match(output, /' passed/, output);
    });
  }
});
