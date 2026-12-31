// 远程打字（server/src/net/typing.ts）：设备列表、选谁、转发、谁在用，用真的 WebSocket 连。

import type { TypingRequest, TypingState } from '../../src/net/api-types.ts';

import type { TestServer } from './fixtures.ts';

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { WebSocket as WsClient } from 'ws';

import { setPassword } from '../../src/net/index.ts';

import { PASSWORD, startTestServer, TestSocket, until } from './fixtures.ts';

let ts: TestServer;
const open: { close(): void }[] = [];
beforeEach(async () => {
  ts = await startTestServer();
});
afterEach(async () => {
  for (const x of open.splice(0)) x.close();
  await ts.stop();
});

const origin = () => `http://127.0.0.1:${ts.server.port}`;

async function login(password = PASSWORD): Promise<string> {
  const r = await fetch(`${origin()}/api/session`, {
    method: 'POST',
    headers: { origin: origin(), 'content-type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  return r.headers.get('set-cookie')!.split(';')[0]!;
}

/** 一个网页：记着最近一次收到的状态。 */
class Page {
  state!: TypingState;
  closed: number | null = null;
  readonly ws: WsClient;
  constructor(ws: WsClient) {
    this.ws = ws;
    ws.on('message', (d) => (this.state = JSON.parse((d as Buffer).toString()) as TypingState));
    ws.on('close', (code) => (this.closed = code));
  }
  static async open(cookie: string): Promise<Page> {
    const p = new Page(new WsClient(`${ts.url}/api/typing`, { headers: { origin: origin(), cookie } }));
    open.push({ close: () => p.ws.terminate() });
    await until(() => !!p.state);
    return p;
  }
  send(m: TypingRequest): void {
    this.ws.send(JSON.stringify(m));
  }
  get names(): string[] {
    return this.state.devices.map((d) => `${d.name}${d.receive ? '' : '（灰）'}${d.online ? '' : '（离线）'}`);
  }
  get chosenName(): string | undefined {
    return this.state.devices.find((d) => d.id === this.state.chosen)?.name;
  }
}

async function device(client: Record<string, unknown>): Promise<TestSocket> {
  const s = await TestSocket.open(ts.url);
  open.push(s);
  const r = await s.request({ type: 'hello', version: 2, client, password: PASSWORD });
  assert.equal(r.type, 'hello.ok');
  return s;
}
const phone = (id: string, name = id) => device({ name: 'ios', id, device: name, receive: true });
const gone = async (s: TestSocket) => {
  s.close();
  await s.closed;
};

describe('远程打字：设备列表', () => {
  test('连过的都列出来，最近的在前，断开了也留着；一台设备只占一行；不会接收的是灰的', async () => {
    const page = await Page.open(await login());
    assert.deepEqual([page.state.devices, page.state.chosen], [[], null]);

    const emacs = await device({ name: 'emacs', version: '1.0.0' });
    await until(() => page.state.devices.length === 1);
    assert.match(page.names[0]!, /^Emacs（.+）（灰）$/);
    assert.equal(page.state.chosen, null, '不会接收的不当默认');

    const a = await phone('a', '甲');
    await until(() => page.chosenName === '甲');
    const b = await phone('b', '乙');
    await until(() => page.state.devices.length === 3);
    assert.deepEqual(page.names.slice(0, 2), ['乙', '甲']);
    assert.equal(page.chosenName, '甲', '选好了就不跟着后来的变');

    await gone(a);
    await until(() => page.names[1] === '甲（离线）');
    await phone('a', '甲改了名');
    await until(() => page.names[0] === '甲改了名');
    assert.equal(page.state.devices.length, 3);

    // 没有编号的（旧客户端）按名字和地址认，重连也不会多出一行
    await gone(emacs);
    await device({ name: 'emacs', version: '1.0.0' });
    await until(() => page.names[0]!.startsWith('Emacs') && !page.names[0]!.endsWith('（离线）'));
    assert.equal(page.state.devices.length, 3);
    await gone(b);
  });

  test('第一次打开选最近连上的、能接收的；选了谁服务端记着，关掉再开还是它', async () => {
    await phone('a', '甲');
    await phone('b', '乙');
    await device({ name: 'macos' });
    const cookie = await login();
    const page = await Page.open(cookie);
    assert.equal(page.chosenName, '乙');
    page.send({ type: 'choose', id: page.state.devices[0]!.id }); // macOS 还不会接收
    page.send({ type: 'choose', id: '没有这台' });
    page.send({ type: 'choose', id: page.state.devices[2]!.id });
    await until(() => page.chosenName === '甲');
    page.ws.close();
    await until(() => page.closed !== null);
    assert.equal((await Page.open(cookie)).chosenName, '甲');
  });

  test('hello 里的编号、名字写得不对就不让登录', async () => {
    for (const extra of [
      { id: '' },
      { id: 1 },
      { device: 'a\nb' },
      { device: 'x'.repeat(129) },
      { receive: 'yes' },
      { capture: 1 },
    ]) {
      const s = await TestSocket.open(ts.url);
      open.push(s);
      const r = await s.request({ type: 'hello', version: 2, client: { name: 'x', ...extra }, password: PASSWORD });
      assert.equal(r.type === 'hello.err' && r.code, 'bad_hello', JSON.stringify(extra));
    }
  });
});

describe('远程打字：转发', () => {
  test('点进去就开始，键按顺序送到，离开就结束；没点进去时不送；日志里没有按键', async () => {
    const a = await phone('a');
    const page = await Page.open(await login());
    page.send({ type: 'key', key: 'x', at: 1 });
    page.send({ type: 'focus' });
    const start = await a.next();
    assert.ok(start.type === 'remote.start' && start.from);
    await until(() => page.state.typing === 'you');
    const keys = ['q', 'Z', '，', ' ', 'SPC', 'C-\\', 'M-S-d', '<left>', '<sc ript>', 'ab', ''];
    keys.forEach((key, i) => page.send({ type: 'key', key, at: 10 + i }));
    page.ws.send('不是 JSON');
    page.ws.send('null');
    page.send({ type: 'key', key: 'y' } as unknown as TypingRequest);
    page.send({ type: 'blur' });
    for (const [i, key] of ['q', 'Z', '，', null, 'SPC', 'C-\\', 'M-S-d', '<left>'].entries())
      if (key) assert.deepEqual(await a.next(), { type: 'remote.key', key, at: 10 + i });
    assert.deepEqual(await a.next(), { type: 'remote.stop' });
    await until(() => page.state.typing === 'no');
    assert.doesNotMatch(ts.logs.join('\n'), /M-S-d|，$/m);
  });

  test('两个网页：后点进去的算数，前一个的键不再送；网页关掉就结束', async () => {
    const a = await phone('a');
    const cookie = await login();
    const [one, two] = [await Page.open(cookie), await Page.open(cookie)];
    one.send({ type: 'focus' });
    assert.equal((await a.next()).type, 'remote.start');
    two.send({ type: 'focus' });
    assert.equal((await a.next()).type, 'remote.stop');
    assert.equal((await a.next()).type, 'remote.start');
    await until(() => one.state.typing === 'other' && two.state.typing === 'you');
    one.send({ type: 'key', key: 'x', at: 1 });
    one.send({ type: 'blur' }); // 不是它在打，不影响另一个
    await until(() => one.state.typing === 'other');
    two.send({ type: 'key', key: 'y', at: 2 });
    assert.deepEqual(await a.next(), { type: 'remote.key', key: 'y', at: 2 });
    two.ws.close();
    assert.equal((await a.next()).type, 'remote.stop');
    await until(() => one.state.typing === 'no');
  });

  test('设备不在线：键不留着；它连回来就接着，不会换到别的设备', async () => {
    const a = await phone('a', '甲');
    const page = await Page.open(await login());
    const b = await phone('b', '乙');
    page.send({ type: 'focus' });
    assert.equal((await a.next()).type, 'remote.start');
    await gone(a);
    await until(() => page.names.includes('甲（离线）'));
    assert.deepEqual([page.chosenName, page.state.typing], ['甲', 'you']);
    page.send({ type: 'key', key: 'x', at: 1 });
    const back = await phone('a', '甲');
    assert.equal((await back.next()).type, 'remote.start');
    page.send({ type: 'key', key: 'y', at: 2 });
    assert.deepEqual(await back.next(), { type: 'remote.key', key: 'y', at: 2 });
    await assert.rejects(b.next(50), /超时/);
  });

  test('打着的时候另一个网页换了设备：先结束，键不会跑到新的设备上', async () => {
    const a = await phone('a', '甲');
    const cookie = await login();
    const [one, two] = [await Page.open(cookie), await Page.open(cookie)];
    const b = await phone('b', '乙');
    await until(() => two.state.devices.length === 2);
    one.send({ type: 'focus' });
    assert.equal((await a.next()).type, 'remote.start');
    two.send({ type: 'choose', id: 'id:b' });
    assert.equal((await a.next()).type, 'remote.stop');
    await until(() => one.state.typing === 'no' && one.chosenName === '乙');
    one.send({ type: 'key', key: 'x', at: 1 });
    await assert.rejects(b.next(50), /超时/);
  });

  test('连接看着还在、其实没有人收（手机锁屏）：按键超时就断开，网页看得到不在线', async () => {
    ts.config.set({ keyTimeoutMs: 200 });
    const dead = new WsClient(ts.url, { autoPong: false });
    open.push({ close: () => dead.terminate() });
    await new Promise((ok) => dead.once('open', ok));
    dead.send(
      JSON.stringify({
        type: 'hello',
        seq: 1,
        version: 2,
        client: { name: 'ios', id: 'z', device: '睡着的', receive: true },
        password: PASSWORD,
      }),
    );
    const page = await Page.open(await login());
    await until(() => page.chosenName === '睡着的');
    page.send({ type: 'focus' });
    await until(() => page.names[0] === '睡着的（离线）', 1500);

    // 好好的连接连着送很多键，不会被误断
    const a = await phone('a', '甲');
    await until(() => page.state.devices.length === 2);
    page.send({ type: 'choose', id: 'id:a' });
    page.send({ type: 'focus' });
    assert.equal((await a.next()).type, 'remote.start');
    for (let i = 0; i < 30; i++) {
      page.send({ type: 'key', key: 'x', at: i });
      await new Promise((ok) => setTimeout(ok, 10));
    }
    await new Promise((ok) => setTimeout(ok, 300));
    assert.equal(page.names[0], '甲');
    for (let i = 0; i < 30; i++) assert.deepEqual(await a.next(), { type: 'remote.key', key: 'x', at: i });
  });

  test('按键配置改了马上告诉网页', async () => {
    const page = await Page.open(await login());
    assert.equal(page.state.keys.toggle, 'shift');
    assert.ok(page.state.keys.ops.includes('M-S-d') && page.state.keys.ops.includes('<next>'));
    assert.deepEqual(page.state.keys.paste, ['C-v', 'C-y', 'M-v']);
    assert.ok(!page.state.keys.ops.includes('M-v'));
    ts.config.set({ macosToggleKey: 'right-command', keymap: { deleteWord: ['M-D'] } });
    await until(() => page.state.keys.toggle === 'right-command');
    assert.ok(page.state.keys.ops.includes('M-S-d'), '写法统一过');
  });
});

describe('远程打字：macOS 客户端替网页收键', () => {
  const mac = () => device({ name: 'macos', capture: true });

  test('点进去就告诉它、离开就叫停；它截的键转给设备；真的接管了网页才知道', async () => {
    const [m, a] = [await mac(), await phone('a', '甲')];
    const old = await device({ name: 'macos', version: '0.7.3' });
    const page = await Page.open(await login());
    assert.equal((await m.request({ type: 'typing.key', key: 'x', at: 1 })).type, 'ack'); // 没人在打，不送
    page.send({ type: 'focus' });
    assert.equal((await a.next()).type, 'remote.start');
    assert.deepEqual(await m.next(), { type: 'typing.start', to: '甲' });
    await until(() => page.state.typing === 'you');
    assert.equal(page.state.captured, false, '还没说接管了');
    assert.equal((await m.request({ type: 'typing.capture', on: true })).type, 'ack');
    await until(() => page.state.captured);

    for (const [i, key] of ['n', 'M-n', '乱写的'].entries())
      assert.equal((await m.request({ type: 'typing.key', key, at: i })).type, 'ack');
    page.send({ type: 'key', key: 'y', at: 9 }); // 它没截的，网页照样能送
    for (const [key, at] of [
      ['n', 0],
      ['M-n', 1],
      ['y', 9],
    ] as const)
      assert.deepEqual(await a.next(), { type: 'remote.key', key, at });

    await m.request({ type: 'typing.capture', on: false });
    await until(() => !page.state.captured);
    await m.request({ type: 'typing.capture', on: true });
    page.send({ type: 'blur' });
    assert.deepEqual(await m.next(), { type: 'typing.stop' });
    assert.equal((await a.next()).type, 'remote.stop');
    await m.request({ type: 'typing.key', key: 'z', at: 10 }); // 晚到的
    await until(() => page.state.typing === 'no');
    page.send({ type: 'focus' });
    assert.equal((await a.next()).type, 'remote.start');
    await until(() => page.state.typing === 'you');
    assert.equal(page.state.captured, false, '再点进来要重新说');
    await assert.rejects(old.next(50), /超时/, '旧客户端收不到');
  });

  test('换过来只说一次“你在打”：中间说一句“没人在打”，网页会停一下，夹在里面的键就丢了', async () => {
    const a = await phone('a', '甲');
    const [m, cookie] = [await mac(), await login()];
    const [one, two] = [await Page.open(cookie), await Page.open(cookie)];
    one.send({ type: 'focus' });
    await until(() => one.state.typing === 'you');
    assert.equal((await m.next()).type, 'typing.start');
    const seen: string[] = [];
    for (const p of [one, two])
      p.ws.on('message', (data) => seen.push((JSON.parse(String(data)) as { typing: string }).typing));
    two.send({ type: 'focus' });
    await until(() => two.state.typing === 'you' && one.state.typing === 'other');
    assert.deepEqual(seen.sort(), ['other', 'you']);
    // 设备那边照样先停后开始，打了一半的先上屏
    for (const type of ['remote.start', 'remote.stop', 'remote.start']) assert.equal((await a.next()).type, type);
    await assert.rejects(m.next(50), /超时/, '还是这台电脑、这台设备：客户端接着截，不用说');
  });

  test('设备不在线、网页关了、退出登录：都叫停；客户端断开后网页接着收', async () => {
    const [m, a] = [await mac(), await phone('a', '甲')];
    const cookie = await login();
    const page = await Page.open(cookie);
    page.send({ type: 'focus' });
    assert.equal((await m.next()).type, 'typing.start');
    await gone(a);
    assert.equal((await m.next()).type, 'typing.stop');
    const back = await phone('a', '甲二');
    assert.deepEqual(await m.next(), { type: 'typing.start', to: '甲二' });
    page.ws.terminate();
    assert.equal((await m.next()).type, 'typing.stop');

    const two = await Page.open(cookie);
    two.send({ type: 'focus' });
    assert.equal((await m.next()).type, 'typing.start');
    await m.request({ type: 'typing.capture', on: true });
    await until(() => two.state.captured);
    await gone(m);
    await until(() => !two.state.captured && two.state.typing === 'you');

    const again = await mac();
    assert.equal((await again.next()).type, 'typing.start');
    await fetch(`${origin()}/api/session`, { method: 'DELETE', headers: { origin: origin(), cookie } });
    await again.send({ type: 'typing.key', key: 'x', at: 1 });
    await until(() => two.closed === 4001);
    const got = [await back.next(), await back.next(), await back.next(), await back.next()].map((r) => r.type);
    assert.deepEqual(got, ['remote.start', 'remote.stop', 'remote.start', 'remote.stop'], '退出登录后的键没有送');
  });

  test('写得不对的消息：回错误', async () => {
    const m = await mac();
    for (const bad of [
      { type: 'typing.capture' },
      { type: 'typing.key', key: 1, at: 1 },
      { type: 'typing.key', key: 'x' },
    ])
      assert.equal((await m.request(bad)).type, 'error', JSON.stringify(bad));
  });
});

describe('远程打字：谁能连', () => {
  const tryOpen = (path: string, headers: Record<string, string>) =>
    new Promise<number>((ok) => {
      const ws = new WsClient(`${ts.url}${path}`, { headers });
      ws.on('open', () => {
        ws.terminate();
        ok(101);
      });
      ws.on('unexpected-response', (_req, res) => {
        res.resume();
        ok(res.statusCode!);
      });
      ws.on('error', () => {});
    });

  test('只有登录过的、服务端自己的网页；带着 cookie 也连不了客户端用的那个入口', async () => {
    const cookie = await login();
    assert.equal(await tryOpen('/api/typing', { origin: origin(), cookie }), 101);
    assert.equal(await tryOpen('/api/typing', { origin: origin() }), 401);
    assert.equal(await tryOpen('/api/typing', { cookie }), 401);
    assert.equal(await tryOpen('/api/typing', { cookie, origin: 'http://127.0.0.1:8080' }), 401);
    assert.equal(await tryOpen('/api/typing', { cookie, origin: 'https://evil.example' }), 401);
    assert.equal(await tryOpen('/', { cookie, origin: origin() }), 401);
  });

  test('退出登录、改了密码：下一个键就断开，不再送', async () => {
    const a = await phone('a');
    for (const leave of [
      (cookie: string) => fetch(`${origin()}/api/session`, { method: 'DELETE', headers: { origin: origin(), cookie } }),
      () => setPassword(ts.core.store, 'another-pw'),
    ]) {
      const cookie = await login();
      const page = await Page.open(cookie);
      page.send({ type: 'focus' });
      assert.equal((await a.next()).type, 'remote.start');
      await leave(cookie);
      page.send({ type: 'key', key: 'x', at: 1 });
      assert.equal((await a.next()).type, 'remote.stop');
      await until(() => page.closed === 4001);
    }
  });
});
