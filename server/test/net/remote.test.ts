// 局域网连接（server/src/net/server.ts 的 remote）：真的在所有网卡上开一个加密的端口，从这台机器的局域网地址连。

import type { ServerMessage } from '../../src/net/index.ts';

import type { TestServer } from './fixtures.ts';

import assert from 'node:assert/strict';
import { request as httpsRequest } from 'node:https';
import { createServer } from 'node:net';
import { after, before, describe, test } from 'node:test';

import { CLOSE_CODES, connectPinned, loadCertificate, Lockout, setPassword, startServer } from '../../src/net/index.ts';
import { tempDir } from '../engine/fixtures.ts';

import { openTestCore, PASSWORD, startTestServer, TestSocket, until } from './fixtures.ts';

const LONG = 'long-enough-password';
const t = tempDir();
const certificate = loadCertificate(t.dir);
after(() => t.cleanup());

const hello = (password: string) => ({ type: 'hello', version: 2, client: { name: 'phone' }, password });

/** 从别的设备连：按指纹认证书。 */
async function phone(url: string, fingerprint = certificate.fingerprint): Promise<TestSocket> {
  const s = new TestSocket(connectPinned(url, fingerprint, () => {}));
  await s.opened;
  return s;
}

const code = (m: ServerMessage) => (m.type === 'hello.err' ? m.code : m.type);

describe('局域网连接', () => {
  let ts: TestServer;
  /** 这台机器的局域网地址；没连网络时只好用本机的 */
  let host: string;
  let url: string;
  before(async () => {
    ts = await startTestServer({
      remote: { port: 0, certificate },
      passwordCheckMs: 50,
      lockout: new Lockout({ maxFailures: 3 }),
    });
    setPassword(ts.core.store, LONG);
    const { urls, port } = ts.server.remote!;
    url = urls[0] ?? `wss://127.0.0.1:${port}`;
    host = new URL(url).host;
  });
  after(() => ts.stop());

  /** 发一个 HTTPS 请求，默认像设置页那样带同源的 Origin。 */
  const call = (method: string, path: string, body?: object, headers: Record<string, string> = {}) =>
    new Promise<{ status: number; cookie: string; body: string }>((ok, fail) => {
      const req = httpsRequest(
        `https://${host}${path}`,
        {
          method,
          rejectUnauthorized: false,
          headers: { origin: `https://${host}`, 'content-type': 'application/json', ...headers },
        },
        (res) => {
          let got = '';
          res.on('data', (d) => (got += d));
          res.on('end', () => ok({ status: res.statusCode!, cookie: res.headers['set-cookie']?.[0] ?? '', body: got }));
        },
      );
      req.on('error', fail);
      req.end(body && JSON.stringify(body));
    });

  test('核对指纹，登录，打一段：和本机一样；日志里不记打的字和密码', async () => {
    const s = await phone(url);
    assert.equal((await s.request(hello(LONG))).type, 'hello.ok');
    s.send({ type: 'seg.start', segId: 'a', context: '光标前的秘密' });
    for (const key of 'nihk') s.send({ type: 'seg.key', segId: 'a', key });
    s.send({ type: 'seg.op', segId: 'a', op: 'commit' });
    let last: ServerMessage | undefined;
    for (let i = 0; i < 6; i++) last = await s.next();
    assert.equal(last?.type === 'seg.committed' && last.text, '你好');
    s.close();
    await until(() => ts.logs.some((l) => l.includes('phone') && l.includes('断开')));
    const all = ts.logs.join('\n');
    assert.doesNotMatch(all, /::ffff:/);
    for (const secret of ['你好', '秘密', 'nihk', LONG]) assert.ok(!all.includes(secret), secret);
  });

  test('指纹对不上：断开，不会发出密码', async () => {
    let actual = '';
    const ws = connectPinned(url, 'AB'.repeat(32), (a) => (actual = a));
    const opened = await new Promise((ok) => {
      ws.addEventListener('open', () => ok(true));
      ws.addEventListener('close', () => ok(false));
      ws.addEventListener('error', () => {});
    });
    assert.equal(opened, false);
    assert.equal(actual, certificate.fingerprint);
    assert.throws(() => connectPinned(url, 'AB', () => {}), /64 个/);
    assert.throws(() => connectPinned('ws://127.0.0.1:1', certificate.fingerprint, () => {}), /wss/);
  });

  test('这个端口不收不加密的；本机的端口照旧，局域网地址上没有它', async () => {
    await assert.rejects(fetch(`http://${host}/`));
    const local = await TestSocket.open(ts.url);
    assert.equal((await local.request(hello(LONG))).type, 'hello.ok');
    local.close();
    const name = new URL(url).hostname;
    if (name !== '127.0.0.1') await assert.rejects(fetch(`http://${name}:${ts.server.port}/`));
  });

  test('设置页：能登录，cookie 只走加密的连接，看得到地址和指纹', async () => {
    const login = await call('POST', '/api/session', { password: LONG });
    assert.equal(login.status, 200);
    assert.match(login.cookie, /; HttpOnly; SameSite=Strict; .*; Secure$/);
    const { remote } = JSON.parse(
      (await call('GET', '/api/config', undefined, { cookie: login.cookie.split(';')[0]! })).body,
    );
    assert.deepEqual(remote, { urls: ts.server.remote!.urls, fingerprint: certificate.fingerprint });
  });

  test('别的网页、别人的域名照样挡住；IP、.local、证书上的名字都行', async () => {
    const at = (h: string) => call('GET', '/', undefined, { host: h });
    for (const h of ['evil.example', '192.168.1.5.evil.example', 'evil.example:1'])
      assert.equal((await at(h)).status, 403, h);
    for (const h of ['192.168.1.5', '10.0.0.1:17323', '[fd00::1]:17323', 'my-mac.local', 'remote-ime'])
      assert.equal((await at(h)).status, 200, h);
    for (const origin of ['https://evil.example', `http://${host}`, 'null'])
      assert.equal((await call('POST', '/api/session', { password: LONG }, { origin })).status, 403, origin);
  });

  test('改了密码：从别的设备连着的断开，本机的不断', async () => {
    const [away, local] = [await phone(url), await TestSocket.open(ts.url)];
    for (const s of [away, local]) assert.equal((await s.request(hello(LONG))).type, 'hello.ok');
    setPassword(ts.core.store, `${LONG}-2`);
    assert.equal((await away.closed).code, CLOSE_CODES.passwordChanged);
    assert.equal((await local.request({ type: 'ping' })).type, 'pong');
    local.close();
  });

  test('密码不到 12 个字符：别的设备登录不了，本机照常；换回长的就行', async () => {
    setPassword(ts.core.store, PASSWORD);
    const r = await (await phone(url)).request(hello(PASSWORD));
    assert.equal(code(r), 'bad_password');
    assert.match(r.type === 'hello.err' ? r.message : '', /12 个字符/);
    assert.equal((await call('POST', '/api/session', { password: PASSWORD })).status, 403);
    const local = await TestSocket.open(ts.url);
    assert.equal(code(await local.request(hello(PASSWORD))), 'hello.ok');
    local.close();
    setPassword(ts.core.store, LONG);
    assert.equal(code(await (await phone(url)).request(hello(LONG))), 'hello.ok');
  });

  test('输错太多次锁的是那个来源，不会把本机的客户端也锁在外面', async () => {
    const tries = await Promise.all(Array.from({ length: 6 }, async () => (await phone(url)).request(hello('x'))));
    const codes = tries.map(code);
    // 一下子来 6 个，也只核对得了 3 个
    assert.equal(codes.filter((c) => c === 'bad_password').length, 2);
    assert.equal(codes.filter((c) => c === 'locked_out').length, 4);
    if (new URL(url).hostname === '127.0.0.1') return;
    const local = await TestSocket.open(ts.url);
    assert.equal(code(await local.request(hello(LONG))), 'hello.ok');
    local.close();
  });
});

