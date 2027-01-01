// “有没有词这样开头”的快速判断（docs/architecture.md 4.9）。按偏的键有好几种猜法，一个词里几个音节的猜法乘起来，
// 一种一种去查词库太慢；先在这里看有没有词以这几个音节开头，没有就不用查了。
//
// 是一张布隆过滤器，建词库时算好（tools/src/build.ts），两百多万种开头占 2 MB 多：说没有就一定没有，说有的时候偶尔会错，
// 那就白查一次词库，结果不会错。只收两个音节以上的开头：单个音节合不合法查双拼表就知道。

/** 一个开头占几位：8 位时大约 2% 会把没有说成有。 */
const BITS_PER_PREFIX = 8;
const PROBES = 4;

/** 一串音节的编号从这里算起。 */
export const NO_SYLLABLES = 0x811c9dc5;

/** 在 state 后面接一个音节，得到这一串的编号；一个一个接着算，不用拼字符串。 */
export function addSyllable(state: number, syllable: string): number {
  let h = state;
  for (let i = 0; i < syllable.length; i++) h = Math.imul(h ^ syllable.charCodeAt(i), 0x01000193);
  return Math.imul(h ^ 32, 0x01000193) >>> 0;
}

/** 一个词（空格分隔的全拼）两个音节以上的每种开头，连它自己。 */
export function prefixStates(pinyin: string): number[] {
  const out: number[] = [];
  let state = NO_SYLLABLES;
  pinyin.split(' ').forEach((s, i) => {
    state = addSyllable(state, s);
    if (i > 0) out.push(state);
  });
  return out;
}

/** 打散一次，不然相近的编号会挤在一起。 */
function mix(h: number): number {
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

export class PrefixFilter {
  readonly bytes: Uint8Array;
  private readonly bits: number;

  constructor(bytes: Uint8Array) {
    if (bytes.length === 0) throw new RangeError('开头的表是空的');
    this.bytes = bytes;
    this.bits = bytes.length * 8;
  }

  static from(states: ReadonlySet<number>): PrefixFilter {
    const f = new PrefixFilter(new Uint8Array(Math.max(8, Math.ceil((states.size * BITS_PER_PREFIX) / 8))));
    for (const s of states) f.each(s, (i) => ((f.bytes[i >>> 3]! |= 1 << (i & 7)), true));
    return f;
  }

  has(state: number): boolean {
    return this.each(state, (i) => (this.bytes[i >>> 3]! & (1 << (i & 7))) !== 0);
  }

  private each(state: number, f: (bit: number) => boolean): boolean {
    const step = mix(state ^ 0x9e3779b9) | 1;
    let at = mix(state);
    for (let k = 0; k < PROBES; k++) {
      if (!f(at % this.bits)) return false;
      at = (at + step) >>> 0;
    }
    return true;
  }
}
