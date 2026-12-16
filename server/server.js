// 输入法本地服务端 v1：WebSocket + JSON 一帧一条 + 单密码鉴权 + SQLite
// 启动: IME_PASSWORD=你的密码 node server.js [port=17321]
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const { DatabaseSync } = require('node:sqlite');
const { decode, INITIALS } = require('./shuangpin');

const PORT = Number(process.argv[2] || process.env.IME_PORT || 17321);
const DIR = __dirname;
const dict = new DatabaseSync(path.join(DIR, 'dict.db'), { readOnly: true });
const user = new DatabaseSync(path.join(DIR, 'user.db'));
user.exec(`CREATE TABLE IF NOT EXISTS user_words(
    id INTEGER PRIMARY KEY, word TEXT, pinyin TEXT, freq REAL DEFAULT 1,
    updated_at INTEGER, deleted INTEGER DEFAULT 0, UNIQUE(word, pinyin));
  CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);`);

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

// ---- 查询 ----
const qExact = dict.prepare('SELECT word,pinyin,freq,layer FROM dict WHERE pinyin=? ORDER BY freq DESC LIMIT ?');
const qPrefix = dict.prepare('SELECT word,pinyin,freq,layer FROM dict WHERE pinyin>=? AND pinyin<? ORDER BY freq DESC LIMIT ?');
const hi = p => p.slice(0,-1) + String.fromCharCode(p.charCodeAt(p.length-1)+1);
const qUser = user.prepare('SELECT word,pinyin,freq FROM user_words WHERE deleted=0 AND pinyin LIKE ? ORDER BY freq DESC LIMIT ?');

// 单字母预计算缓存：每字母单字/词两条热度序列
// 注意 u/i/v 是双拼声母键（sh/ch/zh），词库拼音里没有以 u/i/v 开头的音节，
// 必须按映射后的声母查，否则单按 u/i/v 只会出英文词、没有汉字。
const singleCache = {};
for (const letter of 'abcdefghijklmnopqrstuvwxyz') {
  const prefix = INITIALS[letter] || letter;
  const wordLayers = INITIALS[letter] ? "layer='base'" : "layer IN ('base','en','emoji')";
  const dedupe = rows => [...new Map(rows.map(r=>[r.word,r])).values()];
  singleCache[letter] = {
    chars: dedupe(dict.prepare("SELECT word,pinyin,freq,layer FROM dict WHERE layer='char' AND pinyin LIKE ? ORDER BY freq DESC LIMIT 120").all(prefix + '%')),
    words: dedupe(dict.prepare(`SELECT word,pinyin,freq,layer FROM dict WHERE ${wordLayers} AND pinyin LIKE ? ORDER BY freq DESC LIMIT 80`).all(prefix + '%')),
  };
}

function queryCandidates(code, page, pageSize) {
  // 单字母规则：每页前3/5单字、其余词；第二页次级；第三页起只单字
  if (code.length === 1 && singleCache[code]) {
    const { chars, words } = singleCache[code];
    const charCount = Math.round(pageSize * 3 / 5);
    let items;
    if (page >= 2) items = chars.slice(page * charCount, page * charCount + pageSize);
    else items = [
      ...chars.slice(page * charCount, page * charCount + charCount),
      ...words.slice(page * (pageSize - charCount), page * (pageSize - charCount) + (pageSize - charCount)),
    ];
    return { items, hasMore: chars.length > (page + 1) * charCount };
  }
  const { pinyinList, partial: partialKey } = decode(code);
  // 末尾未成对的是声母键，u/i/v 要先映射成 sh/ch/zh 才能做拼音前缀匹配
  const partial = INITIALS[partialKey] || partialKey;
  const seen = new Map();
  for (const py of pinyinList) {
    if (!py) continue;
    // 整串精确 + 前缀补全；末尾有未成对声母时按前缀匹配
    const rows = partial
      ? qPrefix.all(py + partial, hi(py + partial), 60)
      : [...qExact.all(py, 60), ...qPrefix.all(py, hi(py), 60)];
    for (const r of rows) {
      const exact = r.pinyin === py ? 20 : 0;
      const prev = seen.get(r.word);
      const score = r.freq + exact;
      if (!prev || score > prev.score) seen.set(r.word, { ...r, score });
    }
    for (const r of qUser.all(py + '%', 20)) {
      const prev = seen.get(r.word);
      const score = 60 + r.freq * 5; // 用户词加权
      if (!prev || score > prev.score) seen.set(r.word, { ...r, layer: 'user', score });
    }
  }
  const sorted = [...seen.values()].sort((a, b) => b.score - a.score);
  return {
    items: sorted.slice(page * pageSize, page * pageSize + pageSize),
    hasMore: sorted.length > (page + 1) * pageSize, total: sorted.length,
  };
}

// ---- WebSocket ----
const wss = new WebSocketServer({ host: '127.0.0.1', port: PORT });
wss.on('connection', (ws) => {
  let authed = false;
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
      const r = queryCandidates(String(msg.code || ''), msg.page || 0, msg.pageSize || CONFIG.pageSize);
      send({ type: 'candidates', seq: msg.seq, code: msg.code, page: msg.page || 0,
             items: r.items.map(i => ({ word: i.word, pinyin: i.pinyin, layer: i.layer })),
             hasMore: r.hasMore, total: r.total, ms: Date.now() - t });
    } else if (msg.type === 'commit') {
      if (msg.word && msg.pinyin) {
        user.prepare(`INSERT INTO user_words(word,pinyin,freq,updated_at) VALUES(?,?,1,?)
          ON CONFLICT(word,pinyin) DO UPDATE SET freq=freq+1, updated_at=excluded.updated_at`)
          .run(msg.word, msg.pinyin, Date.now());
      }
      send({ type: 'commit.ok', seq: msg.seq });
    } else if (msg.type === 'ping') send({ type: 'pong', seq: msg.seq });
  });
});
console.log(`ime server ws://127.0.0.1:${PORT}`);
