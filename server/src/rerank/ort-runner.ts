// 用 ONNX Runtime 跑小模型（char-lm.ts 的 Runner）。只在 worker.ts 的进程里用。

import type * as Ort from 'onnxruntime-node';

import type { Runner } from './char-lm.ts';

import { MAX_POSITIONS } from './char-lm.ts';

type Runtime = typeof Ort;

const HEADS = 16;
const HEAD_DIM = 64;
/** 位置不够时一次加这么多个。 */
const GROW = 128;

export class OrtRunner implements Runner {
  readonly width: number;
  private readonly ort: Runtime;
  private readonly session: Ort.InferenceSession;
  /** 每一层两份：past_k_0、past_v_0、past_k_1…，名字去掉 past_ */
  private readonly names: readonly string[];
  /** 算过的字，和 names 对应，每份是 [16 头][places 个位置][64]；只在这里放一份，模型直接读，不来回复制 */
  private past: Float32Array[] = [];
  private places = 0;

  private constructor(ort: Runtime, session: Ort.InferenceSession, width: number) {
    this.ort = ort;
    this.session = session;
    this.width = width;
    this.names = session.inputNames.filter((n) => n.startsWith('past_')).map((n) => n.slice('past_'.length));
    this.reserve(MAX_POSITIONS + GROW);
  }

  /** width 是字表多大；threads 是一次计算用几个线程。 */
  static async open(model: string, width: number, threads: number): Promise<OrtRunner> {
    const ort = (await import('onnxruntime-node')).default as unknown as Runtime;
    const session = await ort.InferenceSession.create(model, {
      executionProviders: ['cpu'],
      intraOpNumThreads: threads,
      interOpNumThreads: 1,
      // 不攒着内存：省几百 MB，慢不了多少
      enableCpuMemArena: false,
      enableMemPattern: false,
      logSeverityLevel: 3,
      // 算完就让线程睡下，不空转等下一次：按键之间隔得久，空转只是费电
      extra: { session: { force_spinning_stop: '1' } },
    });
    return new OrtRunner(ort, session, width);
  }

  reserve(slots: number): number {
    if (slots <= this.places) return this.places;
    const old = this.places;
    this.places = Math.ceil(slots / GROW) * GROW;
    this.past = this.names.map((_, i) => {
      const to = new Float32Array(HEADS * this.places * HEAD_DIM);
      if (old) copyHeads(this.past[i]!, old, to, this.places, 0, old, 0);
      return to;
    });
    return this.places;
  }

  async run({ ids, positions, bias, rows, at }: Parameters<Runner['run']>[0]): Promise<Float32Array> {
    const { Tensor } = this.ort;
    const longs = (v: readonly number[], dims: number[]) => new Tensor('int64', BigInt64Array.from(v, BigInt), dims);
    const n = ids.length;
    const { places } = this;
    const past = this.names.map((name, i) => [
      `past_${name}`,
      new Tensor('float32', this.past[i]!, [1, HEADS, places, HEAD_DIM]),
    ]);
    const out = await this.session.run({
      ids: longs(ids, [1, n]),
      positions: longs(positions, [1, n]),
      rows: longs(rows, [rows.length]),
      sizes: longs([places, n], [2]),
      bias: new Tensor('float32', bias, [1, 1, n, places + n]),
      ...Object.fromEntries(past),
    });
    this.names.forEach((name, i) =>
      copyHeads(out[`new_${name}`]!.data as Float32Array, n, this.past[i]!, places, 0, n, at),
    );
    return out.logp_all!.data as Float32Array;
  }

  keep(slots: readonly number[]): void {
    // 只往前挪，所以能在原地做；连着的几个字一起挪
    for (let i = 0; i < slots.length;) {
      let j = i + 1;
      while (j < slots.length && slots[j] === slots[j - 1]! + 1) j++;
      const from = slots[i]!;
      if (from !== i) for (const p of this.past) copyHeads(p, this.places, p, this.places, from, from + j - i, i);
      i = j;
    }
  }
}

/** 每一头里，把 from 的 [start, end) 这几个字放到 to 的 at 起的位置上；fromPlaces、toPlaces 是两边每头有几个位置。 */
function copyHeads(
  from: Float32Array,
  fromPlaces: number,
  to: Float32Array,
  toPlaces: number,
  start: number,
  end: number,
  at: number,
): void {
  for (let h = 0; h < HEADS; h++) {
    const a = h * fromPlaces;
    to.set(from.subarray((a + start) * HEAD_DIM, (a + end) * HEAD_DIM), (h * toPlaces + at) * HEAD_DIM);
  }
}
