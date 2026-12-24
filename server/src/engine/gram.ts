// 读取 RIME octagram 语法模型（万象的 .gram），照 librime-octagram（BSD-3）的 gram_db.cc、
// gram_encoding.cc、octagram.cc 用 TypeScript 重写（docs/architecture.md 4.1）。
//
// 文件格式：开头是 Metadata { char format[32]; u32 checksum; u32 double_array_size;
// i32 offset }，offset 相对 offset 字段自身；后面是 darts-clone 双数组，每个单元 u32。
// 键是最多 8 个字编码后的字节串（见 encodeChars），值是 int(log(次数) * 10000)。
//
// 两种读法（docs/architecture.md 4.1，第 0 步实测）：默认用文件描述符按需读，进程里留 32 MB 页缓存；
// 也可以整份读入，查询更快但常驻多约 330 MB。

import { closeSync, openSync, readSync } from 'node:fs';

const VALUE_SCALE = 10000;
const FORMAT_PREFIX = 'Rime::Grammar/';

/** 引擎查语法分数的接口；测试里可以换成假的。 */
export interface Grammar {
  /**
   * context 是前面的文字，word 是要接上的词。
   * 返回 [不在句尾时的分数, 在句尾时的分数]，一次算两个，方便增量解码。
   */
  query(context: string, word: string): readonly [number, number];
}

/** 双数组单元的读法：整份读入内存，或按需从文件读。 */
interface UnitSource {
  get(i: number): number;
  close(): void;
}

function readHeader(fd: number): { units: number; arrayOffset: number } {
  const head = Buffer.alloc(44);
  if (readSync(fd, head, 0, 44, 0) < 44) throw new Error('语法模型文件太短');
  const format = head.subarray(0, 32).toString('latin1').replace(/\0.*$/s, '');
  if (!format.startsWith(FORMAT_PREFIX)) throw new Error(`不是 octagram 语法模型：${JSON.stringify(format)}`);
  return { units: head.readUInt32LE(36), arrayOffset: 40 + head.readInt32LE(40) };
}

/** 整份读进一个 ArrayBuffer（在 JS 堆外），查询最快。 */
class BufferUnits implements UnitSource {
  private readonly u32: Uint32Array;
  constructor(fd: number, units: number, arrayOffset: number) {
    const view = new Uint8Array(units * 4);
    const CHUNK = 64 << 20;
    for (let pos = 0; pos < view.length;) {
      const n = readSync(fd, view, pos, Math.min(CHUNK, view.length - pos), arrayOffset + pos);
      if (n <= 0) throw new Error('语法模型文件读到一半就结束了');
      pos += n;
    }
    this.u32 = new Uint32Array(view.buffer);
  }
  get(i: number): number {
    return this.u32[i] ?? 0;
  }
  close(): void {}
}

/**
 * 用文件描述符按页随机读，进程里只留固定大小的页缓存（直接映射：页号取模决定放哪一格），
 * 其余靠操作系统的文件缓存。
 */
class FdUnits implements UnitSource {
  private readonly pageUnits: number;
  private readonly slots: number;
  private readonly tags: Float64Array;
  private readonly data: Uint32Array;
  private readonly bytes: Uint8Array;
  private readonly fd: number;
  private readonly arrayOffset: number;
  constructor(fd: number, arrayOffset: number, pageBytes: number, cacheBytes: number) {
    this.fd = fd;
    this.arrayOffset = arrayOffset;
    this.pageUnits = pageBytes / 4;
    this.slots = Math.max(1, Math.floor(cacheBytes / pageBytes));
    this.tags = new Float64Array(this.slots).fill(-1);
    this.data = new Uint32Array(this.slots * this.pageUnits);
    this.bytes = new Uint8Array(this.data.buffer);
  }
  get(i: number): number {
    const page = Math.floor(i / this.pageUnits);
    const slot = page % this.slots;
    const base = slot * this.pageUnits;
    if (this.tags[slot] !== page) {
      // 文件末尾那页可能读不满；没读到的部分清零，当成不匹配
      const n = readSync(
        this.fd,
        this.bytes,
        base * 4,
        this.pageUnits * 4,
        this.arrayOffset + page * this.pageUnits * 4,
      );
      if (n < this.pageUnits * 4) this.bytes.fill(0, base * 4 + Math.max(0, n), (base + this.pageUnits) * 4);
      this.tags[slot] = page;
    }
    return this.data[base + (i - page * this.pageUnits)]!;
  }
  close(): void {}
}

// darts-clone 单元的字段
const hasLeaf = (u: number) => ((u >>> 8) & 1) === 1;
const unitValue = (u: number) => u & 0x7fffffff;
const unitLabel = (u: number) => (u & 0x800000ff) >>> 0;
const unitOffset = (u: number) => (u >>> 10) << ((u & (1 << 9)) >>> 6);

/** gram_encoding.cc 的 encode：常用汉字两个字节，其余变长。 */
export function encodeChars(chars: readonly string[]): number[] {
  const out: number[] = [];
  for (const ch of chars) {
    let u = ch.codePointAt(0) ?? 0;
    if (u < 0x80) {
      out.push(u === 0 ? 0xe0 : u);
    } else if (u >= 0x4000 && u < 0xa000) {
      if ((u & 0xff) === 0) out.push(0xe1, (u >>> 8) + 0x40);
      else out.push((u >>> 8) + 0x40, u & 0xff);
    } else {
      let bits = 32;
      while (bits > 0 && (u & 0xfe000000) === 0) {
        bits -= 7;
        u = (u << 7) >>> 0;
      }
      let n = Math.floor((bits + 6) / 7);
      out.push(0xe0 | n);
      while (n > 0) {
        n--;
        out.push(((u >>> 25) & 0x7f) | 0x80);
        u = (u << 7) >>> 0;
      }
    }
  }
  return out;
}

