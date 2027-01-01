// 把万象的 .dict.yaml 建成只读的系统词库 SQLite（docs/architecture.md 4.1、4.5、8 节）。
//
// 表：
//   word(pinyin, text, freq)   中文词；pinyin 是空格分隔的无调全拼，同一词同一读音只留词频最大的
//   syllable(pinyin)           词库里出现过的音节，引擎据此建双拼两键到音节的表
//   english(text, lower, freq) 英文词，保留大小写；lower 用来做不分大小写的前缀查询
//   emoji(word, emoji)         词 → 它的 emoji，空格分隔，好的在前（emoji.ts）。后加的表，旧库没有时服务端只是不出 emoji
//   prefix(bits)               一行：词库里有哪些开头，见 server/src/engine/prefixes.ts。后加的表，旧库没有时纠正按偏的键会慢一些
//   meta(key, value)           版本、来源、授权、条数
//
// 不改原始数据，只做去声调、去重和过滤：音节数和字数对不上、或有不合法音节的条目跳过
// （比如“卡拉OK”读 kǎ lā o k）。“A股”读 a gǔ 这种字数对得上的照收。
// 汉字的读音是 n、ng 时记成 en，不然“嗯”打不出来（pinyin.ts）。

import { readFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { PrefixFilter, prefixStates } from '../../server/src/engine/prefixes.ts';

import { parseDictYaml, parseWeight } from './dict-yaml.ts';
import { parseEmoji } from './emoji.ts';
import { entryPinyin, isHanChar } from './pinyin.ts';
import { dictFile } from './wanxiang.ts';

/** 表结构的版本；改表结构时加一，服务端据此拒绝旧库。 */
export const SCHEMA_VERSION = 1;

export interface BuildInput {
  /** 放 .dict.yaml 的目录 */
  sourceDir: string;
  /** 中文词表名（不带 .dict.yaml） */
  zhTables: readonly string[];
  /** 英文词表名 */
  enTable: string;
  /** emoji 词表的文件名，在 sourceDir 里；不给就建一张空表 */
  emojiFile?: string;
  /** 输出的 SQLite 文件；先写到 `.part`，建好再改名 */
  outFile: string;
  /** 额外写进 meta 表的键值（来源、版本等） */
  meta?: Record<string, string>;
}

export interface BuildStats {
  zhLines: number;
  zhSkipped: number;
  /** 词表里有、但每个读音都被跳过的单字，用户打不出来 */
  lostChars: string[];
  words: number;
  syllables: number;
  /** 最长的词有几个音节，引擎据此定词格里一条边最长多少 */
  maxSyllables: number;
  englishLines: number;
  english: number;
  /** 有 emoji 的词 */
  emoji: number;
}

interface Word {
  pinyin: string;
  text: string;
  freq: number;
}

export function readZhTables(sourceDir: string, tables: readonly string[]) {
  const words = new Map<string, Word>(); // pinyin \t text
  const syllables = new Set<string>();
  const chars = new Set<string>(); // 收进来的单字
  const skippedChars = new Set<string>(); // 有读音被跳过的单字
  let lines = 0;
  let skipped = 0;
  let maxSyllables = 0;
  for (const t of tables) {
    const content = readFileSync(join(sourceDir, dictFile(t)), 'utf8');
    for (const row of parseDictYaml(content)) {
      lines++;
      const sylls = entryPinyin(row.text, row.code);
      if (!sylls) {
        skipped++;
        if (isHanChar(row.text)) skippedChars.add(row.text);
        continue;
      }
      if (sylls.length === 1) chars.add(row.text);
      for (const s of sylls) syllables.add(s);
      if (sylls.length > maxSyllables) maxSyllables = sylls.length;
      const pinyin = sylls.join(' ');
      const freq = parseWeight(row.weight);
      const key = pinyin + '\t' + row.text;
      const prev = words.get(key);
      if (!prev || prev.freq < freq) words.set(key, { pinyin, text: row.text, freq });
    }
  }
  return {
    words: [...words.values()],
    syllables: [...syllables].sort(),
    maxSyllables,
    lines,
    skipped,
    lostChars: [...skippedChars].filter((c) => !chars.has(c)),
  };
}

export function readEnTable(sourceDir: string, table: string) {
  const content = readFileSync(join(sourceDir, dictFile(table)), 'utf8');
  const words = new Map<string, number>();
  let lines = 0;
  for (const row of parseDictYaml(content)) {
    lines++;
    const text = row.text.trim();
    if (!text) continue;
    const freq = parseWeight(row.weight);
    const prev = words.get(text);
    if (prev === undefined || prev < freq) words.set(text, freq);
  }
  return { words: [...words].map(([text, freq]) => ({ text, freq })), lines };
}

export function buildSysDict(input: BuildInput): BuildStats {
  const zh = readZhTables(input.sourceDir, input.zhTables);
  const en = readEnTable(input.sourceDir, input.enTable);
  const emoji = parseEmoji(input.emojiFile ? readFileSync(join(input.sourceDir, input.emojiFile), 'utf8') : '');

  // 按读音、词频从高到低插入，查询时顺着索引读
  zh.words.sort((a, b) =>
    a.pinyin < b.pinyin ? -1 : a.pinyin > b.pinyin ? 1 : b.freq - a.freq || (a.text < b.text ? -1 : 1),
  );
  en.words.sort((a, b) => (a.text < b.text ? -1 : a.text > b.text ? 1 : 0));

  const part = input.outFile + '.part';
  rmSync(part, { force: true });
  const db = new DatabaseSync(part);
  try {
    db.exec(`
      PRAGMA journal_mode = OFF;
      PRAGMA synchronous = OFF;
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE word (pinyin TEXT NOT NULL, text TEXT NOT NULL, freq REAL NOT NULL);
      CREATE TABLE syllable (pinyin TEXT PRIMARY KEY) WITHOUT ROWID;
      CREATE TABLE english (text TEXT PRIMARY KEY, lower TEXT NOT NULL, freq REAL NOT NULL) WITHOUT ROWID;
      CREATE TABLE emoji (word TEXT PRIMARY KEY, emoji TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE prefix (bits BLOB NOT NULL);
    `);
    db.exec('BEGIN');
    const insWord = db.prepare('INSERT INTO word (pinyin, text, freq) VALUES (?, ?, ?)');
    for (const w of zh.words) insWord.run(w.pinyin, w.text, w.freq);
    const insSyll = db.prepare('INSERT INTO syllable (pinyin) VALUES (?)');
    for (const s of zh.syllables) insSyll.run(s);
    const insEn = db.prepare('INSERT INTO english (text, lower, freq) VALUES (?, ?, ?)');
    for (const w of en.words) insEn.run(w.text, w.text.toLowerCase(), w.freq);
    const insEmoji = db.prepare('INSERT INTO emoji (word, emoji) VALUES (?, ?)');
    for (const [word, list] of emoji) insEmoji.run(word, list.join(' '));
    const prefixes = new Set<number>();
    for (const w of zh.words) for (const state of prefixStates(w.pinyin)) prefixes.add(state);
    db.prepare('INSERT INTO prefix (bits) VALUES (?)').run(PrefixFilter.from(prefixes).bytes);

    const stats: BuildStats = {
      zhLines: zh.lines,
      zhSkipped: zh.skipped,
      lostChars: zh.lostChars,
      words: zh.words.length,
      syllables: zh.syllables.length,
      maxSyllables: zh.maxSyllables,
      englishLines: en.lines,
      english: en.words.length,
      emoji: emoji.size,
    };
    const meta: Record<string, string> = {
      ...input.meta,
      schema_version: String(SCHEMA_VERSION),
      zh_tables: input.zhTables.join(','),
      en_table: input.enTable,
      word_count: String(stats.words),
      syllable_count: String(stats.syllables),
      max_syllables: String(stats.maxSyllables),
      english_count: String(stats.english),
      emoji_count: String(stats.emoji),
    };
    const insMeta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)');
    for (const [k, v] of Object.entries(meta)) insMeta.run(k, v);
    db.exec('COMMIT');

    db.exec(`
      CREATE INDEX word_pinyin ON word (pinyin, freq DESC);
      CREATE INDEX english_lower ON english (lower, freq DESC);
      VACUUM;
    `);
    db.close();
    renameSync(part, input.outFile);
    return stats;
  } catch (err) {
    if (db.isOpen) db.close();
    rmSync(part, { force: true });
    throw err;
  }
}
