// 区域镜像协议测试（v2 §10.2 第一期，01 §8.1、02 §7.4）：真起服务端，user.db 用临时文件。
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');
const { regionHash: H } = require('../region');

const PORT = 18723;
const PASSWORD = 'test-password';
let server, tmpDir;

function connect() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    const waiters = [], inbox = [];
    ws.on('message', (data) => {
      const msg = JSON.parse(data);
      inbox.push(msg);
      const i = waiters.findIndex(w => w.pred(msg));
      if (i >= 0) waiters.splice(i, 1)[0].resolve(msg);
    });
    ws.on('error', reject);
    ws.on('open', () => resolve({
      ws, inbox,
      send: (obj) => ws.send(JSON.stringify(obj)),
      waitFor: (pred) => new Promise((res, rej) => {
        const timer = setTimeout(() => rej(new Error('waitFor timeout')), 5000);
        waiters.push({ pred, resolve: (m) => { clearTimeout(timer); res(m); } });
      }),
      // 收到某条回包后，看在它之前到达的 regionDropped
      dropped: () => inbox.filter(m => m.type === 'context.regionDropped'),
      close: () => ws.close(),
    }));
  });
}

const BASE_CAPS = ['candidates', 'config', 'commit', 'composition', 'wordManage', 'context', 'cursorTracking', 'surroundingText'];
async function hello(c, { caps = [...BASE_CAPS, 'contextRegion'], config } = {}) {
  c.send({ type: 'hello', seq: 0, protocol: 1, client: { kind: 'emacs', name: 'test', version: '0' },
           ...(caps === null ? {} : { capabilities: caps }), password: PASSWORD, ...(config ? { config } : {}) });
  return c.waitFor(m => m.type === 'hello.ok' || m.type === 'error');
}

// 前端模拟：本地维护区域文字，按 01 §8.1 带插入后哈希
function frontend(c, chainId) {
  let text = '', seq = 100;
  const f = {
    get text() { return text; },
    async open(t, pinyin, segments, commitId = `o${seq}`) {
      text = t;
      return f.raw({ type: 'commit', commitId, chainId, text: t, pinyin, regionOpen: true, regionOffset: 0,
                     regionHash: H(t), ...(segments ? { segments } : {}) });
    },
    async commit(t, pinyin, offset = [...text].length, extra = {}) {
      const cs = [...text];
      text = cs.slice(0, offset).join('') + t + cs.slice(offset).join('');
      return f.raw({ type: 'commit', commitId: `c${seq}`, chainId, text: t, pinyin, regionOffset: offset,
                     regionHash: H(text), ...extra });
    },
    edit(offset, deletedChars, t) {
      const cs = [...text];
      text = cs.slice(0, offset).join('') + t + cs.slice(offset + deletedChars).join('');
      c.send({ type: 'context.edit', seq: ++seq, chainId, offset, deletedChars, text: t, regionHash: H(text) });
    },
    trim(chars) {
      text = [...text].slice(chars).join('');
      c.send({ type: 'context.trim', seq: ++seq, chainId, chars, regionHash: H(text) });
    },
    async query(code = 'ksxi', offset = [...text].length, extra = {}) {
      const s = ++seq;
      c.send({ type: 'query', seq: s, code, page: 0, pageSize: 10, chainId, regionOffset: offset, regionHash: H(text), ...extra });
      return c.waitFor(m => m.type === 'candidates' && m.seq === s);
    },
    async raw(msg) {
      const s = ++seq;
      c.send({ ...msg, seq: s });
      return c.waitFor(m => (m.type === 'commit.ok' || m.type === 'error') && m.seq === s);
    },
    setText(t) { text = t; },
  };
  return f;
}

// 空 code 联想：显式 context 只给 word，看后继里有没有 next（验证学到了 word→next 关联）
async function predicts(c, word, pinyin, next, seq) {
  c.send({ type: 'query', seq, code: '', page: 0, pageSize: 20, context: [{ text: word, pinyin }] });
  const r = await c.waitFor(m => m.type === 'candidates' && m.seq === seq);
  return r.items.some(i => i.text === next);
}

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ime-region-test-'));
  server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), String(PORT)], {
    env: { ...process.env, IME_PASSWORD: PASSWORD, IME_USER_DB: path.join(tmpDir, 'user.db') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', d => { if (String(d).includes('ime server')) resolve(); });
    server.stderr.on('data', d => process.stderr.write(d));
    server.on('exit', code => reject(new Error(`server exited ${code}`)));
  });
});
after(() => { server.kill(); fs.rmSync(tmpDir, { recursive: true, force: true }); });

