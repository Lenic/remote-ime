// 读 RIME 的 .dict.yaml：开头是 `---` 到 `...` 之间的 YAML 头，之后每行一条，用制表符分列。
// 万象的词表都没写 columns，按 RIME 默认的 text、code、weight 三列读；头里写了 columns 就照它。

export interface DictRow {
  text: string;
  code: string;
  /** 没写词频的是 undefined */
  weight: string | undefined;
}

const DEFAULT_COLUMNS = ['text', 'code', 'weight'];

/** 头里 `columns:` 下列出的列名；没有就是 RIME 默认的三列。 */
export function headerColumns(header: string): string[] {
  const lines = header.split('\n');
  const start = lines.findIndex((l) => /^columns:\s*$/.test(l));
  if (start < 0) return DEFAULT_COLUMNS;
  const cols: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const m = /^\s+-\s*(\S+)\s*$/.exec(line);
    if (!m) break;
    cols.push(m[1]!);
  }
  return cols.length > 0 ? cols : DEFAULT_COLUMNS;
}

export function* parseDictYaml(content: string): Generator<DictRow> {
  const end = /^\.\.\.\s*$/m.exec(content);
  if (!end) throw new Error('不是 RIME 词表：找不到 YAML 头结尾的 `...`');
  const cols = headerColumns(content.slice(0, end.index));
  const ti = cols.indexOf('text');
  const ci = cols.indexOf('code');
  const wi = cols.indexOf('weight');
  if (ti < 0 || ci < 0) throw new Error(`RIME 词表的 columns 里没有 text 或 code：${cols.join(', ')}`);

  for (const line of content.slice(end.index + end[0].length).split('\n')) {
    if (line === '' || line.startsWith('#')) continue;
    const parts = line.replace(/\r$/, '').split('\t');
    const text = parts[ti];
    const code = parts[ci];
    if (!text || code === undefined) continue;
    yield { text, code, weight: wi >= 0 ? parts[wi] : undefined };
  }
}

/**
 * 词频照 librime：没写或读不出数字的当 0；像 C 的 stod 一样只取开头的数字。
 */
export function parseWeight(w: string | undefined): number {
  if (w === undefined) return 0;
  const n = parseFloat(w);
  return Number.isFinite(n) ? n : 0;
}
