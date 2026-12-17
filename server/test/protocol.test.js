// 协议冒烟测试：hello 协商 / token 轮换 / 候选双发 / 会话 config / 错误码。
// 用法：node --test（在 server/ 目录）。词库用现成的 dict.db 只读打开，
// user.db 用临时文件，不碰真实用户数据。
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');

const PORT = 18721;
const PASSWORD = 'test-password';
let server;
let tmpDir;

function connect() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    const waiters = [];
    ws.on('message', (data) => {
      const msg = JSON.parse(data);
      const i = waiters.findIndex(w => w.pred(msg));
      if (i >= 0) waiters.splice(i, 1)[0].resolve(msg);
    });
    ws.on('error', reject);
    ws.on('open', () => resolve({
      ws,
      send: (obj) => ws.send(JSON.stringify(obj)),
      waitFor: (pred) => new Promise((res, rej) => {
        const timer = setTimeout(() => rej(new Error('waitFor timeout')), 5000);
        waiters.push({ pred, resolve: (m) => { clearTimeout(timer); res(m); } });
      }),
      close: () => ws.close(),
    }));
  });
}

async function hello(client, extra = {}) {
  client.send({
    type: 'hello', seq: 1, protocol: 1,
    client: { kind: 'emacs', name: 'test', version: '0' },
    capabilities: ['candidates', 'config', 'commit', 'sync-status', 'context'],
    config: { schemaVersion: 1, scheme: 'microsoft-shuangpin', pageSize: 5, customField: 'keep-me' },
    password: PASSWORD,
    ...extra,
  });
  return client.waitFor(m => m.type === 'hello.ok' || m.type === 'error');
}

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ime-test-'));
  server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), String(PORT)], {
    env: {
      ...process.env,
      IME_PASSWORD: PASSWORD,
      IME_USER_DB: path.join(tmpDir, 'user.db'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', d => { if (String(d).includes('ime server')) resolve(); });
    server.stderr.on('data', d => process.stderr.write(d));
    server.on('exit', code => reject(new Error(`server exited ${code}`)));
    const timer = setTimeout(() => reject(new Error('server start timeout')), 10000);
    server.stdout.on('data', () => clearTimeout(timer));
  });
});

