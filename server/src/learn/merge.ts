// 几台电脑的学习结果合在一起（docs/architecture.md 8.3）。
//
// 每台电脑只记自己学到的那份（LearnRecord），别的电脑的拿来看、不改。合起来的结果是所有这些份的函数，
// 和先后顺序无关，所以各台电脑看到的最后都一样：
//
//   次数  加起来；最近一次的时间取最晚的；有一台说是自造词就是自造词
//   删词  记下删的时间：别的电脑在那以前学的都不算，之后又打出来的照算
//   隐藏  系统词用 M-S-d 删掉、又学回来：每次带时间，后来的为准
//   导入  整份换掉，记一个时间 epoch：别的电脑在那以前学的、删的都不算
//
// 全部是普通的同步函数。

import type { HiddenWord, UserPair, UserWord } from './store.ts';

export const RECORD_FORMAT = 'remote-ime-learn';
export const RECORD_VERSION = 1;

/** 隐藏或恢复一个系统词；at 是什么时候（Unix 秒）。 */
export interface HiddenMark extends HiddenWord {
  hidden: boolean;
  at: number;
}

/** 删掉的一个词。 */
export interface DeletedMark extends HiddenWord {
  at: number;
}

/** 删掉一个词时，含它的搭配也一起删。 */
export interface UnpairedMark {
  text: string;
  at: number;
}

/** 一台电脑自己的那份。 */
export interface LearnRecord {
  /** 最近一次整份换掉（导入、恢复备份）的时间；没有过是 0 */
  epoch: number;
  words: UserWord[];
  pairs: UserPair[];
  hidden: HiddenMark[];
  deleted: DeletedMark[];
  unpaired: UnpairedMark[];
}

const SEP = '\t';
export const key2 = (a: string, b: string): string => a + SEP + b;
export const split2 = (k: string): [string, string] => k.split(SEP) as [string, string];

/** 几台电脑合起来的结果，和删词、隐藏的时间。 */
export interface Merged {
  words: Map<string, UserWord>;
  pairs: Map<string, UserPair>;
  hidden: Map<string, { hidden: boolean; at: number }>;
  /** 读音 + 词 → 最晚一次删它的时间 */
  deleted: Map<string, number>;
  /** 词 → 最晚一次删含它的搭配的时间 */
  unpaired: Map<string, number>;
}

const later = <K>(m: Map<K, number>, k: K, at: number) => {
  if (at > (m.get(k) ?? 0)) m.set(k, at);
};

/** 两条隐藏记录里算数的那条；同一秒的算隐藏，免得两台电脑各说各的。 */
export function laterMark<T extends { hidden: boolean; at: number }>(a: T | undefined, b: T): T {
  return !a || b.at > a.at || (b.at === a.at && b.hidden) ? b : a;
}

export function addWord(a: UserWord | undefined, b: UserWord): UserWord {
  return a ? { ...a, count: a.count + b.count, last: Math.max(a.last, b.last), made: a.made || b.made } : b;
}

export function addPair(a: UserPair | undefined, b: UserPair): UserPair {
  return a ? { ...a, count: a.count + b.count, last: Math.max(a.last, b.last) } : b;
}

/** 搭配里两个词最晚一次被删的时间；都没删过是 -1。 */
export const unpairedAt = (m: Pick<Merged, 'unpaired'>, p: { prev: string; next: string }): number =>
  Math.max(m.unpaired.get(p.prev) ?? -1, m.unpaired.get(p.next) ?? -1);

/** 先收齐各份里的删词和隐藏，再加次数。epoch 是各份里最晚的那个；比它早的那几份，只有在它之后的才算。 */
export function mergeRecords(records: readonly LearnRecord[], epoch: number, own?: Pick<Merged, 'deleted' | 'unpaired'>): Merged {
  const m: Merged = { words: new Map(), pairs: new Map(), hidden: new Map(), deleted: new Map(own?.deleted), unpaired: new Map(own?.unpaired) };
  const since = (r: LearnRecord) => (r.epoch < epoch ? epoch : -1);
  for (const r of records) {
    const t = since(r);
    for (const d of r.deleted) if (d.at > t) later(m.deleted, key2(d.pinyin, d.text), d.at);
    for (const d of r.unpaired) if (d.at > t) later(m.unpaired, d.text, d.at);
    for (const { pinyin, text, hidden, at } of r.hidden) {
      if (at > t) m.hidden.set(key2(pinyin, text), laterMark(m.hidden.get(key2(pinyin, text)), { hidden, at }));
    }
  }
  for (const r of records) {
    const t = since(r);
    for (const w of r.words) {
      const k = key2(w.pinyin, w.text);
      if (w.last > t && w.last > (m.deleted.get(k) ?? -1)) m.words.set(k, addWord(m.words.get(k), w));
    }
    for (const p of r.pairs) {
      const k = key2(p.prev, p.next);
      if (p.last > t && p.last > unpairedAt(m, p)) m.pairs.set(k, addPair(m.pairs.get(k), p));
    }
  }
  return m;
}

