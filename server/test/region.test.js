// 区域镜像纯数据结构单测（v2 §10.2 第一期，02 §7.4）。不起服务端、不开词库。
const { test } = require('node:test');
const assert = require('node:assert');
const R = require('../region');
const { uniqueSyllables, canonicalPinyin } = require('../shuangpin');

const word = (text, pinyin, syllables) => ({ text, pinyin, syllables });
const build = (parts) => {
  const ids = R.createIds();
  return { ids, segs: R.wordSegments(parts, 'c', ids) };
};
const kinds = (segs) => segs.map(s => `${s.kind}:${s.text}`);

test('uniqueSyllables：切法唯一才返回，歧义拼音返回 null（canonicalPinyin 会切错）', () => {
  assert.deepStrictEqual(uniqueSyllables('nihao', 2), ['ni', 'hao']);
  assert.deepStrictEqual(uniqueSyllables('zhongguoren', 3), ['zhong', 'guo', 'ren']);
  assert.deepStrictEqual(uniqueSyllables('xian', 2), ['xi', 'an'], '西安：两字只有一种切法');
  assert.deepStrictEqual(uniqueSyllables('xian', 1), ['xian']);
  // 最短优先会切错的词：方案、档案、金额、平安、亲爱的
  assert.strictEqual(canonicalPinyin('fangan', 2), 'fangan');
  for (const [py, n] of [['fangan', 2], ['dangan', 2], ['jine', 2], ['pingan', 2], ['qinaide', 3]])
    assert.strictEqual(uniqueSyllables(py, n), null, `${py} 有两种切法`);
  // 别名：先看不用别名的切法，没有才用别名
  assert.deepStrictEqual(uniqueSyllables('nue', 1), ['nve']);
  assert.deepStrictEqual(uniqueSyllables('nue', 2), ['nu', 'e']);
  assert.strictEqual(uniqueSyllables('xyz', 1), null);
  assert.strictEqual(uniqueSyllables('zhong', 3), null, '切不出');
  assert.strictEqual(uniqueSyllables('', 1), null);
});

test('regionHash：UTF-8 SHA-1 前 16 位；码点计数不按 UTF-16', () => {
  assert.strictEqual(R.regionHash(''), 'da39a3ee5e6b4b0d');
  assert.strictEqual(R.regionHash('你好'), require('crypto').createHash('sha1').update('你好').digest('hex').slice(0, 16));
  assert.strictEqual(R.cpLen('a😀b'), 3);
  assert.ok(!R.wellFormed('a\ud800b'), 'lone surrogate 不是合法文字');
  assert.ok(R.wellFormed('a😀'));
});

test('classifyText：逗号、句末各自成段，其余连续字符并成不透明段', () => {
  const ids = R.createIds();
  assert.deepStrictEqual(kinds(R.classifyText('abc，d。\nef、', ids)),
    ['opaque:abc', 'comma:，', 'opaque:d', 'end:。', 'end:\n', 'opaque:ef', 'comma:、']);
  const segs = R.classifyText('a😀', ids);
  assert.strictEqual(segs[0].len, 2);
});

test('wordSegments：词段带 commitId#i 与音节；原样段、无拼音、含标点的按字符分类；id 单调不重复', () => {
  const ids = R.createIds();
  const segs = R.wordSegments([word('你好', 'nihao', ['ni', 'hao']), { text: 'ab', raw: true },
                               word('。', 'ju'), word('世界', 'shijie', ['shi'])], 'k', ids);
  assert.deepStrictEqual(kinds(segs), ['word:你好', 'opaque:ab', 'end:。', 'word:世界']);
  assert.strictEqual(segs[0].commitId, 'k#0');
  assert.deepStrictEqual(segs[0].syllables, ['ni', 'hao']);
  assert.strictEqual(segs[3].syllables, null, '音节数与字数对不上记 null');
  assert.strictEqual(new Set(segs.map(s => s.id)).size, segs.length);
});

