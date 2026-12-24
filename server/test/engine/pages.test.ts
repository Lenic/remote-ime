import type { Candidate, CandidateKind } from '../../src/engine/decoder.ts';

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { paginate, wordsPerPage } from '../../src/engine/pages.ts';

const make = (longest: number, words: number, chars: number): Candidate[] => {
  const out: Candidate[] = [];
  const add = (kind: CandidateKind, n: number) => {
    for (let i = 0; i < n; i++)
      out.push({ text: `${kind}${i}`, start: 0, end: kind === 'char' ? 1 : 2, score: -i, kind });
  };
  add('longest', longest);
  add('word', words);
  add('char', chars);
  return out;
};
const kinds = (pages: Candidate[][]) => pages.map((p) => p.map((c) => c.kind[0]).join(''));

test('词和单字 3:2，按总数的五分之三四舍五入', () => {
  assert.deepEqual([5, 6, 7, 8, 9].map(wordsPerPage), [3, 4, 4, 5, 5]);
});

test('第一页是最长词 + 2 个词 + 2 个单字，之后 3 词 2 字', () => {
  assert.deepEqual(kinds(paginate(make(1, 10, 10))), ['lwwcc', 'wwwcc', 'wwwcc', 'wwccc', 'c']);
});

test('有的页留出最后一个位置：词的个数不变，少一个单字，挪到后面的页', () => {
  assert.deepEqual(kinds(paginate(make(1, 10, 10), 5, (p) => p < 2)), ['lwwc', 'wwwc', 'wwwcc', 'wwccc', 'ccc']);
  assert.deepEqual(kinds(paginate(make(0, 9, 0), 5, (p) => p === 0)), ['wwww', 'wwwww']);
});

test('词不够用单字补，单字不够用词补', () => {
  assert.deepEqual(kinds(paginate(make(1, 1, 10))), ['lwccc', 'ccccc', 'cc']);
  assert.deepEqual(kinds(paginate(make(1, 8, 1))), ['lwwcw', 'wwwww']);
});

test('每页个数可以设 5 到 9', () => {
  assert.deepEqual(kinds(paginate(make(1, 10, 10), 7)), ['lwwwccc', 'wwwwccc', 'wwwcccc']);
  assert.throws(() => paginate(make(1, 1, 1), 4), RangeError);
  assert.throws(() => paginate(make(1, 1, 1), 10), RangeError);
});

test('只有最长词时一页，没有候选时没有页', () => {
  assert.deepEqual(kinds(paginate(make(1, 0, 0))), ['l']);
  assert.deepEqual(paginate([]), []);
});