test('门控：未声明 contextRegion 时区域消息回 unknown_type、区域字段忽略，仍走链自动组装', async () => {
  const c = await connect();
  const ok = await hello(c, { caps: BASE_CAPS });
  assert.ok(!ok.capabilities.includes('contextRegion'));
  const f = frontend(c, 'g-1');
  await f.open('我们', 'women');
  await f.commit('中国', 'zhongguo');
  c.send({ type: 'context.edit', seq: 5, chainId: 'g-1', offset: 0, deletedChars: 0, text: 'x', regionHash: 'x' });
  assert.strictEqual((await c.waitFor(m => m.type === 'error' && m.seq === 5)).code, 'unknown_type');
  const r = await f.query('ksxi', 0, { regionHash: 'bogus' });
  assert.strictEqual(r.contextUsed, 2, '偏移与哈希都被忽略，用链自动组装');
  assert.strictEqual(c.dropped().length, 0, '不建镜像，也不回 regionDropped');
  c.close();

  const c2 = await connect();
  const ok2 = await hello(c2, { caps: null });
  assert.ok(!ok2.capabilities.includes('contextRegion'), '不带 capabilities 的旧前端不被当成区域前端');
  assert.ok(ok2.capabilities.includes('composition'));
  c2.close();
});

test('区域上下文：开区域、接着打取光标左侧；不带区域字段时没有上下文，不回退到链', async () => {
  const c = await connect();
  assert.ok((await hello(c)).capabilities.includes('contextRegion'));
  const f = frontend(c, 'r-1');
  await f.open('我们', 'women');
  await f.commit('中国', 'zhongguo');
  assert.strictEqual((await f.query()).contextUsed, 2);
  assert.strictEqual((await f.query('ksxi', 2)).contextUsed, 1, '光标在两词之间只取左边');
  assert.strictEqual((await f.query('ksxi', 0)).contextUsed, 0);
  c.send({ type: 'query', seq: 50, code: 'ksxi', page: 0, pageSize: 10, chainId: 'r-1' });
  const r = await c.waitFor(m => m.type === 'candidates' && m.seq === 50);
  assert.strictEqual(r.contextUsed, 0, '光标不在区域内：不用链自动组装');
  assert.strictEqual((await f.query('ksxi', 4, { surroundingBefore: '你好' })).contextUsed, 1, 'surroundingBefore 优先于区域');
  assert.strictEqual(c.dropped().length, 0);
  c.close();
});

test('学习左邻：插入点左边紧邻的词段；对不上账照常学但不带左邻，也不拿链尾兜底', async () => {
  const c = await connect(); await hello(c);
  const f = frontend(c, 'l-1');
  await f.open('苹果', 'pingguo');
  await f.commit('飞机', 'feiji');
  assert.ok(await predicts(c, '苹果', 'pingguo', '飞机', 10), '落位前的左邻 苹果→飞机 学到');
  // 插到词中间：左邻是拆出的左半
  await f.commit('灯泡', 'dengpao', 1);
  assert.strictEqual(f.text, '苹灯泡果飞机');
  assert.ok(await predicts(c, '苹', 'ping', '灯泡', 11), '词中间插入，左邻取左半');
  // 哈希对不上：照常学（commit.ok），回 hashMismatch，不带左邻
  const ok = await f.raw({ type: 'commit', commitId: 'bad', chainId: 'l-1', text: '雨伞', pinyin: 'yusan',
                           regionOffset: 6, regionHash: 'ffffffffffffffff' });
  assert.strictEqual(ok.type, 'commit.ok');
  assert.deepStrictEqual(c.dropped().map(d => [d.chainId, d.reason]), [['l-1', 'hashMismatch']]);
  assert.ok(!(await predicts(c, '飞机', 'feiji', '雨伞', 12)), '对不上不学左邻');
  // 之后该 chainId 的区域字段一律不用：回 unknownChain，也不用链尾兜底
  const ok2 = await f.raw({ type: 'commit', commitId: 'after', chainId: 'l-1', text: '书包', pinyin: 'shubao',
                            regionOffset: 0, regionHash: H('书包') });
  assert.strictEqual(ok2.type, 'commit.ok');
  assert.strictEqual(c.dropped().at(-1).reason, 'unknownChain');
  assert.ok(!(await predicts(c, '雨伞', 'yusan', '书包', 13)), '不用链尾当左邻');
  c.close();
});