/** 万象方案 wanxiang.schema.yaml 里的 grammar 参数，名字照 librime-octagram。 */
export interface GrammarParams {
  collocationMaxLength: number;
  collocationMinLength: number;
  collocationPenalty: number;
  nonCollocationPenalty: number;
  weakCollocationPenalty: number;
  rearPenalty: number;
}

export const WANXIANG_GRAMMAR: Readonly<GrammarParams> = {
  collocationMaxLength: 6,
  collocationMinLength: 2,
  collocationPenalty: -14,
  nonCollocationPenalty: -6,
  weakCollocationPenalty: -100,
  rearPenalty: -18,
};

export interface OctagramOptions {
  /** 'fd'：按需读（默认）；'buffer'：整份读入 */
  load?: 'fd' | 'buffer';
  /** 按需读时进程内页缓存的字节数，默认 32 MB */
  cacheBytes?: number;
  /** 按需读时一页的字节数，默认 4096 */
  pageBytes?: number;
  params?: GrammarParams;
}

export const DEFAULT_GRAM_CACHE_BYTES = 32 << 20;

interface Match {
  value: number;
  /** 匹配到 word 编码后的第几个字节 */
  length: number;
}

export class Octagram implements Grammar {
  /** 按文件头算，文件至少该有多少字节；实际更短就是没下全（tools/src/gram-check.ts 用） */
  readonly byteLength: number;
  private readonly fd: number;
  private readonly src: UnitSource;
  private readonly params: GrammarParams;
  /** 上下文和词各取最后、最前几个字 */
  private readonly n: number;
  private readonly matches: Match[] = [];

  constructor(path: string, opts: OctagramOptions = {}) {
    this.fd = openSync(path, 'r');
    try {
      const { units, arrayOffset } = readHeader(this.fd);
      this.byteLength = arrayOffset + units * 4;
      this.src =
        opts.load === 'buffer'
          ? new BufferUnits(this.fd, units, arrayOffset)
          : new FdUnits(this.fd, arrayOffset, opts.pageBytes ?? 4096, opts.cacheBytes ?? DEFAULT_GRAM_CACHE_BYTES);
    } catch (err) {
      closeSync(this.fd);
      throw err;
    }
    this.params = opts.params ?? WANXIANG_GRAMMAR;
    this.n = Math.min(8, this.params.collocationMaxLength - 1);
  }

  /** GramDb::Lookup：先走完 context，再从那里做 word 的公共前缀查找；返回匹配数，结果放在 out。 */
  private lookup(context: readonly number[], word: readonly number[], out: Match[]): number {
    const g = this.src;
    let id = 0;
    let unit = g.get(0);
    for (const b of context) {
      id = (id ^ unitOffset(unit) ^ b) >>> 0;
      unit = g.get(id);
      if (unitLabel(unit) !== b) return 0;
    }
    let count = 0;
    id = (id ^ unitOffset(unit)) >>> 0;
    for (let i = 0; i < word.length; i++) {
      const b = word[i]!;
      id = (id ^ b) >>> 0;
      unit = g.get(id);
      if (unitLabel(unit) !== b) return count;
      id = (id ^ unitOffset(unit)) >>> 0;
      if (hasLeaf(unit)) {
        if (count < 8) out[count] = { value: unitValue(g.get(id)), length: i + 1 };
        count++;
      }
    }
    return count;
  }

  /** Octagram::Query。 */
  query(context: string, word: string): [number, number] {
    const p = this.params;
    let result = p.nonCollocationPenalty;
    if (!context) return [result, result];
    const ctxChars = Array.from(context).slice(-this.n);
    const wordChars = Array.from(word);
    const wq = wordChars.slice(0, this.n);
    const wordQuery = encodeChars(wq);
    const wqLens = wq.map((c) => encodeChars([c]).length);
    const matches = this.matches;
    for (let start = 0; start < ctxChars.length; start++) {
      const ctxQuery = encodeChars(ctxChars.slice(start));
      const contextLen = ctxChars.length - start;
      const num = Math.min(8, this.lookup(ctxQuery, wordQuery, matches));
      for (let i = 0; i < num; i++) {
        const m = matches[i]!;
        // 匹配的字节数换回字数
        let matchLen = 0;
        for (let acc = 0; acc < m.length; matchLen++) acc += wqLens[matchLen]!;
        const collocationLen = contextLen + matchLen;
        const whole = start === 0 && m.length === wordQuery.length;
        const penalty =
          collocationLen >= p.collocationMinLength || whole ? p.collocationPenalty : p.weakCollocationPenalty;
        const v = m.value / VALUE_SCALE + penalty;
        if (v > result) result = v;
      }
    }
    let rear = result;
    if (wq.length === wordChars.length) {
      const num = this.lookup(wordQuery, [0x24 /* $ */], matches);
      if (num > 0) {
        const v = matches[0]!.value / VALUE_SCALE + p.rearPenalty;
        if (v > rear) rear = v;
      }
    }
    return [result, rear];
  }

  close(): void {
    this.src.close();
    closeSync(this.fd);
  }
}
