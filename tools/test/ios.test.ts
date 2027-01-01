// iOS 客户端（clients/ios）的测试从这里跑，跟着 pnpm test 一起。起一个用小样本数据的服务端，开局域网那个加密的端口，
// 用环境变量把地址、密码、证书指纹交给 Swift 的测试：
//
//   swift test       不碰 UIKit 的部分，在 Mac 上直接跑：按指纹连接、没连上时排着的键、共用文件夹、量的数字
//   xcodebuild test  再加上键盘的界面，在 iOS 模拟器里跑。慢，要 REMOTE_IME_IOS_SIMULATOR=1 才跑（CI 上开着）
//
// 只在 macOS 上跑；没有 swift 时跳过。CI 的 iOS 任务设 REMOTE_IME_IOS_E2E=1：这时缺了算失败，不跳过。
// 模拟器不管本地网络权限，也不会自己锁屏，键盘装进系统以后的样子要在真的 iPhone 上试（clients/ios/README.md）。

import type { TypingRequest, TypingState } from '../../server/src/net/api-types.ts';
import type { ImeServer } from '../../server/src/net/index.ts';

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

import { loadCertificate, setPassword, startServer } from '../../server/src/net/index.ts';
import { tempDir } from '../../server/test/engine/fixtures.ts';
import { openTestCore, typingSocket, webLogin } from '../../server/test/net/fixtures.ts';

const required = process.env.REMOTE_IME_IOS_E2E === '1';
const kit = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'clients', 'ios', 'Kit');
const isMac = process.platform === 'darwin';
// 只有命令行工具时没有 XCTest，所以看的是 xcodebuild
const hasXcode = isMac && spawnSync('xcodebuild', ['-version']).status === 0;
if (required && !hasXcode) throw new Error('找不到能用的 Xcode');
const simulator = process.env.REMOTE_IME_IOS_SIMULATOR === '1';
const PASSWORD = 'long-enough-password';
/** RealServerTests 里自己转换的那台手机 */
const PHONE = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

function run(
  cmd: string,
  args: string[],
  env: Record<string, string>,
): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { cwd: kit, env: { ...process.env, ...env } });
    let output = '';
    p.stdout.on('data', (d) => (output += d));
    p.stderr.on('data', (d) => (output += d));
    p.on('close', (code) => resolve({ code, output }));
  });
}

/** 挑一台现成的 iPhone 模拟器，系统最新的。 */
function pickSimulator(): string {
  const r = spawnSync('xcrun', ['simctl', 'list', 'devices', 'available', '-j'], { encoding: 'utf8' });
  const { devices } = JSON.parse(r.stdout) as { devices: Record<string, { name: string; udid: string }[]> };
  const version = (runtime: string) => (/iOS-(\d+)-(\d+)/.exec(runtime) ?? []).slice(1).map(Number);
  const found = Object.entries(devices)
    .filter(([runtime]) => version(runtime).length)
    .toSorted(([a], [b]) => version(b)[0]! - version(a)[0]! || version(b)[1]! - version(a)[1]!)
    .flatMap(([, list]) => list)
    .find((d) => d.name.startsWith('iPhone'));
  assert.ok(found, `没有 iPhone 模拟器：在 Xcode > Settings > Components 里下载一个 iOS\n${r.stderr}`);
  return found.udid;
}

/**
 * 扮演远程打字的网页：名字是“测试手机”开头的设备一连上，就选它、按几个键、离开。每台只打一次。
 * 和真的网页一样，断了就重连：编译时机器太忙，这边几秒没回 ping，服务端会当它走了（typing.ts）。
 */
async function typeToPhones(port: number): Promise<() => void> {
  const cookie = await webLogin(port, PASSWORD);
  const done = new Set<string>();
  let ws: ReturnType<typeof typingSocket>;
  let stopped = false;
  const connect = () => {
    ws = typingSocket(port, cookie);
    const send = (m: TypingRequest) => ws.send(JSON.stringify(m));
    ws.on('message', (data) => {
      const { devices } = JSON.parse((data as Buffer).toString()) as TypingState;
      const phone = devices.find((d) => d.online && d.name.startsWith('测试手机') && !done.has(d.id));
      if (!phone) return;
      done.add(phone.id);
      send({ type: 'choose', id: phone.id });
      send({ type: 'focus' });
      // 你好、上屏、换行、切成英文打 a、切回来打“我”，没上屏就离开
      const keys = ['n', 'i', 'h', 'k', 'RET', 'RET', 'C-\\', 'a', 'C-\\', 'w', 'o'];
      keys.forEach((key, i) => send({ type: 'key', key, at: 1000 + i * 100 }));
      send({ type: 'blur' });
    });
    ws.on('close', () => {
      if (!stopped) connect();
    });
    return once(ws, 'open');
  };
  await connect();
  return () => {
    stopped = true;
    ws.terminate();
  };
}

