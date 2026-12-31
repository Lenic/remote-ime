// WebSocket 服务器（server/src/net/server.ts）：真的起一个端口、用 Node 自带的 WebSocket 连。
// 登录、超时、消息上限、心跳空闲断开、配置推送、日志里不记打的字。

import type { TestServer } from './fixtures.ts';

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { BAR_VERSION, CLOSE_CODES, isLoopback, Lockout, MAX_MESSAGE_BYTES, startServer } from '../../src/net/index.ts';

import { openTestCore, PASSWORD, startTestServer, TestSocket, until } from './fixtures.ts';

const hello = (password = PASSWORD, version = 2) => ({
  type: 'hello',
  version,
  client: { name: 'test', version: '1' },
  password,
});

describe('WebSocket 服务器', () => {
  let ts: TestServer;
  before(async () => {
    ts = await startTestServer({ helloTimeoutMs: 300, lockout: new Lockout({ maxFailures: 3 }) });
  });
  after(async () => {
    await ts.stop();
  });

  test('登录：hello.ok 带协议版本、服务端版本和全部配置', async () => {
    const s = await TestSocket.open(ts.url);
    const r = await s.request(hello());
    assert.equal(r.type, 'hello.ok');
    if (r.type !== 'hello.ok') return;
    assert.equal(r.seq, 1);
    assert.equal(r.version, 2);
    assert.equal(r.server.name, 'remote-ime');
    assert.equal(r.server.bar, BAR_VERSION);
    assert.ok(r.server.computer && !r.server.computer.endsWith('.local'), '电脑的名字');
    assert.equal(r.config.perPage, 5);
    assert.deepEqual(r.config.keymap.commit, ['RET']);
    await until(() => ts.server.connections === 1);
    s.close();
    await s.closed;
    await until(() => ts.server.connections === 0);
  });

  test('打一段、选候选、提交，回复顺序和请求一致', async () => {
    const s = await TestSocket.login(ts.url);
    // 不等回复，一口气发出去
    s.send({ type: 'seg.start', segId: 'a', context: '' });
    for (const key of 'nihk') s.send({ type: 'seg.key', segId: 'a', key });
    s.send({ type: 'seg.op', segId: 'a', op: 'left' });
    s.send({ type: 'seg.op', segId: 'a', op: 'pick', index: 1 });
    s.send({ type: 'seg.op', segId: 'a', op: 'commit' });
    const seqs: number[] = [];
    let last;
    // 段的回复带服务端算了多久，别的不带
    let ms: number | undefined;
    for (let i = 0; i < 8; i++) {
      last = await s.next();
      assert.ok('seq' in last);
      seqs.push((last as { seq: number }).seq);
      ms = (last as { ms?: number }).ms;
      assert.ok(ms !== undefined && ms >= 0 && ms < 5000);
    }
    assert.deepEqual(seqs, [2, 3, 4, 5, 6, 7, 8, 9]);
    assert.deepEqual(last, { ms, type: 'seg.committed', seq: 9, segId: 'a', text: '你好' });
    // ping
    assert.deepEqual(await s.request({ type: 'ping' }), { type: 'pong', seq: 10 });
    // 出错不断开
    const e = await s.request({ type: 'seg.key', segId: 'nope', key: 'a' });
    assert.equal(e.type === 'error' && e.code, 'no_segment');
    s.sendRaw('not json');
    const e2 = await s.next();
    assert.equal(e2.type === 'error' && e2.code, 'bad_message');
    s.ws.send(new Uint8Array([1, 2, 3]));
    const e3 = await s.next();
    assert.equal(e3.type === 'error' && e3.code, 'bad_message');
    assert.deepEqual(await s.request({ type: 'ping' }), { type: 'pong', seq: 12 });
    s.close();
  });

  test('密码错、协议版本不对、第一条不是 hello：回 hello.err 并断开', async () => {
    for (const [msg, code] of [
      [hello('wrong'), 'bad_password'],
      [hello(PASSWORD, 1), 'bad_version'],
      [{ type: 'ping' }, 'bad_hello'],
    ] as const) {
      const s = await TestSocket.open(ts.url);
      const r = await s.request(msg);
      assert.equal(r.type, 'hello.err');
      assert.equal(r.type === 'hello.err' && r.code, code);
      assert.equal((await s.closed).code, CLOSE_CODES.helloFailed);
    }
    // 每种登录失败都在终端里记一行，客户端连不上时能看出原因；密码不出现在日志里
    await until(() => ts.logs.filter((l) => l.includes('没登录就断开')).length >= 3);
    const all = ts.logs.join('\n');
    assert.match(all, /密码错误/);
    assert.match(all, /登录失败（bad_version）/);
    assert.match(all, /登录失败（bad_hello）/);
    assert.ok(!all.includes(PASSWORD));
  });

  test('连上后不发 hello：超时断开', async () => {
    const s = await TestSocket.open(ts.url);
    const r = await s.next();
    assert.equal(r.type === 'hello.err' && r.code, 'timeout');
    assert.equal((await s.closed).code, CLOSE_CODES.helloTimeout);
  });

  test('密码连续输错：这个来源暂时锁定，锁定时密码对了也进不来', async () => {
    // 上一个测试已经错过一次（共 3 次就锁）
    let s = await TestSocket.open(ts.url);
    assert.equal(((await s.request(hello('wrong'))) as { code: string }).code, 'bad_password');
    s = await TestSocket.open(ts.url);
    assert.equal(((await s.request(hello('wrong'))) as { code: string }).code, 'locked_out');
    s = await TestSocket.open(ts.url);
    assert.equal(((await s.request(hello())) as { code: string }).code, 'locked_out');
    assert.ok(ts.logs.some((l) => l.includes('暂时锁定')));
  });

  test('网页的地址回一行字（候选条和设置页以后挂在同一个端口上）', async () => {
    const res = await fetch(ts.url.replace('ws:', 'http:'));
    assert.match(await res.text(), /remote-ime .*协议版本 2/);
  });
});

