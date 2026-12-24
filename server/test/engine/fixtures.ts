// 测试用的小数据：一个小系统词库、一个小语法模型，和一个按表打分的假语法模型。
// 真数据要几百 MB，不进仓库也不在 CI 里下载；用真数据的评测见 tools 的 `pnpm eval`。

import type { Grammar } from '../../src/engine/gram.ts';

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { encodeChars } from '../../src/engine/gram.ts';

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
  /** null：meta 里不写 gram_file */
  gramFile?: string | null;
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
  if (f.gramFile !== null) meta.gram_file = f.gramFile ?? 'test.gram';
  if (f.maxSyllables !== undefined) meta.max_syllables = String(f.maxSyllables);
  const insM = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(meta)) insM.run(k, v);
  db.close();
}

/**
 * 按 octagram 的格式写一个小语法模型：darts-clone 双数组，键是编码后的字串，值是整数。
 * 只为测试读取代码，构建方法是最简单的逐个找空位。
 */
export function writeGram(path: string, entries: Record<string, number>): void {
  interface Node {
    children: Map<number, Node>;
    value?: number;
  }
  const root: Node = { children: new Map() };
  for (const [key, value] of Object.entries(entries)) {
    let node = root;
    for (const b of encodeChars(Array.from(key))) {
      let next = node.children.get(b);
      if (!next) node.children.set(b, (next = { children: new Map() }));
      node = next;
    }
    node.value = value;
  }
  const units: number[] = [0];
  const used = new Set<number>([0]);
  const queue: [Node, number, number][] = [[root, 0, 0]];
  while (queue.length) {
    const [node, id, label] = queue.shift()!;
    const labels = [...node.children.keys()];
    if (node.value !== undefined) labels.push(0);
    let unit = label;
    if (labels.length) {
      let off = 1;
      while (labels.some((l) => used.has(id ^ off ^ l))) off++;
      if (off >= 1 << 21) throw new Error('测试语法模型太大');
      for (const l of labels) used.add(id ^ off ^ l);
      unit |= off << 10;
      if (node.value !== undefined) {
        unit |= 1 << 8;
        units[id ^ off] = (0x80000000 | node.value) >>> 0;
      }
      for (const [l, child] of node.children) queue.push([child, id ^ off ^ l, l]);
    }
    units[id] = unit >>> 0;
  }
  const n = units.length;
  const buf = Buffer.alloc(44 + n * 4);
  buf.write('Rime::Grammar/1.0', 0, 'latin1');
  buf.writeUInt32LE(n, 36);
  buf.writeInt32LE(4, 40);
  for (let i = 0; i < n; i++) buf.writeUInt32LE(units[i] ?? 0, 44 + i * 4);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buf);
}

/** 按表打分的假语法模型：键是“上下文最后一个字|词”，查不到给 -6（和万象的 non_collocation_penalty 一样）。 */
export class TableGrammar implements Grammar {
  readonly calls: [string, string][] = [];
  private readonly table: Map<string, number>;
  constructor(table: Record<string, number> = {}) {
    this.table = new Map(Object.entries(table));
  }
  query(context: string, word: string): [number, number] {
    this.calls.push([context, word]);
    const last = Array.from(context).at(-1) ?? '';
    const v = this.table.get(`${last}|${word}`) ?? -6;
    const rear = this.table.get(`${last}|${word}$`) ?? v;
    return [v, rear];
  }
}

/** 建一个临时目录，测试完删掉。 */
export function tempDir(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'remote-ime-engine-'));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
