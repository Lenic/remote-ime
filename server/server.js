// 输入法本地服务端 v1：WebSocket + JSON 一帧一条 + 单密码鉴权 + SQLite
// 启动: IME_PASSWORD=你的密码 node server.js [port=17321]
// 本文件只做装配：打开 DB、密码哈希、建 engine 与 session、监听端口。
// 候选查询/学习见 engine.js，会话/协议见 session.js。
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const { DatabaseSync } = require('node:sqlite');
const { createEngine, ensureSchema } = require('./engine');
const { createSessionManager } = require('./session');

const PORT = Number(process.argv[2] || process.env.IME_PORT || 17321);
const DIR = __dirname;
// 测试可指向临时库；正常运行仍用 server/ 下的 dict.db + user.db。
const dict = new DatabaseSync(process.env.IME_DICT_DB || path.join(DIR, 'dict.db'), { readOnly: true });
const user = new DatabaseSync(process.env.IME_USER_DB || path.join(DIR, 'user.db'));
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
  const derived = crypto.scryptSync(String(pw), salt, 32);
  const expected = Buffer.from(hash, 'hex');
  return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
}

// 预置词库版本只展示、不自动同步。现状 dict.db 逐行 version 恒为 1，
// 取最大值；新表结构（迁移第 7 项）落地后改读 preset_sources。
let presetVersion = 0;
try {
  const r = dict.prepare('SELECT MAX(version) AS v FROM dict').get();
  presetVersion = Number(r && r.v) || 0;
} catch { presetVersion = 0; }

const engine = createEngine({ dict, user });
const sessions = createSessionManager({ engine, checkPassword, presetVersion });

// 单帧上限 64KB（01 §1），超限 ws 关连接。
const wss = new WebSocketServer({ host: '127.0.0.1', port: PORT, maxPayload: 64 * 1024 });
wss.on('connection', (ws) => sessions.handleConnection(ws));
wss.on('error', (err) => { console.error(`服务端监听错误: ${err.message}`); process.exit(1); });
wss.on('listening', () => console.log(`ime server ws://127.0.0.1:${PORT}`));
