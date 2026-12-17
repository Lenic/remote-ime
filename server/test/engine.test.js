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

test('关联组合：手动组词一次后与预置词同池统一排序，热度同自造词公式，不造词条', { skip: !hasDict }, () => {
  const e = mk();
  // 学之前：词库无「空隙」，候选里不应出现这个组合
  assert.ok(!words(e, 'ksxi').includes('空隙'));
  // 手动逐字组「空→隙」上屏一次，只记关联热度 +1
  e.learn('空', 'kong');
  e.learn('隙', 'xi', W('空', 'kong'));
  const items = e.queryCandidates('ksxi', 0, 5).items;
  // 关联优先级参考自造词：热度 1 套自造词同款公式 101+10·log2(1+1)=111，进用户档
  assert.strictEqual(items[0].word, '空隙', '关联组合与预置词同池按统一分数排序');
  assert.ok(Math.abs(items[0].score - 111) < 0.01, `空隙分数 ${items[0].score}`);
  assert.strictEqual(items[0].layer, 'sentence', '仍是组合、不是词条');
  assert.strictEqual(items[1].word, '空袭', '预置精确词仍在第一页紧随其后');
  assert.deepStrictEqual(items[0].parts.map(p => p.word), ['空', '隙'],
    '带构成 parts，选中后逐段学习、不造新词条');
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

test('统一排序：预置词、自造词、关联组合同池竞争，只看统一分数', { skip: !hasDict }, () => {
  const e = mk();
  // 关联组合空隙热度 1（111 分）；自造词空希造两次频次 2（101+10·log2(3)≈116.8 分）；
  // 预置词空袭 60.4 分。三者同为整串覆盖、同一池，顺序只由分数决定。
  e.learn('空', 'kong'); e.learn('隙', 'xi', W('空', 'kong'));
  e.addWord('空希', 'kongxi'); e.addWord('空希', 'kongxi');
  let items = e.queryCandidates('ksxi', 0, 5).items;
  assert.deepStrictEqual(items.slice(0, 3).map(i => i.word), ['空希', '空隙', '空袭']);
  assert.ok(Math.abs(items[0].score - (101 + 10 * Math.log2(3))) < 0.01, '自造词公式');
  assert.ok(Math.abs(items[1].score - 111) < 0.01, '关联组合与自造词同公式');
  // 关联热度再 +2（热度 3，121 分）后反超自造词：同一热度量纲直接竞争
  e.learn('隙', 'xi', W('空', 'kong')); e.learn('隙', 'xi', W('空', 'kong'));
  items = e.queryCandidates('ksxi', 0, 5).items;
  assert.deepStrictEqual(items.slice(0, 3).map(i => i.word), ['空隙', '空希', '空袭']);
  assert.ok(Math.abs(items[0].score - 121) < 0.01, `空隙分数 ${items[0].score}`);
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
  e.learn('空', 'kong'); e.learn('隙', 'xi', W('空', 'kong'));
  t += 30 * DAY; // 热度 1 衰减为 0.5
  const top = e.queryCandidates('ksxi', 0, 5).items[0];
  assert.strictEqual(top.word, '空隙');
  assert.ok(Math.abs(top.score - (101 + 10 * Math.log2(1.5))) < 0.01,
    `衰减后分数 ${top.score}，与自造词频次衰减同公式`);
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

test('自动造词（普通/整句统一）：空+隙 commit 后 ksxi 首选空隙（用户档）', { skip: !hasDict }, () => {
  const e = mk();
  assert.notStrictEqual(words(e, 'ksxi')[0], '空隙');
  const r = e.learnSegments(
    [{ text: '空', pinyin: 'kong' }, { text: '隙', pinyin: 'xi' }], null, { autoCoin: true });
  assert.strictEqual(r.coined, '空隙');
  const top = e.queryCandidates('ksxi', 0, 5).items[0];
  assert.strictEqual(top.word, '空隙', '自动造词后首选');
  assert.strictEqual(top.layer, 'user');
  assert.ok(top.score >= 101);
  // 关联也照记
  assert.ok(e.assocHeat(W('空', 'kong'), W('隙', 'xi')) > 0);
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

test('删词补强：自造/关联/预置任意组合删净并进黑名单，自动重学不复活', { skip: !hasDict }, () => {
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
    e.learnSegments(parts, null); // 自动重学：不造词、不移出黑名单
    assert.ok(!allWords(e, 'ksxi').includes('空隙'), '自动重学不复活');
    const re = e.addWord('空隙', 'kongxi'); // 只有手工造词移出黑名单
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
    e.learnSegments(p2, null);
    assert.ok(!allWords(e, 'ksxi').includes('空袭'), '自动重学不复活');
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
