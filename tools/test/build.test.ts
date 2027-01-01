import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';

import { PrefixFilter, prefixStates } from '../../server/src/engine/prefixes.ts';
import { SCHEMA_VERSION, buildSysDict } from '../src/build.ts';

// 小样本：几行手写的万象格式词表，CI 不下载真数据
const FIXTURES = join(import.meta.dirname, 'fixtures', 'wanxiang');
const tmp = mkdtempSync(join(tmpdir(), 'remote-ime-build-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

function build(outName: string) {
  const outFile = join(tmp, outName);
  const stats = buildSysDict({
    sourceDir: FIXTURES,
    zhTables: ['zi', 'jichu', 'mingren'],
    enTable: 'en',
    emojiFile: 'emoji.txt',
    outFile,
    meta: { wanxiang_commit: 'test', license_file: 'wanxiang/test/LICENSE' },
  });
  return { outFile, stats, db: new DatabaseSync(outFile, { readOnly: true }) };
}

const { outFile, stats, db } = build('sysdict.db');
after(() => db.close());

// node:sqlite 的行是没有原型的对象，摊开成普通对象再比较
const words = (pinyin: string) =>
  db
    .prepare('SELECT text, freq FROM word WHERE pinyin = ? ORDER BY freq DESC')
    .all(pinyin)
    .map((r) => ({ ...r }));

test('中文词按无调全拼索引，同一读音按词频从高到低', () => {
  assert.deepEqual(words('zhang san'), [{ text: '张三', freq: 1200 }]);
  assert.deepEqual(words('a'), [
    { text: '啊', freq: 759839 },
    { text: '阿', freq: 11249 },
  ]);
});

test('去声调后同一个词同一读音只留词频最大的一条', () => {
  // 三分 有 sān fēn 3000 和 sān fèn 5000 两条
  assert.deepEqual(words('san fen'), [{ text: '三分', freq: 5000 }]);
  // 张三丰 在 jichu 900、mingren 1500
  assert.deepEqual(words('zhang san feng'), [{ text: '张三丰', freq: 1500 }]);
});

test('ü 记成 v，j/q/x/y 后的 ü 记成 u', () => {
  assert.deepEqual(words('lv'), [{ text: '绿', freq: 30000 }]);
  assert.deepEqual(words('lve'), [{ text: '略', freq: 9000 }]);
  assert.deepEqual(words('lv se'), [{ text: '绿色', freq: 8000 }]);
  assert.deepEqual(words('ju'), [{ text: '居', freq: 7000 }]);
});

test('没写词频的当 0', () => {
  assert.deepEqual(words('fen san'), [{ text: '分三', freq: 0 }]);
});

test('音节不合法或和字数对不上的跳过，字数对得上的照收', () => {
  // 呣 ḿ、卡拉OK kǎ lā o k 跳过
  assert.equal(stats.zhSkipped, 2);
  assert.deepEqual(words('m'), []);
  assert.deepEqual(words('a gu'), [{ text: 'A股', freq: 400 }]);
  assert.equal(stats.zhLines, 24);
  assert.equal(stats.words, 19);
});

test('嗯的 n、ng 两种读音都记成 en，词里的也一样', () => {
  assert.deepEqual(words('en'), [
    { text: '嗯', freq: 800 },
    { text: '恩', freq: 300 },
  ]);
  assert.deepEqual(words('en en'), [{ text: '嗯嗯', freq: 1400 }]);
  assert.deepEqual(words('ng'), []);
  assert.deepEqual(words('n'), []);
});

test('一个读音都没收进来的单字列出来，免得又有常用字打不出来却没人知道', () => {
  assert.deepEqual(stats.lostChars, ['呣']);
});

test('音节表是词库里出现过的音节', () => {
  const sylls = (db.prepare('SELECT pinyin FROM syllable ORDER BY pinyin').all() as { pinyin: string }[]).map(
    (r) => r.pinyin,
  );
  assert.deepEqual(sylls, ['a', 'en', 'feng', 'fen', 'gu', 'ju', 'lo', 'lv', 'lve', 'san', 'se', 'zhang'].sort());
  assert.equal(stats.syllables, sylls.length);
});

test('英文词保留大小写，同一个词留词频最大的，按小写前缀能查到各种写法', () => {
  assert.equal(stats.english, 7);
  const prefix = (p: string) =>
    (
      db
        .prepare('SELECT text FROM english WHERE lower >= ? AND lower < ? || char(1114111) ORDER BY freq DESC')
        .all(p, p) as { text: string }[]
    ).map((r) => r.text);
  assert.deepEqual(prefix('git'), ['git', 'GitHub', 'github']);
  assert.deepEqual(prefix('win'), ['Windows', 'windows']);
  assert.deepEqual(prefix('claude c'), ['Claude Code']);
  const row = db.prepare('SELECT freq FROM english WHERE text = ?').get('windows') as { freq: number };
  assert.equal(row.freq, 300);
});

test('emoji 表：去掉不是 emoji 的符号，补上 U+FE0F 再去重，单字的带框汉字不要', () => {
  const rows = db.prepare('SELECT word, emoji FROM emoji').all() as { word: string; emoji: string }[];
  assert.deepEqual(Object.fromEntries(rows.map((r) => [r.word, r.emoji])), {
    笑: '😄 😊',
    美元: '💵 💲',
    太阳: '☀️',
    不: '🙅‍♂️ 🙅‍♀️',
    可以: '🙆‍♂️ 🉑',
    中国: '🇨🇳',
    一: '1️⃣',
  });
  assert.equal(stats.emoji, 7);
});

test('meta 记下表结构版本、来源和条数', () => {
  const meta = Object.fromEntries(
    (db.prepare('SELECT key, value FROM meta').all() as { key: string; value: string }[]).map((r) => [r.key, r.value]),
  );
  assert.equal(meta.schema_version, String(SCHEMA_VERSION));
  assert.equal(meta.wanxiang_commit, 'test');
  assert.equal(meta.license_file, 'wanxiang/test/LICENSE');
  assert.equal(meta.zh_tables, 'zi,jichu,mingren');
  assert.equal(meta.en_table, 'en');
  assert.equal(meta.word_count, '19');
  assert.equal(meta.english_count, '7');
  assert.equal(meta.emoji_count, '7');
  // 最长的词有几个音节：和 word 表里的一致
  const row = db.prepare("SELECT max(length(pinyin) - length(replace(pinyin, ' ', ''))) + 1 AS m FROM word").get() as {
    m: number;
  };
  assert.equal(meta.max_syllables, String(row.m));
  assert.ok(row.m >= 3);
});

test('查询走 word_pinyin 索引', () => {
  const plan = db
    .prepare('EXPLAIN QUERY PLAN SELECT text, freq FROM word WHERE pinyin = ? ORDER BY freq DESC LIMIT 8')
    .all('a') as { detail: string }[];
  assert.match(plan.map((p) => p.detail).join('\n'), /USING INDEX word_pinyin/);
});

test('建好后不留 .part 文件', () => {
  assert.ok(existsSync(outFile));
  assert.ok(!existsSync(outFile + '.part'));
});

test('重建覆盖旧库', () => {
  writeFileSync(join(tmp, 'again.db'), 'not a database');
  const again = build('again.db');
  assert.equal(again.stats.words, 19);
  again.db.close();
});

test('不给 emoji 词表时建一张空表', () => {
  const outFile = join(tmp, 'plain.db');
  assert.equal(buildSysDict({ sourceDir: FIXTURES, zhTables: ['zi'], enTable: 'en', outFile }).emoji, 0);
});

test('词表读不了时不留半截文件', () => {
  const outFile = join(tmp, 'broken.db');
  assert.throws(
    () => buildSysDict({ sourceDir: FIXTURES, zhTables: ['zi', 'missing'], enTable: 'en', outFile }),
    /ENOENT/,
  );
  assert.ok(!existsSync(outFile));
  assert.ok(!existsSync(outFile + '.part'));
});

test('开头的表：每个词的每种开头都查得到', () => {
  const { bits } = db.prepare('SELECT bits FROM prefix').get() as { bits: Uint8Array };
  const filter = new PrefixFilter(bits);
  const rows = db.prepare('SELECT DISTINCT pinyin FROM word').all() as { pinyin: string }[];
  const states = rows.flatMap((r) => prefixStates(r.pinyin));
  assert.ok(states.length > 0 && states.every((s) => filter.has(s)));
});
