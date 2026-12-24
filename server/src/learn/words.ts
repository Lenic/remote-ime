// 设置页的用户词库（docs/requirements.md 第 10 节，docs/architecture.md 3.3）：查、删学到的词，恢复删掉的系统词。
//
//   made    自造词：系统词库里没有，删了就没了
//   sys     系统词库里有的词，只记着你用过几次；删了只是忘掉次数，词还在，照样打得出来
//   en      打过的英文词，词表里没有的删了就没了，有的只是忘掉次数
//   hidden  用 M-S-d 从系统词库里删掉的词，可以恢复
//
// 和 M-S-d 一样，删一个词连带删掉含它的搭配。不一样的是这里不隐藏系统词：这一页列的是学到的东西，
// 删的也只是学到的那部分。全部是普通的同步函数。

import type { HiddenWord, UserStore, UserWord } from './store.ts';

import { EN_PINYIN } from './english.ts';

export const WORD_KINDS = ['made', 'sys', 'en', 'hidden'] as const;
export type WordKind = (typeof WORD_KINDS)[number];

export const WORD_SORTS = ['last', 'count'] as const;
export type WordSort = (typeof WORD_SORTS)[number];

export interface WordQuery {
  kind: WordKind;
  /** 词里的字，或者全拼、各字声母的开头；空的就是全部 */
  q?: string;
  /** 最近学的在前（默认），或次数多的在前；hidden 没有时间和次数，按读音排 */
  sort?: WordSort;
  offset?: number;
  limit: number;
}

export interface WordPage {
  /** 每一类各有几个搜到的词 */
  counts: Record<WordKind, number>;
  /** 这一页的词 */
  words: (HiddenWord & Partial<Pick<UserWord, 'count' | 'last'>>)[];
}

/** 搜索词对不对得上一个词：词里有这几个字，或者读音对得上（zhangsan、zhang san、zs 都能找到张三）。 */
function matcher(q: string): (w: HiddenWord) => boolean {
  const s = q.trim().toLowerCase();
  if (!s) return () => true;
  const letters = s.replace(/[\s']/g, '').replaceAll('ü', 'v');
  const byPinyin = /^[a-z]+$/.test(letters);
  return ({ pinyin, text }) => {
    if (text.toLowerCase().includes(s)) return true;
    if (!byPinyin || pinyin === EN_PINYIN) return false;
    const syllables = pinyin.split(' ');
    return (
      syllables.join('').startsWith(letters) ||
      syllables
        .map((x) => x[0])
        .join('')
        .startsWith(letters)
    );
  };
}

const kindOf = (w: Readonly<UserWord>): WordKind => (w.pinyin === EN_PINYIN ? 'en' : w.made ? 'made' : 'sys');
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byReading = (a: HiddenWord, b: HiddenWord) => compare(a.pinyin, b.pinyin) || compare(a.text, b.text);

export function listWords(store: UserStore, { kind, q = '', sort = 'last', offset = 0, limit }: WordQuery): WordPage {
  const match = matcher(q);
  const counts: Record<WordKind, number> = { made: 0, sys: 0, en: 0, hidden: 0 };
  const found: Readonly<UserWord>[] = [];
  const hidden: HiddenWord[] = [];
  for (const w of store.allWords()) {
    if (!match(w)) continue;
    const k = kindOf(w);
    counts[k]++;
    if (k === kind) found.push(w);
  }
  for (const h of store.allHidden()) {
    if (!match(h)) continue;
    counts.hidden++;
    if (kind === 'hidden') hidden.push(h);
  }
  if (kind === 'hidden') return { counts, words: hidden.sort(byReading).slice(offset, offset + limit) };
  const other = sort === 'last' ? 'count' : 'last';
  found.sort((a, b) => b[sort] - a[sort] || b[other] - a[other] || byReading(a, b));
  return {
    counts,
    words: found.slice(offset, offset + limit).map(({ pinyin, text, count, last }) => ({ pinyin, text, count, last })),
  };
}

/** 忘掉学到的几个词，连带含它们的搭配。返回真的删了几个。 */
export function forgetWords(store: UserStore, words: readonly HiddenWord[]): number {
  let n = 0;
  for (const { pinyin, text } of words) {
    if (!store.deleteWord(pinyin, text)) continue;
    store.deletePairsWith(text);
    n++;
  }
  return n;
}

/** 恢复几个用 M-S-d 删掉的系统词。返回真的恢复了几个。 */
export function restoreWords(store: UserStore, words: readonly HiddenWord[]): number {
  return words.filter(({ pinyin, text }) => store.unhide(pinyin, text)).length;
}
