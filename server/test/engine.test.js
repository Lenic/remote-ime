// 引擎测试：用真实 dict.db（本地构建，不进仓库；缺失时跳过）+ 内存用户库，不碰 user.db
// 运行：pnpm --filter ime-server test（或在 server/ 下 node --test）
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createEngine } = require('../engine');

const DICT = path.join(__dirname, '..', 'dict.db');
const hasDict = fs.existsSync(DICT);
const dict = hasDict ? new DatabaseSync(DICT, { readOnly: true }) : null;
const DAY = 86400e3;

function mk(opts = {}) {
  return createEngine({ dict, user: new DatabaseSync(':memory:'), ...opts });
}
const words = (e, code, ctx) => e.queryCandidates(code, 0, 5, ctx).items.map(i => i.word);
const first = (e, code, ctx) => e.queryCandidates(code, 0, 5, ctx).items[0];
const W = (word, pinyin) => ({ word, pinyin });

test('长串：整句首选覆盖全部编码，带逐词 parts', { skip: !hasDict }, () => {
  const e = mk();
  const top = first(e, 'womfxmzlquiifj');
  assert.strictEqual(top.word, '我们现在去吃饭');
  assert.strictEqual(top.consumed, 'womfxmzlquiifj'.length);
  assert.deepStrictEqual(top.parts.map(p => p.word).join(''), '我们现在去吃饭');
});

test('长串：逐词候选只消耗前段编码', { skip: !hasDict }, () => {
  const items = mk().queryCandidates('jntmtmqi', 0, 5).items;
  const jintian = items.find(i => i.word === '今天');
  assert.ok(jintian, '应有前段词「今天」');
  assert.strictEqual(jintian.consumed, 4);
});

test('末尾单个声母键不被吞掉（用户词前缀匹配也要带上它）', { skip: !hasDict }, () => {
  const e = mk();
  e.learn('我很高兴', 'wohengaoxing');
  const top = first(e, 'wohfgkx;l');
  assert.ok(top.consumed < 'wohfgkx;l'.length, `consumed=${top.consumed} 应留下末尾的 l`);
});

test('分档：自造词排在同编码预置词之前', { skip: !hasDict }, () => {
  const e = mk();
  assert.strictEqual(words(e, 'uixm')[0], '实现');
  e.learn('事仙', 'shixian'); // 词库里没有的自造词，进用户档
  assert.strictEqual(words(e, 'uixm')[0], '事仙');
});

test('分档：学过的预置词不进用户档，只在档内加分', { skip: !hasDict }, () => {
  const e = mk();
  for (let k = 0; k < 20; k++) e.learn('事先', 'shixian');
  const items = e.queryCandidates('uixm', 0, 5).items;
  const shixian = items.find(i => i.word === '事先');
  assert.ok(shixian.score <= 100, `预置词分数 ${shixian.score} 不应进用户档`);
  assert.notStrictEqual(shixian.layer, 'user');
  e.learn('事仙', 'shixian'); // 自造词仍恒在学过的预置词之前
  assert.strictEqual(words(e, 'uixm')[0], '事仙');
});

test('分档：衰减一年后用户词仍在预置词之前（不跌破 101）', { skip: !hasDict }, () => {
  let t = Date.now();
  const e = mk({ now: () => t });
  e.learn('事仙', 'shixian');
  t += 365 * DAY;
  assert.strictEqual(words(e, 'uixm')[0], '事仙');
});

test('分档：末尾带声母的前缀匹配中自造词也在前', { skip: !hasDict }, () => {
  const e = mk();
  e.learn('你号', 'nihao'); // 自造词，前缀 nih 应命中且排在预置词之前
  assert.strictEqual(words(e, 'nih')[0], '你号');
});

test('关联：学到 (我们 → 事先) 后整句改切为「我们事先」', { skip: !hasDict }, () => {
  const e = mk();
  assert.strictEqual(first(e, 'womfuixm').word, '我们实现');
  e.learn('我们', 'women');
  e.learn('事先', 'shixian', W('我们', 'women'));
  assert.strictEqual(first(e, 'womfuixm').word, '我们事先');
});

