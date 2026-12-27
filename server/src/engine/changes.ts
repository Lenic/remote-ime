// 整句的第二、第三候选和现在这一句差在哪（docs/architecture.md 4.7）：拆成一处一处的改法，候选条里只写变了的词。

import type { Decoded, SentenceDecoder, Word } from './decoder.ts';

/** 一处改法：把 [start, end) 这几个音节从 from 换成 text。 */
export interface Change {
  start: number;
  end: number;
  from: string;
  text: string;
  /** text 在备选那句里分成的词：选定以后一个词锁成一段 */
  words: Word[];
}

/** 一个备选整句：换哪几处，从左到右。 */
export interface Alternative {
  changes: Change[];
  /** 整句分数比现在这一句低多少；可能是负的，备选找得比 decode() 宽 */
  gap: number;
}

/**
 * 他、她、它互换不算不同：读音一样，只看这一句分不出该用哪个，换来换去都通，
 * 出了多半是打扰（311 句里出 73 次只对 4 次）。
 */
const samePronouns = (a: string, b: string) => a.replace(PRONOUNS, '他') === b.replace(PRONOUNS, '他');
const PRONOUNS = /[她它]/g;

/**
 * 从 first 改成 other 要换哪几处，从左到右；两句是同一串编码。按 other 的分词补成整词；
 * 挨着的几个词都不同时合成一处：多半是重新分了词（及是个 → 几十个），只看一半读不通。
 */
export function changesBetween(first: Decoded, other: Decoded): Change[] {
  const out: Change[] = [];
  for (const w of other.words) {
    const from = first.units.slice(w.start, w.end).join('');
    if (samePronouns(from, w.text)) continue;
    const last = out.at(-1);
    if (last?.end === w.start) {
      last.end = w.end;
      last.from += from;
      last.text += w.text;
      last.words.push(w);
    } else {
      out.push({ start: w.start, end: w.end, from, text: w.text, words: [w] });
    }
  }
  return out;
}

/** 整句分数差在 maxGap 以内的备选，好的在前；没有不同的（只是分词不一样、只差他她它）不要。 */
export function alternativesOf(decoder: SentenceDecoder, maxGap: number): Alternative[] {
  const first = decoder.decode();
  return decoder
    .alternatives(maxGap)
    .map((other) => ({ changes: changesBetween(first, other), gap: first.weight - other.weight }))
    .filter((a) => a.changes.length > 0);
}
