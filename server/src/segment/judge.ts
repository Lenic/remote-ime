// 小模型给一段里的几种转法打的分，和怎么用（docs/architecture.md 4.8）。一段一份，段结束就没了。
//
// 引擎给出分数最高的 SENTENCES 种整句，小模型说每一种接在上文后面有多顺，两边的分数加起来最高的那句显示出来。
// 候选的顺序也这样排：引擎出候选，小模型说换成每一个以后有多顺。
// 引擎的分数里有词频和你自己的用词习惯；锁定的词每一种里都一样，模型改不了。
// 模型不知道你常用哪些词，会把少见的技术词换成常见的同音词（落盘 → 罗盘），所以学过的少见词在它的分数里也补一份（own）。

import type { Candidate, Decoded } from '../engine/decoder.ts';

/** 让小模型从几种转法里挑。 */
export const SENTENCES = 20;
/** 小模型的分数（每个字的概率取自然对数，加起来）乘多少，再加到引擎的分数上。用公开的语料调出来的。 */
const MODEL_WEIGHT = 3;
/** 排候选时小模型的分数乘多少：移回去改的（选词状态）、边打边出的。 */
export const PICK_WEIGHT = 6;
export const TYPED_WEIGHT = 3;
/** 候选里引擎排在前面的这么多个词、这么多个单字让小模型重新排，后面的照引擎的。 */
export const JUDGED_CANDIDATES = 16;
/** 加了小模型以后，两句的分数差拉大了多少倍：配置 fixGap 的意思照旧，比的时候乘上它。 */
export const FIX_GAP_SCALE = 3.5;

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

  constructor(context: string) {
    this.context = context;
  }

  add({ context, texts }: Question, scores: readonly number[]): void {
    let known = this.scores.get(context);
    if (!known) this.scores.set(context, (known = new Map()));
    texts.forEach((t, i) => known.set(t, scores[i]!));
  }

  private scoresOf({ context, texts }: Question): number[] | null {
    const known = this.scores.get(context);
    const out = texts.map((t) => known?.get(t));
    return out.every((s) => s !== undefined) ? out : null;
  }

  /**
   * 按两边加起来的分数排好，好的在前；有还没问过的就是 null。
   * own 是一句里的词你自己用得比一般人多多少（自然对数，和模型的分数同一种单位）。
   */
  rank(context: string, sentences: readonly Decoded[], own: (d: Decoded) => number): Ranked[] | null {
    const scores = this.scoresOf({ context, texts: sentences.map((d) => d.text) });
    return (
      scores &&
      sentences
        .map((d, i) => ({ sentence: d, score: d.weight + MODEL_WEIGHT * (scores[i]! + own(d)) }))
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

/**
 * 还不知道模型怎么挑时先用哪句：和已经看到的字相同最多的，一样多就取引擎分数高的。
 * 这样等结果的时候，前面已经挑好的字不会先变回去、过一会儿又变过来。
 * seen 是每个音节已经看到的字，没看到过的是 undefined。
 */
export function closestTo(seen: readonly (string | undefined)[], sentences: readonly Decoded[]): Decoded {
  const same = (d: Decoded) => d.units.filter((ch, i) => ch === seen[i]).length;
  return sentences.reduce((best, d) => (same(d) > same(best) ? d : best));
}