test('关联：上一次上屏的词作为上下文，影响下一次的档内排序', { skip: !hasDict }, () => {
  const e = mk();
  e.learn('实现', 'shixian');
  e.learn('事先', 'shixian');
  e.learn('事先', 'shixian', W('提前', 'tiqian'));
  e.learn('实现', 'shixian'); // 实现频次更高
  assert.strictEqual(words(e, 'uixm')[0], '实现');
  assert.strictEqual(words(e, 'uixm', { prev: W('提前', 'tiqian') })[0], '事先');
});

test('关联：只在给出 prev 时记录，跨句（无 prev）不学', { skip: !hasDict }, () => {
  const e = mk();
  e.learn('我们', 'women');
  e.learn('事先', 'shixian'); // 无 prev
  assert.strictEqual(first(e, 'womfuixm').word, '我们实现');
});

test('切分：常用单字进用户档后不把整句拆碎', { skip: !hasDict }, () => {
  const e = mk();
  for (let k = 0; k < 5; k++) { e.learn('现', 'xian'); e.learn('在', 'zai'); }
  const top = first(e, 'womfxmzl');
  assert.ok(top.parts.some(p => p.word === '现在'), `整句为 ${top.parts.map(p => p.word).join('|')}`);
});

test('短编码行为不变：nihk→你好，vsgo→中国，单字母 3 单字 + 2 词', { skip: !hasDict }, () => {
  const e = mk();
  assert.strictEqual(words(e, 'nihk')[0], '你好');
  assert.strictEqual(words(e, 'vsgo')[0], '中国');
  const z = e.queryCandidates('z', 0, 5).items;
  assert.strictEqual(z.filter(i => i.layer === 'char').length, 3);
});

test('学习持久化：重建引擎后用户词与关联仍在', { skip: !hasDict }, () => {
  const user = new DatabaseSync(':memory:');
  const e1 = createEngine({ dict, user });
  e1.learn('我们', 'women');
  e1.learn('事先', 'shixian', W('我们', 'women'));
  const e2 = createEngine({ dict, user });
  assert.strictEqual(e2.queryCandidates('womfuixm', 0, 5).items[0].word, '我们事先');
});

test('预览：只覆盖前段的候选带剩余编码的全拼显示（rest）', { skip: !hasDict }, () => {
  const items = mk().queryCandidates('nihkuiji', 0, 10).items;
  const nihao = items.find(i => i.word === '你好');
  assert.strictEqual(nihao.rest, "shi'ji");
  assert.strictEqual(items[0].rest, undefined, '整句覆盖全部编码，没有 rest');
});

test('displayPinyin：多义取第一种、末尾声母键按声母显示', () => {
  const { displayPinyin } = require('../shuangpin');
  assert.strictEqual(displayPinyin('uiji'), "shi'ji");
  assert.strictEqual(displayPinyin('uijiu'), "shi'ji'sh");
  assert.strictEqual(displayPinyin('nihk'), "ni'hao");
});

test('逐词确认：首选里第一个词占的按键数', { skip: !hasDict }, () => {
  const e = mk();
  assert.strictEqual(e.firstWordKeys('womfxmzlquiifj'), 4);  // 我们|现在|去吃饭
  assert.strictEqual(e.firstWordKeys('nihk'), 4);            // 一个词
  assert.strictEqual(e.firstWordKeys('n'), 1);
  const top = e.queryCandidates('womfxmzlquiifj', 0, 1).items[0];
  assert.deepStrictEqual(top.parts.map(p => p.keys), [4, 4, 6]);
});

test('关联：启动清理衰减到接近 0 的行，近期行保留', { skip: !hasDict }, () => {
  const user = new DatabaseSync(':memory:');
  const { ensureSchema } = require('../engine');
  ensureSchema(user);
  const now = Date.now();
  const put = user.prepare(`INSERT INTO associations(prev_text,prev_pinyin,next_text,next_pinyin,heat,updated_at)
    VALUES(?,?,?,?,?,?)`);
  put.run('我们', 'women', '事先', 'shixian', 1, now - 365 * DAY); // 衰减后约 0.0002
  put.run('我们', 'women', '实现', 'shixian', 1, now);
  createEngine({ dict, user });
  const rows = user.prepare('SELECT next_text FROM associations').all();
  assert.deepStrictEqual(rows.map(r => r.next_text), ['实现']);
});
