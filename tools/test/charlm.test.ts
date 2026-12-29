// 小模型的安装（tools/src/charlm/）：改过的模型文件真的能跑，算出来和原来的公式一样；下载不成时不留半个。
// 真的模型有 177 MB，这里现做一个一层的小模型，结构和它一样。

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';

import { CharLm } from '../../server/src/rerank/char-lm.ts';
import { CHARLM_DIR, CHARLM_FILES } from '../../server/src/rerank/files.ts';
import { OrtRunner } from '../../server/src/rerank/ort-runner.ts';
import { installCharLm } from '../src/charlm/index.ts';
import { bytes, fields, float, int, strings } from '../src/charlm/protobuf.ts';
import { rewriteModel } from '../src/charlm/rewrite.ts';

const dir = mkdtempSync(join(tmpdir(), 'remote-ime-charlm-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const HEADS = 16;
const HEAD_DIM = 64;
const WIDTH = HEADS * HEAD_DIM;
const VOCAB = 9;
const POSITIONS = 256;

/** 固定的随机数，-0.5 到 0.5。 */
function randoms(n: number, seed: number): Float32Array {
  let x = seed;
  return Float32Array.from({ length: n }, () => (x = (x * 48271) % 2147483647) / 2147483647 - 0.5);
}
const qkvOf = randoms(VOCAB * 3 * WIDTH, 11); // 每个字的 q、k、v
const placeOf = randoms(POSITIONS * 3 * WIDTH, 22); // 每个位置的，加在上面
const headOf = randoms(WIDTH * VOCAB, 33); // 最后算各个字的概率

/** 照原来那个插件的公式算一遍：第 i 个字后面接各个字的概率（对数）。 */
function plain(ids: readonly number[]): number[] {
  const at = (i: number, part: number, h: number, d: number) => {
    const k = part * WIDTH + h * HEAD_DIM + d;
    return qkvOf[ids[i]! * 3 * WIDTH + k]! + placeOf[i * 3 * WIDTH + k]!;
  };
  const last = ids.length - 1;
  const hidden = new Array<number>(WIDTH).fill(0);
  for (let h = 0; h < HEADS; h++) {
    const s = ids.map((_, j) => {
      let dot = 0;
      for (let d = 0; d < HEAD_DIM; d++) dot += at(last, 0, h, d) * at(j, 1, h, d);
      return Math.exp(dot / Math.sqrt(HEAD_DIM));
    });
    const sum = s.reduce((a, b) => a + b);
    for (let d = 0; d < HEAD_DIM; d++)
      hidden[h * HEAD_DIM + d] = ids.reduce((a, _, j) => a + (s[j]! / sum) * at(j, 2, h, d), 0);
  }
  const logits = Array.from({ length: VOCAB }, (_, v) => hidden.reduce((a, x, i) => a + x * headOf[i * VOCAB + v]!, 0));
  const norm = Math.log(logits.reduce((a, x) => a + Math.exp(x), 0));
  return logits.map((x) => x - norm);
}

const attr = (name: string, value: number) => bytes(5, [bytes(1, name), int(3, value), int(20, 2)]);
const node = (op: string, input: string[], output: string[], more: Buffer[] = []) =>
  bytes(1, [...input.map((s) => bytes(1, s)), ...output.map((s) => bytes(2, s)), bytes(4, op), ...more]);
const tensor = (name: string, dims: number[], data: Float32Array) =>
  bytes(5, [...dims.map((d) => int(1, d)), int(2, 1), bytes(8, name), bytes(9, Buffer.from(data.buffer))]);
const port = (no: number, name: string, type: number, dims: string[]) =>
  bytes(no, [bytes(1, name), bytes(2, bytes(1, [int(1, type), bytes(2, dims.map((d) => bytes(1, bytes(2, d))))]))]); // prettier-ignore
const opset = (domain: string, version: number) => bytes(8, [bytes(1, domain), int(2, version)]);

const graph = [
  node('Gather', ['emb', 'ids'], ['e'], [attr('axis', 0)]),
  node('Gather', ['pos', 'positions'], ['p'], [attr('axis', 0)]),
  node('Add', ['e', 'p'], ['qkv']),
  node('TrieAttention', ['qkv', 'attention_mask', 'past_0'], ['a', 'present_0'], [attr('num_heads', HEADS), bytes(7, 'cassotis')]), // prettier-ignore
  node('Identity', ['a'], ['hf']),
  node('MatMul', ['hf', 'head'], ['logits']),
  node('LogSoftmax', ['logits'], ['logp_all'], [attr('axis', 2)]),
  bytes(2, 'tiny'),
  tensor('emb', [VOCAB, 3 * WIDTH], qkvOf),
  tensor('pos', [POSITIONS, 3 * WIDTH], placeOf),
  tensor('head', [WIDTH, VOCAB], headOf),
  port(11, 'ids', 7, ['B', 'S']),
  port(11, 'positions', 7, ['B', 'S']),
  port(11, 'attention_mask', 6, ['B', 'S', 'T']),
  port(11, 'past_0', 1, ['two', 'B', 'H', 'P', 'D']),
  port(12, 'logp_all', 1, ['B', 'R', 'V']),
  port(12, 'present_0', 1, ['two', 'B', 'H', 'S', 'D']),
];
const MODEL = Buffer.concat([
  int(1, 8),
  bytes(7, graph),
  opset('', 17),
  opset('com.microsoft', 1),
  opset('cassotis', 1),
]);

describe('改模型文件', () => {
  test('换掉插件，别的原样照抄', () => {
    const out = fields(Buffer.concat(rewriteModel(MODEL)));
    assert.deepEqual(
      out.filter((f) => f.no === 8).map((f) => strings(fields(f.bytes), 1)[0]),
      ['', 'com.microsoft'],
    );
    const g = fields(out.find((f) => f.no === 7)!.bytes);
    const ops = g.filter((f) => f.no === 1).map((f) => strings(fields(f.bytes), 4)[0]);
    assert.ok(!ops.includes('TrieAttention') && ops.includes('Softmax'));
    const ports = (no: number) => g.filter((f) => f.no === no).map((f) => strings(fields(f.bytes), 1)[0]);
    assert.deepEqual(ports(11).sort(), ['bias', 'ids', 'past_k_0', 'past_v_0', 'positions', 'rows', 'sizes']);
    assert.deepEqual(ports(12).sort(), ['logp_all', 'new_k_0', 'new_v_0']);
    const weights = (b: Buffer) => fields(b).filter((f) => f.no === 5 && strings(fields(f.bytes), 8)[0] === 'emb');
    const graphOf = (b: Buffer) => fields(b).find((f) => f.no === 7)!.bytes;
    assert.deepEqual(weights(graphOf(Buffer.concat(rewriteModel(MODEL))))[0]!.raw, weights(graphOf(MODEL))[0]!.raw);
  });

  test('不是认得的文件就报错', () => {
    assert.throws(() => rewriteModel(Buffer.from('不是模型')));
    assert.throws(() => rewriteModel(bytes(7, [node('Identity', ['a'], ['b'])])), /不一样/);
    assert.throws(() => fields(float(1, 0.5).subarray(0, 3)), /不完整/);
  });

  test('改过的跑得起来，一次算几个字、接着以前的算，都和照公式从头算一样', async () => {
    const file = join(dir, 'tiny.onnx');
    writeFileSync(file, Buffer.concat(rewriteModel(MODEL)));
    const lm = new CharLm(await OrtRunner.open(file, VOCAB, 1));
    const want = (ctx: number[], text: number[]) =>
      text.reduce((sum, id, i) => sum + plain([0, ...ctx, ...text.slice(0, i)])[id]!, 0);
    const check = async (ctx: number[], texts: number[][]) => {
      const got = await lm.score(ctx, texts);
      texts.forEach((t, i) => assert.ok(Math.abs(got[i]! - want(ctx, t)) < 1e-3, `${got[i]} 应是 ${want(ctx, t)}`));
    };
    await check([2, 3, 4], [[5, 6], [5, 7], [8]]); // prettier-ignore
    await check([2, 3, 4], [[5, 6, 2], [5, 7, 3]]); // prettier-ignore
    // 攒到要清一次，再接着算
    for (let i = 0; i < 30; i++) {
      await lm.score([2, 3, 4], [[2 + (i % 7), 3, 4, 5, 2 + (i % 5)]]);
      lm.tidy();
    }
    await check([2, 3, 4, 5, 6], [[2, 3], [7, 7, 7]]); // prettier-ignore
  });
});

describe('安装', () => {
  test('下载不成就抛错，说明是哪个文件；没有装好的标记，服务端当没装', async () => {
    const fetch = () => Promise.resolve(new Response('', { status: 404 }));
    await assert.rejects(installCharLm(dir, { fetch }), /char_lm\.onnx\.000/);
    assert.equal(existsSync(join(dir, CHARLM_DIR, CHARLM_FILES.info)), false);
  });
});
