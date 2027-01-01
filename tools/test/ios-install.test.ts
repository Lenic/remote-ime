// clients/ios/install.sh：账号从哪来、挑哪台 iPhone、没准备好时怎么说。xcodebuild、xcrun、security 都是假的，不真的编译和安装。

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const missing = ['bash', 'python3', 'openssl'].find((c) => spawnSync(c, ['--version']).error);

/** devicectl 列出的一台；real 是真的手机，不是模拟器。 */
const phone = (name: string, { real = true, connected = true } = {}) => ({
  identifier: `ID-${name}`,
  hardwareProperties: { deviceType: 'iPhone', reality: real ? 'physical' : 'simulated', udid: `UDID-${name}` },
  deviceProperties: { name },
  connectionProperties: { tunnelState: connected ? 'disconnected' : 'unavailable' },
});

/** 一张开发证书，team 是账号。 */
function certificate(dir: string, team: string): string {
  const key = join(dir, 'key.pem');
  const subject = `/CN=Apple Development: t (AAAAAAAAAA)/OU=${team}/O=t`;
  const args = ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-subj', subject, '-days', '2'];
  return execFileSync('openssl', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
}

test('装到 iPhone 上的脚本', { skip: missing ? `没有 ${missing}` : false }, (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'remote-ime-ios-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const d of ['Config', 'bin']) mkdirSync(join(dir, d));
  copyFileSync(join(root, 'clients/ios/install.sh'), join(dir, 'install.sh'));
  const fake = (name: string, body: string) => {
    writeFileSync(join(dir, 'bin', name), `#!/bin/bash\n${body}\n`);
    chmodSync(join(dir, 'bin', name), 0o755);
  };
  fake(
    'xcodebuild',
    `[ "$1" = -version ] && { cat "${dir}/xcode"; exit; }\necho "$@" >>"${dir}/calls"\ncat "${dir}/build-output"\n! grep -q error: "${dir}/build-output"`,
  );
  fake('xcrun', `if [ "$2" = list ]; then cp "${dir}/devices" "$5"; else echo "$@" >>"${dir}/calls"; fi`);
  fake('node', `[ ! -e "${dir}/no-data" ] || { echo 词库不在; exit 1; }\necho "node $@" >>"${dir}/calls"`);
  fake('security', `cat "${dir}/certificates"`);
  const set = (file: string, text: string) => writeFileSync(join(dir, file), text);
  const devices = (...list: ReturnType<typeof phone>[]) =>
    set('devices', JSON.stringify({ result: { devices: list } }));
  const run = (...args: string[]) => {
    set('calls', '');
    const env = { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}` };
    const r = spawnSync('bash', [join(dir, 'install.sh'), ...args], { encoding: 'utf8', env });
    return { status: r.status, output: r.stdout + r.stderr, calls: readFileSync(join(dir, 'calls'), 'utf8') };
  };
  const local = join(dir, 'Config/Local.xcconfig');

  set('xcode', 'Xcode 15.4\nBuild version 15F31d\n');
  set('certificates', '');
  set('build-output', 'ok\n');
  devices(phone('模拟器', { real: false }));
  let r = run();
  assert.equal(r.status, 1);
  assert.match(r.output, /要 Xcode 26 以上，现在是 Xcode 15\.4/);

  set('xcode', 'Xcode 27.3\nBuild version 27C47\n');
  r = run();
  assert.equal(r.status, 1);
  assert.match(r.output, /没有开发证书/);

  const [one, two] = [certificate(dir, 'TEAMAAAAAA'), certificate(dir, 'TEAMBBBBBB')];
  set('certificates', one + two);
  r = run();
  assert.equal(r.status, 1);
  assert.match(r.output, /有几个账号的证书：\nTEAMAAAAAA\nTEAMBBBBBB/);
  assert.ok(!existsSync(local));

  // 只有模拟器和以前连过的
  set('certificates', one + one);
  devices(phone('模拟器', { real: false }), phone('旧手机', { connected: false }));
  r = run();
  assert.equal(r.status, 1);
  assert.match(r.output, /没找到 iPhone/);
  assert.equal(readFileSync(local, 'utf8'), 'DEVELOPMENT_TEAM = TEAMAAAAAA\n');
  assert.equal(r.calls, '');

  // 几台都连着：要说是哪台
  devices(phone('甲 的 iPhone'), phone('乙'), phone('模拟器', { real: false }));
  r = run();
  assert.equal(r.status, 1);
  assert.match(r.output, /\.\/install\.sh "甲 的 iPhone"、\.\/install\.sh "乙"/);
  r = run('甲 的 iPhone');
  assert.equal(r.status, 0, r.output);
  assert.match(r.output, /装到：甲 的 iPhone\n[^]*装好了/);
  const [data, build, install] = r.calls.trim().split('\n');
  assert.equal(data, 'node Engine/build.mjs', '每次都重新做，装进去的引擎才是新的');
  assert.match(build!, /-destination id=UDID-甲 的 iPhone .*-allowProvisioningUpdates/);
  assert.match(install!, /^devicectl device install app --device UDID-甲 的 iPhone .*RemoteIme\.app$/);
  assert.equal(readFileSync(local, 'utf8'), 'DEVELOPMENT_TEAM = TEAMAAAAAA\n', '写过了不再写');

  // 手机自己转换的数据没做成：说原因，不编译
  set('no-data', '');
  r = run('乙');
  assert.equal(r.status, 1);
  assert.match(r.output, /词库不在\n.*pnpm data/);
  assert.equal(r.calls, '');
  rmSync(join(dir, 'no-data'));

  // 编译失败：说原因，不装
  set('build-output', '编译……\nerror: No Account for Team\nerror: No Account for Team\n');
  r = run('乙');
  assert.equal(r.status, 1);
  assert.equal(r.output.match(/No Account for Team/g)?.length, 1);
  assert.doesNotMatch(r.calls, /install app/);
});
