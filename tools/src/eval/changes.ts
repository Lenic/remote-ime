// 提示可能转错的词有多大用（docs/architecture.md 4.7）：每个门槛（配置 fixGap）各把评测句一个键一个键打一遍，
// 看打完时改一处、两处、几处都行能对多少句，没错的句子里有多少也提示了，那一行多宽。
// 给了小模型就和服务端一样每个键都等它挑完；不给是模型没装时的样子。

import type { Engine } from '../../../server/src/engine/index.ts';
import type { Scorer } from '../../../server/src/rerank/index.ts';

import type { Item } from './annotate.ts';

import { Segment } from '../../../server/src/segment/index.ts';

import { settle } from './rerank.ts';
import { normalize, pct } from './score.ts';

export interface ChangesResult {
  /** 门槛；0 是不提示 */
  gap: number;
  /** 打完时转错的句子：一共几句，提示了的几句，改一处、最多两处、几处都行全对的几句 */
  wrong: number;
  wrongShown: number;
  fixedBy1: number;
  fixedBy2: number;
  fixed: number;
  /** 改了还不全对、选定以后接着提示的又能改对的几句 */
  fixedLater: number;
  /** 打完时没错的句子：一共几句，也提示了的几句 */
  right: number;
  rightShown: number;
  /** 打字时每按一个键：有提示的占多少，提示变了（出来、换掉、没了）的占多少，百分比 */
  shownPct: number;
  changedPct: number;
  /** 有提示时那一截多宽，按汉字算：中位数、95% 分位、最大 */
  width: number;
  widthP95: number;
  widthMax: number;
}

/** 几个汉字宽：汉字、箭头这类全角的算一个，别的算半个。 */
const widthOf = (t: string) => [...t].reduce((n, ch) => n + (ch > '\u2000' ? 1 : 0.5), 0);

/** 改哪几处的所有选法，改得少的在前；碰到同一个字的不会都改上，和少改一处的一样。 */
const CHOICES = Array.from({ length: 16 }, (_, bits) => [1, 2, 3, 4].filter((i) => bits & (1 << (i - 1)))).sort(
  (a, b) => a.length - b.length,
);

export async function changesAccuracy(
  engine: Engine,
  model: Scorer | null,
  items: readonly Item[],
  gap: number,
): Promise<ChangesResult> {
  const r = {
    gap,
    wrong: 0,
    wrongShown: 0,
    fixedBy1: 0,
    fixedBy2: 0,
    fixed: 0,
    fixedLater: 0,
    right: 0,
    rightShown: 0,
  };
  const deps = { createDecoder: () => engine.createDecoder() };
  const shownIn = (s: Segment) => (s.state().changes ?? []).map((c) => c.text);
  const widths: number[] = [];
  let keys = 0;
  let shown = 0;
  let changed = 0;
  let previous = '';
  for (const item of items) {
    const gold = normalize(item.gold);
    const errors = (s: Segment) => {
      const text = normalize(s.state().text);
      return [...gold].filter((ch, i) => ch !== text[i]).length;
    };
    const seg = new Segment(deps, model ? { longContext: previous && `${previous}\n` } : {}, { fixGap: gap });
    previous = item.gold;
    let last = '';
    for (const ch of item.pairs.join('')) {
      seg.key(ch);
      await settle(seg, model);
      const text = shownIn(seg).join('  ');
      keys++;
      if (text) {
        shown++;
        widths.push(widthOf(text));
      }
      if (text !== last) changed++;
      last = text;
    }
    if (errors(seg) === 0) {
      r.right++;
      if (last) r.rightShown++;
      continue;
    }
    r.wrong++;
    if (last) r.wrongShown++;
    /** 改哪几处错得最少就改哪几处；返回改了几处、还错几个字。 */
    const best = () => {
      const toggle = (c: number[]) => c.forEach((index) => seg.op({ op: 'toggleChange', index }));
      const tries = CHOICES.map((c) => {
        toggle(c);
        const n = errors(seg);
        while (seg.state().changes?.some((x) => x.applied)) seg.op({ op: 'undoLock' });
        return n;
      });
      const left = Math.min(...tries);
      const choice = CHOICES[tries.indexOf(left)]!;
      toggle(choice);
      return { count: choice.length, left };
    };
    let b = best();
    if (b.left === 0) {
      r.fixed++;
      if (b.count <= 2) r.fixedBy2++;
      if (b.count === 1) r.fixedBy1++;
      continue;
    }
    while (b.count > 0 && b.left > 0) {
      seg.op({ op: 'candNext' }); // 选定，不动内容
      await settle(seg, model);
      b = best();
    }
    if (b.left === 0) r.fixedLater++;
  }
  const share = (n: number) => Math.round((1000 * n) / keys) / 10;
  return {
    ...r,
    shownPct: share(shown),
    changedPct: share(changed),
    width: pct(widths, 50),
    widthP95: pct(widths, 95),
    widthMax: pct(widths, 100),
  };
}
