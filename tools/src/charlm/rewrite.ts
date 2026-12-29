// 把模型文件改成普通的 ONNX Runtime 能跑的样子（docs/architecture.md 4.8）。
//
// 原来的文件里，注意力那一步是它自己的插件 cassotis:TrieAttention，只有那个输入法的程序带着；
// 这里换成 ONNX Runtime 自带的算子，权重一个不动。顺便改了几处输入输出，省时间和内存：
//
//   past_*     以前的字拆成 past_k_*、past_v_* 两份，形状 [1, 16, 以前的字, 64]，在图里只读、不复制：
//              一百多个字有十几 MB，每个键复制几遍比算还慢。里面可以有空位，用 bias 挡住就行
//   new_*      只给出新字的 new_k_*、new_v_*，由外面填进以前的字的空位里
//   bias       代替 attention_mask：直接给加在注意力分数上的数（能看的 0，不能看的很小），
//              形状 [1, 1, 新字, 以前的字 + 新字]
//   sizes      [以前的字数（算上空位）, 新字数]
//   rows       只算这几个新字“后面接什么字”的概率；上文有一百多个字，用得着的只有最后一个
//
// 只按公开的 ONNX 格式改文件，没有用那个项目的代码。

import type { Field } from './protobuf.ts';

import { bytes, fields, float, int, strings } from './protobuf.ts';

// ONNX 的字段编号（onnx.proto）
const MODEL = { graph: 7, opset: 8 };
const GRAPH = { node: 1, initializer: 5, input: 11, output: 12, valueInfo: 13 };
const NODE = { input: 1, output: 2, op: 4, attribute: 5, domain: 7 };
const FLOAT = 1;
const INT64 = 7;
/** ONNX Runtime 自带的扩展算子：模型里本来就在用。 */
const MS = 'com.microsoft';

const HEADS = 16;
const HEAD_DIM = 64;
const WIDTH = HEADS * HEAD_DIM;

/** 要换掉的算子的名字和它所在的扩展。 */
const CUSTOM = { op: 'TrieAttention', domain: 'cassotis' };
/** 算“后面接什么字”的那一步的输入：在这里挑出 rows。 */
const LAST_HIDDEN = 'hf';

/** 改法变了就加一，已经装好的会重新改一遍。 */
export const REWRITE_VERSION = 2;

type Attribute = number | readonly number[] | { float: number };

function attribute(name: string, v: Attribute): Buffer {
  if (typeof v === 'number') return bytes(NODE.attribute, [bytes(1, name), int(3, v), int(20, 2)]);
  if ('float' in v) return bytes(NODE.attribute, [bytes(1, name), float(2, v.float), int(20, 1)]);
  return bytes(NODE.attribute, [bytes(1, name), ...v.map((x) => int(8, x)), int(20, 7)]);
}

function node(
  op: string,
  input: readonly string[],
  output: readonly string[],
  attrs: Record<string, Attribute> = {},
  domain = '',
): Buffer {
  return bytes(GRAPH.node, [
    ...input.map((s) => bytes(NODE.input, s)),
    ...output.map((s) => bytes(NODE.output, s)),
    bytes(NODE.op, op),
    ...Object.entries(attrs).map(([name, v]) => attribute(name, v)),
    ...(domain ? [bytes(NODE.domain, domain)] : []),
  ]);
}

function constant(name: string, values: readonly number[]): Buffer {
  const data = Buffer.alloc(values.length * 8);
  values.forEach((v, i) => data.writeBigInt64LE(BigInt(v), i * 8));
  return bytes(GRAPH.initializer, [int(1, values.length), int(2, INT64), bytes(8, name), bytes(9, data)]);
}

/** 整个图的一个输入或输出；形状里写名字的是每次可以不一样长的。 */
function port(no: number, name: string, type: number, dims: readonly (number | string)[]): Buffer {
  const shape = dims.map((d) => bytes(1, typeof d === 'number' ? int(1, d) : bytes(2, d)));
  return bytes(no, [bytes(1, name), bytes(2, bytes(1, [int(1, type), bytes(2, shape)]))]);
}

