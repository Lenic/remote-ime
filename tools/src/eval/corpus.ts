// 评测句（docs/step0-report.md）：和公开评测 rime-schema-compare 2026-12-14 那次用同一份语料、
// 同样的切分和过滤，正好得到 311 句。语料是第三方文章，不进仓库，按固定提交下载、校验 SHA-256，
// 放在数据目录的 eval/ 下。切分照那边 text_pipeline.py 的 split_sentences。

import type { DataFile } from '../wanxiang.ts';

const COMMIT = 'da9547432204f423904bdfb02d96651ff66c7bf5';
const NAME = 'public_articles_2026-12-14.txt';

export const CORPUS_FILE: DataFile = {
  name: NAME,
  url: `https://raw.githubusercontent.com/gaboolic/rime-schema-compare/${COMMIT}/data/corpus/${NAME}`,
  sha256: '8e4fdbc4547dc9bb50290170bc31c8df30b47fd1b3b91d897ba16271637d72cf',
  size: 22492,
};

/** 数据目录下放评测语料的子目录。 */
export const EVAL_DIR = 'eval';

const OPEN_CQ = '\u201c';
const CLOSE_CQ = '\u201d';
const QUOTE_EDGE = /^[\s"“”‘’]+|[\s"“”‘’]+$/g;

/** 一行切成若干句：逗号、句号、英文句点（小数点除外）和中文引号处断开。 */
export function splitLine(s: string): string[] {
  const parts: string[] = [];
  const n = s.length;
  let start = 0;
  let depth = 0;
  let i = 0;
  const emitBefore = (at: number) => {
    const seg = s.slice(start, at).trim().replace(QUOTE_EDGE, '').trim();
    if (seg) parts.push(seg);
    start = at + 1;
  };
  const isDecimalDot = (k: number) =>
    s[k] === '.' && k > 0 && k + 1 < n && /\d/.test(s[k - 1]!) && /\d/.test(s[k + 1]!);
  while (i < n) {
    const c = s[i]!;
    if (depth === 0 && '：:'.includes(c) && i + 1 < n && s[i + 1] === OPEN_CQ) {
      emitBefore(i);
      let j = i + 2;
      while (j < n && /\s/.test(s[j]!)) j++;
      start = j;
      depth = 1;
      i = j;
      continue;
    }
    if (c === OPEN_CQ) {
      if (depth === 0) {
        emitBefore(i);
        depth = 1;
      } else {
        depth++;
        start = i + 1;
      }
      i++;
      continue;
    }
    if (c === CLOSE_CQ) {
      emitBefore(i);
      depth = Math.max(0, depth - 1);
      i++;
      continue;
    }
    if (c === '，' || c === ',' || c === '。') emitBefore(i);
    else if (c === '.' && !isDecimalDot(i)) emitBefore(i);
    i++;
  }
  const tail = s.slice(start).trim().replace(QUOTE_EDGE, '').trim();
  if (tail) parts.push(tail);
  return parts;
}

/** 全文切句后过滤：去掉含顿号、书名号、字母数字的句子，只留 5 个字以上的纯汉字句。 */
export function evalSentences(text: string): string[] {
  const merged: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line) merged.push(...splitLine(line));
  }
  return merged
    .filter((p) => !/[、《》]/.test(p))
    .map((p) => p.trim())
    .filter((p) => p && !/[0-9A-Za-z]/.test(p) && /^[\u4e00-\u9fff]+$/.test(p) && p.length >= 5);
}
