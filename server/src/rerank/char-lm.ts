// 小模型怎么给几句话打分（docs/architecture.md 4.8）。模型一次读几个字，说出每个字后面各个字出现的概率；
// 一句话的分数是它每个字的概率（取对数）加起来，越像平常会写的话越高。
//
// 同一段编码的几十种转法，前面多半一样，再打一个字又只多一两个字。所以把算过的字排成一棵树，
// 从“开头”起，接在同一个字后面的共用前面的结果；每次只让模型算树上还没有的字，算过的留着给下次。
// 一句的最后一个字不用算：它自己的概率在前一个字那里，等后面再接上字才用得着它。
// 上文也是这棵树的开头一段：上一段刚打完的字就在树上，下一段接着用。

import { BOS } from './vocab.ts';

/** 模型一次最多看这么多个字，算上开头的记号。 */
export const MAX_POSITIONS = 256;

/** 跑模型的那一头。它记着算过的字，每个字一个位置，从 0 数起。 */
export interface Runner {
  /** 每行有几个数，也就是字表多大 */
  readonly width: number;
  /** 至少要放得下 slots 个字；返回现在一共有多少个位置，只会变大 */
  reserve(slots: number): number;
  /**
   * 算 ids 这几个新字，记在 at 起的位置上；回 rows 那几个新字后面接各个字的概率（对数），一个字一行。
   * bias 是每个新字能看哪些字，[新字数 × (一共多少个位置 + 新字数)]，能看的是 0，新字自己排在所有位置后面。
   */
  run(input: {
    ids: readonly number[];
    positions: readonly number[];
    bias: Float32Array;
    rows: readonly number[];
    at: number;
  }): Promise<Float32Array>;
  /** 只留这几个位置上的字（从小到大），挪到最前面 */
  keep(slots: readonly number[]): void;
}

interface Node {
  id: number;
  parent: Node | null;
  /** 从开头数第几个 */
  depth: number;
  /** 记在第几个位置 */
  slot: number;
  children: Map<number, Node>;
  /** 它后面接各个字的概率；上文中间的字用不着，没有要 */
  next: Float32Array | null;
}

/** 不能看的字，注意力分数减去这么多，等于看不见。 */
const HIDDEN = -1e9;
/** 用不着的字攒到这么多个就清一次。 */
const MAX_IDLE = 96;

export class CharLm {
  private readonly runner: Runner;
  private root: Node | null = null;
  private count = 0;
  /** 上次打分用到的字 */
  private used: Node[] = [];

  constructor(runner: Runner) {
    this.runner = runner;
  }

  /** 先把上文算好，等一下打分就快。 */
  async warm(context: readonly number[]): Promise<void> {
    await this.score(context, []);
  }

  /**
   * 接在 context 后面，texts 各有多顺。放不下时从 context 的开头丢，一次多丢一些：
   * 每次只丢一个，开头就每次都不一样，算过的全用不上。
   */
  async score(context: readonly number[], texts: readonly (readonly number[])[]): Promise<number[]> {
    const longest = Math.max(0, ...texts.map((t) => t.length));
    if (longest >= MAX_POSITIONS) throw new RangeError(`一句最多 ${MAX_POSITIONS - 1} 个字`);
    const over = context.length + longest + 1 - MAX_POSITIONS;
    const ctx = over > 0 ? context.slice(Math.ceil(over / 32) * 32) : context;
    let paths = this.grow(ctx, texts);
    // 要用的概率以前没留（上文变短了）：少见，全部重来
    if (paths.some((p) => p.some((n, i) => n.slot < this.count && !n.next && i >= ctx.length))) {
      this.reset();
      paths = this.grow(ctx, texts);
    }
    const all = [...new Set(paths.flat())];
    const fresh = all.filter((n) => n.slot >= this.count).sort((a, b) => a.slot - b.slot);
    if (fresh.length) {
      try {
        await this.compute(fresh, ctx.length);
      } catch (err) {
        this.reset(); // 树上有了还没算出来的字，不能接着用
        throw err;
      }
    }
    this.used = all;
    return texts.map((t, k) => t.reduce((sum, id, i) => sum + paths[k]![ctx.length + i]!.next![id]!, 0));
  }

  /** 清掉用不着的字，打完分闲下来时做。 */
  tidy(): void {
    if (this.count - this.used.length <= MAX_IDLE) return;
    const keep = [...this.used].sort((a, b) => a.slot - b.slot);
    const alive = new Set(keep);
    this.runner.keep(keep.map((n) => n.slot));
    keep.forEach((n, i) => {
      n.slot = i;
      for (const [id, child] of n.children) if (!alive.has(child)) n.children.delete(id);
    });
    this.count = keep.length;
  }

  reset(): void {
    this.root = null;
    this.count = 0;
    this.used = [];
  }

  /** 每句在树上的一条路，从开头的记号到倒数第二个字；没有的字先接上去，还没算（slot 不小于 count）。 */
  private grow(ctx: readonly number[], texts: readonly (readonly number[])[]): Node[][] {
    if (this.root && ctx.length && !this.root.children.has(ctx[0]!)) this.reset(); // 换了上文，以前的都用不上
    let next = this.count;
    const add = (parent: Node | null, id = BOS): Node => ({
      id,
      parent,
      depth: parent ? parent.depth + 1 : 0,
      slot: next++,
      children: new Map(),
      next: null,
    });
    this.root ??= add(null);
    const walk = (from: Node, ids: readonly number[]) => {
      const path: Node[] = [];
      let at = from;
      for (const id of ids) {
        let child = at.children.get(id);
        if (!child) at.children.set(id, (child = add(at, id)));
        path.push((at = child));
      }
      return path;
    };
    const head = [this.root, ...walk(this.root, ctx)];
    return (texts.length ? texts : [[]]).map((t) => [...head, ...walk(head.at(-1)!, t.slice(0, -1))]);
  }

  private async compute(fresh: readonly Node[], contextLength: number): Promise<void> {
    const at = this.count;
    const places = this.runner.reserve(at + fresh.length);
    const width = places + fresh.length;
    const bias = new Float32Array(fresh.length * width).fill(HIDDEN);
    fresh.forEach((n, i) => {
      for (let up: Node | null = n; up; up = up.parent) {
        bias[i * width + (up.slot < at ? up.slot : places + up.slot - at)] = 0;
      }
    });
    const wanted = fresh.filter((n) => n.depth >= contextLength);
    const rows = wanted.length ? wanted : fresh.slice(-1);
    const out = await this.runner.run({
      ids: fresh.map((n) => n.id),
      positions: fresh.map((n) => n.depth),
      bias,
      rows: rows.map((n) => n.slot - at),
      at,
    });
    rows.forEach((n, i) => (n.next = out.subarray(i * this.runner.width, (i + 1) * this.runner.width)));
    this.count += fresh.length;
  }
}