test('context.edit：英文是不透明段截止；删掉后恢复；逗号降为参考、不跨逗号学左邻；句末截止', async () => {
  const c = await connect(); await hello(c);
  const f = frontend(c, 'e-1');
  await f.open('我们', 'women');
  f.edit(2, 0, 'abc');
  assert.strictEqual((await f.query()).contextUsed, 0, '英文截止');
  f.edit(2, 3, '');
  assert.strictEqual((await f.query()).contextUsed, 1, '删掉英文后恢复');
  f.edit(2, 0, '，');
  await f.commit('台灯', 'taideng');
  assert.ok(!(await predicts(c, '我们', 'women', '台灯', 20)), '跨逗号不学左邻');
  assert.strictEqual((await f.query()).contextUsed, 2, '逗号之前降为参考仍用');
  f.edit(5, 0, '。');
  await f.commit('桌子', 'zhuozi');
  assert.strictEqual((await f.query()).contextUsed, 1, '句末截止');
  // 只改中间的字（替换）也照实镜像：把「我」换成「他」
  f.edit(0, 1, '他');
  assert.strictEqual((await f.query('ksxi', 1)).contextUsed, 0, '替换进来的字是不透明段');
  assert.strictEqual(c.dropped().length, 0, '全程对得上账');
  c.close();
});

test('光标落在拆不开的词中间（方案 fangan）：左半不透明；拆得开的（你好）取左半', async () => {
  const c = await connect(); await hello(c);
  const f = frontend(c, 'm-1');
  await f.open('方案', 'fangan');
  assert.strictEqual((await f.query('ksxi', 1)).contextUsed, 0);
  assert.strictEqual((await f.query('ksxi', 2)).contextUsed, 1, '整段照常可用');
  const g = frontend(c, 'm-2');
  await g.open('你好', 'nihao');
  assert.strictEqual((await g.query('ksxi', 1)).contextUsed, 1);
  c.close();
});

test('失败路径：哈希不符、越界、chainId 不符、变空、超长，各自丢弃或忽略', async () => {
  const c = await connect(); await hello(c);
  const f = frontend(c, 'x-1');
  await f.open('我们', 'women');
  // chainId 不符：只回 unknownChain，不动当前区域
  c.send({ type: 'context.edit', seq: 1, chainId: 'other', offset: 0, deletedChars: 0, text: 'a', regionHash: 'x' });
  assert.strictEqual((await f.query()).contextUsed, 1, '当前区域不受影响');
  assert.deepStrictEqual(c.dropped().map(d => [d.chainId, d.reason]), [['other', 'unknownChain']]);
  // edit 哈希不符
  c.send({ type: 'context.edit', seq: 2, chainId: 'x-1', offset: 2, deletedChars: 0, text: 'a', regionHash: 'wrong' });
  await f.query();
  assert.deepStrictEqual(c.dropped().slice(-2).map(d => d.reason), ['hashMismatch', 'unknownChain'],
    '丢弃后该 chainId 的区域字段回 unknownChain');
  // 越界：invalid
  await f.open('你好', 'nihao');
  c.send({ type: 'context.edit', seq: 3, chainId: 'x-1', offset: 3, deletedChars: 0, text: 'a', regionHash: H('你好a') });
  await f.query('ksxi', 0);
  assert.strictEqual(c.dropped().at(-2).reason, 'invalid');
  // 删光：empty
  await f.open('你好', 'nihao');
  f.edit(0, 2, '');
  await f.query('ksxi', 0);
  assert.strictEqual(c.dropped().at(-2).reason, 'empty');
  // 开区域哈希不是 text 本身的：invalid
  const n = c.dropped().length;
  await f.raw({ type: 'commit', commitId: 'ro', chainId: 'x-2', text: '你好', pinyin: 'nihao', regionOpen: true,
                regionOffset: 0, regionHash: H('别的') });
  assert.deepStrictEqual(c.dropped().slice(n).map(d => [d.chainId, d.reason]), [['x-2', 'invalid']]);
  // 超过 1024 码点：只丢区域，学习照常
  const g = frontend(c, 'x-3');
  await g.open('你好', 'nihao');
  g.edit(2, 0, 'a'.repeat(512));
  g.edit(514, 0, 'b'.repeat(509)); // 1023 码点，下一次上屏才越过 1024
  const ok = await g.commit('世界', 'shijie');
  assert.strictEqual(ok.type, 'commit.ok', '上屏照常');
  assert.strictEqual(c.dropped().at(-1).reason, 'invalid');
  // edit 单条超过 512 字：invalid
  const h = frontend(c, 'x-4');
  await h.open('你好', 'nihao');
  h.edit(2, 0, 'c'.repeat(513));
  await h.query('ksxi', 0);
  assert.strictEqual(c.dropped().at(-2).reason, 'invalid');
  c.close();
});

