// 双拼的两个键换成音节（docs/architecture.md 4.2）。哪个音节是哪两个键由方案定，见 scheme.ts。
//
// 系统词库按无调全拼索引（docs/architecture.md 第 8 节），所以引擎拿到两个键后先换成音节再查词。
// 极少数两键对应两个音节（lo 既是 luo 也是 lo「咯」），查词时两个读音都查。

import type { Scheme } from './scheme.ts';

import { MSPY } from './scheme.ts';

/** 双拼里会出现的键：26 个字母，加上有些方案当 ing 用的分号。 */
export function isShuangpinKey(ch: string): boolean {
  return /^[a-z;]$/.test(ch);
}

/** 双拼两键 → 音节的表，由词库里出现过的音节和一个方案生成。 */
export class PairTable {
  readonly scheme: Scheme;
  private readonly table = new Map<string, readonly string[]>();

  constructor(syllables: Iterable<string>, scheme: Scheme = MSPY) {
    this.scheme = scheme;
    const all = [...syllables].map((s) => [s, scheme.codes(s)] as const);
    const t = new Map<string, string[]>();
    const add = (code: string, s: string) => {
      const list = t.get(code) ?? [];
      if (!list.includes(s)) list.push(s);
      t.set(code, list);
    };
    // 先放每个音节最常用的打法，再放别的打法
    for (const [s, [first]] of all) if (first !== undefined) add(first, s);
    for (const [s, codes] of all) for (const c of codes) add(c, s);
    for (const [pair, list] of t) this.table.set(pair, list);
  }

  /** 两个键对应的音节；不是合法音节返回 undefined。 */
  syllables(pair: string): readonly string[] | undefined {
    return this.table.get(pair);
  }

  /** 第一个键是 key 的全部音节。 */
  syllablesFrom(key: string): string[] {
    return [...new Set([...this.table].flatMap(([pair, sylls]) => (pair[0] === key ? sylls : [])))];
  }

  has(pair: string): boolean {
    return this.table.has(pair);
  }

  get size(): number {
    return this.table.size;
  }
}

/**
 * 把一串双拼键按两个一组切开。两个键固定是一个音节，切分是确定的；
 * 末尾单独一个键是“未完成的键”，只显示字母，不参与解码（docs/architecture.md 4.2）。
 */
export function splitKeys(keys: string): { pairs: string[]; pending: string } {
  const pairs: string[] = [];
  let i = 0;
  for (; i + 1 < keys.length; i += 2) pairs.push(keys.slice(i, i + 2));
  return { pairs, pending: keys.slice(i) };
}