describe('iOS 客户端', { skip: hasXcode ? false : isMac ? '没有能用的 Xcode' : '不是 macOS' }, () => {
  const t = tempDir();
  const tc = openTestCore();
  let server: ImeServer;
  let env: Record<string, string>;
  let stopTyping: () => void;
  before(async () => {
    setPassword(tc.core.store, PASSWORD);
    const certificate = loadCertificate(t.dir);
    server = await startServer({
      core: tc.core,
      config: tc.config,
      port: 0,
      remote: { port: 0, certificate },
      log: () => {},
    });
    stopTyping = await typeToPhones(server.port);
    env = {
      REMOTE_IME_TEST_WSS: server.remote!.urls[0] ?? `wss://127.0.0.1:${server.remote!.port}`,
      REMOTE_IME_TEST_PASSWORD: PASSWORD,
      REMOTE_IME_TEST_FINGERPRINT: certificate.fingerprint,
    };
  });
  after(async () => {
    stopTyping();
    await server.close();
    tc.close();
    t.cleanup();
  });

  /** 连真的服务端的那几个真的跑了，没有跳过。 */
  const ran = (output: string, ...names: string[]) => {
    for (const name of names) assert.match(output, new RegExp(`${name}\\]?'? passed`), output);
    for (const line of output.match(/^(urlSession|network)：.*$/gm) ?? []) console.log(line);
  };

  test('swift test：按指纹连真的服务端、键盘引擎', { timeout: 10 * 60_000 }, async () => {
    const { code, output } = await run('swift', ['test'], env);
    assert.equal(code, 0, output);
    ran(output, 'RealServerTests testComputers', 'RealServerTests testTyping', 'RealServerTests testReceiving');
    // 手机自己转换的数据不进仓库，做过（clients/ios/Engine/build.mjs）才跑得了
    if (!existsSync(join(kit, '../Keyboard/Local/engine.js'))) return;
    ran(output, 'RealServerTests testPhoneThenComputer');
    assert.ok(
      tc.core.store.peers.some((p) => p.id === PHONE),
      '手机学的交到了电脑上',
    );
    assert.match(gunzipSync(tc.core.store.peerData(PHONE)).toString(), /你好/, '手机上学的你好');
  });

  test(
    '模拟器：键盘的界面，从按键打到上屏',
    { skip: simulator ? false : '要 REMOTE_IME_IOS_SIMULATOR=1', timeout: 30 * 60_000 },
    async () => {
      const shots = process.env.REMOTE_IME_SCREENSHOT_DIR ?? '';
      if (shots) mkdirSync(shots, { recursive: true });
      // 加了 TEST_RUNNER_ 的环境变量，xcodebuild 去掉前缀交给模拟器里的测试
      const forward = { ...env, REMOTE_IME_SCREENSHOT_DIR: shots };
      const id = pickSimulator();
      const args = ['-scheme', 'Kit-Package', '-destination', `id=${id}`, '-derivedDataPath', '.build/ios'];
      // CI 的机器慢：一边编译一边启动模拟器再测，什么都不做的测试也要半分钟，连接跟着超时。所以一样一样来
      const boot = await run('xcrun', ['simctl', 'bootstatus', id, '-b'], {});
      assert.equal(boot.code, 0, boot.output);
      const build = await run('xcodebuild', ['build-for-testing', ...args], {});
      assert.equal(build.code, 0, build.output);
      // 刚启动的模拟器还是会卡一阵，CI 上没过的那几条单独再试，最多三次；本机不重试，时好时坏的才看得出来
      const retry = process.env.CI ? ['-retry-tests-on-failure', '-test-iterations', '3'] : [];
      const { code, output } = await run(
        'xcodebuild',
        ['test-without-building', ...args, ...retry],
        Object.fromEntries(Object.entries(forward).map(([k, v]) => [`TEST_RUNNER_${k}`, v])),
      );
      assert.equal(code, 0, output);
      const again = new Set([...output.matchAll(/Test Case '-\[(.+?)\]' failed/g)].map((m) => m[1]));
      if (again.size) console.log(`重试以后才过的：${[...again].join('、')}`);
      ran(output, 'KeyboardViewTests testTypingAgainstRealServer', 'RealServerTests testTyping');
    },
  );
});
