// 读写 protobuf 的最少一点东西：把一条消息拆成一个个字段，或者拼回去。
// ONNX 文件就是一条 protobuf 消息，我们只改其中几处，别的字段原样照抄，所以不用装 protobuf 的库。

/** 一个字段：编号、类型、内容；raw 是连编号带内容的原样字节。 */
export interface Field {
  no: number;
  /** 0 是整数，1、5 是 8、4 个字节，2 是一串字节（字符串、子消息、数组） */
  wire: number;
  /** wire 为 2 时的内容；别的类型是空的 */
  bytes: Buffer;
  raw: Buffer;
}

function readVarint(b: Buffer, at: number): [value: number, next: number] {
  let v = 0;
  let scale = 1;
  for (let i = at; i < b.length; i++) {
    const x = b[i]!;
    v += (x & 0x7f) * scale;
    if (x < 0x80) return [v, i + 1];
    scale *= 128;
  }
  throw new Error('protobuf 数据不完整');
}

/** 拆成字段；内容都指向原来的缓冲区，不复制。 */
export function fields(b: Buffer): Field[] {
  const out: Field[] = [];
  for (let at = 0; at < b.length;) {
    const start = at;
    const [key, body] = readVarint(b, at);
    const wire = key % 8;
    let from = body;
    let end: number;
    if (wire === 0) end = readVarint(b, body)[1];
    else if (wire === 1) end = body + 8;
    else if (wire === 5) end = body + 4;
    else if (wire === 2) {
      const [len, next] = readVarint(b, body);
      from = next;
      end = next + len;
    } else throw new Error(`protobuf 里有不认识的类型 ${wire}`);
    if (end > b.length) throw new Error('protobuf 数据不完整');
    out.push({
      no: Math.floor(key / 8),
      wire,
      bytes: wire === 2 ? b.subarray(from, end) : b.subarray(0, 0),
      raw: b.subarray(start, end),
    });
    at = end;
  }
  return out;
}

/** 某个编号的各个字符串。 */
export const strings = (all: readonly Field[], no: number): string[] =>
  all.filter((f) => f.no === no && f.wire === 2).map((f) => f.bytes.toString('utf8'));

function varint(n: number): Buffer {
  const out: number[] = [];
  let v = n;
  do {
    const low = v % 128;
    v = Math.floor(v / 128);
    out.push(v ? low + 128 : low);
  } while (v);
  return Buffer.from(out);
}

export const int = (no: number, value: number): Buffer => Buffer.concat([varint(no * 8), varint(value)]);

/** 四个字节的小数。 */
export function float(no: number, value: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeFloatLE(value);
  return Buffer.concat([varint(no * 8 + 5), b]);
}

export function bytes(no: number, content: Buffer | string | readonly Buffer[]): Buffer {
  const body = typeof content === 'string' ? Buffer.from(content) : Buffer.isBuffer(content) ? content : Buffer.concat(content); // prettier-ignore
  return Buffer.concat([varint(no * 8 + 2), varint(body.length), body]);
}
