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

test('统一评分：自造词用过 1 次是试用期（预置档、能上第一页不压最常用词），用过 2 次转正进用户档', { skip: !hasDict }, () => {
  const e = mk();
  assert.strictEqual(words(e, 'uixm')[0], '实现');
  e.learn('事仙', 'shixian'); // 词库里没有的词，第一次：试用期
  const tent = e.queryCandidates('uixm', 0, 5).items.find(i => i.word === '事仙');
  assert.ok(tent, '试用期自造词应在第一页');
  assert.ok(tent.score < 101, `试用期分数 ${tent.score} 应在预置档`);
  assert.strictEqual(words(e, 'uixm')[0], '实现');
  e.learn('事仙', 'shixian'); // 第二次：转正
  assert.strictEqual(words(e, 'uixm')[0], '事仙');
  assert.ok(first(e, 'uixm').score >= 101);
});

test('分档：学过的预置词不进用户档，只在档内加分', { skip: !hasDict }, () => {
  const e = mk();
  for (let k = 0; k < 20; k++) e.learn('事先', 'shixian');
  const items = e.queryCandidates('uixm', 0, 5).items;
  const shixian = items.find(i => i.word === '事先');
  assert.ok(shixian.score <= 100, `预置词分数 ${shixian.score} 不应进用户档`);
  assert.notStrictEqual(shixian.layer, 'user');
  e.learn('事仙', 'shixian'); e.learn('事仙', 'shixian'); // 转正的自造词在学过的预置词之前
  assert.strictEqual(words(e, 'uixm')[0], '事仙');
});

test('统一评分：转正的自造词照样衰减、可跌出用户档；手工造词保留 101 下限', { skip: !hasDict }, () => {
  let t = Date.now();
  const e = mk({ now: () => t });
  e.learn('事仙', 'shixian'); e.learn('事仙', 'shixian');
  assert.strictEqual(words(e, 'uixm')[0], '事仙');
  assert.ok(e.addWord('事贤', 'shixian').ok);
  t += 30 * DAY; // 一个半衰期掉 10 分
  const s30 = e.queryCandidates('uixm', 0, 10).items.find(i => i.word === '事仙').score;
  assert.ok(Math.abs(s30 - 101) < 0.01, `转正 v=2 一个半衰期后应约 101，实际 ${s30}`);
  t += 335 * DAY;
  const items = e.queryCandidates('uixm', 0, 20).items;
  assert.strictEqual(items[0].word, '事贤', '手工造词一年后仍在用户档');
  const sx = items.find(i => i.word === '事仙');
  assert.ok(!sx || sx.score < 101, '一年没用的自动造词应跌出用户档');
  assert.ok(items.findIndex(i => i.word === '实现') < (sx ? items.indexOf(sx) : Infinity));
});

test('统一评分：试用期误选一次，一个月后沉到常用词之后', { skip: !hasDict }, () => {
  let t = Date.now();
  const e = mk({ now: () => t });
  e.learnSegments([{ text: '我', pinyin: 'wo' }, { text: '市', pinyin: 'shi' }], null); // 我市是预置词：只档内加分
  e.learnSegments([{ text: '空', pinyin: 'kong' }, { text: '隙', pinyin: 'xi' }], null); // 空隙不在词库：试用期
  const k0 = e.queryCandidates('ksxi', 0, 5).items.find(i => i.word === '空隙');
  assert.ok(k0 && k0.score < 101 && k0.score > 60);
  assert.notStrictEqual(e.queryCandidates('woui', 0, 5).items.find(i => i.word === '我市').layer, 'user');
  t += 60 * DAY;
  const k1 = e.queryCandidates('ksxi', 0, 10).items.find(i => i.word === '空隙');
  assert.ok(!k1 || k1.score < 20, `两个月没用的试用期词应沉底，实际 ${k1 && k1.score}`);
});

test('分档：末尾带声母的前缀匹配中自造词也在前', { skip: !hasDict }, () => {
  const e = mk();
  e.learn('你号', 'nihao'); e.learn('你号', 'nihao'); // 转正自造词，前缀 nih 应命中且排在预置词之前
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
  assert.strictEqual(words(e, 'uixm', { contexts: [W('提前', 'tiqian')] })[0], '事先');
});

test('关联：只在给出 prev 时记录，跨句（无 prev）不学', { skip: !hasDict }, () => {
  const e = mk();
  e.learn('我们', 'women');
  e.learn('事先', 'shixian'); // 无 prev
  assert.strictEqual(first(e, 'womfuixm').word, '我们实现');
});

test('关联组合：组词一次是试用期（预置档），用过 2 次转正进用户档，不造词条', { skip: !hasDict }, () => {
  const e = mk();
  // 学之前：词库无「空隙」，候选里不应出现这个组合
  assert.ok(!words(e, 'ksxi').includes('空隙'));
  // 手动逐字组「空→隙」上屏一次，只记关联热度/次数 +1
  e.learn('空', 'kong');
  e.learn('隙', 'xi', W('空', 'kong'));
  let items = e.queryCandidates('ksxi', 0, 5).items;
  const tent = items.find(i => i.word === '空隙');
  assert.ok(tent, '关联组合与预置词同池出现在第一页');
  assert.ok(tent.score > 70 - 1e-6 && tent.score < 101, `试用期分数 ${tent.score}`);
  assert.strictEqual(tent.layer, 'sentence', '仍是组合、不是词条');
  assert.deepStrictEqual(tent.parts.map(p => p.word), ['空', '隙'],
    '带构成 parts，选中后逐段学习、不造新词条');
  // 第二次：与自造词同一公式转正 101+10·log2(2)=111
  e.learn('空', 'kong');
  e.learn('隙', 'xi', W('空', 'kong'));
  items = e.queryCandidates('ksxi', 0, 5).items;
  assert.strictEqual(items[0].word, '空隙');
  assert.ok(Math.abs(items[0].score - 111) < 0.01, `转正分数 ${items[0].score}`);
  assert.ok(items.some(i => i.word === '空袭'), '预置精确词仍在第一页');
});

test('切分：常用单字进用户档后不把整句拆碎', { skip: !hasDict }, () => {
  const e = mk();
  for (let k = 0; k < 5; k++) { e.learn('现', 'xian'); e.learn('在', 'zai'); }
  const top = first(e, 'womfxmzl');
  assert.ok(top.parts.some(p => p.word === '现在'), `整句为 ${top.parts.map(p => p.word).join('|')}`);
});