test('context.trim / context.drop / context.clear / idle', async () => {
  const c = await connect(); await hello(c, { config: { contextHistory: { idleClearMs: 200 } } });
  const f = frontend(c, 't-1');
  await f.open('今天', 'jintian');
  f.edit(2, 0, '。');
  await f.commit('我们', 'women');
  f.trim(3);
  assert.strictEqual(f.text, '我们');
  assert.strictEqual((await f.query()).contextUsed, 1);
  assert.strictEqual(c.dropped().length, 0, '裁剪对上账');
  c.send({ type: 'context.trim', seq: 1, chainId: 't-1', chars: 3, regionHash: H('') });
  await f.query();
  assert.strictEqual(c.dropped()[0].reason, 'invalid', '裁过头越界');
  // drop：前端主动丢弃不回包，之后区域字段回 unknownChain
  await f.open('你好', 'nihao');
  c.send({ type: 'context.drop', seq: 2, chainId: 't-1', reason: 'crossBoundary' });
  assert.strictEqual((await f.query()).contextUsed, 0);
  assert.strictEqual(c.dropped().at(-1).reason, 'unknownChain');
  // clear：回 cleared
  await f.open('你好', 'nihao');
  c.send({ type: 'context.clear', seq: 3, reason: 'manual' });
  await f.query();
  assert.strictEqual(c.dropped().at(-2).reason, 'cleared');
  // idle：60 秒（这里 200ms）无活动，下一条消息时丢弃并回 idle
  await f.open('你好', 'nihao');
  await new Promise(r => setTimeout(r, 300));
  assert.strictEqual((await f.query()).contextUsed, 0);
  assert.ok(c.dropped().some(d => d.reason === 'idle'));
  c.close();
});

