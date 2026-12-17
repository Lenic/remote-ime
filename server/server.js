// 输入法本地服务端 v1：WebSocket + JSON 一帧一条 + 单密码鉴权 + SQLite
// 启动: IME_PASSWORD=你的密码 node server.js [port=17321]
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const { DatabaseSync } = require('node:sqlite');
const { createEngine, ensureSchema } = require('./engine');

const PORT = Number(process.argv[2] || process.env.IME_PORT || 17321);
const DIR = __dirname;
const dict = new DatabaseSync(path.join(DIR, 'dict.db'), { readOnly: true });
const user = new DatabaseSync(path.join(DIR, 'user.db'));
ensureSchema(user); // 表结构见 engine.js

// ---- 密码：首次启动用 IME_PASSWORD 设置，之后只存 scrypt 哈希 ----
function getSetting(k) {
  const r = user.prepare('SELECT value FROM settings WHERE key=?').get(k);
  return r && r.value;
}
function setSetting(k, v) {
  user.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=?').run(k, v, v);
}
if (!getSetting('password_hash')) {
  const pw = process.env.IME_PASSWORD;
  if (!pw) { console.error('首次启动请设置密码: IME_PASSWORD=你的密码 node server.js'); process.exit(1); }
  const salt = crypto.randomBytes(16).toString('hex');
  setSetting('password_hash', salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex'));
  console.log('密码已设置（哈希存储）');
}
function checkPassword(pw) {
  const [salt, hash] = (getSetting('password_hash') || ':').split(':');
  if (!pw || !hash) return false;
  return crypto.timingSafeEqual(crypto.scryptSync(pw, salt, 32), Buffer.from(hash, 'hex'));
}

const CONFIG = {
  scheme: 'microsoft-shuangpin', pageSize: 5,
  keybindings: { left: 'C-f', right: 'C-b', down: 'C-n', up: 'C-p' },
};

// ---- 查询（见 engine.js）----
const engine = createEngine({ dict, user });
const queryCandidates = engine.queryCandidates;

// ---- WebSocket ----
const wss = new WebSocketServer({ host: '127.0.0.1', port: PORT });
wss.on('connection', (ws) => {
  let authed = false;
  // 上下文（只存内存，02 §2）：上一次上屏的词；60 秒无新上屏、句末标点、断链时清空
  const CONTEXT_TTL = 60e3;
  let last = null; // { word, pinyin, at }
  const prevWord = () => (last && Date.now() - last.at < CONTEXT_TTL ? last : null);
  // 单个连接的协议错误（如 websocket.el 关闭时发未加掩码的帧）只断开该连接；
  // 不监听 error 时 Node 会把它当未处理异常，整个服务端进程退出。
  ws.on('error', (err) => {
    console.error(`连接错误，已断开该连接: ${err.code || err.message}`);
    ws.terminate();
  });
  ws.on('message', (data) => {
    let msg;
    try { msg = JSON.parse(data); } catch { return; }
    const send = (o) => ws.send(JSON.stringify(o));
    if (msg.type === 'hello') {
      if (checkPassword(msg.password)) {
        authed = true;
        send({ type: 'hello.ok', version: 1, config: CONFIG, token: crypto.randomBytes(16).toString('hex') });
      } else send({ type: 'error', message: '密码错误' });
      return;
    }
    if (!authed) return send({ type: 'error', seq: msg.seq, message: '未鉴权' });
    if (msg.type === 'query') {
      const t = Date.now();
      // 上下文：前端显式给的 prev（多步选词里已选、还没插入的词）优先，否则用本会话上一次上屏的词
      const ctx = { prev: msg.prev && msg.prev.word && msg.prev.pinyin ? msg.prev : prevWord() };
      const r = queryCandidates(String(msg.code || ''), msg.page || 0, msg.pageSize || CONFIG.pageSize, ctx);
      send({ type: 'candidates', seq: msg.seq, code: msg.code, page: msg.page || 0,
             items: r.items.map(i => ({ word: i.word, pinyin: i.pinyin, layer: i.layer,
                                       ...(i.consumed !== undefined && { consumed: i.consumed }),
                                       ...(i.parts && { parts: i.parts }),
                                       ...(i.rest && { rest: i.rest }) })),
             hasMore: r.hasMore, total: r.total, ms: Date.now() - t,
             // 前端逐词确认时问：这段编码首选里第一个词占几个按键
             ...(msg.firstWord && { firstWord: engine.firstWordKeys(String(msg.code || ''), ctx) }) });
    } else if (msg.type === 'commit') {
      if (msg.word && msg.pinyin) {
        engine.learn(msg.word, msg.pinyin, prevWord());
        last = { word: msg.word, pinyin: msg.pinyin, at: Date.now() };
      }
      send({ type: 'commit.ok', seq: msg.seq });
    } else if (msg.type === 'context.clear' || msg.type === 'context.reset') {
      // clear：句子结束；reset：断链（切 buffer、移动光标）。v1 两者都清空上一次上屏的词
      last = null;
    } else if (msg.type === 'ping') send({ type: 'pong', seq: msg.seq });
  });
});
wss.on('error', (err) => { console.error(`服务端监听错误: ${err.message}`); process.exit(1); });
console.log(`ime server ws://127.0.0.1:${PORT}`);
