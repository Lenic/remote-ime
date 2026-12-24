// 评测的判定和注音。
//
// 判定和公开评测一样：他/她/它、的/地/得、其它/其他 视为相同。
// 注音：评测句没有标准拼音，用系统词库的读音生成（第 0 步原型同样做法，准确率和公开评测分毫不差）：
// 按词库分词，词越长越好，每个词取词频最高的读音。

const SYNONYMS: [string, string][] = [['其它', '其他']];
const CHAR_GROUPS = ['他她它', '的地得'];

export function normalize(s: string): string {
  let t = s.trim();
  for (const [a, b] of SYNONYMS) t = t.split(a).join(b);
  for (const g of CHAR_GROUPS) for (const c of Array.from(g).slice(1)) t = t.split(c).join(g[0]!);
  return t;
}

/** 按字算的编辑距离。 */
export function levenshtein(a: string, b: string): number {
  const A = Array.from(a);
  const B = Array.from(b);
  let prev = Array.from({ length: B.length + 1 }, (_, i) => i);
  for (let i = 1; i <= A.length; i++) {
    const cur = [i];
    for (let j = 1; j <= B.length; j++) {
      cur.push(Math.min(cur[j - 1]! + 1, prev[j]! + 1, prev[j - 1]! + (A[i - 1] === B[j - 1] ? 0 : 1)));
    }
    prev = cur;
  }
  return prev[B.length]!;
}

export interface Reading {
  /** 空格分隔的无调全拼 */
  pinyin: string;
  freq: number;
}

/** 每个词词频最高的读音；同频取先读到的。 */
export function bestReadings(rows: Iterable<{ text: string; pinyin: string; freq: number }>): Map<string, Reading> {
  const best = new Map<string, Reading>();
  for (const r of rows) {
    const prev = best.get(r.text);
    if (!prev || prev.freq < r.freq) best.set(r.text, { pinyin: r.pinyin, freq: r.freq });
  }
  return best;
}

/** 给句子注音，返回音节列表；有字注不上返回 null。每个词扣 20 分，偏向长词。 */
export function annotate(sentence: string, readings: ReadonlyMap<string, Reading>, maxWordLen = 12): string[] | null {
  const chars = Array.from(sentence);
  const n = chars.length;
  const best: { score: number; prev: number; pinyin: string }[] = [{ score: 0, prev: -1, pinyin: '' }];
  for (let j = 1; j <= n; j++) {
    let cur = { score: -Infinity, prev: -1, pinyin: '' };
    for (let i = Math.max(0, j - maxWordLen); i < j; i++) {
      const from = best[i]!;
      if (from.score === -Infinity) continue;
      const r = readings.get(chars.slice(i, j).join(''));
      if (!r) continue;
      const score = from.score + Math.log(r.freq + 1) - 20;
      if (score > cur.score) cur = { score, prev: i, pinyin: r.pinyin };
    }
    best[j] = cur;
  }
  if (best[n]!.score === -Infinity) return null;
  const out: string[] = [];
  for (let j = n; j > 0; j = best[j]!.prev) out.unshift(best[j]!.pinyin);
  return out.join(' ').split(' ');
}

// ---- 延迟统计 ----

export interface Stats {
  n: number;
  median: number;
  p95: number;
  max: number;
}

export function pct(xs: readonly number[], p: number): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]!;
}

export const round = (x: number) => Number(x.toFixed(3));

export function stats(xs: readonly number[]): Stats {
  return {
    n: xs.length,
    median: round(pct(xs, 50)),
    p95: round(pct(xs, 95)),
    max: round(xs.length ? Math.max(...xs) : 0),
  };
}
