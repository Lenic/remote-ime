// 候选分页（docs/architecture.md 4.3 第 4 步、第 9 节）：
// 每页默认 5 个，可设 5 到 9 个；词和单字的比例固定 3:2，词的个数取总数的五分之三四舍五入
// （5 个是 3+2，6 个 4+2，7 个 4+3，8 个 5+3，9 个 5+4）；词不够用单字补，单字不够用词补。
// 第一页的第一个是最长词，占掉一个词的位置。
// 有的页最后要放 emoji（docs/architecture.md 4.3），那几页少放一个，词的个数不变，少的是单字。

import type { Candidate } from './decoder.ts';

export const DEFAULT_PER_PAGE = 5;
export const MIN_PER_PAGE = 5;
export const MAX_PER_PAGE = 9;

/** 每页里词的个数。 */
export function wordsPerPage(perPage: number): number {
  return Math.round((perPage * 3) / 5);
}

/** reserved(p)：第 p 页（从 0 开始）留出最后一个位置。 */
export function paginate(
  candidates: readonly Candidate[],
  perPage = DEFAULT_PER_PAGE,
  reserved: (page: number) => boolean = () => false,
): Candidate[][] {
  if (!Number.isInteger(perPage) || perPage < MIN_PER_PAGE || perPage > MAX_PER_PAGE) {
    throw new RangeError(`每页候选数 ${perPage} 不在 ${MIN_PER_PAGE} 到 ${MAX_PER_PAGE} 之间`);
  }
  const [first] = candidates;
  if (!first) return [];
  const rest = first.kind === 'longest' ? candidates.slice(1) : candidates;
  const words = rest.filter((c) => c.kind !== 'char');
  const chars = rest.filter((c) => c.kind === 'char');
  const nWords = wordsPerPage(perPage);
  const pages: Candidate[][] = [];
  let w = 0;
  let c = 0;
  for (let firstPage = true; firstPage || w < words.length || c < chars.length; firstPage = false) {
    const page: Candidate[] = [];
    const size = reserved(pages.length) ? perPage - 1 : perPage;
    let quota = nWords;
    if (firstPage && first.kind === 'longest') {
      page.push(first);
      quota--;
    }
    while (quota-- > 0 && w < words.length) page.push(words[w++]!);
    while (page.length < size && c < chars.length) page.push(chars[c++]!);
    while (page.length < size && w < words.length) page.push(words[w++]!);
    pages.push(page);
  }
  return pages;
}
