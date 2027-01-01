// 小模型给一段里的几种转法打的分，和怎么用（docs/architecture.md 4.8）。一段一份，段结束就没了。
//
// 引擎给出分数最高的 SENTENCES 种整句，小模型说每一种接在上文后面有多顺，两边的分数加起来最高的那句显示出来。
// 候选的顺序也这样排：引擎出候选，小模型说换成每一个以后有多顺。
// 引擎的分数里有词频和你自己的用词习惯；锁定的词每一种里都一样，模型改不了。
// 模型不知道你常用哪些词，会把少见的技术词换成常见的同音词（落盘 → 罗盘），所以学过的少见词在它的分数里也补一份（own）。

import type { Candidate, Decoded } from '../engine/decoder.ts';

/** 引擎给出几种转法，先凭已经知道的筛一遍。 */
export const POOL = 32;
/** 最多让小模型从几种转法里挑。 */
export const SENTENCES = 20;
/** 挑整句时，每多打一个字，最多让小模型新看几个字：它花的时间差不多就看这个。 */
export const MAX_FRESH = 16;
/** 还没看过的字，先当它每个字的分数是这么多。 */
const UNSEEN = -3;
/** 小模型的分数（每个字的概率取自然对数，加起来）乘多少，再加到引擎的分数上。用公开的语料调出来的。 */
const MODEL_WEIGHT = 3;
/** 排候选时小模型的分数乘多少：移回去改的（选词状态）、边打边出的。 */
export const PICK_WEIGHT = 6;
export const TYPED_WEIGHT = 3;
/** 候选里引擎排在前面的这么多个词、这么多个单字让小模型重新排，后面的照引擎的。 */
export const JUDGED_CANDIDATES = 16;
/** 加了小模型以后，两句的分数差拉大了多少倍：配置 fixGap 的意思照旧，比的时候乘上它。 */
export const FIX_GAP_SCALE = 3.5;

/** 一个键都没改的每一句多给几分：手按得准的时候多，没有把握就别改（4.9）。用模拟的落点调出来的（pnpm eval --touch）。 */
export const TYPED_BONUS = 3;

/** 要问模型的一件事：这几种转法，接在 context 后面各有多顺。 */
export interface Question {
  context: string;
  texts: readonly string[];
}

/** 一种转法，和两边加起来的分数。 */
export interface Ranked {
  sentence: Decoded;
  score: number;
}

export class Judge {
  /** 段左侧的上文，最多 180 个字，带标点（rerank/recent.ts） */
  readonly context: string;
  private readonly scores = new Map<string, Map<string, number>>();
  /** 模型看过的：每种上文后面，哪些开头不用再算 */
  private readonly read = new Map<string, Set<string>>();
  /** 上次从哪些转法里挑出了哪几种：答完以后要拿同样的几种来排。answered 是在那以前答过的一次，一句有几个字 */
  private readonly chosen = new Map<string, { from: string; list: readonly Decoded[]; answered: number }>();

  constructor(context: string) {
    this.context = context;
  }

  add({ context, texts }: Question, scores: readonly number[]): void {
    let known = this.scores.get(context);
    if (!known) this.scores.set(context, (known = new Map()));
    texts.forEach((t, i) => known.set(t, scores[i]!));
    let read = this.read.get(context);
    if (!read) this.read.set(context, (read = new Set()));
    for (const t of texts) for (const head of headsOf(t)) read.add(head);
  }

