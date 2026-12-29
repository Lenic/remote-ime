// 小模型的字表：哪个字是几号。文件是 20 个字节的头，后面每 4 个字节一个字的码点，第一个字是 2 号。

/** 开头的记号，和字表里没有的字。 */
export const BOS = 0;
export const UNKNOWN = 1;

const HEADER_BYTES = 20;
const COUNT_AT = 8;

export class Vocab {
  /** 一共几个号，算上前两个 */
  readonly size: number;
  private readonly ids = new Map<string, number>();

  constructor(file: Buffer) {
    const n = file.length >= HEADER_BYTES ? file.readUInt32LE(COUNT_AT) : -1;
    if (file.length !== HEADER_BYTES + 4 * n) throw new Error('小模型的字表不完整');
    for (let i = 0; i < n; i++) this.ids.set(String.fromCodePoint(file.readUInt32LE(HEADER_BYTES + 4 * i)), i + 2);
    this.size = n + 2;
  }

  encode(text: string): number[] {
    return Array.from(text, (ch) => this.ids.get(ch) ?? UNKNOWN);
  }
}
