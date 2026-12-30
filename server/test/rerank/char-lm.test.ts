// 小模型怎么打分（server/src/rerank/char-lm.ts）：用一个假的模型，看算过的字有没有接着用、用得对不对。
// 真的模型改得对不对见 tools/test/charlm.test.ts。

import type { Runner } from '../../src/rerank/char-lm.ts';

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { CharLm, MAX_POSITIONS } from '../../src/rerank/char-lm.ts';

const WIDTH = 50;

/** 前面是 seen 这一串时，后面接 id 的分数：随便一个只看整串和先后的数。 */
const scoreAfter = (seen: readonly number[], id: number) =>
  Math.sin(seen.reduce((h, x, i) => (h * 31 + x * (i + 7)) % 100003, 1) + id * 1.7);

/** 假的模型：按 bias 看得见哪些字，把它们按先后排好，照上面的公式给分。每个位置上记着是哪个字、第几个。 */
class FakeRunner implements Runner {
  readonly width = WIDTH;
  places = 8;
  slots: { id: number; position: number }[] = [];
  /** 一共算了几个字、跑了几次 */
  computed = 0;
  runs = 0;
  fail = false;

  reserve(n: number): number {
    while (this.places < n) this.places *= 2;
    return this.places;
  }

  async run({ ids, positions, bias, rows, at }: Parameters<Runner['run']>[0]): Promise<Float32Array> {
    if (this.fail) throw new Error('坏了');
    const fresh = ids.map((id, i) => ({ id, position: positions[i]! }));
    const width = this.places + ids.length;
    assert.equal(bias.length, ids.length * width);
    this.computed += ids.length;
    this.runs++;
    const out = new Float32Array(rows.length * WIDTH);
    rows.forEach((r, k) => {
      const visible = Array.from(bias.subarray(r * width, (r + 1) * width)).flatMap((b, i) => {
        if (b !== 0) return [];
        const s = i < this.places ? this.slots[i] : fresh[i - this.places];
        assert.ok(s, '看到了一个空的位置');
        return [s];
      });
      visible.sort((a, b) => a.position - b.position);
      assert.deepEqual(
        visible.map((v) => v.position),
        visible.map((_, i) => i),
        '前面的字一个不少，也没有别的句子的',
      );
      for (let id = 0; id < WIDTH; id++) {
        out[k * WIDTH + id] = scoreAfter(
          visible.map((v) => v.id),
          id,
        );
      }
    });
    fresh.forEach((s, i) => (this.slots[at + i] = s));
    return out;
  }

  keep(slots: readonly number[]): void {
    this.slots = slots.map((s) => this.slots[s]!);
  }
}

/** 一个字一个字地加起来，不用任何算过的。 */
const plain = (context: readonly number[], text: readonly number[]) =>
  text.reduce((sum, id, i) => sum + scoreAfter([0, ...context, ...text.slice(0, i)], id), 0);

const close = (got: readonly number[], want: readonly number[]) => {
  assert.equal(got.length, want.length);
  got.forEach((g, i) => assert.ok(Math.abs(g - want[i]!) < 1e-4, `第 ${i} 句 ${g}，应是 ${want[i]}`));
};

describe('打分', () => {
  test('前面一样的字只算一次；再打一个字，只算多出来的', async () => {
    const r = new FakeRunner();
    const lm = new CharLm(r);
    const ctx = [5, 6, 7];
    close(await lm.score(ctx, [[10, 11, 12], [10, 11, 13]]), [plain(ctx, [10, 11, 12]), plain(ctx, [10, 11, 13])]); // prettier-ignore
    assert.equal(r.computed, 1 + 3 + 2); // 开头的记号、上文、10 11；最后一个字不用算
    close(await lm.score(ctx, [[10, 11, 12, 14]]), [plain(ctx, [10, 11, 12, 14])]);
    assert.equal(r.computed, 7); // 接上了 14，才算 12
    close(await lm.score(ctx, [[10, 11, 13]]), [plain(ctx, [10, 11, 13])]);
    assert.equal(r.runs, 2, '都算过了，不用再跑');
  });

  test('上文先算好；下一段的上文接着这一段打出来的，也接着用', async () => {
    const r = new FakeRunner();
    const lm = new CharLm(r);
    await lm.warm([5, 6, 7]);
    assert.equal(r.computed, 4);
    await lm.score([5, 6, 7], [[10, 11]]);
    assert.equal(r.computed, 5);
    close(await lm.score([5, 6, 7, 10, 11, 3], [[20]]), [plain([5, 6, 7, 10, 11, 3], [20])]);
    assert.equal(r.computed, 7);
  });

  test('换来换去、清掉用不着的以后，还是和从头算的一样', async () => {
    const r = new FakeRunner();
    const lm = new CharLm(r);
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const ids = (n: number, kinds: number) => Array.from({ length: n }, () => 2 + rnd(kinds));
    let ctx = ids(10, 40);
    for (let i = 0; i < 300; i++) {
      const what = rnd(10);
      if (what === 0) ctx = ids(rnd(20), 40);
      else if (what === 1) ctx = ctx.slice(0, rnd(ctx.length + 1));
      else if (what < 5) ctx = [...ctx, ...ids(1 + rnd(3), 3)].slice(-60);
      const texts = Array.from({ length: rnd(12) }, () => ids(1 + rnd(8), 3)); // 只有三种字，前面常常一样
      close(await lm.score(ctx, texts), texts.map((t) => plain(ctx, t))); // prettier-ignore
      if (rnd(2)) lm.tidy();
    }
  });

  test('加起来太长时从上文的开头丢，还是打得出分', async () => {
    const lm = new CharLm(new FakeRunner());
    const ctx = Array.from({ length: 250 }, (_, i) => 2 + (i % 40));
    const text = Array.from({ length: 30 }, (_, i) => 2 + (i % 7));
    close(await lm.score(ctx, [text]), [plain(ctx.slice(32), text)]);
    await assert.rejects(lm.score([], [new Array(MAX_POSITIONS).fill(3)]), RangeError);
  });

  test('模型出错：抛出来，下次从头算，不接着用没算完的', async () => {
    const r = new FakeRunner();
    const lm = new CharLm(r);
    await lm.score([5], [[10]]);
    r.fail = true;
    await assert.rejects(lm.score([5], [[10, 11]]));
    r.fail = false;
    close(await lm.score([5], [[10, 11, 12]]), [plain([5], [10, 11, 12])]);
  });
});