test('insertAt / removeRange：词中间按音节拆成两个半段（新实例），拆不开两半变不透明', () => {
  const { ids, segs } = build([word('中国人', 'zhongguoren', ['zhong', 'guo', 'ren']), word('方案', 'fangan', null)]);
  const ins = R.insertAt(segs, 2, R.classifyText('x', ids), ids);
  assert.deepStrictEqual(kinds(ins), ['word:中国', 'opaque:x', 'word:人', 'word:方案']);
  assert.strictEqual(ins[0].pinyin, 'zhongguo');
  assert.ok(ins[0].partial && ins[2].partial);
  assert.ok(ins[0].id !== segs[0].id && ins[2].id !== segs[0].id, '拆开的两半是新实例');
  assert.strictEqual(ins[3].id, segs[1].id, '没碰到的段保留实例');
  const ins2 = R.insertAt(segs, 4, R.classifyText('y', ids), ids);
  assert.deepStrictEqual(kinds(ins2), ['word:中国人', 'opaque:方', 'opaque:y', 'opaque:案'], '方案拆不开');
  // 删除跨段：删「人方」
  const del = R.removeRange(segs, 2, 2, ids);
  assert.deepStrictEqual(kinds(del), ['word:中国', 'opaque:案']);
  assert.strictEqual(R.textOf(del), '中国案');
  // 边界上插入与删除不拆段
  const edge = R.applyEdit(segs, 3, 0, '，', ids);
  assert.deepStrictEqual(kinds(edge), ['word:中国人', 'comma:，', 'word:方案']);
  assert.strictEqual(R.lengthOf(R.removeRange(segs, 0, 5, ids)), 0);
  assert.strictEqual(segs.length, 2, '入参不被修改');
});

test('applyEdit：删除后插入，插入文字按非输入法文字分类', () => {
  const { ids, segs } = build([word('你好', 'nihao', ['ni', 'hao']), word('世界', 'shijie', ['shi', 'jie'])]);
  const e = R.applyEdit(segs, 1, 2, 'ab', ids);
  assert.strictEqual(R.textOf(e), '你ab界');
  assert.deepStrictEqual(kinds(e), ['word:你', 'opaque:ab', 'word:界']);
});

test('contextsAt：往左取到句末段或不透明段截止，逗号之前的降为参考，光标在词中间取左半', () => {
  const { ids, segs } = build([word('今天', 'jintian', ['jin', 'tian'])]);
  let s = R.applyEdit(segs, 2, 0, '。', ids);
  s = R.insertAt(s, 3, R.wordSegments([word('我们', 'women', ['wo', 'men'])], 'a', ids), ids);
  s = R.applyEdit(s, 5, 0, '，', ids);
  s = R.insertAt(s, 6, R.wordSegments([word('中国人', 'zhongguoren', ['zhong', 'guo', 'ren'])], 'b', ids), ids);
  assert.strictEqual(R.textOf(s), '今天。我们，中国人');
  assert.deepStrictEqual(R.contextsAt(s, 9, ids), [
    { word: '我们', pinyin: 'women', weight: R.CTX_REFERENCE_WEIGHT },
    { word: '中国人', pinyin: 'zhongguoren', weight: 1 },
  ]);
  assert.deepStrictEqual(R.contextsAt(s, 8, ids).map(c => c.word), ['我们', '中国'], '词中间取左半');
  assert.deepStrictEqual(R.contextsAt(s, 3, ids), [], '句末之后');
  assert.deepStrictEqual(R.contextsAt(s, 2, ids).map(c => c.word), ['今天']);
  const op = R.applyEdit(s, 9, 0, 'abc', ids);
  assert.deepStrictEqual(R.contextsAt(op, 12, ids), [], '英文不透明段截止');
  const fa = R.wordSegments([word('方案', 'fangan', null)], 'f', ids);
  assert.deepStrictEqual(R.contextsAt(fa, 2, ids).map(c => c.word), ['方案'], '拆不开的词整段照常可用');
  assert.deepStrictEqual(R.contextsAt(fa, 1, ids), [], '只有落在它中间时左半不透明');
});

test('leftNeighborAt：紧邻的词段才算，逗号、句末、不透明都不算', () => {
  const { ids, segs } = build([word('我们', 'women', ['wo', 'men'])]);
  assert.deepStrictEqual(R.leftNeighborAt(segs, 2, ids), { word: '我们', pinyin: 'women' });
  assert.deepStrictEqual(R.leftNeighborAt(segs, 1, ids), { word: '我', pinyin: 'wo' });
  assert.strictEqual(R.leftNeighborAt(segs, 0, ids), null);
  const c = R.applyEdit(segs, 2, 0, '，', ids);
  assert.strictEqual(R.leftNeighborAt(c, 3, ids), null);
});