after(() => {
  server.kill();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('hello 协商：能力取交集、config 合并保留未知字段、token 32 字节 hex', async () => {
  const c = await connect();
  const ok = await hello(c);
  assert.equal(ok.type, 'hello.ok');
  assert.equal(ok.protocol, 1);
  assert.match(ok.token, /^[0-9a-f]{64}$/);
  assert.ok(!ok.capabilities.includes('context'), '未实现的能力不宣称');
  assert.ok(!ok.capabilities.includes('sync-status'), 'sync-status 未实现不宣称');
  assert.equal(ok.config.fuzzy, undefined, '未实现字段不给默认值');
  assert.ok(ok.capabilities.includes('candidates'));
  assert.equal(ok.config.pageSize, 5);
  assert.equal(ok.config.customField, 'keep-me', '未知字段透传保留');
  assert.equal(ok.config.keybindings.next, 'C-f', '默认键位补齐为新动作名');
  assert.equal(typeof ok.presetVersion, 'number');
  c.close();
});

test('token 重连并轮换：旧 token 作废', async () => {
  const c1 = await connect();
  const ok1 = await hello(c1);
  c1.close();

  const c2 = await connect();
  const ok2 = await hello(c2, { password: undefined, token: ok1.token });
  assert.equal(ok2.type, 'hello.ok');
  assert.notEqual(ok2.token, ok1.token);
  c2.close();

  const c3 = await connect();
  const err = await hello(c3, { password: undefined, token: ok1.token });
  assert.equal(err.type, 'error');
  assert.equal(err.code, 'unauthorized');
  c3.close();
});

test('query 候选新旧字段双发，nihk 首选你好', async () => {
  const c = await connect();
  await hello(c);
  c.send({ type: 'query', seq: 2, code: 'nihk', page: 0 });
  const r = await c.waitFor(m => m.type === 'candidates');
  assert.equal(r.pageSize, 5, 'pageSize 取会话 config');
  assert.equal(r.items[0].text, '你好');
  assert.equal(r.items[0].word, '你好', '旧字段 word 双发');
  assert.equal(r.items[0].source, 'preset');
  assert.equal(r.items[0].type, 'word');
  assert.ok(r.items[0].freq >= 0 && r.items[0].freq <= 100);
  c.close();
});

test('config.update 只改本会话并广播给其它前端', async () => {
  const a = await connect();
  const b = await connect();
  await hello(a);
  await hello(b);
  const broadcast = b.waitFor(m => m.type === 'config');
  a.send({ type: 'config.update', seq: 3, config: { pageSize: 9 } });
  const msg = await broadcast;
  assert.equal(msg.config.pageSize, 9);

  // a 的后续 query 用新 pageSize；b 的会话不受影响
  a.send({ type: 'query', seq: 4, code: 'nihk', page: 0 });
  assert.equal((await a.waitFor(m => m.type === 'candidates')).pageSize, 9);
  b.send({ type: 'query', seq: 4, code: 'nihk', page: 0 });
  assert.equal((await b.waitFor(m => m.type === 'candidates')).pageSize, 5);
  a.close(); b.close();
});

test('commit 新字段 text + commitId 回显；旧字段 word 仍可用', async () => {
  const c = await connect();
  await hello(c);
  c.send({ type: 'commit', seq: 5, commitId: 'emacs-1', text: '你好', pinyin: 'nihao' });
  const ok = await c.waitFor(m => m.type === 'commit.ok');
  assert.equal(ok.commitId, 'emacs-1');
  c.send({ type: 'commit', seq: 6, word: '中国', pinyin: 'zhongguo' });
  assert.equal((await c.waitFor(m => m.type === 'commit.ok')).seq, 6);
  c.close();
});

test('错误码：未鉴权 / 未知类型 / 坏请求 / 协议版本', async () => {
  const c = await connect();
  c.send({ type: 'query', seq: 1, code: 'nihk', page: 0 });
  assert.equal((await c.waitFor(m => m.type === 'error')).code, 'unauthorized');
  await hello(c);
  c.send({ type: 'nope', seq: 2 });
  assert.equal((await c.waitFor(m => m.type === 'error')).code, 'unknown_type');
  c.send({ type: 'query', seq: 3, code: 42 });
  assert.equal((await c.waitFor(m => m.type === 'error')).code, 'bad_request');
  c.close();

  const c2 = await connect();
  const err = await hello(c2, { protocol: 99 });
  assert.equal(err.code, 'protocol_unsupported');
  c2.close();
});

test('旧前端兼容：只发 password 的 hello、只读 word 的候选', async () => {
  const c = await connect();
  c.send({ type: 'hello', password: PASSWORD });
  const ok = await c.waitFor(m => m.type === 'hello.ok');
  assert.ok(ok.token);
  assert.equal(ok.config.pageSize, 5);
  c.send({ type: 'query', seq: 1, code: 'vsgo', page: 0, pageSize: 5 });
  const r = await c.waitFor(m => m.type === 'candidates');
  assert.equal(r.items[0].word, '中国');
  c.close();
});

test('长串候选透传 consumed/parts/rest，firstWord 与 prev 生效', async () => {
  const c = await connect();
  await hello(c);
  c.send({ type: 'query', seq: 10, code: 'nihkuiji', page: 0, pageSize: 10, firstWord: true });
  const r = await c.waitFor(m => m.type === 'candidates');
  const nihao = r.items.find(i => i.text === '你好');
  assert.ok(nihao.consumed < 'nihkuiji'.length);
  assert.strictEqual(nihao.rest, "shi'ji");
  assert.strictEqual(typeof r.firstWord, 'number');
  const sentence = r.items.find(i => i.parts);
  if (sentence) assert.ok(sentence.parts.length > 1);
  c.send({ type: 'query', seq: 11, code: 'vsgo', page: 0, prev: { word: '我们', pinyin: 'women' } });
  const r2 = await c.waitFor(m => m.type === 'candidates' && m.seq === 11);
  assert.equal(r2.items[0].text, '中国');
  c.close();
});

test('鉴权限速按连接计数：同连接 5 次失败锁定，其它连接不受影响', async () => {
  const bad = await connect();
  let last;
  for (let k = 0; k < 5; k++) {
    bad.send({ type: 'hello', seq: k, protocol: 1, password: 'wrong' });
    last = await bad.waitFor(m => m.type === 'error');
  }
  assert.equal(last.code, 'rate_limited');
  assert.ok(last.retryAfterMs > 0);
  bad.send({ type: 'hello', seq: 9, protocol: 1, password: PASSWORD });
  assert.equal((await bad.waitFor(m => m.type === 'error')).code, 'rate_limited', '锁定期间正确密码也拒绝');
  bad.close();

  const good = await connect(); // 另一连接不被误锁（本地全是 127.0.0.1）
  assert.equal((await hello(good)).type, 'hello.ok');
  good.close();
});