test('没开局域网连接：没有加密的端口，设置页的数据里是 null', async () => {
  const ts = await startTestServer();
  try {
    assert.equal(ts.server.remote, null);
  } finally {
    await ts.stop();
  }
});

test('加密的端口被占了：说清楚换哪个参数，本机的端口也放开', async () => {
  const other = createServer();
  await new Promise<void>((ok) => other.listen(0, '0.0.0.0', ok));
  const port = (other.address() as { port: number }).port;
  const tc = openTestCore();
  const start = (remotePort: number, at = 0) =>
    startServer({ ...tc, port: at, remote: { port: remotePort, certificate }, log: () => {} });
  const free = createServer();
  await new Promise<void>((ok) => free.listen(0, '127.0.0.1', ok));
  const localPort = (free.address() as { port: number }).port;
  await new Promise((ok) => free.close(ok));
  try {
    await assert.rejects(start(port, localPort), /已经有程序在用.*--remote-port/);
    await (await start(0, localPort)).close();
  } finally {
    tc.close();
    other.close();
  }
});

test('核对密码时跟着发来的消息不会丢，登录后按顺序处理', async () => {
  const ts = await startTestServer();
  try {
    const s = await TestSocket.open(ts.url);
    s.send(hello(PASSWORD));
    for (let i = 0; i < 5; i++) s.send({ type: 'ping' });
    assert.equal((await s.next()).type, 'hello.ok');
    for (let i = 2; i <= 6; i++) assert.deepEqual(await s.next(), { type: 'pong', seq: i });
    s.close();
  } finally {
    await ts.stop();
  }
});
