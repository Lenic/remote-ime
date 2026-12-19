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
  assert.ok(ok.capabilities.includes('context'), 'context 已实现');
  assert.ok(!ok.capabilities.includes('sync-status'), 'sync-status 未实现不宣称');
  assert.equal(ok.config.fuzzy, undefined, '未实现字段不给默认值');
  assert.ok(ok.capabilities.includes('candidates'));
  assert.equal(ok.config.pageSize, 5);
  assert.equal(ok.config.customField, 'keep-me', '未知字段透传保留');
  assert.equal(ok.config.keybindings, undefined, '服务端不下发键位，命令→快捷键是前端本地配置');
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

test('query 候选只发新字段（word/layer 双发已退场），nihk 首选你好', async () => {
  const c = await connect();
  await hello(c);
  c.send({ type: 'query', seq: 2, code: 'nihk', page: 0 });
  const r = await c.waitFor(m => m.type === 'candidates');
  assert.equal(r.pageSize, 5, 'pageSize 取会话 config');
  assert.equal(r.items[0].text, '你好');
  assert.equal(r.items[0].word, undefined, '旧字段 word 已退场');
  assert.equal(r.items[0].layer, undefined, '旧字段 layer 已退场');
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

test('旧前端兼容：只发 password 的 hello；候选只带 text', async () => {
  const c = await connect();
  c.send({ type: 'hello', password: PASSWORD });
  const ok = await c.waitFor(m => m.type === 'hello.ok');
  assert.ok(ok.token);
  assert.equal(ok.config.pageSize, 5);
  c.send({ type: 'query', seq: 1, code: 'vsgo', page: 0, pageSize: 5 });
  const r = await c.waitFor(m => m.type === 'candidates');
  assert.equal(r.items[0].text, '中国');
  assert.equal(r.items[0].word, undefined);
  c.close();
});

test('长串候选透传 consumed/parts/rest，firstWord 与 context 生效', async () => {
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
  c.send({ type: 'query', seq: 11, code: 'vsgo', page: 0, context: [{ text: '我们', pinyin: 'women' }] });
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

// ---- 整句组合会话（操作式：前端只发按键操作，服务端回可直接显示的状态）----
async function helloComp(c) {
  return hello(c, { capabilities: ['candidates', 'config', 'commit', 'composition'] });
}
const view = st => st.preview.map(p => (p.locked ? `[${p.text}]` : p.text)).join('|');
let seqN = 100;
async function op(c, msg) {
  const seq = ++seqN;
  c.send({ seq, ...msg });
  return c.waitFor(m => m.seq === seq);
}
async function typeKeys(c, id, keys) {
  let st;
  for (const k of keys) st = await op(c, { type: 'composition.key', compositionId: id, key: k });
  return st;
}

test('组合：未声明 composition 能力时拒绝', async () => {
  const c = await connect();
  await hello(c);
  const r = await op(c, { type: 'composition.key', compositionId: 'x', key: 'n' });
  assert.strictEqual(r.type, 'error');
  assert.strictEqual(r.code, 'bad_request');
  c.close();
});

test('组合：打字后回包可直接显示（预览、编码、当前页候选、高亮）', async () => {
  const c = await connect();
  assert.ok((await helloComp(c)).capabilities.includes('composition'));
  const st = await typeKeys(c, 'a1', 'womfxmzlquiifj');
  assert.strictEqual(st.type, 'composition.state');
  assert.strictEqual(view(st), '我们|现在|去吃饭');
  assert.strictEqual(st.codeDisplay, 'wo mf xm zl qu ii fj');
  assert.strictEqual(st.cursorOffset, null, '光标在末尾');
  assert.strictEqual(st.candidates[0].text, '去吃饭');
  assert.ok(st.candidates.length <= 5, '只给当前页');
  assert.strictEqual(st.selected, 0);
  c.close();
});

test('组合：按词移光标（停在词开头、候选是完整的词）', async () => {
  const c = await connect();
  await helloComp(c);
  await typeKeys(c, 'm1', 'womfxmzlquiifj'); // 我们|现在|去吃饭
  let st = await op(c, { type: 'composition.move', compositionId: 'm1', unit: 'word', delta: -1 });
  assert.strictEqual(st.cursor, 4, '末尾时最后一段即当前段，M-b 直接到倒数第二段开头');
  assert.strictEqual(st.candidates[0].text, '现在');
  st = await op(c, { type: 'composition.move', compositionId: 'm1', unit: 'word', delta: -1 });
  assert.strictEqual(st.cursor, 0);
  st = await op(c, { type: 'composition.move', compositionId: 'm1', unit: 'word', delta: -1 });
  assert.strictEqual(st.cursor, 0, '已在开头不动');
  st = await op(c, { type: 'composition.move', compositionId: 'm1', unit: 'word', delta: 1 });
  assert.strictEqual(st.cursor, 4);
  st = await op(c, { type: 'composition.move', compositionId: 'm1', unit: 'word', delta: 1 });
  assert.strictEqual(st.cursor, 14, '走到最后一段回到末尾');
  assert.strictEqual(st.candidates[0].text, '去吃饭');
  c.close();
});

test('组合：C-f/C-b 按字移动、C-a/C-e 到头尾', async () => {
  const c = await connect();
  await helloComp(c);
  await typeKeys(c, 'ch', 'womfxmzlquiifj'); // 我们|现在|去吃饭
  let st = await op(c, { type: 'composition.move', compositionId: 'ch', unit: 'char', delta: -1 });
  assert.strictEqual(st.cursor, 12, '末尾按 C-b 退到最后一个字上');
  assert.strictEqual(st.cursorOffset, 6);
  st = await op(c, { type: 'composition.move', compositionId: 'ch', to: 'start' });
  assert.strictEqual(st.cursor, 0);
  st = await op(c, { type: 'composition.move', compositionId: 'ch', unit: 'char', delta: -1 });
  assert.strictEqual(st.cursor, 0, '已在开头不动');
  st = await op(c, { type: 'composition.move', compositionId: 'ch', unit: 'char', delta: 1 });
  assert.strictEqual(st.cursor, 2, '停在词中间（们）');
  assert.strictEqual(st.cursorOffset, 1);
  st = await op(c, { type: 'composition.move', compositionId: 'ch', to: 'end' });
  assert.strictEqual(st.cursor, 14);
  assert.strictEqual(st.cursorOffset, null);
  st = await op(c, { type: 'composition.move', compositionId: 'ch', unit: 'char', delta: -1 });
  st = await op(c, { type: 'composition.move', compositionId: 'ch', unit: 'char', delta: 1 });
  assert.strictEqual(st.cursor, 14, '走过最后一个字回到末尾');
  c.close();
});

test('组合：在词中间选字，同一个词里左边的字按原样锁住', async () => {
  const c = await connect();
  await helloComp(c);
  await typeKeys(c, 'mid', 'womfxmzlquiifj');
  await op(c, { type: 'composition.move', compositionId: 'mid', to: 'start' });
  let st;
  for (let k = 0; k < 3; k++) st = await op(c, { type: 'composition.move', compositionId: 'mid', unit: 'char', delta: 1 });
  assert.strictEqual(st.cursor, 6, '光标在「现在」的「在」上');
  const zai = st.candidates.findIndex(x => x.text === '再' && x.keys === 2);
  assert.ok(zai >= 0, JSON.stringify(st.candidates.map(x => x.text)));
  st = await op(c, { type: 'composition.select', compositionId: 'mid', index: zai });
  assert.strictEqual(view(st), '我们|[现]|[再]|去吃饭');
  assert.strictEqual(st.cursor, 8);
  st = await op(c, { type: 'composition.escape', compositionId: 'mid' }); // 一次撤销连左半边一起撤
  assert.strictEqual(view(st), '我们|现在|去吃饭');
  c.close();
});

test('组合：C-d 删光标处的字、C-k 删到末尾，删空即取消', async () => {
  const c = await connect();
  await helloComp(c);
  await typeKeys(c, 'del', 'womfxmzlquiifj');
  await op(c, { type: 'composition.move', compositionId: 'del', to: 'start' });
  let st = await op(c, { type: 'composition.move', compositionId: 'del', unit: 'char', delta: 1 });
  st = await op(c, { type: 'composition.delete', compositionId: 'del', to: 'char' });
  assert.strictEqual(st.rawCode, 'woxmzlquiifj', '删掉「们」的两个键');
  assert.strictEqual(st.cursor, 2);
  st = await op(c, { type: 'composition.delete', compositionId: 'del', to: 'end' });
  assert.strictEqual(st.rawCode, 'wo');
  assert.strictEqual(st.cursorOffset, null, '光标到了末尾');
  st = await op(c, { type: 'composition.delete', compositionId: 'del', to: 'char' });
  assert.strictEqual(st.rawCode, 'wo', '末尾按 C-d 不动');
  await op(c, { type: 'composition.move', compositionId: 'del', to: 'start' });
  st = await op(c, { type: 'composition.delete', compositionId: 'del', to: 'end' });
  assert.strictEqual(st.active, false);
  c.close();
});

test('组合：移光标 → 选短词锁定并重解码 → C-g 撤销 → 回车上屏', async () => {
  const c = await connect();
  await helloComp(c);
  await typeKeys(c, 'a2', 'womfxmzlquiifj');
  let st = await op(c, { type: 'composition.move', compositionId: 'a2', unit: 'word', delta: -1 });
  assert.strictEqual(st.cursor, 4);
  assert.strictEqual(st.cursorOffset, 2, '光标在第 3 个字（现）上');
  assert.strictEqual(st.codeDisplay, 'wo mf | xm zl qu ii fj');
  assert.strictEqual(st.candidates[0].text, '现在');
  const xian = st.candidates.findIndex(x => x.text === '先');
  assert.ok(xian >= 0, JSON.stringify(st.candidates.map(x => x.text)));
  st = await op(c, { type: 'composition.select', compositionId: 'a2', index: xian });
  assert.ok(view(st).startsWith('我们|[先]|'), view(st));
  assert.strictEqual(st.cursor, 6, '光标推进到锁定段之后');
  assert.strictEqual(st.canUndo, true);
  st = await op(c, { type: 'composition.escape', compositionId: 'a2' }); // 撤销锁定
  assert.strictEqual(view(st), '我们|现在|去吃饭');
  const done = await op(c, { type: 'composition.commit', compositionId: 'a2' });
  assert.strictEqual(done.type, 'composition.committed');
  assert.strictEqual(done.text, '我们现在去吃饭');
  c.close();
});

test('组合：高亮与翻页在服务端，C-g 第一层退出候选选择', async () => {
  const c = await connect();
  await helloComp(c);
  await typeKeys(c, 'a3', 'ui');
  let st = await op(c, { type: 'composition.highlight', compositionId: 'a3', delta: 1 });
  assert.strictEqual(st.selected, 1);
  assert.strictEqual(st.selecting, true);
  st = await op(c, { type: 'composition.highlight', compositionId: 'a3', page: 1 });
  assert.strictEqual(st.page, 1);
  assert.strictEqual(st.selected, 0);
  st = await op(c, { type: 'composition.escape', compositionId: 'a3' });
  assert.strictEqual(st.selecting, false);
  assert.strictEqual(st.page, 0);
  st = await op(c, { type: 'composition.escape', compositionId: 'a3' }); // 没有锁定可撤：取消整句
  assert.strictEqual(st.active, false);
  c.close();
});

test('组合：最后一段确认即整句上屏；中间段确认只锁定推进', async () => {
  const c = await connect();
  await helloComp(c);
  await typeKeys(c, 'a4', 'womfxmzl');
  let st = await op(c, { type: 'composition.move', compositionId: 'a4', unit: 'word', delta: -1 });
  assert.strictEqual(st.cursor, 0);
  st = await op(c, { type: 'composition.select', compositionId: 'a4' }); // 空格确认第一段
  assert.strictEqual(st.type, 'composition.state');
  assert.ok(view(st).startsWith('[我们]|'));
  const done = await op(c, { type: 'composition.select', compositionId: 'a4' }); // 最后一段：整句上屏
  assert.strictEqual(done.type, 'composition.committed');
  assert.strictEqual(done.text, '我们现在');
  c.close();
});

test('组合：最后一段选更短的词不上屏，继续编辑剩下的部分', async () => {
  const c = await connect();
  await helloComp(c);
  let st = await typeKeys(c, 'a7', 'womfxmzl'); // 我们|现在，候选给最后一段
  const xian = st.candidates.findIndex(x => x.text === '先' && x.keys === 2);
  st = await op(c, { type: 'composition.select', compositionId: 'a7', index: xian });
  assert.strictEqual(st.type, 'composition.state', '剩下 zl 还没确认，不上屏');
  assert.ok(view(st).startsWith('我们|[先]|'), view(st));
  const done = await op(c, { type: 'composition.select', compositionId: 'a7' });
  assert.strictEqual(done.type, 'composition.committed');
  c.close();
});

test('组合：在中间插入/退格时锁定段平移或解锁，删空即取消', async () => {
  const c = await connect();
  await helloComp(c);
  let st = await typeKeys(c, 'a5', 'womfxmzlqu'); // 我们|现在|去
  st = await op(c, { type: 'composition.move', compositionId: 'a5', unit: 'word', delta: -1 });
  assert.strictEqual(st.cursor, 4);
  const i = st.candidates.findIndex(x => x.text === '先');
  st = await op(c, { type: 'composition.select', compositionId: 'a5', index: i });
  assert.ok(view(st).includes('[先]'));
  // 光标移到开头插入两个键（一个音节）：锁定段整体后移 2，仍在音节边界上，保留
  for (let k = 0; k < 3; k++) st = await op(c, { type: 'composition.move', compositionId: 'a5', unit: 'word', delta: -1 });
  assert.strictEqual(st.cursor, 0);
  st = await op(c, { type: 'composition.key', compositionId: 'a5', key: 'w' });
  assert.ok(!view(st).includes('[先]'), '打第一个键后锁定段错开半个音节，暂不生效');
  st = await op(c, { type: 'composition.key', compositionId: 'a5', key: 'o' });
  assert.strictEqual(st.rawCode, 'wowomfxmzlqu');
  assert.ok(view(st).includes('[先]'), view(st));
  // 光标移到锁定段「先」后面（下一段开头）退格删掉 m：锁定解除
  st = await op(c, { type: 'composition.move', compositionId: 'a5', unit: 'word', delta: 1 });
  while (st.cursor < 8) st = await op(c, { type: 'composition.move', compositionId: 'a5', unit: 'word', delta: 1 });
  assert.strictEqual(st.cursor, 8, JSON.stringify(st.preview));
  st = await op(c, { type: 'composition.backspace', compositionId: 'a5' });
  assert.strictEqual(st.rawCode, 'wowomfxzlqu');
  assert.ok(!view(st).includes('['), view(st));
  // 删空：组合结束
  st = await op(c, { type: 'composition.cancel', compositionId: 'a5' });
  assert.strictEqual(st.active, false);
  st = await typeKeys(c, 'a6', 'n');
  st = await op(c, { type: 'composition.backspace', compositionId: 'a6' });
  assert.strictEqual(st.active, false);
  c.close();
});

test('组合：迟到的旧组合消息不影响新组合；start 整串开始', async () => {
  const c = await connect();
  await helloComp(c);
  await typeKeys(c, 'old', 'ni');
  let st = await op(c, { type: 'composition.start', compositionId: 'new', code: 'nihk' });
  assert.strictEqual(view(st), '你好');
  st = await op(c, { type: 'composition.key', compositionId: 'old', key: 'x' }); // 旧 id：开新组合
  st = await op(c, { type: 'composition.backspace', compositionId: 'new' }); // new 已被替换：回最新状态，不执行
  assert.strictEqual(st.compositionId, 'old');
  c.close();
});

test('组合：非法参数返回 bad_request，不静默默认', async () => {
  const c = await connect();
  await helloComp(c);
  await typeKeys(c, 'bad1', 'nihk');
  for (const msg of [
    { type: 'composition.move', compositionId: 'bad1', delta: -1 },            // 缺 unit
    { type: 'composition.move', compositionId: 'bad1', unit: 'line', delta: 1 },
    { type: 'composition.move', compositionId: 'bad1', unit: 'char', delta: 0 },
    { type: 'composition.move', compositionId: 'bad1', to: 'middle' },
    { type: 'composition.delete', compositionId: 'bad1' },                     // 缺 to
    { type: 'composition.delete', compositionId: 'bad1', to: 'word' },
    { type: 'composition.highlight', compositionId: 'bad1' },
    { type: 'composition.highlight', compositionId: 'bad1', delta: 1, page: 1 },
    { type: 'composition.select', compositionId: 'bad1', index: -1 },
    { type: 'composition.select', compositionId: 'bad1', index: 1.5 },
  ]) {
    const r = await op(c, msg);
    assert.strictEqual(r.type, 'error', JSON.stringify(msg));
    assert.strictEqual(r.code, 'bad_request', JSON.stringify(msg));
  }
  const st = await op(c, { type: 'composition.move', compositionId: 'bad1', to: 'end' });
  assert.strictEqual(st.rawCode, 'nihk', '非法参数不改组合状态');
  c.close();
});

test('组合：按了本页没有的数字键、没候选时按空格，什么都不做（不是协议错误）', async () => {
  const c = await connect();
  await helloComp(c);
  let st = await typeKeys(c, 'oob1', 'nihk');
  const before = JSON.stringify(view(st));
  for (const msg of [
    { type: 'composition.select', compositionId: 'oob1', index: 6 },   // 每页 5 个时按 7
    { type: 'composition.select', compositionId: 'oob1', index: 99 },
  ]) {
    st = await op(c, msg);
    assert.strictEqual(st.type, 'composition.state', JSON.stringify(msg));
    assert.strictEqual(st.rawCode, 'nihk');
    assert.strictEqual(JSON.stringify(view(st)), before, '组合不变');
  }
  // 翻到末页，按末页不存在的下标
  while (st.hasMore) st = await op(c, { type: 'composition.highlight', compositionId: 'oob1', page: 1 });
  const n = st.candidates.length;
  if (n < 5) {
    st = await op(c, { type: 'composition.select', compositionId: 'oob1', index: n });
    assert.strictEqual(st.type, 'composition.state', '末页不满时按空位数字');
    assert.strictEqual(st.rawCode, 'nihk');
  }
  c.close();
});

test('组合：M-b 回到前面后 C-n/C-p 换高亮、M-n/M-p 翻页仍可用；光标在开头时编码显示不带多余空格', async () => {
  const c = await connect();
  await helloComp(c);
  await typeKeys(c, 'hl1', 'womfxmzlquiifj');
  let st = await op(c, { type: 'composition.move', compositionId: 'hl1', unit: 'word', delta: -1 });
  assert.strictEqual(st.cursor, 4);
  const first = st.candidates.map(x => x.text);
  st = await op(c, { type: 'composition.highlight', compositionId: 'hl1', delta: 1 });
  assert.strictEqual(st.selected, 1);
  st = await op(c, { type: 'composition.highlight', compositionId: 'hl1', delta: -1 });
  assert.strictEqual(st.selected, 0);
  assert.ok(st.hasMore, '这一段候选多于一页');
  st = await op(c, { type: 'composition.highlight', compositionId: 'hl1', page: 1 });
  assert.strictEqual(st.page, 1);
  assert.notDeepStrictEqual(st.candidates.map(x => x.text), first);
  st = await op(c, { type: 'composition.highlight', compositionId: 'hl1', page: -1 });
  assert.deepStrictEqual(st.candidates.map(x => x.text), first);
  st = await op(c, { type: 'composition.move', compositionId: 'hl1', to: 'start' });
  assert.strictEqual(st.codeDisplay, '| wo mf xm zl qu ii fj');
  c.close();
});

test('组合：单字平时有上限，M-n 翻过末页才接上剩下的单字；C-n 循环与移光标后恢复上限', async () => {
  const c = await connect();
  await helloComp(c);
  await typeKeys(c, 'fc1', 'ksxi');                        // 空袭
  let st = await op(c, { type: 'composition.move', compositionId: 'fc1', unit: 'char', delta: -1 });
  assert.strictEqual(st.cursor, 2, '光标在「袭」上');
  // C-p 从第一个绕回：只在有上限的列表里循环（不会绕到第 100 多个）
  st = await op(c, { type: 'composition.highlight', compositionId: 'fc1', delta: -1 });
  const cappedLast = st.page;
  assert.ok(cappedLast <= 12, `C-p 绕到有上限列表的末页（第 ${cappedLast} 页）`);
  // 一直 M-n 翻，直到出现「隙」
  let found = false, pages = 0, prevPage = -1;
  st = await op(c, { type: 'composition.move', compositionId: 'fc1', unit: 'char', delta: 1 });
  st = await op(c, { type: 'composition.move', compositionId: 'fc1', unit: 'char', delta: -1 });
  while (!found && pages++ < 60) {
    found = st.candidates.some(x => x.text === '隙');
    if (found) break;
    assert.ok(st.hasMore, `第 ${st.page} 页之后还有`);
    st = await op(c, { type: 'composition.highlight', compositionId: 'fc1', page: 1 });
    assert.ok(st.page > prevPage, '翻页前进');
    prevPage = st.page;
  }
  assert.ok(found, '翻页能翻到隙');
  assert.ok(st.page > cappedLast, '隙在原来上限之外');
  // 选中它：锁定为「隙」
  const i = st.candidates.findIndex(x => x.text === '隙');
  st = await op(c, { type: 'composition.select', compositionId: 'fc1', index: i });
  assert.ok(st.type === 'composition.committed' ? st.text === '空隙' : view(st).includes('隙'), JSON.stringify(st));
  c.close();
});

test('word.add：声明 wordManage 后造词回 word.ok 并首选；未声明与超长拒绝', async () => {
  const c = await connect();
  const ok = await hello(c, { capabilities: ['candidates', 'config', 'commit', 'wordManage'] });
  assert.ok(ok.capabilities.includes('wordManage'));
  c.send({ type: 'word.add', seq: 2, text: '空隙', pinyin: 'kongxi' });
  const r = await c.waitFor(m => m.type === 'word.ok' || m.type === 'error');
  assert.deepStrictEqual([r.type, r.action, r.text], ['word.ok', 'added', '空隙']);
  c.send({ type: 'query', seq: 3, code: 'ksxi', page: 0 });
  const q = await c.waitFor(m => m.type === 'candidates');
  assert.strictEqual(q.items[0].text, '空隙', '造词后首选');
  assert.strictEqual(q.items[0].source, 'user');
  c.send({ type: 'word.add', seq: 4, text: '我吃过晚饭了呀好吗', pinyin: 'wochiguowanfanleyahaoma' });
  const err = await c.waitFor(m => m.type === 'error');
  assert.strictEqual(err.code, 'bad_request', '超长拒绝');
  c.close();

  const c2 = await connect();
  await hello(c2); // 默认 capabilities 不含 wordManage
  c2.send({ type: 'word.add', seq: 2, text: '空隙', pinyin: 'kongxi' });
  const err2 = await c2.waitFor(m => m.type === 'error');
  assert.strictEqual(err2.code, 'bad_request', '未声明 wordManage 拒绝');
  c2.close();
});

test('commit.undo：整句上屏后 2 秒内删字按字数回滚关联，重复幂等', async () => {
  const c = await connect();
  await helloComp(c);
  const comp = 'undo-test-1';
  const send = (type, extra = {}) => c.send({ type, seq: 10, compositionId: comp, ...extra });
  // 打 ksxi 并锁定空、选隙整句上屏（最终确认才记关联）
  for (const key of 'ksxi') { send('composition.key', { key }); await c.waitFor(m => m.type === 'composition.state'); }
  send('composition.move', { to: 'start' });
  let st = await c.waitFor(m => m.type === 'composition.state');
  // 找「空」候选下标并选
  let idx = st.candidates.findIndex(i => i.text === '空');
  if (idx < 0) { // 翻页找
    for (let p = 0; p < 10 && idx < 0; p++) {
      send('composition.highlight', { page: 1 });
      st = await c.waitFor(m => m.type === 'composition.state');
      idx = st.candidates.findIndex(i => i.text === '空');
    }
  }
  assert.ok(idx >= 0, '应能选到空');
  send('composition.select', { index: idx });
  st = await c.waitFor(m => m.type === 'composition.state' || m.type === 'composition.committed');
  if (st.type === 'composition.state') {
    // 光标在隙处，翻页选隙
    idx = st.candidates.findIndex(i => i.text === '隙');
    for (let p = 0; p < 30 && idx < 0; p++) {
      send('composition.highlight', { page: 1 });
      st = await c.waitFor(m => m.type === 'composition.state');
      idx = st.candidates.findIndex(i => i.text === '隙');
    }
    assert.ok(idx >= 0, '应能选到隙');
    send('composition.select', { index: idx });
    st = await c.waitFor(m => m.type === 'composition.committed' || m.type === 'composition.state');
  }
  assert.strictEqual(st.type, 'composition.committed');
  assert.strictEqual(st.text, '空隙');
  assert.strictEqual(st.commitId, comp);
  // 删 1 字：回滚空→隙关联
  c.send({ type: 'commit.undo', seq: 20, commitId: comp, deletedChars: 1, reason: 'backspace' });
  let ok = await c.waitFor(m => m.type === 'commit.undo.ok');
  assert.strictEqual(ok.applied, true);
  // 重复同一删除数：幂等
  c.send({ type: 'commit.undo', seq: 21, commitId: comp, deletedChars: 1, reason: 'backspace' });
  ok = await c.waitFor(m => m.type === 'commit.undo.ok');
  assert.strictEqual(ok.applied, false);
  // 未知 id 不报错
  c.send({ type: 'commit.undo', seq: 22, commitId: 'nope', deletedChars: 1, reason: 'backspace' });
  ok = await c.waitFor(m => m.type === 'commit.undo.ok');
  assert.strictEqual(ok.applied, false);
  c.close();
});

test('commit segments + autoCoin：空+隙自动造词首选；多词连接不造；segments 非法拒绝', async () => {
  const c = await connect();
  await hello(c, { capabilities: ['candidates', 'config', 'commit', 'wordManage'] });
  c.send({ type: 'commit', seq: 2, commitId: 'auto-1', text: '空隙', pinyin: 'kongxi', autoCoin: true,
           segments: [{ text: '空', pinyin: 'kong' }, { text: '隙', pinyin: 'xi' }] });
  const ok = await c.waitFor(m => m.type === 'commit.ok' || m.type === 'error');
  assert.strictEqual(ok.coined, '空隙');
  c.send({ type: 'query', seq: 3, code: 'ksxi', page: 0 });
  const q = await c.waitFor(m => m.type === 'candidates');
  assert.strictEqual(q.items[0].text, '空隙', '自动造词后首选');
  assert.strictEqual(q.items[0].source, 'user');
  // 多词连接：只记关联，commit.ok 不带 coined
  c.send({ type: 'commit', seq: 4, commitId: 'auto-2', text: '我们学习', pinyin: 'womenxuexi', autoCoin: true,
           segments: [{ text: '我们', pinyin: 'women' }, { text: '学习', pinyin: 'xuexi' }] });
  const ok2 = await c.waitFor(m => m.type === 'commit.ok' || m.type === 'error');
  assert.strictEqual(ok2.coined, undefined);
  // segments 非法
  c.send({ type: 'commit', seq: 5, text: '空隙', pinyin: 'kongxi', segments: [{ text: '空' }] });
  const err = await c.waitFor(m => m.type === 'error');
  assert.strictEqual(err.code, 'bad_request');
  c.close();
});

test('word.delete：全清+统一黑名单回 word.ok.action，未声明 wordManage 拒绝', async () => {
  const c = await connect();
  await hello(c, { capabilities: ['candidates', 'config', 'commit', 'wordManage'] });
  const del = async (extra) => {
    c.send({ type: 'word.delete', seq: 9, ...extra });
    return c.waitFor(m => m.type === 'word.ok' || m.type === 'error');
  };
  // 预置词 → blacklisted，之后查询不出现
  let r = await del({ text: '空袭', pinyin: 'kongxi' });
  assert.deepStrictEqual([r.type, r.action], ['word.ok', 'blacklisted']);
  c.send({ type: 'query', seq: 10, code: 'ksxi', page: 0 });
  let q = await c.waitFor(m => m.type === 'candidates');
  assert.ok(!q.items.some(i => i.text === '空袭'), '黑名单过滤');
  // 手工再造 → unblacklisted
  c.send({ type: 'word.add', seq: 11, text: '空袭', pinyin: 'kongxi' });
  r = await c.waitFor(m => m.type === 'word.ok');
  assert.strictEqual(r.action, 'unblacklisted');
  // 自造词 → userWordDeleted，并统一进黑名单
  // （用事仙避开与后续空隙造词测试共享同一用户库的顺序依赖）
  c.send({ type: 'word.add', seq: 12, text: '事仙', pinyin: 'shixian' });
  await c.waitFor(m => m.type === 'word.ok');
  r = await del({ text: '事仙', pinyin: 'shixian' });
  assert.strictEqual(r.action, 'userWordDeleted');
  const segs = [{ text: '事', pinyin: 'shi' }, { text: '仙', pinyin: 'xian' }];
  // 有原样编码（autoCoin:false）的 commit 不造词、不移出黑名单
  c.send({ type: 'commit', seq: 13, commitId: 'del-raw', text: '事仙', pinyin: 'shixian', autoCoin: false, segments: segs });
  const ok3 = await c.waitFor(m => m.type === 'commit.ok' || m.type === 'error');
  assert.strictEqual(ok3.coined, undefined, 'autoCoin:false 不造词');
  c.send({ type: 'query', seq: 14, code: 'uixm', page: 0 });
  q = await c.waitFor(m => m.type === 'candidates');
  assert.ok(!q.items.some(i => i.text === '事仙'), '删后候选不出现');
  // 用户再次逐字拼出来：移出黑名单，回到试用期
  c.send({ type: 'commit', seq: 15, commitId: 'del-revive', text: '事仙', pinyin: 'shixian', autoCoin: true, segments: segs });
  const ok4 = await c.waitFor(m => m.type === 'commit.ok' || m.type === 'error');
  assert.strictEqual(ok4.coined, '事仙', '再次拼出即重新认可');
  // 单字 → demoted：不删、不进黑名单，只排到同音单字最后
  r = await del({ text: '的', pinyin: 'de' });
  assert.deepStrictEqual([r.type, r.action], ['word.ok', 'demoted']);
  c.send({ type: 'query', seq: 16, code: 'de', page: 0, pageSize: 60 });
  q = await c.waitFor(m => m.type === 'candidates' && m.seq === 16);
  const chars = q.items.filter(i => [...i.text].length === 1 && i.pinyin === 'de').map(i => i.text);
  assert.ok(chars.includes('的'), '单字降权后仍可选');
  assert.strictEqual(chars[chars.length - 1], '的', '降权单字排在同音单字最后');
  c.close();
  const c2 = await connect();
  await hello(c2);
  c2.send({ type: 'word.delete', seq: 2, text: '空袭', pinyin: 'kongxi' });
  const err = await c2.waitFor(m => m.type === 'error');
  assert.strictEqual(err.code, 'bad_request', '未声明 wordManage 拒绝');
  c2.close();
});

test('整句组合最终确认统一自学习：空+隙造词首选、多词只关联、删字回滚造词', async () => {
  const c = await connect();
  await helloComp(c);
  // 打 ksxi，移回开头逐段选空、隙（翻页找单字候选）
  let st = await typeKeys(c, 'coin1', 'ksxi');
  st = await op(c, { type: 'composition.move', compositionId: 'coin1', to: 'start' });
  const pick = async (id, word, cur) => {
    let s = cur;
    for (let page = 0; page < 20; page++) {
      const idx = s.candidates.findIndex(i => i.text === word);
      if (idx >= 0) return op(c, { type: 'composition.select', compositionId: id, index: idx });
      s = await op(c, { type: 'composition.highlight', compositionId: id, page: 1 });
    }
    throw new Error(`候选里找不到 ${word}`);
  };
  st = await pick('coin1', '空', st);
  const committed = await pick('coin1', '隙', st);
  assert.strictEqual(committed.type, 'composition.committed');
  assert.strictEqual(committed.text, '空隙');
  assert.strictEqual(committed.coined, '空隙', '整句确认含单字段记自造词');
  c.send({ type: 'query', seq: 900, code: 'ksxi', page: 0 });
  let q = await c.waitFor(m => m.type === 'candidates');
  assert.strictEqual(q.items[0].text, '空隙', '整句造词后 ksxi 首选空隙');
  assert.strictEqual(q.items[0].source, 'user');
  // 2 秒内删字回滚自动造词
  c.send({ type: 'commit.undo', seq: 901, commitId: committed.commitId, deletedChars: 1 });
  const undo = await c.waitFor(m => m.type === 'commit.undo.ok');
  assert.strictEqual(undo.applied, true);
  c.send({ type: 'query', seq: 902, code: 'ksxi', page: 0 });
  q = await c.waitFor(m => m.type === 'candidates');
  assert.ok(!(q.items[0].text === '空隙' && q.items[0].score >= 101), '删字后自造词撤掉（不再用户档首选）');
  // 多词整句确认：只记关联不造词
  st = await typeKeys(c, 'coin2', 'womfxmxi'); // 我们学习
  const committed2 = await op(c, { type: 'composition.commit', compositionId: 'coin2' });
  assert.strictEqual(committed2.type, 'composition.committed');
  assert.strictEqual(committed2.coined, undefined, '多词整句不造词');
  c.close();
});

test('整句弱确认：没锁定就上屏（回车或末段空格）不造词，锁定过才照常学（v2 §1.6 第 4 步）', async () => {
  const c = await connect();
  await helloComp(c);
  // 回包里分数字段是 freq（v1/01 候选字段）
  const top = async () => (await op(c, { type: 'query', code: 'nvlt', page: 0, pageSize: 5 })).items
    .find(i => i.text === '虐略');
  // 回车照单全收：弱确认，不造词，组合停在试用档
  for (let k = 0; k < 3; k++) {
    await typeKeys(c, `wk${k}`, 'nvlt');
    const r = await op(c, { type: 'composition.commit', compositionId: `wk${k}` });
    assert.strictEqual(r.type, 'composition.committed');
    assert.strictEqual(r.text, '虐略');
    assert.strictEqual(r.coined, undefined, '弱确认不造词');
  }
  // 末段空格整句上屏也一样（看有没有锁定，不看按键）
  await typeKeys(c, 'wk-sp', 'nvlt');
  const sp = await op(c, { type: 'composition.select', compositionId: 'wk-sp' });
  assert.strictEqual(sp.type, 'composition.committed');
  assert.strictEqual(sp.coined, undefined, '末段空格没锁定也是弱确认');
  assert.ok((await top()).freq < 101, '多次弱确认仍在试用档');
  // 锁定过一段（选了「虐」）再上屏：照常学，含单字段造词
  await typeKeys(c, 'st1', 'nvlt');
  await op(c, { type: 'composition.move', compositionId: 'st1', to: 'start' });
  let st = await op(c, { type: 'composition.highlight', compositionId: 'st1', delta: 0 });
  for (let p = 0; p < 20 && !st.candidates.some(i => i.text === '虐'); p++)
    st = await op(c, { type: 'composition.highlight', compositionId: 'st1', page: 1 });
  st = await op(c, { type: 'composition.select', compositionId: 'st1', index: st.candidates.findIndex(i => i.text === '虐') });
  const r = await op(c, { type: 'composition.commit', compositionId: 'st1' });
  assert.strictEqual(r.type, 'composition.committed');
  assert.strictEqual(r.coined, '虐略', '锁定过再上屏照常造词');
  c.close();
});

test('组合 cancel 带本地文字对账：不一致回滚学习、一致保留、幂等、迟到操作忽略（三审）', async () => {
  const c = await connect();
  await helloComp(c);
  // 服务端先学完（commit），cancel 带不一致的本地文字 -> 整体回滚
  await typeKeys(c, 'cx1', 'ltly'); // 略|绿，没锁定直接上屏是弱确认：只记关联（v2 §1.6 第 4 步）
  let r = await op(c, { type: 'composition.commit', compositionId: 'cx1' });
  assert.strictEqual(r.type, 'composition.committed');
  await op(c, { type: 'composition.cancel', compositionId: 'cx1', localText: '' });
  await op(c, { type: 'composition.cancel', compositionId: 'cx1', localText: '' }); // 幂等
  let q = await op(c, { type: 'query', code: 'ltly', page: 0, pageSize: 5 });
  assert.ok(!q.items.some(i => i.text === '略绿' && i.source === 'user'), 'cancel 对账回滚后略绿不在用户档');
  // 一致：保留学习
  await typeKeys(c, 'cx2', 'ltly');
  r = await op(c, { type: 'composition.commit', compositionId: 'cx2' });
  await op(c, { type: 'composition.cancel', compositionId: 'cx2', localText: r.text });
  q = await op(c, { type: 'query', code: 'ltly', page: 0, pageSize: 5 });
  assert.ok(q.items.some(i => i.text === '略绿' && i.source === 'user'), '文字一致保留学习');
  // cancel 先到：后续同 id 操作忽略，不学习
  await typeKeys(c, 'cx3', 'ltly');
  await op(c, { type: 'composition.cancel', compositionId: 'cx3', localText: '' });
  const st = await op(c, { type: 'composition.commit', compositionId: 'cx3' });
  assert.strictEqual(st.active, false, 'cancel 后迟到 commit 被忽略');
  // localText 超长拒绝
  const bad = await op(c, { type: 'composition.cancel', compositionId: 'cx4', localText: 'x'.repeat(1025) });
  assert.strictEqual(bad.type, 'error');
  c.close();
});

test('组合：词中间选关联组合按 parts 拆段锁定、上屏逐段学习（v2 §1.8）', async () => {
  const c = await connect();
  await helloComp(c);
  await typeKeys(c, 'cmb1', 'womfxmzlquiifj');
  await op(c, { type: 'composition.move', compositionId: 'cmb1', to: 'start' });
  let st;
  for (let k = 0; k < 3; k++) st = await op(c, { type: 'composition.move', compositionId: 'cmb1', unit: 'char', delta: 1 });
  assert.strictEqual(st.cursor, 6);
  const i = st.candidates.findIndex(x => x.text === '再去吃饭');
  assert.ok(i >= 0, `组合在第一页：${st.candidates.map(x => x.text)}`);
  assert.deepStrictEqual(st.candidates[i].parts.map(p => p.text), ['再去', '吃饭'], 'parts 也只带 text');
  assert.strictEqual(st.candidates[i].start, undefined, '起点就是当前候选位置时不带 start');
  const done = await op(c, { type: 'composition.select', compositionId: 'cmb1', index: i });
  assert.strictEqual(done.type, 'composition.committed', '锁到句尾即整句上屏');
  assert.strictEqual(done.text, '我们现再去吃饭');
  assert.strictEqual(done.coined, undefined, '左半边「现」是系统原样锁的，不算单字段，不造词（Muse 审 PR #8）');
  // 逐段学：记了 再去→吃饭 的关联，没把「再去吃饭」当一个词学
  c.send({ type: 'query', seq: 960, code: 'zlquiifj', page: 0 });
  const q = await c.waitFor(m => m.type === 'candidates' && m.seq === 960);
  const it = q.items.find(x => x.text === '再去吃饭');
  assert.ok(it && it.parts && it.parts.length === 2, JSON.stringify(it));
  assert.strictEqual(it.source, 'user', '段间关联已学');
  c.close();
});

test('组合：末尾跨段整词带 start，选中覆盖前一段并整句上屏（v2 §1.8）', async () => {
  const c = await connect();
  await helloComp(c);
  for (let k = 0; k < 6; k++) {
    c.send({ type: 'commit', seq: 970 + k, text: '吗上', pinyin: 'mashang', autoCoin: false,
             segments: [{ text: '吗', pinyin: 'ma' }, { text: '上', pinyin: 'shang' }] });
    await c.waitFor(m => m.seq === 970 + k);
  }
  const st = await typeKeys(c, 'xs1', 'mauh');
  assert.strictEqual(view(st), '吗|上');
  assert.strictEqual(st.candidates[0].text, '上', '当前文字仍第一');
  const i = st.candidates.findIndex(x => x.text === '马上');
  assert.ok(i > 0, st.candidates.map(x => x.text).join(' '));
  assert.strictEqual(st.candidates[i].start, 0);
  assert.strictEqual(st.candidates[i].keys, 4);
  const done = await op(c, { type: 'composition.select', compositionId: 'xs1', index: i });
  assert.strictEqual(done.type, 'composition.committed');
  assert.strictEqual(done.text, '马上');
  assert.strictEqual(done.coined, undefined, '整词上屏不触发含单字段的自动造词');
  c.close();
});

// ---- 上下文联动完整版（02 §7）----
async function helloCtx(c, config) {
  return hello(c, { capabilities: ['candidates','config','commit','composition','wordManage','context','cursorTracking','surroundingText'],
    ...(config ? { config } : {}) });
}
async function commit(c, seq, commitId, text, pinyin, chainId='chain-1') {
  c.send({ type:'commit', seq, commitId, text, pinyin, chainId });
  await c.waitFor(m => m.type==='commit.ok' && m.seq===seq);
}
async function queryCtx(c, seq, extra={}) {
  c.send({ type:'query', seq, code:'ksxi', page:0, pageSize:10, chainId:'chain-1', ...extra });
  return c.waitFor(m => m.type==='candidates' && m.seq===seq);
}

test('context：句内全保留、逗号降权、句末清空、显式 ContextRef', async () => {
  const c = await connect(); await helloCtx(c);
  await commit(c, 1, 'ctx-1', '空', 'kong');
  await commit(c, 2, 'ctx-2', '隙', 'xi');
  let r = await queryCtx(c, 3);
  assert.equal(r.contextUsed, 2, '句内两个 commit 全保留');
  assert.ok(r.items.some(i => i.text==='空隙'), '关联组合露面');
  c.send({ type:'context.event', seq:4, kind:'comma' });
  r = await queryCtx(c, 5);
  assert.equal(r.contextUsed, 2, '逗号后仍参考（降权）');
  c.send({ type:'context.reset', seq:6, chainId:'chain-1', reason:'bufferChanged' });
  r = await queryCtx(c, 7);
  assert.equal(r.contextUsed, 0, '断链停自动联动');
  r = await queryCtx(c, 8, { context:[{ commitId:'ctx-1' }, { commitId:'unknown' }] });
  assert.equal(r.contextUsed, 1, '显式引用仍可用，未知 id 静默跳过');
  c.send({ type:'context.clear', seq:9, reason:'sentenceEnd' });
  r = await queryCtx(c, 10, { context:[{ commitId:'ctx-1' }] });
  assert.equal(r.contextUsed, 0, '句末清空后旧 id 失效');
  c.close();
});

test('context：删除/左右移动推断、上下鼠标只参考；capabilities.update 未实现', async () => {
  const c = await connect(); await helloCtx(c);
  await commit(c, 1, 'd-1', '我们', 'women');
  await commit(c, 2, 'd-2', '中国', 'zhongguo');
  c.send({ type:'context.event', seq:3, kind:'moveUpDownMouse' });
  assert.equal((await queryCtx(c, 4)).contextUsed, 2, '上下/鼠标不断链');
  c.send({ type:'context.event', seq:5, kind:'delete', deletedChars:2 });
  assert.equal((await queryCtx(c, 6)).contextUsed, 1, '删除推断废弃被删 commit');
  c.send({ type:'context.event', seq:7, kind:'moveLeftRight', distance:2 });
  assert.equal((await queryCtx(c, 8)).contextUsed, 0, '左移推断废弃');
  await commit(c, 9, 'd-3', '你好', 'nihao');
  // capabilities.update 半成品已删（v2 §10.3）：未实现即 unknown_type，
  // 不清历史、不回写死的 app.state，App 状态批次再加
  c.send({ type:'capabilities.update', seq:10, app:{id:'macos:example',displayName:'Example',kind:'normal'},
           capabilities:['candidates','config','commit','context'], commitUndo:'full', mode:'zh' });
  const err = await c.waitFor(m => m.type==='error' && m.seq===10);
  assert.equal(err.code, 'unknown_type');
  assert.equal((await queryCtx(c, 11)).contextUsed, 1, '未实现消息不清历史');
  c.close();
});

test('context：surroundingBefore、空 code 联想、历史上限与 idle 清空', async () => {
  const c = await connect(); await helloCtx(c);
  await commit(c, 1, 's-1', '我们', 'women');
  await commit(c, 2, 's-2', '中国', 'zhongguo');
  let r = await queryCtx(c, 3, { code:'', context:[{ text:'我们', pinyin:'women' }] });
  assert.ok(r.items.some(i => i.text==='中国'), '空 code + context 联想下一词');
  r = await queryCtx(c, 4, { surroundingBefore:'我去大阪，我们' });
  assert.ok(r.contextUsed >= 1, 'surroundingBefore 解析出上下文词');
  c.close();

  const c2 = await connect();
  await helloCtx(c2, { schemaVersion:1, scheme:'microsoft-shuangpin', pageSize:5,
    contextHistory:{ enabled:true, maxItems:2, maxChars:512, idleClearMs:60000 } });
  await commit(c2, 1, 'cap-1', '你好', 'nihao');
  await commit(c2, 2, 'cap-2', '世界', 'shijie');
  await commit(c2, 3, 'cap-3', '中国', 'zhongguo');
  assert.equal((await queryCtx(c2, 4)).contextUsed, 2, 'maxItems 上限');
  c2.close();

  const c3 = await connect();
  await helloCtx(c3, { schemaVersion:1, scheme:'microsoft-shuangpin', pageSize:5,
    contextHistory:{ enabled:true, maxItems:50, maxChars:512, idleClearMs:1 } });
  await commit(c3, 1, 'idle-1', '你好', 'nihao');
  await new Promise(r => setTimeout(r, 10));
  assert.equal((await queryCtx(c3, 2)).contextUsed, 0, 'idle 超时清空');
  c3.close();
});

test('context：segments 整批 commit 逐段进历史，undo 整批废弃；逗号后不记相邻关联', async () => {
  const c = await connect(); await helloCtx(c);
  c.send({ type: 'commit', seq: 1, commitId: 'seg-1', chainId: 'chain-1', text: '空隙', pinyin: 'kongxi',
           autoCoin: true, segments: [{ text: '空', pinyin: 'kong' }, { text: '隙', pinyin: 'xi' }] });
  const ok = await c.waitFor(m => m.type === 'commit.ok' && m.seq === 1);
  assert.strictEqual(ok.coined, '空隙', '整批造词判断保留');
  let r = await queryCtx(c, 2);
  assert.equal(r.contextUsed, 2, 'segments 逐段进句内历史');
  r = await queryCtx(c, 3, { context: [{ commitId: 'seg-1#0' }, { commitId: 'seg-1#1' }] });
  assert.equal(r.contextUsed, 2, '段历史可用 commitId#i 引用');
  c.send({ type: 'context.event', seq: 4, kind: 'comma' });
  await commit(c, 5, 'seg-2', '中国', 'zhongguo');
  r = await queryCtx(c, 6, { code: '', context: [{ text: '隙', pinyin: 'xi' }] });
  assert.ok(!r.items.some(i => i.text === '中国'), '跨逗号不记相邻关联');
  c.send({ type: 'commit.undo', seq: 7, commitId: 'seg-1', deletedChars: 2 });
  const undo = await c.waitFor(m => m.type === 'commit.undo.ok');
  assert.strictEqual(undo.applied, true);
  r = await queryCtx(c, 8, { context: [{ commitId: 'seg-1#0' }] });
  assert.equal(r.contextUsed, 0, 'undo 后段历史废弃');
  c.close();
});

test('context：整句组合换新链 + surroundingBefore，不把旧链尾当相邻 prev 学习', async () => {
  const c = await connect(); await helloCtx(c);
  await commit(c, 1, 'old-1', '我们', 'women', 'chain-old');
  c.send({ type: 'composition.start', seq: 2, compositionId: 'ctx-comp', code: 'ksxi',
           chainId: 'chain-new', surroundingBefore: '我们' });
  await c.waitFor(m => m.type === 'composition.state' && m.seq === 2);
  c.send({ type: 'composition.commit', seq: 3, compositionId: 'ctx-comp' });
  const done = await c.waitFor(m => m.type === 'composition.committed');
  assert.strictEqual(done.text, '空隙');
  let r = await queryCtx(c, 4, { chainId: 'chain-new' });
  assert.ok(r.contextUsed >= 1, '整句上屏段进新链历史');
  r = await queryCtx(c, 5, { code: '', context: [{ text: '我们', pinyin: 'women' }] });
  assert.ok(!r.items.some(i => i.text === '空' || i.text === '空隙'),
    'surroundingBefore 是参考，不记 我们→空 相邻关联');
  c.close();
});

test('context：word.delete 后历史与联想都不再带被删词', async () => {
  const c = await connect(); await helloCtx(c);
  await commit(c, 1, 'del-1', '我们', 'women');
  await commit(c, 2, 'del-2', '中国', 'zhongguo');
  c.send({ type: 'word.delete', seq: 3, text: '中国', pinyin: 'zhongguo' });
  const ok = await c.waitFor(m => m.type === 'word.ok' && m.seq === 3);
  assert.strictEqual(ok.action, 'blacklisted');
  assert.equal((await queryCtx(c, 4)).contextUsed, 1, '被删词从句内历史清掉');
  const r = await queryCtx(c, 5, { code: '', context: [{ text: '我们', pinyin: 'women' }] });
  assert.ok(!r.items.some(i => i.text === '中国'), '黑名单词联想不露面');
  c.close();
});

test('context：上下移动降权后恢复相邻学习；句完一律清空（keepSentences 已退场）', async () => {
  const c = await connect(); await helloCtx(c);
  await commit(c, 1, 'ref-1', '我们', 'women');
  c.send({ type: 'context.event', seq: 2, kind: 'moveUpDownMouse' });
  await commit(c, 3, 'ref-2', '中国', 'zhongguo');
  await commit(c, 4, 'ref-3', '学习', 'xuexi');
  let r = await queryCtx(c, 5, { code: '', context: [{ text: '我们', pinyin: 'women' }] });
  assert.ok(!r.items.some(i => i.text === '中国'), '不跨参考点记关联');
  r = await queryCtx(c, 6, { code: '', context: [{ text: '中国', pinyin: 'zhongguo' }] });
  assert.ok(r.items.some(i => i.text === '学习'), '参考后新 commit 之间恢复记关联');
  c.close();

  const c2 = await connect();
  // 旧前端仍带 contextKeepSentences 也无效：不回显、句完照常整表清空
  const ok2 = await helloCtx(c2, { schemaVersion: 1, scheme: 'microsoft-shuangpin', pageSize: 5, contextKeepSentences: 1 });
  assert.equal(ok2.config.contextKeepSentences, undefined, '退场字段不回显');
  await commit(c2, 1, 'keep-1', '我们', 'women', 'chain-a');
  c2.send({ type: 'context.clear', seq: 2, reason: 'sentenceEnd' });
  await commit(c2, 3, 'keep-2', '中国', 'zhongguo', 'chain-b');
  r = await queryCtx(c2, 4, { chainId: 'chain-b' });
  assert.equal(r.contextUsed, 1, '上一句不保留降权联动，只剩新链');
  r = await queryCtx(c2, 5, { context: [{ commitId: 'keep-1' }] });
  assert.equal(r.contextUsed, 0, '句完后旧 commitId 失效');
  c2.close();
});

test('context：不带 chainId 的前端，context.reset 后旧历史不再自动联动、也不跨断链学关联', async () => {
  const c = await connect(); await helloCtx(c);
  c.send({ type: 'commit', seq: 1, commitId: 'auto-a', text: '春天', pinyin: 'chuntian' });
  await c.waitFor(m => m.type === 'commit.ok' && m.seq === 1);
  c.send({ type: 'context.reset', seq: 2 });
  c.send({ type: 'commit', seq: 3, commitId: 'auto-b', text: '花朵', pinyin: 'huaduo' });
  await c.waitFor(m => m.type === 'commit.ok' && m.seq === 3);
  const q = await queryCtx(c, 4, { chainId: undefined });
  assert.equal(q.contextUsed, 1, '断链后只剩新链的 花朵');
  const r = await queryCtx(c, 5, { chainId: undefined, code: '', context: [{ text: '春天', pinyin: 'chuntian' }] });
  assert.ok(!r.items.some(i => i.text === '花朵'), '没有跨断链学到 春天→花朵');
  c.close();
});