// ---------- 存进 R2 的样子 ----------

/** 一台电脑传上去的那份。行写成数组，不重复写字段名：词多了能小一半。 */
export interface LearnFile {
  format: typeof RECORD_FORMAT;
  version: number;
  /** 每次上传换一个随机的：看得出云上的是不是自己写的那份 */
  stamp: string;
  /** 电脑的名字 */
  name: string;
  epoch: number;
  words: [pinyin: string, text: string, count: number, last: number, made: 0 | 1][];
  pairs: [prev: string, next: string, count: number, last: number][];
  hidden: [pinyin: string, text: string, at: number, hidden: 0 | 1][];
  deleted: [pinyin: string, text: string, at: number][];
  unpaired: [text: string, at: number][];
}

export function toFile(r: LearnRecord, name: string, stamp: string): LearnFile {
  return {
    format: RECORD_FORMAT, version: RECORD_VERSION, stamp, name, epoch: r.epoch,
    words: r.words.map((w) => [w.pinyin, w.text, w.count, w.last, w.made ? 1 : 0]),
    pairs: r.pairs.map((p) => [p.prev, p.next, p.count, p.last]),
    hidden: r.hidden.map((h) => [h.pinyin, h.text, h.at, h.hidden ? 1 : 0]),
    deleted: r.deleted.map((d) => [d.pinyin, d.text, d.at]),
    unpaired: r.unpaired.map((d) => [d.text, d.at]),
  };
}

const isText = (v: unknown): v is string => typeof v === 'string' && v !== '' && v.length <= 256 && !v.includes(SEP);
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/** 读另一台电脑的那份。内容是用你的口令加密的，不会是外人写的；这里防的是程序出错和版本不同。 */
export function parseFile(json: unknown): { record: LearnRecord; name: string; stamp: string } {
  const f = json as Partial<LearnFile> | null;
  if (!f || typeof f !== 'object' || f.format !== RECORD_FORMAT) throw new TypeError('不是学习记录');
  if (f.version !== RECORD_VERSION) throw new TypeError(`学习记录的版本是 ${String(f.version)}，这个服务端只认 ${RECORD_VERSION}：先更新服务端`);
  /** 每行前 texts 个是文字，后面的是数字。 */
  const rows = <T extends unknown[]>(v: T[] | undefined, texts: number, length: number): T[] => {
    const ok = Array.isArray(v) && v.every((r) => Array.isArray(r) && r.length === length && r.every((x, i) => (i < texts ? isText(x) : isCount(x))));
    if (!ok) throw new TypeError('学习记录的内容不对');
    return v;
  };
  if (!isCount(f.epoch) || typeof f.name !== 'string' || typeof f.stamp !== 'string') throw new TypeError('学习记录的内容不对');
  return {
    name: f.name, stamp: f.stamp,
    record: {
      epoch: f.epoch,
      words: rows(f.words, 2, 5).map(([pinyin, text, count, last, made]) => ({ pinyin, text, count, last, made: !!made })),
      pairs: rows(f.pairs, 2, 4).map(([prev, next, count, last]) => ({ prev, next, count, last })),
      hidden: rows(f.hidden, 2, 4).map(([pinyin, text, at, hidden]) => ({ pinyin, text, at, hidden: !!hidden })),
      deleted: rows(f.deleted, 2, 3).map(([pinyin, text, at]) => ({ pinyin, text, at })),
      unpaired: rows(f.unpaired, 1, 2).map(([text, at]) => ({ text, at })),
    },
  };
}