test('整句模式：start/key 带区域取上下文；上屏学左邻、暂存到 place 才进镜像；place 异常与 insertFailed', async () => {
  const c = await connect(); await hello(c);
  const f = frontend(c, 's-1');
  await f.open('雨伞', 'yusan');
  const comp = (type, seq, extra = {}) => { c.send({ type, seq, compositionId: 'cp-1', chainId: 's-1', ...extra }); };
  comp('composition.start', 1, { code: 'ksxi', regionOffset: 2, regionHash: H(f.text) });
  await c.waitFor(m => m.type === 'composition.state' && m.seq === 1);
  // 空格确认末段触发上屏：没有区域字段，用 start 时的状态（镜像没变才用）
  comp('composition.select', 2);
  const done = await c.waitFor(m => m.type === 'composition.committed');
  assert.ok(await predicts(c, '雨伞', 'yusan', done.text, 3), `左邻 雨伞→${done.text} 学到`);
  assert.strictEqual((await f.query('ksxi', 2)).contextUsed, 1, 'place 前镜像不变');
  f.setText('雨伞' + done.text);
  c.send({ type: 'context.place', seq: 4, chainId: 's-1', commitId: done.commitId, regionOffset: 2, regionHash: H(f.text) });
  assert.strictEqual((await f.query()).contextUsed, 2, 'place 后组合的段进镜像');
  assert.strictEqual(c.dropped().length, 0);
  // 同一 commitId 再 place：invalid
  c.send({ type: 'context.place', seq: 5, chainId: 's-1', commitId: done.commitId, regionOffset: 0, regionHash: H(done.text + f.text) });
  await f.query('ksxi', 0);
  assert.strictEqual(c.dropped().at(-2).reason, 'invalid');

  // composition.commit 带插入前状态；insertFailed 后暂存清掉，place 即 invalid
  const g = frontend(c, 's-2');
  await g.open('书包', 'shubao');
  c.send({ type: 'composition.start', seq: 6, compositionId: 'cp-2', chainId: 's-2', code: 'ksxi', regionOffset: 2, regionHash: H(g.text) });
  await c.waitFor(m => m.type === 'composition.state' && m.seq === 6);
  c.send({ type: 'composition.commit', seq: 7, compositionId: 'cp-2', chainId: 's-2', regionOffset: 2, regionHash: H(g.text) });
  const d2 = await c.waitFor(m => m.type === 'composition.committed' && m.seq === 7);
  c.send({ type: 'commit.undo', seq: 8, commitId: d2.commitId, reason: 'insertFailed' });
  await c.waitFor(m => m.type === 'commit.undo.ok' && m.seq === 8);
  c.send({ type: 'context.place', seq: 9, chainId: 's-2', commitId: d2.commitId, regionOffset: 2, regionHash: H(g.text + d2.text) });
  await g.query('ksxi', 0);
  assert.strictEqual(c.dropped().at(-2).reason, 'invalid');

  // place 开新区域
  c.send({ type: 'composition.start', seq: 10, compositionId: 'cp-3', chainId: 's-3', code: 'ksxi' });
  await c.waitFor(m => m.type === 'composition.state' && m.seq === 10);
  c.send({ type: 'composition.commit', seq: 11, compositionId: 'cp-3', chainId: 's-3' });
  const d3 = await c.waitFor(m => m.type === 'composition.committed' && m.seq === 11);
  c.send({ type: 'context.place', seq: 12, chainId: 's-3', commitId: d3.commitId, regionOffset: 0, regionOpen: true, regionHash: H(d3.text) });
  const h = frontend(c, 's-3'); h.setText(d3.text);
  assert.ok((await h.query()).contextUsed >= 1, 'place 开的新区域可用');
  c.close();
});

test('整句模式：组合期间区域被改过，上屏不学左邻', async () => {
  const c = await connect(); await hello(c);
  const f = frontend(c, 'k-1');
  await f.open('台灯', 'taideng');
  c.send({ type: 'composition.start', seq: 1, compositionId: 'kp-1', chainId: 'k-1', code: 'ksxi', regionOffset: 2, regionHash: H(f.text) });
  await c.waitFor(m => m.type === 'composition.state' && m.seq === 1);
  f.edit(0, 0, 'z'); // 组合期间区域被改（镜像哈希变了）
  c.send({ type: 'composition.select', seq: 2, compositionId: 'kp-1' });
  const done = await c.waitFor(m => m.type === 'composition.committed');
  assert.ok(!(await predicts(c, '台灯', 'taideng', done.text, 3)), '镜像已变，不用开始时的偏移');
  c.close();
});

test('字段校验：segments 拼起来不等于 text、插入文字含 lone surrogate，都按 invalid', async () => {
  const c = await connect(); await hello(c);
  const f = frontend(c, 'v-1');
  await f.open('你好', 'nihao');
  const ok = await f.raw({ type: 'commit', commitId: 'v', chainId: 'v-1', text: '世界', pinyin: 'shijie', regionOffset: 2,
                           regionHash: H('你好世界'), segments: [{ text: '世', pinyin: 'shi' }, { text: '间', pinyin: 'jian' }] });
  assert.strictEqual(ok.type, 'commit.ok', '学习照常');
  assert.strictEqual(c.dropped().at(-1).reason, 'invalid');
  const g = frontend(c, 'v-2');
  await g.open('你好', 'nihao');
  c.send({ type: 'context.edit', seq: 1, chainId: 'v-2', offset: 2, deletedChars: 0, text: 'a\ud800', regionHash: 'x' });
  await g.query('ksxi', 0);
  assert.strictEqual(c.dropped().at(-2).reason, 'invalid');
  c.close();
});