describe('WebSocket 服务器：配置推送、空闲断开、消息上限、日志', () => {
  test('改配置推给所有已登录的连接；没登录的收不到', async () => {
    const ts = await startTestServer();
    try {
      const a = await TestSocket.login(ts.url);
      const b = await TestSocket.login(ts.url);
      const c = await TestSocket.open(ts.url);
      ts.config.set({ perPage: 6 });
      for (const s of [a, b]) {
        const m = await s.next();
        assert.equal(m.type, 'config');
        assert.equal(m.type === 'config' && m.config.perPage, 6);
      }
      await assert.rejects(c.next(200), /超时/);
      [a, b, c].forEach((s) => s.close());
    } finally {
      await ts.stop();
    }
  });

  test('心跳停了：超过 heartbeatMs × (heartbeatMisses + 1) 没有消息就断开', async () => {
    const ts = await startTestServer();
    try {
      ts.config.set({ heartbeatMs: 1000, heartbeatMisses: 1 });
      const s = await TestSocket.login(ts.url);
      // 一直发心跳就不断
      for (let i = 0; i < 3; i++) {
        await new Promise((r) => setTimeout(r, 700));
        assert.equal((await s.request({ type: 'ping' })).type, 'pong');
      }
      const t0 = Date.now();
      assert.equal((await s.closed).code, CLOSE_CODES.idle);
      assert.ok(Date.now() - t0 >= 1500);
      assert.ok(ts.logs.some((l) => l.includes('没有消息，断开')));
    } finally {
      await ts.stop();
    }
  });

  test('连着的时候改心跳配置：按新的间隔重新计时', async () => {
    const ts = await startTestServer();
    try {
      ts.config.set({ heartbeatMs: 1000, heartbeatMisses: 1 });
      const s = await TestSocket.login(ts.url);
      ts.config.set({ heartbeatMs: 1500 }); // 从 2 秒断开变成 3 秒
      assert.equal((await s.next()).type, 'config');
      const t0 = Date.now();
      assert.equal((await s.closed).code, CLOSE_CODES.idle);
      assert.ok(Date.now() - t0 >= 2700, `${Date.now() - t0}`);
    } finally {
      await ts.stop();
    }
  });

  test('单条消息超过 64 KB 断开连接', async () => {
    const ts = await startTestServer();
    try {
      const s = await TestSocket.login(ts.url);
      s.sendRaw(JSON.stringify({ type: 'ping', seq: 2, pad: 'x'.repeat(MAX_MESSAGE_BYTES) }));
      assert.equal((await s.closed).code, 1009);
    } finally {
      await ts.stop();
    }
  });

  test('日志只记连接、登录、断开，不记按键、密码和上屏文字', async () => {
    const ts = await startTestServer();
    try {
      const s = await TestSocket.login(ts.url);
      s.send({ type: 'seg.start', segId: 'z', context: '光标前的秘密' });
      for (const key of 'woxihr') s.send({ type: 'seg.key', segId: 'z', key });
      s.send({ type: 'seg.op', segId: 'z', op: 'commit' });
      for (let i = 0; i < 8; i++) await s.next();
      s.close();
      await until(() => ts.logs.some((l) => l.includes('断开')));
      const all = ts.logs.join('\n');
      assert.match(all, /已登录/);
      for (const secret of ['我', '喜欢', '秘密', 'woxihr', PASSWORD]) assert.ok(!all.includes(secret), secret);
    } finally {
      await ts.stop();
    }
  });

  test('关服务端时断开所有连接；只能监听本机地址', async () => {
    const ts = await startTestServer();
    const s = await TestSocket.login(ts.url);
    await ts.stop();
    assert.equal((await s.closed).code, CLOSE_CODES.shutdown);

    assert.ok(isLoopback('127.0.0.1') && isLoopback('::1') && isLoopback('localhost') && isLoopback('127.1.2.3'));
    assert.ok(!isLoopback('0.0.0.0') && !isLoopback('192.168.1.2'));
    const tc = openTestCore();
    try {
      await assert.rejects(startServer({ core: tc.core, config: tc.config, host: '0.0.0.0', port: 0 }), /--remote/);
    } finally {
      tc.close();
    }
  });

  test('端口被占用：报一句看得懂的错，不是整个进程崩掉', async () => {
    const ts = await startTestServer();
    const tc = openTestCore();
    try {
      await assert.rejects(
        startServer({ core: tc.core, config: tc.config, port: ts.server.port }),
        /端口 \d+ 已经有程序在用/,
      );
    } finally {
      tc.close();
      await ts.stop();
    }
  });
});
