// 手机键盘上手指会按偏：按下的是 w，想按的可能是 e。手机把最像的几个键和各差多少一起带来（docs/architecture.md 4.9），
// 这里把两个键的猜法合起来：一个音节可以对应几种编码，不像的扣分，哪种对由整句通不通来定。
// 手指落在哪只有手机知道，这里拿到的只是键和差多少。

import type { PairTable } from './shuangpin.ts';

/** 手指也可能是想按的另一个键。 */
export interface AlsoKey {
  key: string;
  /** 比按下的那个键不像多少：两种可能的比取自然对数，0 是一样像；手一直往一边偏时，旁边的可能更像，是负的 */
  cost: number;
}

/** 一个音节的两个键各自还可能是什么；没有的是 undefined。 */
export type AlsoKeys = readonly [readonly AlsoKey[] | undefined, readonly AlsoKey[] | undefined];

/** 一个音节的一种编码。 */
export interface Spelling {
  pair: string;
  /** 比照按的那种不像多少，照按的是 0，更像的是负的 */
  cost: number;
}

/** 一个音节最多试几种编码、最不像的差多少：再多只是更慢，不会更准。 */
const MAX_SPELLINGS = 8;
const MAX_COST = 8;

/** 合法的几种编码，最像的在前；照按的合法时总是第一个。 */
export function spellingsOf(pair: string, also: AlsoKeys | undefined, table: PairTable): readonly Spelling[] {
  const typed = { pair, cost: 0 };
  if (!also) return table.has(pair) ? [typed] : [];
  const [a, b] = [pair[0]!, pair[1]!].map((key, i) => [{ key, cost: 0 }, ...(also[i] ?? [])]);
  const best = new Map<string, number>();
  for (const x of a!)
    for (const y of b!) {
      const p = x.key + y.key;
      const cost = x.cost + y.cost;
      if (cost <= MAX_COST && table.has(p) && cost < (best.get(p) ?? Infinity)) best.set(p, cost);
    }
  best.delete(pair);
  const others = [...best].map(([p, cost]) => ({ pair: p, cost })).sort((x, y) => x.cost - y.cost);
  return [...(table.has(pair) ? [typed] : []), ...others].slice(0, MAX_SPELLINGS);
}
