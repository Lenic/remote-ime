// 从雾凇 rime-ice 词库构建 MVP SQLite 词库包
// 用法: node build-dict.js <rime-ice目录> <输出db>
// 组合: 8105单字全部 + base按权重前70000 + 英文全部 + emoji前2000(能查到拼音的)
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const src = process.argv[2];
const out = process.argv[3] || path.join(__dirname, '..', 'server', 'dict.db');
if (!src) { console.error('用法: node build-dict.js <rime-ice目录> [输出db]'); process.exit(1); }

function parseDict(file) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const rows = [];
  let inBody = false;
  for (const line of lines) {
    if (!inBody) { if (line.trim() === '...') inBody = true; continue; }
    if (!line || line.startsWith('#')) continue;
    const [word, pinyin, weight] = line.split('\t');
    if (!word || !pinyin) continue;
    rows.push({ word, seg: pinyin.trim(), weight: Number(weight) || 0 });
  }
  return rows;
}

const chars = parseDict(path.join(src, 'cn_dicts/8105.dict.yaml'));
const base = parseDict(path.join(src, 'cn_dicts/base.dict.yaml'))
  .sort((a, b) => b.weight - a.weight).slice(0, 70000);
const en = parseDict(path.join(src, 'en_dicts/en.dict.yaml'));

// emoji: 关键词 -> 关键词+emoji，拼音从已收词条里查
const wordPinyin = new Map();
for (const r of [...chars, ...base]) if (!wordPinyin.has(r.word)) wordPinyin.set(r.word, r.seg);
const emoji = [];
for (const line of fs.readFileSync(path.join(src, 'opencc/emoji.txt'), 'utf8').split('\n')) {
  const [kw, val] = line.split('\t');
  if (!kw || !val || emoji.length >= 2000) continue;
  const seg = wordPinyin.get(kw);
  if (seg) emoji.push({ word: val.trim(), seg, weight: 1 });
}

const all = [
  ...chars.map(r => ({ ...r, layer: 'char' })),
  ...base.map(r => ({ ...r, layer: 'base' })),
  ...en.map(r => ({ word: r.word, seg: r.word.toLowerCase(), weight: 1, layer: 'en' })),
  ...emoji.map(r => ({ ...r, layer: 'emoji' })),
];
// freq: log 归一化到 0-100（按层内最大权重）
const maxW = {};
for (const r of all) maxW[r.layer] = Math.max(maxW[r.layer] || 1, r.weight);
for (const r of all) {
  r.pinyin = r.seg.replace(/ /g, '');
  r.initials = r.seg.split(' ').map(s => s[0]).join('');
  r.freq = r.layer==='en' ? 25 : r.layer==='emoji' ? 15 : Math.round(100 * Math.log1p(r.weight) / Math.log1p(maxW[r.layer]) * 10) / 10;
}

fs.rmSync(out, { force: true });
const db = new DatabaseSync(out);
db.exec(`CREATE TABLE dict(id INTEGER PRIMARY KEY, word TEXT, pinyin TEXT, pinyin_seg TEXT,
  initials TEXT, freq REAL, layer TEXT, version INTEGER);
  CREATE INDEX idx_pinyin ON dict(pinyin);
  CREATE INDEX idx_initials ON dict(initials);`);
const ins = db.prepare('INSERT INTO dict(word,pinyin,pinyin_seg,initials,freq,layer,version) VALUES(?,?,?,?,?,?,1)');
db.exec('BEGIN');
for (const r of all) ins.run(r.word, r.pinyin, r.seg, r.initials, r.freq, r.layer);
db.exec('COMMIT');
db.close();
const counts = {};
for (const r of all) counts[r.layer] = (counts[r.layer] || 0) + 1;
console.log(JSON.stringify({ total: all.length, counts, sizeMB: +(fs.statSync(out).size / 1048576).toFixed(2), out }));
