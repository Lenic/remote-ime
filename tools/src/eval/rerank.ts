// 小模型有多大用、要多久（docs/architecture.md 4.8）：和服务端一样，把评测句一个键一个键打进段里，
// 每个键都等它挑完，看打完时整句对不对、6 到 9 的改法提示得怎么样、每个字花多久。

import type { Engine } from '../../../server/src/engine/index.ts';
import type { Reranker, Scorer } from '../../../server/src/rerank/index.ts';

import type { Item } from './annotate.ts';
import type { Stats } from './score.ts';

import { Segment } from '../../../server/src/segment/index.ts';

import { normalize, stats } from './score.ts';

export interface RerankResult {
  sentences: number;
  /** 整句全对的：不用小模型几句，用了几句；从错变对、从对变错各几句 */
  before: number;
  after: number;
  fixed: number;
  broken: number;
  /** 用了以后：转错的里有几句提示了改法、改一处就全对；没错的里有几句也提示了 */
  wrongShown: number;
  fixedBy1: number;
  rightShown: number;
  /** 打完一个字，从按下到能显示（毫秒） */
  keyMs: Stats;
  /** 小模型的进程最多占多少内存（字节） */
  memory: number;
}

/** 等小模型把这一段挑完。 */
export async function settle(seg: Segment, model: Scorer | null): Promise<void> {
  for (let q = model && seg.ask(); q; q = seg.ask()) {
    const scores = await model!.score(q.context, q.texts);
    if (!scores) throw new Error('小模型停了');
    seg.answer(q, scores);
  }
}

export async function rerankAccuracy(
  engine: Engine,
  reranker: Reranker,
  items: readonly Item[],
): Promise<RerankResult> {
  const deps = { createDecoder: () => engine.createDecoder() };
  const r = { before: 0, after: 0, fixed: 0, broken: 0, wrongShown: 0, fixedBy1: 0, rightShown: 0 };
  const keyMs: number[] = [];
  let memory = 0;
  let previous = '';
  for (const item of items) {
    const gold = normalize(item.gold);
    const right = (s: Segment) => normalize(s.state().text) === gold;
    const plain = new Segment(deps);
    for (const ch of item.pairs.join('')) plain.key(ch);
    const before = right(plain);

    // 上文是前一句，和接着打一样；算上文的时间不算在按键里，开段时就先算了
    const longContext = previous && `${previous}\n`;
    const seg = new Segment(deps, { longContext });
    await reranker.score(longContext, []);
    for (const pair of item.pairs) {
      seg.key(pair[0]!);
      const t = performance.now();
      seg.key(pair[1]!);
      await settle(seg, reranker);
      seg.state();
      keyMs.push(performance.now() - t);
    }
    previous = item.gold;
    const after = right(seg);
    const hints = seg.state().changes?.length ?? 0;
    if (before) r.before++;
    if (after) r.after++;
    if (after && !before) r.fixed++;
    if (before && !after) r.broken++;
    if (after && hints) r.rightShown++;
    if (!after && hints) {
      r.wrongShown++;
      const one = Array.from({ length: hints }, (_, i) => i + 1).some((index) => {
        seg.op({ op: 'toggleChange', index });
        const ok = right(seg);
        seg.op({ op: 'toggleChange', index });
        return ok;
      });
      if (one) r.fixedBy1++;
    }
    if (keyMs.length % 20 < item.pairs.length) memory = Math.max(memory, (await reranker.status()).memory ?? 0);
  }
  return { sentences: items.length, ...r, keyMs: stats(keyMs), memory };
}
