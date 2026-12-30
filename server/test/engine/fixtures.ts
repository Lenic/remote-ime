// 测试用的小数据：一个小系统词库，和一个按表给搭配加分的词库外壳。
// 真数据要几百 MB，不进仓库也不在 CI 里下载；用真数据的评测见 tools 的 `pnpm eval`。

import type { PairTable } from '../../src/engine/shuangpin.ts';
import type { Completion, Entry, Lexicon } from '../../src/engine/sysdict.ts';

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** 小词库：[全拼, 词, 词频] */
export const WORDS: [string, string, number][] = [
  ['wo', '我', 1000],
  ['xi', '喜', 500],
  ['xi', '西', 400],
  ['huan', '欢', 300],
  ['huan', '换', 200],
  ['xi huan', '喜欢', 5000],
  ['xi huan', '西环', 10],
  ['ni', '你', 1000],
  ['hao', '好', 1000],
  ['ni hao', '你好', 3000],
  ['luo', '罗', 100],
  ['lo', '咯', 50],
  ['luo', '咯', 10],
  ['zhang', '张', 100],
  ['san', '三', 100],
  ['feng', '丰', 10],
  ['fen', '分', 50],
  ['zhang san', '张三', 1000],
  ['san fen', '三分', 3000],
  ['zhang san feng', '张三丰', 900],
  ['tian', '天', 100],
  ['qi', '气', 100],
  ['qi', '起', 90],
  ['tian qi', '天气', 2000],
  ['a', '啊', 100],
];

export interface SysDictFixture {
  words?: [string, string, number][];
  /** 英文词表：[词, 词频] */
  english?: [string, number][];
  /** 词 → emoji；不写就不建这张表，模拟旧库 */
  emoji?: Record<string, string[]>;
  schemaVersion?: string;
  /** 不写就不放 max_syllables，模拟旧库 */
  maxSyllables?: number;
}

export function writeSysDict(path: string, f: SysDictFixture = {}): void {
  mkdirSync(dirname(path), { recursive: true });
  const words = f.words ?? WORDS;
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
    CREATE TABLE word (pinyin TEXT NOT NULL, text TEXT NOT NULL, freq REAL NOT NULL);
    CREATE TABLE syllable (pinyin TEXT PRIMARY KEY) WITHOUT ROWID;
    CREATE TABLE english (text TEXT PRIMARY KEY, lower TEXT NOT NULL, freq REAL NOT NULL) WITHOUT ROWID;
    CREATE INDEX word_pinyin ON word (pinyin, freq DESC);
    CREATE INDEX english_lower ON english (lower, freq DESC);
  `);
  const insE = db.prepare('INSERT INTO english (text, lower, freq) VALUES (?, ?, ?)');
  for (const [text, freq] of f.english ?? []) insE.run(text, text.toLowerCase(), freq);
  if (f.emoji) {
    db.exec('CREATE TABLE emoji (word TEXT PRIMARY KEY, emoji TEXT NOT NULL) WITHOUT ROWID');
    const insM = db.prepare('INSERT INTO emoji (word, emoji) VALUES (?, ?)');
    for (const [word, list] of Object.entries(f.emoji)) insM.run(word, list.join(' '));
  }
  const ins = db.prepare('INSERT INTO word (pinyin, text, freq) VALUES (?, ?, ?)');
  const sylls = new Set<string>();
  for (const [py, text, freq] of words) {
    ins.run(py, text, freq);
    for (const s of py.split(' ')) sylls.add(s);
  }
  const insS = db.prepare('INSERT INTO syllable (pinyin) VALUES (?)');
  for (const s of sylls) insS.run(s);
  const meta: Record<string, string> = { schema_version: f.schemaVersion ?? '1' };
  if (f.maxSyllables !== undefined) meta.max_syllables = String(f.maxSyllables);
  const insM = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(meta)) insM.run(k, v);
  db.close();
}

/** 按表给搭配加分的词库外壳：键是“前一个词|词”。没有表时和里面的词库一样，只是记下问过哪些。 */
export class PairedLexicon implements Lexicon {
  readonly calls: [prev: string, word: string][] = [];
  private readonly inner: Lexicon;
  private readonly table: Readonly<Record<string, number>>;
  constructor(inner: Lexicon, table: Readonly<Record<string, number>> = {}) {
    this.inner = inner;
    this.table = table;
  }
  get maxSyllables(): number {
    return this.inner.maxSyllables;
  }
  get pairs(): PairTable {
    return this.inner.pairs;
  }
  lookup(pairs: readonly string[], limit: number): readonly Entry[] {
    return this.inner.lookup(pairs, limit);
  }
  complete(pairs: readonly string[], limit: number): readonly Completion[] {
    return this.inner.complete?.(pairs, limit) ?? [];
  }
  pairBonus(prev: string, word: string): number {
    this.calls.push([prev, word]);
    return this.table[`${prev}|${word}`] ?? 0;
  }
}

/** 建一个临时目录，测试完删掉。 */
export function tempDir(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'remote-ime-engine-'));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