test('短编码：nihk→你好，vsgo→中国，单字母词语排完才轮到单字', { skip: !hasDict }, () => {
  const e = mk();
  assert.strictEqual(words(e, 'nihk')[0], '你好');
  assert.strictEqual(words(e, 'vsgo')[0], '中国');
  const z = e.queryCandidates('z', 0, 5).items;
  assert.ok(z.every(i => [...i.word].length > 1), '单字母第一页全是词，单字在所有词之后');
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

test('双拼：零声母 ou 双写法、ü 预览取真实音节（三审）', { skip: !hasDict }, () => {
  const { decode, displayPinyin } = require('../shuangpin');
  assert.deepStrictEqual(decode('ou').options, [['ou']], 'ou 本身可打（雾凇派生）');
  assert.deepStrictEqual(decode('ob').options, [['ou']], 'ob（o 零声母键）也可打');
  assert.ok(words(mk(), 'ou').includes('欧'), '打 ou 出欧');
  assert.strictEqual(displayPinyin('lt'), 'lve', '略预览不是 lue');
  assert.strictEqual(displayPinyin('ly'), 'lv', '虑预览不是 luai');
  assert.strictEqual(displayPinyin('ny'), 'nv', '女预览不是 nuai');
  assert.strictEqual(displayPinyin('lv'), 'lve');
  assert.strictEqual(displayPinyin('jy'), 'ju');
  assert.strictEqual(displayPinyin('kkly'), "kao'lv");
});

test('黑名单：手工造词移出也清关联证据；重复删刷新 created_at（三审）', { skip: !hasDict }, () => {
  let t = 1000;
  const user = new DatabaseSync(':memory:');
  const e = createEngine({ dict, user, now: () => t });
  const parts = [{ text: '我们', pinyin: 'women' }, { text: '学习', pinyin: 'xuexi' }];
  e.deleteWord('我们学习', 'womenxuexi', parts);
  const at1 = user.prepare("SELECT created_at FROM blacklist WHERE word='我们学习'").get().created_at;
  t = 2000;
  e.deleteWord('我们学习', 'womenxuexi', parts); // 已在黑名单重复删：续期
  const at2 = user.prepare("SELECT created_at FROM blacklist WHERE word='我们学习'").get().created_at;
  assert.ok(at2 > at1, '重复删刷新 created_at');
  // 黑名单期间攒关联，手工造词移出时一并清掉（不变量在 unblacklist 内部）
  e.learnSegments(parts, null, { autoCoin: false });
  e.learnSegments(parts, null, { autoCoin: false });
  assert.ok(e.assocHeat(W('我们', 'women'), W('学习', 'xuexi')) > 0, '期间关联已攒下');
  const r = e.addWord('我们学习', 'womenxuexi');
  assert.strictEqual(r.unblacklisted, true);
  assert.strictEqual(e.assocHeat(W('我们', 'women'), W('学习', 'xuexi')), 0, '手工移出也清证据');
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

// ---- 整句组合会话（compose）----
const segText = r => r.segments.map(s => (s.locked ? `[${s.text}]` : s.text)).join('|');

test('组合：初始切分覆盖整串，光标在末尾时候选给最后一段', { skip: !hasDict }, () => {
  const r = mk().compose('womfxmzlquiifj');
  assert.strictEqual(segText(r), '我们|现在|去吃饭');
  assert.strictEqual(r.candidatesAt, 8);
  assert.strictEqual(r.candidates[0].word, '去吃饭', '当前段文字排第一');
  assert.deepStrictEqual(r.segments.map(s => [s.start, s.end]), [[0, 4], [4, 8], [8, 14]]);
});

test('组合：光标处候选含各种长度，当前段同长度在前', { skip: !hasDict }, () => {
  const r = mk().compose('womfxmzlquiifj', [], 4);
  assert.strictEqual(r.candidatesAt, 4);
  assert.strictEqual(r.candidates[0].word, '现在');
  assert.ok(r.candidates.some(c => c.keys === 2), '应有单字候选');
  assert.ok(r.candidates.findIndex(c => c.keys === 4) < r.candidates.findIndex(c => c.keys === 2));
});

test('组合：锁定段是硬约束，其余段重新解码', { skip: !hasDict }, () => {
  const r = mk().compose('womfxmzlquiifj', [{ start: 4, end: 6, word: '先', pinyin: 'xian' }], 6);
  assert.ok(segText(r).startsWith('我们|[先]|'), segText(r));
  assert.strictEqual(r.segments.map(s => s.text).join('').length, 7, '覆盖全部 7 个音节');
  assert.strictEqual(r.candidatesAt, 6);
});

// v2 §1.9 的数据量级：「现在」用 29 次（我们→现在 8），先/在 8/40 次（我们→先 3，先→在 2），
// 还有一次错切上屏学进来的 在→去吃饭、先→再去→吃饭
function fragmentData() {
  const e = mk();
  for (let k = 0; k < 8; k++) e.learn('现在', 'xianzai', W('我们', 'women'));
  for (let k = 0; k < 21; k++) e.learn('现在', 'xianzai');
  for (let k = 0; k < 3; k++) e.learn('先', 'xian', W('我们', 'women'));
  for (let k = 0; k < 5; k++) e.learn('先', 'xian');
  for (let k = 0; k < 2; k++) e.learn('在', 'zai', W('先', 'xian'));
  for (let k = 0; k < 38; k++) e.learn('在', 'zai');
  e.learn('去吃饭', 'quchifan', W('在', 'zai'));
  e.learn('再去', 'zaiqu', W('先', 'xian'));
  e.learn('吃饭', 'chifan', W('再去', 'zaiqu'));
  return e;
}

test('切分：两个单字间的弱关联不反超同跨度上常用的双字词（v2 §1.9）', { skip: !hasDict }, () => {
  const e = fragmentData();
  assert.strictEqual(segText(e.compose('womfxmzlquiifj')), '我们|现在|去吃饭');
  const items = e.queryCandidates('womfxmzlquiifj', 0, 10).items;
  assert.strictEqual(items[0].word, '我们现在去吃饭', '普通模式首选同样不碎切');
  // 试用期（只用过 1 次）的关联组合仍在候选池里，但不排到最优切分前面
  // （主线上它靠各词均值 82.5 反超了最优切分 78.4）
  const alt = items.findIndex(i => i.word === '我们先再去吃饭');
  assert.ok(alt > 0 && items[alt].learned && items[alt].score <= items[0].score,
    `试用期组合排在最优切分之后：${items.map(i => i.word).join(' ')}`);
});

test('切分：最优切分是单个词时，未转正备选组合也不反超整词（v2 §1.9）', { skip: !hasDict }, () => {
  const e = mk();
  e.learn('先', 'xian', W('是', 'shi')); // 是→先 只学一次，试用期
  const items = e.queryCandidates('uixm', 0, 10).items;
  assert.strictEqual(items[0].word, '实现', '试用期组合是先不靠高频单字均值反超整词');
  const alt = items.find(i => i.word === '是先');
  assert.ok(alt && alt.score <= items[0].score, '是先仍在候选池、分数被最优切分封顶');
  e.learn('先', 'xian', W('是', 'shi')); // 用过 2 次转正
  assert.strictEqual(words(e, 'uixm')[0], '是先', '转正组合仍可排到最优切分前面');
});

test('切分：两字拼起来就是常用词时取整词，不按碎切上屏学来的单字关联切开', { skip: !hasDict }, () => {
  const e = mk();
  for (let k = 0; k < 3; k++) { e.learn('没', 'mei'); e.learn('有', 'you', W('没', 'mei')); }
  for (let k = 0; k < 10; k++) e.learn('没有', 'meiyou');
  assert.strictEqual(segText(e.compose('ceuimzyb')), '测试|没有');
});

test('切分：前一段锁定时同跨度的词不构成对手，照常按关联接字', { skip: !hasDict }, () => {
  const e = fragmentData();
  const r = e.compose('womfxmzlquiifj', [{ start: 4, end: 6, word: '先', pinyin: 'xian' }]);
  assert.strictEqual(segText(r), '我们|[先]|在|去吃饭');
});

test('组合：末尾落单声母原样成段，可单独锁定', { skip: !hasDict }, () => {
  const e = mk();
  const r = e.compose('wohfgkx;l');
  assert.deepStrictEqual(r.segments.at(-1), { start: 8, end: 9, code: 'l', text: 'l', pinyin: '', locked: false, raw: true });
  assert.ok(r.candidates.every(c => c.keys === 1));
  const r2 = e.compose('wohfgkx;l', [{ start: 8, end: 9, word: '了', pinyin: 'le' }]);
  assert.strictEqual(segText(r2), '我很高兴|[了]');
});

test('组合：解不出的音节按键原样成段，整串仍全覆盖', { skip: !hasDict }, () => {
  const r = mk().compose('woaxmf'); // ax 不是合法双拼音节
  assert.deepStrictEqual(r.segments.map(s => s.code).join(''), 'woaxmf');
  assert.ok(r.segments.some(s => s.raw && s.code === 'ax'));
});

test('组合：失效锁定（不在音节边界、越界、重叠）被丢掉', { skip: !hasDict }, () => {
  const r = mk().compose('womfxmzl', [
    { start: 1, end: 3, word: '坏', pinyin: 'x' },       // 不在音节边界
    { start: 6, end: 10, word: '越界', pinyin: 'x' },     // 越界
    { start: 0, end: 4, word: '我们', pinyin: 'women' },
    { start: 2, end: 4, word: '们', pinyin: 'men' },      // 与上一条重叠
  ]);
  assert.deepStrictEqual(r.locks.map(l => l.word), ['我们']);
  assert.ok(segText(r).startsWith('[我们]|'));
});

test('组合：上屏逐段学习并记段间关联', { skip: !hasDict }, () => {
  const e = mk();
  const r = e.compose('womfuixm', [{ start: 4, end: 8, word: '事先', pinyin: 'shixian' }]);
  e.learnSegments(r.segments, null);
  assert.strictEqual(segText(e.compose('womfuixm')), '我们|事先', '学到 (我们 → 事先) 后整句改切');
});

// ---- 微软双拼零声母：o 当声母（同 pyim microsoft-shuangpin 与雾凇 mspy 的 derive 规则）----
test('零声母：o + 韵母键（ol 爱、oj 安、or 儿、oe 额、of 恩、oh 昂、ok 奥、oz 诶、og 鞥、oa 啊）', { skip: !hasDict }, () => {
  const e = mk();
  const top = code => e.queryCandidates(code, 0, 10).items.map(i => i.word);
  for (const [code, word] of [['ol', '爱'], ['oj', '安'], ['or', '儿'], ['oe', '额'], ['of', '恩'],
                               ['oh', '昂'], ['ok', '奥'], ['oa', '啊'], ['oo', '哦'], ['ob', '欧']]) {
    assert.ok(top(code).includes(word), `${code} 应有「${word}」，实际 ${top(code).join(' ')}`);
  }
  assert.strictEqual(top('olgo')[0], '爱国');
  assert.strictEqual(top('ojqr')[0], '安全');
  assert.strictEqual(e.compose('woolni').segments.map(s => s.text).join(''), '我爱你');
});

test('零声母：单按 o 与末尾落单的 o 覆盖 a/e/o 开头的音节', { skip: !hasDict }, () => {
  const e = mk();
  const single = e.queryCandidates('o', 0, 5).items.map(i => i.pinyin);
  assert.ok(single.some(p => /^[ae]/.test(p)), `单按 o 应有 a/e 开头的字，实际 ${single.join(' ')}`);
  const tail = e.queryCandidates('woo', 0, 30).items.map(i => i.word);
  assert.ok(tail.includes('我爱') || tail.includes('我安') || tail.some(w => w.startsWith('我') && w.length === 2),
            `wo + 落单 o 应能前缀匹配到 我a…/我e… 的词，实际 ${tail.slice(0, 10).join(' ')}`);
});

// 翻页取完全部候选
function allWords(e, code) {
  const out = [];
  for (let p = 0, r; p < 300; p++) {
    r = e.queryCandidates(code, p, 5);
    out.push(...r.items.map(i => i.word));
    if (!r.hasMore) break;
  }
  return out;
}

test('单字平时有上限，翻页翻过末页才补齐：低频字（隙，xi 单字里排第 27）能选到', { skip: !hasDict }, () => {
  const e = mk();
  const nChars = dict.prepare("SELECT count(*) n FROM dict WHERE layer='char' AND pinyin='xi'").get().n;
  assert.ok(nChars > 60, '前提：xi 的单字多于旧上限');
  // 逐词：第一页不变；一路翻页能翻到隙，且不重复
  for (const code of ['xi', 'xiks']) {
    const all = allWords(e, code);
    assert.ok(all.includes('隙'), code);
    assert.strictEqual(new Set(all).size, all.length, `${code} 候选不重复`);
  }
  assert.strictEqual(e.queryCandidates('xi', 0, 5).items[0].word, '洗', '第一页不受影响');
  // 整句组合：光标在 xi 上（空袭的「袭」）
  const capped = e.compose('ksxi', [], 2, null);
  assert.strictEqual(capped.candidatesAt, 2);
  assert.ok(!capped.candidates.some(c => c.word === '隙'), '平时仍有上限');
  assert.ok(capped.candidates.length <= 60);
  assert.strictEqual(capped.moreCandidates, true, '告诉会话层还有更多单字');
  const full = e.compose('ksxi', [], 2, null, { fullChars: true });
  assert.deepStrictEqual(full.candidates.slice(0, capped.candidates.length).map(c => c.word),
                         capped.candidates.map(c => c.word), '补齐只接在末尾，前面不变');
  assert.ok(full.candidates.some(c => c.word === '隙' && c.keys === 2));
  assert.ok(full.candidates.length >= nChars);
  assert.strictEqual(full.moreCandidates, false);
});

test('统一排序：预置词、自造词、关联组合同池竞争，同一公式只看使用', { skip: !hasDict }, () => {
  const e = mk();
  // 关联组合空隙用 2 次（111 分）；自造词空希用 3 次（101+10·log2(3)≈116.8 分）；
  // 预置词空袭 60.4 分。三者同为整串覆盖、同一池，顺序只由使用决定。
  for (let k = 0; k < 2; k++) { e.learn('空', 'kong'); e.learn('隙', 'xi', W('空', 'kong')); }
  for (let k = 0; k < 3; k++) e.learn('空希', 'kongxi');
  let items = e.queryCandidates('ksxi', 0, 5).items;
  assert.deepStrictEqual(items.slice(0, 3).map(i => i.word), ['空希', '空隙', '空袭']);
  assert.ok(Math.abs(items[0].score - (101 + 10 * Math.log2(3))) < 0.01, '自造词公式');
  assert.ok(Math.abs(items[1].score - 111) < 0.01, '关联组合与自造词同公式');
  // 关联再用 2 次（4 次，121 分）后反超自造词：同一量纲直接竞争
  for (let k = 0; k < 2; k++) e.learn('隙', 'xi', W('空', 'kong'));
  items = e.queryCandidates('ksxi', 0, 5).items;
  assert.deepStrictEqual(items.slice(0, 3).map(i => i.word), ['空隙', '空希', '空袭']);
  assert.ok(Math.abs(items[0].score - 121) < 0.01, `空隙分数 ${items[0].score}`);
});

test('统一评分：三段组合的证据取段间最小值，与自造词次数同口径', { skip: !hasDict }, () => {
  const e = mk();
  const segs = [{ text: '空', pinyin: 'kong' }, { text: '隙', pinyin: 'xi' }, { text: '间', pinyin: 'jian' }];
  e.learnSegments(segs, null, { autoCoin: false });
  e.learnSegments(segs.slice(0, 2), null, { autoCoin: false }); // 只有前一对多用一次
  const c = e.queryCandidates('ksxijm', 0, 10).items.find(i => i.word === '空隙间');
  assert.ok(c && c.score < 101, `整条只用过 1 次，仍是试用期：${c && c.score}`);
});

test('单字靠后：多音节与单字母都是词语排完才轮到单字，翻页补齐保留', { skip: !hasDict }, () => {
  const e = mk();
  e.learn('空', 'kong'); e.learn('隙', 'xi', W('空', 'kong'));
  const p0 = e.queryCandidates('ksxi', 0, 5).items;
  assert.deepStrictEqual(p0.map(i => i.word), ['空隙', '空袭', '空闲', '空心', '空想'],
    '第一页全是词（统一分数排序），不再给单字留配额位置');
  // 全部候选里第一个单字之后全是单字，且低频字翻页补齐仍能选到、不重复
  const all = allWords(e, 'ksxi');
  const firstChar = all.findIndex(w => [...w].length === 1);
  assert.ok(firstChar > 0 && all.slice(firstChar).every(w => [...w].length === 1),
    '单字排在所有词之后');
  assert.strictEqual(new Set(all).size, all.length, '翻页不重复');
  assert.ok(allWords(e, 'xiks').includes('隙'), '单字不限量，翻页能到低频字');
  // 单字母同样词在字前：z 的词排完（80 个缓存词）才轮到单字
  const zAll = allWords(e, 'z');
  const zFirstChar = zAll.findIndex(w => [...w].length === 1);
  assert.ok(zFirstChar >= 80, `z 第一个单字在第 ${zFirstChar} 位`);
  assert.ok(zAll.slice(zFirstChar).includes('在'));
  // 单音节例外保留：单字是精确匹配、词只是前缀补全，精确单字仍在前
  assert.strictEqual(words(e, 'xi')[0], '洗');
});

test('关联热度衰减与自造词一致：半衰期 30 天，分数套同一公式', { skip: !hasDict }, () => {
  let t = Date.now();
  const e = mk({ now: () => t });
  for (let k = 0; k < 2; k++) { e.learn('空', 'kong'); e.learn('隙', 'xi', W('空', 'kong')); }
  for (let k = 0; k < 2; k++) e.learn('空希', 'kongxi');
  t += 30 * DAY; // 热度/频次 2 衰减为 1
  const items = e.queryCandidates('ksxi', 0, 5).items;
  const a = items.find(i => i.word === '空隙'), w = items.find(i => i.word === '空希');
  assert.ok(Math.abs(a.score - 101) < 0.01, `关联组合衰减后 ${a.score}`);
  assert.ok(Math.abs(w.score - a.score) < 0.01, '同样用 2 次、同样过 30 天：分数相同');
});

test('前缀缓存：重复查询结果一致，缓存后学习立即生效', { skip: !hasDict }, () => {
  const e = mk();
  // 先查 xi 把预置前缀行进缓存，重复查询应完全一致
  const before = words(e, 'xi');
  assert.deepStrictEqual(words(e, 'xi'), before);
  // 用户行不进缓存：缓存后学的自造词下一次查询立即出现并排最前
  e.learn('夕夕', 'xixi');
  assert.strictEqual(words(e, 'xixi')[0], '夕夕');
  // 预置词档内加分也不被缓存挡住：学过的预置词分数上升但不进用户档
  const xiBefore = e.queryCandidates('xi', 0, 30).items.find(i => i.word === '洗');
  for (let k = 0; k < 5; k++) e.learn('洗', 'xi');
  const xiAfter = e.queryCandidates('xi', 0, 30).items.find(i => i.word === '洗');
  assert.ok(xiAfter.score > xiBefore.score && xiAfter.score <= 100,
    `洗 ${xiBefore.score} → ${xiAfter.score}`);
});

test('手工造词：空隙造词后首选进用户档，已存在再造加分，编码归一', { skip: !hasDict }, () => {
  const e = mk();
  assert.notStrictEqual(words(e, 'ksxi')[0], '空隙');
  const r = e.addWord('空隙', 'kong1 xi4'); // 带调带空格，归一为全拼无调
  assert.deepStrictEqual([r.ok, r.pinyin], [true, 'kongxi']);
  const top = e.queryCandidates('ksxi', 0, 5).items[0];
  assert.strictEqual(top.word, '空隙', '造词后首选');
  assert.strictEqual(top.layer, 'user');
  assert.ok(top.score >= 101, `用户档分数 ${top.score}`);
  const again = e.addWord('空隙', 'kongxi');
  assert.ok(again.score > r.score, '已存在再造加分');
  // 手工造过的预置词也进用户档（与自动学习区分）
  e.addWord('空袭', 'kongxi');
  const preset = e.queryCandidates('ksxi', 0, 5).items.find(i => i.word === '空袭');
  assert.strictEqual(preset.layer, 'user');
  assert.ok(preset.score >= 101);
});

test('手工造词：长度 2–8 字校验，单字与整句拒绝', { skip: !hasDict }, () => {
  const e = mk();
  assert.strictEqual(e.addWord('空', 'kong').ok, false, '单字拒绝');
  assert.strictEqual(e.addWord('我吃过晚饭了呀好吗', 'wochiguowanfanleyahaoma').ok, false, '9 字拒绝');
  assert.strictEqual(e.addWord('空隙', 'kong xi!').ok, false, '拼音非法拒绝');
  assert.strictEqual(e.addWord('空 隙', 'kongxi').ok, false, '含空白拒绝');
  assert.ok(!words(e, 'ksxi').includes('空隙'), '被拒的造词不落库');
});

test('整句关联只在最终确认后记：组合/锁定不记，上屏才记', { skip: !hasDict }, () => {
  const e = mk();
  const r = e.compose('ksxi', [{ start: 0, end: 2, word: '空', pinyin: 'kong' }], 2, null);
  assert.ok(r.segments.length >= 1);
  assert.strictEqual(e.assocHeat({ word: '空', pinyin: 'kong' }, { word: '袭', pinyin: 'xi' }), 0,
    '组合中锁定不记关联');
  e.learnSegments([{ text: '空', pinyin: 'kong' }, { text: '隙', pinyin: 'xi' }], null);
  assert.ok(Math.abs(e.assocHeat({ word: '空', pinyin: 'kong' }, { word: '隙', pinyin: 'xi' }) - 1) < 0.01,
    '最终确认上屏才记关联');
});

test('commit.undo 回滚：按删除字数回滚涉及的段间关联，逐字删幂等', { skip: !hasDict }, () => {
  const e = mk();
  const W = (word, pinyin) => ({ word, pinyin });
  // 先有历史积累：空→隙 热度 1
  e.learn('隙', 'xi', W('空', 'kong'));
  // 整句上屏 我们|空|隙：记 我们→空、空→隙
  const { snapshot } = e.learnSegments(
    [{ text: '我们', pinyin: 'women' }, { text: '空', pinyin: 'kong' }, { text: '隙', pinyin: 'xi' }], null,
    { autoCoin: false }); // 本测试只看关联回滚，造词回滚另有测试
  assert.ok(Math.abs(e.assocHeat(W('我们', 'women'), W('空', 'kong')) - 1) < 0.01);
  assert.ok(Math.abs(e.assocHeat(W('空', 'kong'), W('隙', 'xi')) - 2) < 0.01);
  // 退格删 1 字（隙）：只回滚空→隙本次增量，历史 1 保留；我们→空不动
  let r = e.rollbackLearn(snapshot, 1);
  assert.deepStrictEqual([r.applied, r.rolledAssocs], [true, 1]);
  assert.ok(Math.abs(e.assocHeat(W('空', 'kong'), W('隙', 'xi')) - 1) < 0.01, '历史热度保留');
  assert.ok(Math.abs(e.assocHeat(W('我们', 'women'), W('空', 'kong')) - 1) < 0.01);
  // 同一删除数重复 undo 幂等
  assert.strictEqual(e.rollbackLearn(snapshot, 1).applied, false);
  // 再删 1 字（空，累计 2）：回滚我们→空
  r = e.rollbackLearn(snapshot, 2);
  assert.strictEqual(r.rolledAssocs, 1);
  assert.strictEqual(e.assocHeat(W('我们', 'women'), W('空', 'kong')), 0);
  // 删完（累计 4）：剩余段频次也回滚，无新关联
  r = e.rollbackLearn(snapshot, 4);
  assert.strictEqual(r.rolledSegments, 1);
});

test('自动造词（普通/整句统一）：空+隙 commit 后进试用期，再造一次转正首选', { skip: !hasDict }, () => {
  const e = mk();
  assert.notStrictEqual(words(e, 'ksxi')[0], '空隙');
  const segs = [{ text: '空', pinyin: 'kong' }, { text: '隙', pinyin: 'xi' }];
  const r = e.learnSegments(segs, null, { autoCoin: true });
  assert.strictEqual(r.coined, '空隙');
  let c = e.queryCandidates('ksxi', 0, 5).items.find(i => i.word === '空隙');
  assert.strictEqual(c.layer, 'user');
  assert.ok(c.score < 101, `试用期 ${c.score}`);
  e.learnSegments(segs, null, { autoCoin: true });
  c = e.queryCandidates('ksxi', 0, 5).items[0];
  assert.strictEqual(c.word, '空隙');
  assert.ok(c.score >= 101);
  // 关联也照记
  assert.ok(e.assocHeat(W('空', 'kong'), W('隙', 'xi')) > 0);
  // 拼成的整体是预置词时不造词、不改 manual，只在预置档内加分
  const r2 = e.learnSegments([{ text: '我', pinyin: 'wo' }, { text: '市', pinyin: 'shi' }], null);
  assert.strictEqual(r2.coined, null);
  assert.notStrictEqual(e.queryCandidates('woui', 0, 5).items.find(i => i.word === '我市').layer, 'user');
});

test('多词连接只记关联不造词（普通/整句统一）：我们+学习', { skip: !hasDict }, () => {
  const e = mk();
  const r = e.learnSegments(
    [{ text: '我们', pinyin: 'women' }, { text: '学习', pinyin: 'xuexi' }], null, { autoCoin: true });
  assert.strictEqual(r.coined, null, '无单字段不造词');
  assert.ok(e.assocHeat(W('我们', 'women'), W('学习', 'xuexi')) > 0, '关联照记');
  const items = e.queryCandidates('womfxmxi', 0, 10).items;
  const combo = items.find(i => i.word === '我们学习');
  assert.ok(!combo || combo.layer !== 'user', '我们学习不进用户档');
});

test('自动造词边界：单字不上、超8字不造；整句确认同一判断造词', { skip: !hasDict }, () => {
  const W = (word, pinyin) => ({ word, pinyin });
  const e = mk();
  // 单字一段：总长 1，不造
  assert.strictEqual(e.learnSegments([{ text: '空', pinyin: 'kong' }], null, { autoCoin: true }).coined, null);
  // 超 8 字且含单字段：不造
  const long = e.learnSegments(
    [{ text: '我们', pinyin: 'women' }, { text: '学习', pinyin: 'xuexi' },
     { text: '中文', pinyin: 'zhongwen' }, { text: '输入', pinyin: 'shuru' },
     { text: '法', pinyin: 'fa' }], null, { autoCoin: true });
  assert.strictEqual(long.coined, null, '9 字不造');
  // 整句模式最终确认（不传 autoCoin 也统一判断）：空+隙记自造词
  const e2 = mk();
  const r2 = e2.learnSegments(
    [{ text: '空', pinyin: 'kong' }, { text: '隙', pinyin: 'xi' }], null);
  assert.strictEqual(r2.coined, '空隙', '整句确认含单字段记自造词');
  const top2 = e2.queryCandidates('ksxi', 0, 5).items[0];
  assert.strictEqual(top2.word, '空隙', '整句造词后 ksxi 首选空隙');
  assert.strictEqual(top2.layer, 'user', '是用户词条');
  // 整句多词连接：无单字段只记关联
  const e3 = mk();
  const r3 = e3.learnSegments(
    [{ text: '我们', pinyin: 'women' }, { text: '学习', pinyin: 'xuexi' }], null);
  assert.strictEqual(r3.coined, null, '整句多词只关联不造词');
  assert.ok(e3.assocHeat(W('我们', 'women'), W('学习', 'xuexi')) > 0);
  // 整句超 8 字含单字段：不造
  const e4 = mk();
  const r4 = e4.learnSegments(
    [{ text: '我们', pinyin: 'women' }, { text: '学习', pinyin: 'xuexi' },
     { text: '中文', pinyin: 'zhongwen' }, { text: '输入', pinyin: 'shuru' },
     { text: '法', pinyin: 'fa' }], null);
  assert.strictEqual(r4.coined, null, '整句 9 字不造');
});

test('自动造词删字回滚（整句确认同样）：2秒内删字撤掉新词', { skip: !hasDict }, () => {
  const e = mk();
  const { snapshot } = e.learnSegments(
    [{ text: '空', pinyin: 'kong' }, { text: '隙', pinyin: 'xi' }], null); // 整句确认路径
  assert.strictEqual(words(e, 'ksxi')[0], '空隙');
  const r = e.rollbackLearn(snapshot, 1);
  assert.ok(r.applied);
  assert.notStrictEqual(words(e, 'ksxi')[0], '空隙', '删字后新词撤掉');
});

test('删词三语义：关联组合断关联、自造词删除、预置词黑名单过滤', { skip: !hasDict }, () => {
  const e = mk();
  // 关联组合：学空→隙关联，删组合只断关联，组成词还在
  e.learnSegments([{ text: '空', pinyin: 'kong' }, { text: '隙', pinyin: 'xi' }], null, { autoCoin: false });
  assert.ok(e.assocHeat({ word: '空', pinyin: 'kong' }, { word: '隙', pinyin: 'xi' }) > 0);
  let r = e.deleteWord('空隙', 'kongxi', [{ text: '空', pinyin: 'kong' }, { text: '隙', pinyin: 'xi' }]);
  assert.deepStrictEqual([r.ok, r.action], [true, 'associationCleared']);
  assert.strictEqual(e.assocHeat({ word: '空', pinyin: 'kong' }, { word: '隙', pinyin: 'xi' }), 0, '关联已断');
  assert.ok(words(e, 'ks').includes('空'), '组成词不受影响');
  // 自造词：造空隙后删，墓碑删除不再出现，关联一并清
  e.addWord('空隙', 'kongxi');
  e.learn('空隙', 'kongxi', { word: '我们', pinyin: 'women' });
  assert.strictEqual(words(e, 'ksxi')[0], '空隙');
  r = e.deleteWord('空隙', 'kongxi');
  assert.deepStrictEqual([r.ok, r.action], [true, 'userWordDeleted']);
  assert.ok(!words(e, 'ksxi').includes('空隙'), '自造词删后不出现');
  assert.strictEqual(e.assocHeat({ word: '我们', pinyin: 'women' }, { word: '空隙', pinyin: 'kongxi' }), 0, '关联清掉');
  // 预置词：删空袭进黑名单，查询时过滤；手工再造自动移出
  assert.ok(words(e, 'ksxi').includes('空袭'));
  r = e.deleteWord('空袭', 'kongxi');
  assert.deepStrictEqual([r.ok, r.action], [true, 'blacklisted']);
  assert.ok(!words(e, 'ksxi').includes('空袭'), '黑名单词不出现');
  assert.ok(!allWords(e, 'ksxi').includes('空袭'), '翻页也不出现');
  const re = e.addWord('空袭', 'kongxi');
  assert.strictEqual(re.unblacklisted, true, '手工再造移出黑名单');
  assert.strictEqual(words(e, 'ksxi')[0], '空袭', '移出后进用户档首选');
  // 不存在的词拒绝
  assert.strictEqual(e.deleteWord('不存在词', 'bucunzai').ok, false);
});

test('删词：学过的预置词删掉进黑名单，学习记录不换身份露面', { skip: !hasDict }, () => {
  const e = mk();
  e.learn('空袭', 'kongxi'); e.learn('空袭', 'kongxi');
  const r = e.deleteWord('空袭', 'kongxi');
  assert.strictEqual(r.action, 'blacklisted');
  assert.ok(!words(e, 'ksxi').includes('空袭'));
  e.learn('空袭', 'kongxi'); // 黑名单词不学习
  assert.ok(!words(e, 'ksxi').includes('空袭'), '学习后仍不出现');
});

test('删词补强：自造/关联/预置任意组合删净并进黑名单，再次拼出才回来（试用期）', { skip: !hasDict }, () => {
  const parts = [{ text: '空', pinyin: 'kong' }, { text: '隙', pinyin: 'xi' }];
  const heat = e => e.assocHeat(W('空', 'kong'), W('隙', 'xi'));
  // 两者都有（统一自学习：commit 含单字段同时造词+记关联），候选不带 parts 删
  for (const withParts of [false, true]) {
    const e = mk();
    e.learnSegments(parts, null);
    assert.strictEqual(words(e, 'ksxi')[0], '空隙');
    assert.ok(heat(e) > 0, '造词同时记了段间关联');
    const r = e.deleteWord('空隙', 'kongxi', withParts ? parts : undefined);
    assert.deepStrictEqual([r.ok, r.action, r.blacklisted], [true, 'userWordDeleted', true]);
    assert.strictEqual(heat(e), 0, '段间关联一并清掉，不残留顶回候选');
    assert.ok(!allWords(e, 'ksxi').includes('空隙'), '删后候选彻底消失');
    assert.ok(!e.queryCandidates('ksxi', 0, 50).items.some(i => i.word === '空隙'));
    e.learnSegments(parts, null); // 用户再次逐字拼出来：移出黑名单，从试用期重新开始
    const back = e.queryCandidates('ksxi', 0, 5).items.find(i => i.word === '空隙');
    assert.ok(back && back.score < 101, '再次拼出后回来，但只是试用期，不直接置顶');
    e.deleteWord('空隙', 'kongxi');
    const re = e.addWord('空隙', 'kongxi'); // 手工造词也移出黑名单，直接进用户档
    assert.strictEqual(re.unblacklisted, true);
    assert.strictEqual(words(e, 'ksxi')[0], '空隙', '手工再造后回来');
  }
  // 只有关联：删后进黑名单，重学关联也不露面
  {
    const e = mk();
    e.learnSegments(parts, null, { autoCoin: false });
    assert.ok(allWords(e, 'ksxi').includes('空隙'), '关联组合露面');
    const r = e.deleteWord('空隙', 'kongxi'); // 不带 parts 靠关联链查找
    assert.deepStrictEqual([r.action, r.blacklisted], ['associationCleared', true]);
    assert.strictEqual(heat(e), 0);
    assert.ok(!allWords(e, 'ksxi').includes('空隙'));
    e.learnSegments(parts, null, { autoCoin: false });
    assert.ok(!allWords(e, 'ksxi').includes('空隙'), '重学关联被黑名单过滤');
    assert.ok(words(e, 'ks').includes('空'), '组成字不受影响');
  }
  // 预置 + 段间关联：删组合不能只断关联留预置词
  for (const withParts of [false, true]) {
    const e = mk();
    const p2 = [{ text: '空', pinyin: 'kong' }, { text: '袭', pinyin: 'xi' }];
    e.learnSegments(p2, null, { autoCoin: false });
    assert.ok(words(e, 'ksxi').includes('空袭'));
    const r = e.deleteWord('空袭', 'kongxi', withParts ? p2 : undefined);
    assert.deepStrictEqual([r.action, r.blacklisted], ['blacklisted', true]);
    assert.strictEqual(e.assocHeat(W('空', 'kong'), W('袭', 'xi')), 0, '段间关联清掉');
    assert.ok(!allWords(e, 'ksxi').includes('空袭'), '预置词不残留');
    e.learnSegments(p2, null, { autoCoin: false }); // 前端有原样编码（不造词）时不移出黑名单
    assert.ok(!allWords(e, 'ksxi').includes('空袭'), '不造词的重学不复活');
    e.learnSegments(p2, null); // 再次逐字拼出：移出黑名单，按预置词回来（学习记录已清，档内无加分残留）
    const back = e.queryCandidates('ksxi', 0, 5).items.find(i => i.word === '空袭');
    assert.ok(back && back.score <= 100);
  }
  // 预置 + 手工造词：删后不回落预置档，统一黑名单
  {
    const e = mk();
    e.addWord('空袭', 'kongxi');
    assert.strictEqual(words(e, 'ksxi')[0], '空袭');
    const r = e.deleteWord('空袭', 'kongxi');
    assert.deepStrictEqual([r.action, r.blacklisted], ['blacklisted', true]);
    assert.ok(!allWords(e, 'ksxi').includes('空袭'), '不回落预置档残留');
  }
  // 三段链自造词：不带 parts 删，整条关联链清掉
  {
    const e = mk();
    e.learnSegments([{ text: '空', pinyin: 'kong' }, { text: '隙', pinyin: 'xi' },
                     { text: '间', pinyin: 'jian' }], null);
    assert.ok(allWords(e, 'ksxijm').includes('空隙间'));
    const r = e.deleteWord('空隙间', 'kongxijian');
    assert.strictEqual(r.action, 'userWordDeleted');
    assert.strictEqual(e.assocHeat(W('空', 'kong'), W('隙', 'xi')), 0);
    assert.strictEqual(e.assocHeat(W('隙', 'xi'), W('间', 'jian')), 0);
    assert.ok(!allWords(e, 'ksxijm').includes('空隙间'));
  }
});

test('撤回：自动造词不改 manual，删字撤回后预置词不会被抬进用户档，新造的词整行撤掉', { skip: !hasDict }, () => {
  const e = mk();
  e.learn('卧室', 'woshi'); // 预置词已有自动学习记录
  const segs = [{ text: '卧', pinyin: 'wo' }, { text: '室', pinyin: 'shi' }];
  const r = e.learnSegments(segs, null);
  assert.strictEqual(r.coined, null, '拼成预置词不算造新词');
  e.rollbackLearn(r.snapshot, 1);
  const w = e.queryCandidates('woui', 0, 10).items.find(i => i.word === '卧室');
  assert.notStrictEqual(w.layer, 'user', '撤回后仍是预置档');
  assert.ok(w.score <= 100);
  // 新造的词：撤回后整行消失
  const r2 = e.learnSegments([{ text: '空', pinyin: 'kong' }, { text: '隙', pinyin: 'xi' }], null);
  assert.strictEqual(r2.coined, '空隙');
  e.rollbackLearn(r2.snapshot, 1);
  assert.ok(!allWords(e, 'ksxi').includes('空隙'), '撤回后新造的词不残留');
});

test('删单字只降权：排到同音单字最后、可选；再次选中取消降权；撤回选中恢复降权', { skip: !hasDict }, () => {
  const e = mk();
  const deChars = () => e.queryCandidates('de', 0, 80).items.filter(i => i.pinyin === 'de' && [...i.word].length === 1).map(i => i.word);
  assert.strictEqual(deChars()[0], '的');
  const r = e.deleteWord('的', 'de');
  assert.deepStrictEqual([r.ok, r.action], [true, 'demoted']);
  let cs = deChars();
  assert.strictEqual(cs[cs.length - 1], '的', '降权单字在同音单字最后');
  assert.ok(e.queryCandidates('d', 0, 200).items.some(i => i.word === '的'), '单字母候选里也还在');
  const snap = e.learn('的', 'de'); // 再次选中
  assert.strictEqual(deChars()[0], '的', '选中即取消降权');
  e.rollbackLearn(snap, 1); // 2 秒内删掉：选中作废，降权恢复
  cs = deChars();
  assert.strictEqual(cs[cs.length - 1], '的');
  assert.strictEqual(e.deleteWord('不存在字', 'bucunzaizi').ok, false);
});

test('撤回：再次拼出移出黑名单后 2 秒内删字，重新进黑名单', { skip: !hasDict }, () => {
  const e = mk();
  const segs = [{ text: '空', pinyin: 'kong' }, { text: '隙', pinyin: 'xi' }];
  e.learnSegments(segs, null);
  e.deleteWord('空隙', 'kongxi');
  const r = e.learnSegments(segs, null);
  assert.ok(allWords(e, 'ksxi').includes('空隙'));
  e.rollbackLearn(r.snapshot, 2);
  assert.ok(!allWords(e, 'ksxi').includes('空隙'), '撤回后回到黑名单');
});

test('关联热度不封顶：与自造词频次同口径累加', { skip: !hasDict }, () => {
  const e = mk();
  for (let k = 0; k < 60; k++) e.learn('隙', 'xi', W('空', 'kong'));
  assert.ok(e.assocHeat(W('空', 'kong'), W('隙', 'xi')) > 50);
});

test('旧 user.db 迁移：补 uses 列、单字黑名单迁为降权、墓碑行清掉', { skip: !hasDict }, () => {
  const user = new DatabaseSync(':memory:');
  user.exec(`CREATE TABLE user_words(id INTEGER PRIMARY KEY, word TEXT, pinyin TEXT, freq REAL DEFAULT 1,
      updated_at INTEGER, deleted INTEGER DEFAULT 0, manual INTEGER DEFAULT 0, UNIQUE(word, pinyin));
    CREATE TABLE associations(prev_text TEXT NOT NULL, prev_pinyin TEXT NOT NULL, next_text TEXT NOT NULL,
      next_pinyin TEXT NOT NULL, heat REAL NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL,
      PRIMARY KEY(prev_text, prev_pinyin, next_text, next_pinyin));
    CREATE TABLE blacklist(word TEXT NOT NULL, pinyin TEXT NOT NULL, PRIMARY KEY(word, pinyin));
    INSERT INTO blacklist VALUES('的','de'),('空袭','kongxi');
    INSERT INTO user_words(word,pinyin,freq,updated_at,deleted) VALUES('事仙','shixian',3,${Date.now()},1);`);
  const e = createEngine({ dict, user });
  assert.ok(e.queryCandidates('de', 0, 80).items.some(i => i.word === '的'), '旧版删掉的单字回来了（降权）');
  assert.ok(!allWords(e, 'ksxi').includes('空袭'), '多字黑名单保留');
  assert.strictEqual(user.prepare("SELECT count(*) n FROM user_words WHERE deleted=1").get().n, 0);
  assert.ok(user.prepare('PRAGMA table_info(associations)').all().some(c => c.name === 'uses'));
});

test('精确拼音缓存按时间失效：整句 compose 的分数随衰减更新，不一直用缓存时的旧分', { skip: !hasDict }, () => {
  let t = Date.UTC(2026, 0, 1);
  const e = mk({ now: () => t });
  const coin = [{ text: '空', pinyin: 'kong' }, { text: '隙', pinyin: 'xi' }];
  e.learnSegments(coin, null); e.learnSegments(coin, null); // 转正
  const seg = () => e.compose('ksxi').candidates.find(c => c.word === '空隙');
  const before = seg().score;
  assert.ok(before >= 101, `转正后 ${before} 应在用户档`);
  t += 365 * DAY; // 一年后：普通查询早已衰减出用户档
  const q = e.queryCandidates('ksxi', 0, 50).items.find(i => i.word === '空隙');
  const after = seg().score;
  assert.ok(after < 101, `compose 分数 ${after} 应随时间衰减，不停在缓存的 ${before}`);
  assert.ok(!q || Math.abs(q.score - after) < 1e-6, '整句与普通查询分数一致');
});

test('黑名单期间关联照常学，恢复时清掉攒下的证据：删「我们学习」后照常打「我们」「学习」，恢复后仍从试用期开始', { skip: !hasDict }, () => {
  const e = mk();
  const parts = [{ text: '我们', pinyin: 'women' }, { text: '学习', pinyin: 'xuexi' }];
  const heat = () => e.assocHeat(W('我们', 'women'), W('学习', 'xuexi'));
  e.learnSegments(parts, null); e.learnSegments(parts, null);
  e.deleteWord('我们学习', 'womenxuexi', parts);
  // 整批 commit 与逐词分开 commit（prev 上下文）都照常记关联，但组合不露面
  e.learnSegments(parts, null); e.learnSegments(parts, null);
  e.learn('学习', 'xuexi', W('我们', 'women'));
  assert.ok(heat() > 0, '黑名单期间短组合的关联照常学');
  assert.ok(!allWords(e, 'womfxtxi').includes('我们学习'), '黑名单组合不露面；多词连接不算逐字拼出，不移出黑名单');
  // 逐字拼出（含单字段）才移出黑名单：先清掉攒下的证据，本次从零记起
  e.learnSegments([{ text: '我们', pinyin: 'women' }, { text: '学', pinyin: 'xue' }, { text: '习', pinyin: 'xi' }], null);
  assert.strictEqual(heat(), 0, '恢复时断掉黑名单期间攒下的、能拼成该词的关联');
  const back = e.queryCandidates('womfxtxi', 0, 50).items.find(i => i.word === '我们学习');
  assert.ok(back && back.score < 101, `恢复后应是试用期（${back && back.score}），不直接转正`);
});

test('长组合进黑名单不误伤短组合：删「我们学习的方法」后「我们→学习」照常学到转正', { skip: !hasDict }, () => {
  const e = mk();
  const long = [{ text: '我们', pinyin: 'women' }, { text: '学习', pinyin: 'xuexi' },
                { text: '的', pinyin: 'de' }, { text: '方法', pinyin: 'fangfa' }];
  e.learnSegments(long, null);
  const r = e.deleteWord('我们学习的方法', 'womenxuexidefangfa', long);
  assert.strictEqual(r.blacklisted, true);
  const parts = [{ text: '我们', pinyin: 'women' }, { text: '学习', pinyin: 'xuexi' }];
  e.learnSegments(parts, null); e.learnSegments(parts, null);
  const combo = e.queryCandidates('womfxtxi', 0, 50).items.find(i => i.word === '我们学习');
  assert.ok(combo && combo.score >= 101, `短组合应能转正（${combo && combo.score}）`);
});

test('移出黑名单与造词同一判断：含单字段且 2–8 字才算再次拼出', { skip: !hasDict }, () => {
  const e = mk();
  const nine = '一二三四五六七八九'.split('').map((c, i) =>
    ({ text: c, pinyin: ['yi', 'er', 'san', 'si', 'wu', 'liu', 'qi', 'ba', 'jiu'][i] }));
  e.deleteWord('一二三四五六七八九', nine.map(p => p.pinyin).join(''));
  const r = e.learnSegments(nine, null);
  assert.ok(!r.snapshot.unblacklisted, '超 8 字不移出黑名单');
  // 两个词拼起来正好等于被删的组合：不移出
  e.learnSegments([{ text: '我们', pinyin: 'women' }, { text: '学习', pinyin: 'xuexi' }], null);
  e.deleteWord('我们学习', 'womenxuexi');
  const r2 = e.learnSegments([{ text: '我们', pinyin: 'women' }, { text: '学习', pinyin: 'xuexi' }], null);
  assert.ok(!r2.snapshot.unblacklisted, '无单字段不移出黑名单');
});

test('原样段打断关联：A + 原样编码 + B 不记 A→B', { skip: !hasDict }, () => {
  const e = mk();
  e.learnSegments([{ text: '我们', pinyin: 'women' }, { text: 'qq', pinyin: '', raw: true },
                   { text: '学习', pinyin: 'xuexi' }], null, { autoCoin: false });
  assert.strictEqual(e.assocHeat(W('我们', 'women'), W('学习', 'xuexi')), 0);
});

test('恢复后 2 秒内删字回滚：重新进黑名单并断掉本次记的关联链', { skip: !hasDict }, () => {
  const e = mk();
  const parts = [{ text: '空', pinyin: 'kong' }, { text: '隙', pinyin: 'xi' }];
  e.learnSegments(parts, null);
  e.deleteWord('空隙', 'kongxi');
  const { snapshot } = e.learnSegments(parts, null);
  assert.ok(snapshot.unblacklisted);
  e.rollbackLearn(snapshot, 1);
  assert.strictEqual(e.assocHeat(W('空', 'kong'), W('隙', 'xi')), 0);
  assert.ok(!allWords(e, 'ksxi').includes('空隙'));
});

test('撤回移出黑名单原样恢复原行：created_at 不刷新（pinned 的词不会被移出，见下一条）', { skip: !hasDict }, () => {
  let t = 1000;
  const user = new DatabaseSync(':memory:');
  const e = createEngine({ dict, user, now: () => t });
  const parts = [{ text: '空', pinyin: 'kong' }, { text: '隙', pinyin: 'xi' }];
  e.learnSegments(parts, null);
  e.deleteWord('空隙', 'kongxi');
  const before = user.prepare("SELECT created_at, pinned FROM blacklist WHERE word='空隙'").get();
  assert.deepStrictEqual([before.created_at, before.pinned], [1000, 0]);
  t = 2000;
  const { snapshot } = e.learnSegments(parts, null); // 再次逐字拼出 → 移出黑名单
  assert.ok(snapshot.unblacklisted);
  assert.strictEqual(user.prepare("SELECT COUNT(*) c FROM blacklist WHERE word='空隙'").get().c, 0);
  t = 3000;
  e.rollbackLearn(snapshot, 1); // 2 秒内删字撤回 → 重新进黑名单
  const after = user.prepare("SELECT created_at, pinned FROM blacklist WHERE word='空隙'").get();
  assert.deepStrictEqual([after.created_at, after.pinned], [1000, 0],
    '撤回恢复原行：created_at 仍为进黑名单时间，不按撤回时间刷新');
  assert.ok(!allWords(e, 'ksxi').includes('空隙'));
});

test('微软双拼 ü：ü=y（kkly 考虑、ny 女）、üe=t/v（lt 略）、jy=ju；ü 不在 v 键（自然码）', { skip: !hasDict }, () => {
  const e = mk();
  assert.strictEqual(words(e, 'kkly')[0], '考虑');
  assert.ok(!words(e, 'kklv').includes('考虑'), 'kklv 不是微软双拼的考虑');
  assert.ok(words(e, 'ny').includes('女'));
  assert.ok(words(e, 'lt').includes('略'));
  assert.ok(words(e, 'lv').includes('略'), '雾凇派生：üe 也可打 v');
  assert.deepStrictEqual(words(e, 'jy'), words(e, 'ju'), 'jy=ju（雾凇派生）');
  assert.notStrictEqual(words(e, 'lvse')[0], '绿色', 'lvse 不是绿色');
  assert.strictEqual(words(e, 'lyse')[0], '绿色');
});

test('字数=音节数：xian 一个音节不出「西安」，两个音节照常；手工造的西安不抢「先」', { skip: !hasDict }, () => {
  const e = mk();
  const all = c => e.queryCandidates(c, 0, 200).items.map(i => i.word);
  assert.ok(!all('xm').includes('西安') && !all('xm').includes('西岸'), '预置两字词不进单音节候选');
  assert.ok(words(e, 'xioj').includes('西安'), '两个音节照常出西安');
  const r = e.addWord('西安', "xi'an");
  assert.deepStrictEqual([r.ok, r.pinyin], [true, 'xian']);
  assert.strictEqual(words(e, 'xm')[0], '先', '手工造的西安不抢单音节首选');
  assert.ok(!all('xm').includes('西安'));
  assert.strictEqual(words(e, 'xioj')[0], '西安');
  assert.ok(!e.compose('xm').candidates.some(c => c.word === '西安'), '组合候选同样过滤');
});

test('造词拼音归一：lue/nue 按字数消歧转 lve/nve，切不出字数个音节拒绝', { skip: !hasDict }, () => {
  const e = mk();
  const a = e.addWord('谋略家', 'mou lue jia');
  assert.deepStrictEqual([a.ok, a.pinyin], [true, 'moulvejia'], 'lue 记词库写法 lve');
  const top = e.queryCandidates('mbltjw', 0, 5).items[0];
  assert.deepStrictEqual([top.word, top.layer], ['谋略家', 'user'], '手工造词可打出且在用户档');
  assert.strictEqual(e.addWord('虐待', 'nue4 dai4').pinyin, 'nvedai');
  assert.strictEqual(e.addWord('怒额', 'nue').pinyin, 'nue', '两个字时 nue 是 nu+e，不转');
  assert.strictEqual(e.addWord('西安', 'xian').pinyin, 'xian', '不写隔音符号也能按字数切成 xi+an');
  const bad = e.addWord('西安路', 'xian');
  assert.strictEqual(bad.ok, false, '3 个字切不出 3 个音节，拒绝');
  assert.ok(e.addWord('C语言', 'cyuyan').ok, '非纯汉字词不做音节校验');
  const d = e.deleteWord('谋略家', 'mou lue jia');
  assert.deepStrictEqual([d.ok, d.action], [true, 'userWordDeleted'], '删词与造词同一归一，能删掉');
});

test('pinned 黑名单词任何路径都不移出：再次逐字拼出不移出也不造词，手工造词拒绝', { skip: !hasDict }, () => {
  const user = new DatabaseSync(':memory:');
  const e = createEngine({ dict, user });
  const parts = [{ text: '空', pinyin: 'kong' }, { text: '隙', pinyin: 'xi' }];
  e.learnSegments(parts, null);
  e.deleteWord('空隙', 'kongxi');
  user.prepare("UPDATE blacklist SET pinned=1 WHERE word='空隙'").run();
  const { snapshot, coined } = e.learnSegments(parts, null);
  assert.ok(!snapshot.unblacklisted && !snapshot.coined && !coined, '逐字拼出不移出、不造词');
  assert.strictEqual(user.prepare("SELECT pinned FROM blacklist WHERE word='空隙'").get().pinned, 1);
  assert.ok(!user.prepare("SELECT 1 FROM user_words WHERE word='空隙'").get(), '没有学习记录');
  const r = e.addWord('空隙', 'kongxi');
  assert.strictEqual(r.ok, false, '手工造词拒绝');
  assert.ok(!allWords(e, 'ksxi').includes('空隙'));
  // 未标记的照常可以移出
  e.deleteWord('空袭', 'kongxi');
  assert.strictEqual(e.addWord('空袭', 'kongxi').unblacklisted, true);
});

// ---- v2 §1.8 光标停在词中间时的候选 / 末尾跨段整词 ----
const candStr = r => r.candidates.map(c => `${c.word}/${c.keys}`).join(' ');

test('词中间（我们现｜在去吃饭）：组合进第一页、带 parts，当前文字放第一页末位（v2 §1.8）', { skip: !hasDict }, () => {
  const e = fragmentData();
  const r = e.compose('womfxmzlquiifj', [], 6, null, { pageSize: 5 });
  assert.strictEqual(segText(r), '我们|现在|去吃饭');
  assert.strictEqual(r.candidatesAt, 6);
  const page = r.candidates.slice(0, 5);
  const combo = page.find(c => c.word === '再去吃饭');
  assert.ok(combo, candStr(r));
  assert.strictEqual(combo.keys, 8);
  assert.deepStrictEqual(combo.parts.map(p => [p.word, p.keys]), [['再去', 4], ['吃饭', 4]]);
  // 当前显示文字：光标到词尾的「在」、光标到句尾的「在去吃饭」，都在第一页末尾
  assert.deepStrictEqual(page.slice(3).map(c => c.word).sort(), ['在', '在去吃饭'].sort(), candStr(r));
  // 其余照统一评分：词在单字前
  const firstChar = r.candidates.findIndex((c, i) => i >= 5 && c.keys === 2);
  assert.ok(r.candidates.slice(5, firstChar).every(c => c.keys > 2) && r.candidates.slice(firstChar).every(c => c.keys === 2), candStr(r));
  assert.ok(r.candidates.filter(c => c.parts).length <= 2, '关联组合最多 2 个');
  // 只出正好占满音节的：不出比剩余编码更长的前缀补全
  for (const c of r.candidates) assert.strictEqual([...c.word].length, c.keys / 2, c.word);
});

test('词中间：组合保底挤进第一页，每页更少时也在（v2 §1.8）', { skip: !hasDict }, () => {
  const e = fragmentData();
  const r = e.compose('womfxmzlquiifj', [], 6, null, { pageSize: 3 });
  assert.deepStrictEqual(r.candidates.slice(0, 3).map(c => c.word), ['再去吃饭', '在', '在去吃饭'], candStr(r));
  // 每页 2 个、1 个时组合与「当前文字放第一页末位」不可兼得：组合优先，当前文字溢出到第二页开头（Muse 审 PR #8）
  const r2 = e.compose('womfxmzlquiifj', [], 6, null, { pageSize: 2 });
  assert.deepStrictEqual(r2.candidates.slice(0, 3).map(c => c.word), ['再去吃饭', '在', '在去吃饭'], candStr(r2));
  const r1 = e.compose('womfxmzlquiifj', [], 6, null, { pageSize: 1 });
  assert.deepStrictEqual(r1.candidates.slice(0, 3).map(c => c.word), ['再去吃饭', '在', '在去吃饭'], candStr(r1));
});

test('自动造词：系统原样锁住的左半边（artificial）不算单字段（Muse 审 PR #8）', { skip: !hasDict }, () => {
  const e = mk();
  const segs = [{ text: '我们', pinyin: 'women' }, { text: '现', pinyin: 'xian', artificial: true },
                { text: '再去', pinyin: 'zaiqu' }, { text: '吃饭', pinyin: 'chifan' }];
  assert.strictEqual(e.learnSegments(segs, null).coined, null, '只有系统切出的单字：不造词');
  assert.ok(e.assocHeat(W('再去', 'zaiqu'), W('吃饭', 'chifan')) > 0, '段间关联照常学');
  // 用户自己选的单字段照常造词（天气|很|号 里的「号」是用户选的）
  const r = e.learnSegments([{ text: '天气', pinyin: 'tianqi' }, { text: '很', pinyin: 'hen', artificial: true },
                             { text: '号', pinyin: 'hao' }], null);
  assert.strictEqual(r.coined, '天气很号');
  // compose 把 artificial 从锁定带到段上
  const c = e.compose('womfxmzlquiifj', [{ start: 4, end: 6, word: '现', pinyin: 'xian', artificial: true },
                                          { start: 6, end: 8, word: '再', pinyin: 'zai' }]);
  assert.deepStrictEqual(c.segments.filter(s => s.artificial).map(s => s.text), ['现']);
});

test('词中间：组合不跨锁定段（v2 §1.8）', { skip: !hasDict }, () => {
  const e = mk();
  for (let k = 0; k < 8; k++) e.learn('现在', 'xianzai', W('我们', 'women'));
  const r = e.compose('womfxmzlquiifj', [{ start: 12, end: 14, word: '饭', pinyin: 'fan' }], 6);
  assert.strictEqual(segText(r), '我们|现在|去吃|[饭]');
  assert.ok(r.candidates.every(c => 6 + c.keys <= 12), `不越过锁定段起点：${candStr(r)}`);
  // 光标到锁定段起点的整段「在去吃」也算当前文字，与「在」一起放第一页末位
  assert.deepStrictEqual(r.candidates.slice(3, 5).map(c => c.word), ['在', '在去吃'], candStr(r));
});

test('词中间：上下文取光标前同一个词里的字（v2 §1.8）', { skip: !hasDict }, () => {
  const chars = pv => {
    const e = mk();
    for (let k = 0; k < 5; k++) e.learn('载', 'zai', pv);
    return e.compose('womfxmzlquiifj', [], 6).candidates.filter(c => c.keys === 2).map(c => c.word);
  };
  const withXian = chars(W('现', 'xian')), withWomen = chars(W('我们', 'women'));
  assert.ok(withXian.indexOf('载') < withXian.indexOf('再'), `学过 现→载：${withXian.slice(0, 5)}`);
  assert.ok(withWomen.indexOf('载') > withWomen.indexOf('再'), `只学过 我们→载 不算：${withWomen.slice(0, 5)}`);
});

test('词中间（天气很｜好）只剩一个音节：只有单字，当前字放第一页末位（v2 §1.8）', { skip: !hasDict }, () => {
  const r = mk().compose('tmqihfhk', [], 6, null, { pageSize: 5 });
  assert.strictEqual(segText(r), '天气|很好');
  assert.ok(r.candidates.every(c => c.keys === 2 && !c.parts), candStr(r));
  assert.strictEqual(r.candidates[4].word, '好');
});

test('词开头保持现状：当前文字排第一、不出组合（v2 §1.8）', { skip: !hasDict }, () => {
  const r = fragmentData().compose('womfxmzlquiifj', [], 8);
  assert.strictEqual(r.candidates[0].word, '去吃饭');
  assert.ok(!r.candidates.some(c => c.parts));
});

test('末尾跨段整词（空|隙）：「空袭」排在当前字之后、单字之前，带起点（v2 §1.8）', { skip: !hasDict }, () => {
  const e = mk();
  for (let k = 0; k < 6; k++) e.learn('隙', 'xi', W('空', 'kong'));
  const r = e.compose('ksxi');
  assert.strictEqual(segText(r), '空|隙');
  assert.strictEqual(r.candidates[0].word, '隙', '当前文字仍第一（空格 = 确认当前）');
  const k = r.candidates.findIndex(c => c.word === '空袭');
  assert.ok(k > 0 && r.candidates.slice(1, k).every(c => c.keys === 4), candStr(r));
  assert.strictEqual(r.candidates[k].start, 0);
  assert.strictEqual(r.candidates[k].keys, 4);
  assert.ok(r.candidates.slice(k + 1).every(c => c.keys === 2 && c.start === undefined));
  // 边界：前一段锁定、光标不在末尾、末尾落单声母，都不出
  const none = rr => assert.ok(!rr.candidates.some(c => c.start !== undefined), candStr(rr));
  none(e.compose('ksxi', [{ start: 0, end: 2, word: '空', pinyin: 'kong' }]));
  none(e.compose('ksxi', [], 2));
  none(e.compose('ksxis'));
  // 两字拼起来就是当前文字的同字词不重复给（西|瓜 不出「西瓜」）
  const g = mk();
  for (let k = 0; k < 6; k++) g.learnSegments([{ text: '西', pinyin: 'xi' }, { text: '瓜', pinyin: 'gua' }], null, { autoCoin: false });
  const rg = g.compose('xigw');
  assert.strictEqual(segText(rg), '西|瓜');
  none(rg);
});

test('整句弱确认：不学段频次、不造词，只记关联且热度减半、次数不加（v2 §1.6 第 4 步）', { skip: !hasDict }, () => {
  const e = mk();
  const segs = [{ text: '空', pinyin: 'kong' }, { text: '隙', pinyin: 'xi' }];
  const combo = () => e.queryCandidates('ksxi', 0, 50).items.find(i => i.word === '空隙');
  const heat = () => e.assocHeat(W('空', 'kong'), W('隙', 'xi'));
  const r = e.learnSegments(segs, null, { weak: true });
  assert.strictEqual(r.coined, null, '弱确认不造词');
  assert.ok(Math.abs(heat() - 0.5) < 1e-6, '关联热度只加 0.5');
  assert.ok(r.snapshot.segments.every(sg => sg.freqDelta === 0), '段频次不学');
  assert.ok(!e.queryCandidates('ks', 0, 50).items.some(i => i.word === '空' && i.source === 'user'), '单字不进学习记录');
  // 光靠弱确认永远转不了正：次数不加，停在试用档
  for (let k = 0; k < 5; k++) e.learnSegments(segs, null, { weak: true });
  assert.ok(combo().score < 101, `弱确认多次仍在试用档（${combo().score}）`);
  // 主动选中两次才转正
  e.learnSegments(segs, null, { autoCoin: false });
  assert.ok(combo().score < 101, '主动选中 1 次仍是试用期');
  e.learnSegments(segs, null, { autoCoin: false });
  assert.ok(combo().score >= 101, '主动选中 2 次转正');
});

test('整句弱确认的 2 秒删字回滚：新关联删掉，已有关联只退热度不退次数', { skip: !hasDict }, () => {
  const e = mk();
  const segs = [{ text: '空', pinyin: 'kong' }, { text: '隙', pinyin: 'xi' }];
  const heat = () => e.assocHeat(W('空', 'kong'), W('隙', 'xi'));
  const r1 = e.learnSegments(segs, null, { weak: true });
  assert.strictEqual(e.rollbackLearn(r1.snapshot, 1).rolledAssocs, 1);
  assert.strictEqual(heat(), 0, '本次新建的弱关联整行删掉');
  // 已有一次主动选中（次数 1）：弱确认回滚后次数仍是 1，再主动选中一次即转正
  e.learnSegments(segs, null, { autoCoin: false });
  const r2 = e.learnSegments(segs, null, { weak: true });
  e.rollbackLearn(r2.snapshot, 2);
  assert.ok(Math.abs(heat() - 1) < 1e-6, '只退回 0.5 热度');
  e.learnSegments(segs, null, { autoCoin: false });
  assert.ok(e.queryCandidates('ksxi', 0, 50).items.find(i => i.word === '空隙').score >= 101, '次数没被多扣');
});

test('上下文联动：contextsFromText 跨句断开、跨逗号降权、黑名单读法不取', { skip: !hasDict }, () => {
  const e = mk();
  assert.deepStrictEqual(e.contextsFromText('我们去大阪。'), [], '以句末标点结尾：新句无上下文');
  const after = e.contextsFromText('上一句。我们');
  assert.deepStrictEqual(after.map(c => c.word), ['我们'], '只取句末标点之后的词');
  const comma = e.contextsFromText('我们，中国');
  const women = comma.find(c => c.word === '我们');
  const zhongguo = comma.find(c => c.word === '中国');
  assert.ok(women && zhongguo && women.weight < zhongguo.weight,
    `逗号前降权：${JSON.stringify(comma)}`);
  e.deleteWord('中国', 'zhongguo');
  assert.ok(!e.contextsFromText('我们中国').some(c => c.word === '中国' && c.pinyin === 'zhongguo'),
    '黑名单词不作周围文本上下文');
});

test('上下文联动：空 code 联想用统一 learnedScore，黑名单不露面、单字在词后', { skip: !hasDict }, () => {
  const e = mk();
  e.learn('中国', 'zhongguo', W('我们', 'women')); // 关联用过 1 次：试用期
  e.learn('好', 'hao', W('我们', 'women'));
  let items = e.queryCandidates('', 0, 10, { contexts: [W('我们', 'women')] }).items;
  const zg = items.find(i => i.word === '中国');
  assert.ok(zg && zg.score < 101, `联想试用期应在预置档，实际 ${zg && zg.score}`);
  assert.ok(items.findIndex(i => i.word === '中国') < items.findIndex(i => i.word === '好'),
    '单字排在词之后');
  e.learn('中国', 'zhongguo', W('我们', 'women')); // 用过 2 次：转正
  items = e.queryCandidates('', 0, 10, { contexts: [W('我们', 'women')] }).items;
  assert.ok(items.find(i => i.word === '中国').score >= 101, '联想转正进用户档');
  e.deleteWord('中国', 'zhongguo');
  items = e.queryCandidates('', 0, 10, { contexts: [W('我们', 'women')] }).items;
  assert.ok(!items.some(i => i.word === '中国'), '删词进黑名单后联想不露面');
});

test('上下文联动：多项 contexts 只给切分首词加分，不污染组合学习证据', { skip: !hasDict }, () => {
  const e = mk();
  for (let k = 0; k < 6; k++) e.learn('隙', 'xi', W('空', 'kong'));
  // 上下文 空 与首词 空 的自关联不存在；组合 空+隙 的证据仍是段间热度
  const items = e.queryCandidates('ksxi', 0, 10,
    { contexts: [{ ...W('我们', 'women'), weight: 0.35 }, W('中国', 'zhongguo')] }).items;
  assert.ok(items.some(i => i.word === '空隙' && i.parts), '多项上下文下关联组合照常露面');
  const c = e.compose('ksxi', [], 4, [{ ...W('我们', 'women'), weight: 0.35 }]);
  assert.strictEqual(c.segments.map(s => s.text).join('|'), '空|隙');
});

test('上下文联动：句内前文按距链尾衰减，紧邻词的关联占主导（排序与联想）', { skip: !hasDict }, () => {
  const e = mk();
  for (let k = 0; k < 4; k++) e.learn('实现', 'shixian', W('我们', 'women')); // 隔两个词的前文，关联更热
  for (let k = 0; k < 2; k++) e.learn('事先', 'shixian', W('提前', 'tiqian')); // 紧邻词
  const ctx = { contexts: [W('我们', 'women'), W('要', 'yao'), W('提前', 'tiqian')] };
  assert.strictEqual(words(e, 'uixm', ctx)[0], '事先', '「我们 要 提前|」接 uixm：紧邻的 提前 说了算');
  const next = e.queryCandidates('', 0, 5, ctx).items.map(i => i.word);
  assert.strictEqual(next[0], '事先', `联想以紧邻词的后继为先：${next.join(' ')}`);
});

test('上下文联动：联想按距链尾分层，远处转正的后继不压过链尾试用期的后继', { skip: !hasDict }, () => {
  const e = mk();
  for (let k = 0; k < 6; k++) e.learn('中国', 'zhongguo', W('我们', 'women')); // 远处词的后继：转正、热度高
  e.learn('事先', 'shixian', W('提前', 'tiqian')); // 链尾的后继：试用期
  const items = e.queryCandidates('', 0, 5,
    { contexts: [W('我们', 'women'), W('要', 'yao'), W('提前', 'tiqian')] }).items;
  assert.deepStrictEqual(items.slice(0, 2).map(i => i.word), ['事先', '中国'],
    `链尾后继在前、远处后继补位：${items.map(i => `${i.word}:${i.score}`).join(' ')}`);
});

test('上下文联动：联想层的先后看有效权重，显式 context 把链尾压得更低时前文先出', { skip: !hasDict }, () => {
  const e = mk();
  e.learn('中国', 'zhongguo', W('我们', 'women'));
  e.learn('事先', 'shixian', W('提前', 'tiqian'));
  const order = (tail) => e.queryCandidates('', 0, 5,
    { contexts: [W('我们', 'women'), { ...W('提前', 'tiqian'), weight: tail }] }).items.slice(0, 2).map(i => i.word);
  assert.deepStrictEqual(order(1), ['事先', '中国'], '常规：链尾先');
  assert.deepStrictEqual(order(0.35), ['事先', '中国'], '链尾逗号降权 0.35 仍高于前一词 0.35');
  assert.deepStrictEqual(order(0.01), ['中国', '事先'], '链尾权重 0.01 低于前文 0.35：前文先');
});