/** 第 layer 层注意力：qkv 是新字的三份拼在一起，out 是结果。 */
function attention(layer: number, qkv: string, out: string): Buffer[] {
  const t = (s: string) => `rw/${layer}/${s}`;
  const [pastK, pastV, newK, newV] = ['past_k', 'past_v', 'new_k', 'new_v'].map((s) => `${s}_${layer}`) as [
    string,
    string,
    string,
    string,
  ];
  const heads = (from: string, to: string) => [
    node('Reshape', [from, 'rw/heads'], [`${from}/split`]),
    node('Transpose', [`${from}/split`], [to], { perm: [0, 2, 1, 3] }),
  ];
  /** q 和 k 逐个比，再除以每头宽度的平方根 */
  const compare = (k: string, to: string) =>
    node('FusedMatMul', [t('q'), k], [to], { transB: 1, alpha: { float: 1 / Math.sqrt(HEAD_DIM) } }, MS);
  return [
    node('Split', [qkv, 'rw/thirds'], [t('q0'), t('k0'), t('v0')], { axis: 2 }),
    ...heads(t('q0'), t('q')),
    ...heads(t('k0'), newK),
    ...heads(t('v0'), newV),
    // 以前的字和新字分开比、分开加，省得把以前的字再复制一份跟新字接起来
    compare(pastK, t('old')),
    compare(newK, t('new')),
    node('Concat', [t('old'), t('new')], [t('scores')], { axis: 3 }),
    node('Add', [t('scores'), 'bias'], [t('masked')]),
    node('Softmax', [t('masked')], [t('weights')], { axis: 3 }),
    node('Split', [t('weights'), 'sizes'], [t('w_old'), t('w_new')], { axis: 3 }),
    node('MatMul', [t('w_old'), pastV], [t('from_old')]),
    node('MatMul', [t('w_new'), newV], [t('from_new')]),
    node('Add', [t('from_old'), t('from_new')], [t('mixed')]),
    node('Transpose', [t('mixed')], [t('turned')], { perm: [0, 2, 1, 3] }),
    node('Reshape', [t('turned'), 'rw/merged'], [out]),
  ];
}

const nameOf = (f: Field) => strings(fields(f.bytes), 1)[0] ?? '';

/** 改一份模型文件；不是认得的样子就抛错。返回一段一段的，接起来就是新文件，免得在内存里再拼一份。 */
export function rewriteModel(model: Buffer): Buffer[] {
  const top = fields(model);
  const graph = top.find((f) => f.no === MODEL.graph);
  if (!graph) throw new Error('不是 ONNX 模型文件');
  const kv = (layer: number, no: number, when: string, chars: string) =>
    ['k', 'v'].map((x) => port(no, `${when}_${x}_${layer}`, FLOAT, [1, HEADS, chars, HEAD_DIM]));
  const out: Buffer[] = [
    constant('rw/heads', [0, 0, HEADS, HEAD_DIM]),
    constant('rw/merged', [0, 0, WIDTH]),
    constant('rw/thirds', [WIDTH, WIDTH, WIDTH]),
    port(GRAPH.input, 'bias', FLOAT, [1, 1, 'S', 'T']),
    port(GRAPH.input, 'rows', INT64, ['R']),
    port(GRAPH.input, 'sizes', INT64, [2]),
  ];
  let layers = 0;
  let head = false;
  for (const f of fields(graph.bytes)) {
    if (f.no === GRAPH.valueInfo) continue; // 中间结果的形状说明，改过以后不对了，不写也行
    if (f.no === GRAPH.input && /^(attention_mask|past_\d+)$/.test(nameOf(f))) continue;
    if (f.no === GRAPH.output && /^present_\d+$/.test(nameOf(f))) continue;
    if (f.no !== GRAPH.node) {
      out.push(f.raw);
      continue;
    }
    const n = fields(f.bytes);
    const from = strings(n, NODE.input);
    const to = strings(n, NODE.output);
    if (strings(n, NODE.op)[0] === CUSTOM.op) {
      if (from.length !== 3 || to.length !== 2) throw new Error(`${CUSTOM.op} 的输入输出和认得的不一样`);
      out.push(
        ...kv(layers, GRAPH.input, 'past', 'P'),
        ...kv(layers, GRAPH.output, 'new', 'S'),
        ...attention(layers, from[0]!, to[0]!),
      );
      layers++;
    } else if (to[0] === LAST_HIDDEN) {
      head = true;
      out.push(f.raw, node('Gather', [LAST_HIDDEN, 'rows'], ['rw/last'], { axis: 1 }));
    } else if (from.includes(LAST_HIDDEN)) {
      out.push(
        bytes(GRAPH.node, [
          ...from.map((s) => bytes(NODE.input, s === LAST_HIDDEN ? 'rw/last' : s)),
          ...n.filter((x) => x.no !== NODE.input).map((x) => x.raw),
        ]),
      );
    } else out.push(f.raw);
  }
  if (!layers || !head) throw new Error('模型的结构和认得的不一样');
  const rest = top.filter(
    (f) => f !== graph && !(f.no === MODEL.opset && strings(fields(f.bytes), 1)[0] === CUSTOM.domain),
  );
  const size = out.reduce((s, b) => s + b.length, 0);
  // 只要 graph 这个字段的头：长度写对，内容一段一段跟在后面
  return [...rest.map((f) => f.raw), lengthPrefix(MODEL.graph, size), ...out];
}

function lengthPrefix(no: number, size: number): Buffer {
  // int(no, size) 的编号带的是整数类型，换成“一串字节”（最低三位是 2）
  const b = int(no, size);
  b[0]! += 2;
  return b;
}