  /**
   * 从引擎给的转法里挑几种去问：一句的开头多半在打前面的字时问过了，拿那时的分数估一估，好的在前；
   * 接着往下打时，要新看的字够 MAX_FRESH 个就不再加，句子再长也不会越来越慢。
   * 选了候选、改了中间、一次转一长串的不设上限：那时后面的字大多没看过，设了只问得了一两句。
   * typed 是照按的那一句，总要问。
   */
  shortlist(
    context: string,
    sentences: readonly Decoded[],
    own: (d: Decoded) => number,
    typed: Decoded | null = null,
  ): readonly Decoded[] {
    const from = sentences.map((d) => `${d.text} ${d.weight}`).join('\n');
    const last = this.chosen.get(context);
    if (last?.from === from) return last.list;
    const known = this.scores.get(context);
    const answered = last ? (known?.has(last.list[0]!.text) ? last.list[0]!.units.length : last.answered) : 0;
    const more = sentences[0]!.units.length - answered;
    const limit = answered && more > 0 ? MAX_FRESH * more : Infinity;
    const guess = (text: string) => {
      const chars = Array.from(text);
      let n = chars.length;
      let score: number | undefined;
      while (n > 0 && (score = known?.get(chars.slice(0, n).join(''))) === undefined) n--;
      return (score ?? 0) + UNSEEN * (chars.length - n);
    };
    const order = sentences
      .map((d) => ({
        d,
        score: d.text === typed?.text ? Infinity : d.weight + MODEL_WEIGHT * (guess(d.text) + own(d)),
      }))
      .sort((a, b) => b.score - a.score);
    const read = new Set(this.read.get(context));
    const list: Decoded[] = [];
    let fresh = 0;
    for (const { d } of order) {
      const heads = headsOf(d.text).filter((h) => !read.has(h));
      if (list.length >= 2 && fresh + heads.length > limit) continue;
      fresh += heads.length;
      for (const h of heads) read.add(h);
      if (list.push(d) === SENTENCES) break;
    }
    this.chosen.set(context, { from, list, answered });
    return list;
  }

  private scoresOf({ context, texts }: Question): number[] | null {
    const known = this.scores.get(context);
    const out = texts.map((t) => known?.get(t));
    return out.every((s) => s !== undefined) ? out : null;
  }

  /**
   * 按两边加起来的分数排好，好的在前；有还没问过的就是 null。
   * own 是一句里的词你自己用得比一般人多多少（自然对数，和模型的分数同一种单位）。带落点时（有 typed），没改键的每一句都多给 TYPED_BONUS：只给 typed 一句，会压过模型本来要挑的同音的句子。
   */
  rank(
    context: string,
    sentences: readonly Decoded[],
    own: (d: Decoded) => number,
    typed: Decoded | null = null,
  ): Ranked[] | null {
    const scores = this.scoresOf({ context, texts: sentences.map((d) => d.text) });
    return (
      scores &&
      sentences
        .map((d, i) => ({
          sentence: d,
          score: d.weight + (typed && asPressed(d) ? TYPED_BONUS : 0) + MODEL_WEIGHT * (scores[i]! + own(d)),
        }))
        .sort((a, b) => b.score - a.score)
    );
  }

  /** 候选重新打分，不排序；q.texts 是每个候选连着它前面的字，和 candidates 一一对应。有还没问过的就是 null。 */
  rescore(
    q: Question,
    candidates: readonly Candidate[],
    weight: number,
    own: (c: Candidate) => number,
  ): Candidate[] | null {
    const scores = this.scoresOf(q);
    return scores && candidates.map((c, i) => ({ ...c, score: c.score + weight * (scores[i]! + own(c)) }));
  }
}

/** 一个按偏的键都没改的。 */
const asPressed = (d: Decoded) => d.words.every((w) => !w.pairs);

/** 给一句打分时模型要看的：它的每个开头，不算整句（最后一个字后面没有要猜的）。 */
function headsOf(text: string): string[] {
  const chars = Array.from(text);
  return chars.map((_, i) => chars.slice(0, i).join(''));
}

/**
 * 还不知道模型怎么挑时先用哪句：和已经看到的字相同最多的，一样多就取排在前面的。
 * 这样等结果的时候，前面已经挑好的字不会先变回去、过一会儿又变过来。
 * seen 是每个音节已经看到的字，没看到过的是 undefined。
 */
export function closestTo(seen: readonly (string | undefined)[], sentences: readonly Decoded[]): Decoded {
  const same = (d: Decoded) => d.units.filter((ch, i) => ch === seen[i]).length;
  return sentences.reduce((best, d) => (same(d) > same(best) ? d : best));
}
