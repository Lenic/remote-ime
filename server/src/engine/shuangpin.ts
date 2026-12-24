// 微软双拼：全拼音节和两个按键互转（docs/architecture.md 4.2）。
//
// 键位来自 v1 的 server/shuangpin.js，第 0 步原型已对照雾凇 double_pinyin_mspy 和 pyim 核过：
// 声母 zh=v ch=i sh=u；零声母用 o 做首键（oa 啊、ol 爱、oj 安……）；
// ü：lü/nü = ly/ny，lüe/nüe = lt/nt；j/q/x/y 后的 ü 在词库里写成 u（ju、jue），按 u/ue 的键打。
//
// 系统词库按无调全拼索引（docs/architecture.md 第 8 节），所以引擎拿到两个键后先换成音节再查词。
// 微软双拼里极少数两键对应两个音节（lo 既是 luo 也是 lo「咯」），查词时两个读音都查。

const INITIAL_KEY: Readonly<Record<string, string>> = { zh: 'v', ch: 'i', sh: 'u' };

const FINAL_KEY: Readonly<Record<string, string>> = {
  iu: 'q',
  ia: 'w',
  ua: 'w',
  er: 'r',
  uan: 'r',
  ue: 't',
  ve: 't',
  uai: 'y',
  v: 'y',
  u: 'u',
  i: 'i',
  uo: 'o',
  o: 'o',
  un: 'p',
  a: 'a',
  ong: 's',
  iong: 's',
  iang: 'd',
  uang: 'd',
  en: 'f',
  eng: 'g',
  ang: 'h',
  an: 'j',
  ao: 'k',
  ai: 'l',
  ei: 'z',
  ie: 'x',
  iao: 'c',
  ui: 'v',
  ou: 'b',
  in: 'n',
  ian: 'm',
  ing: ';',
  e: 'e',
};

const ZERO_INITIAL: Readonly<Record<string, string>> = {
  a: 'oa',
  ai: 'ol',
  an: 'oj',
  ang: 'oh',
  ao: 'ok',
  e: 'oe',
  ei: 'oz',
  en: 'of',
  er: 'or',
  eng: 'og',
  o: 'oo',
  ou: 'ob',
};

/** 雾凇兼容的零声母写法（aa 啊、ee 额……），输入时一并接受。 */
const ZERO_ALT: Readonly<Record<string, string>> = {
  aa: 'a',
  al: 'ai',
  aj: 'an',
  ah: 'ang',
  ak: 'ao',
  ee: 'e',
  ez: 'ei',
  ef: 'en',
  eg: 'eng',
  er: 'er',
  ou: 'ou',
};

const INITIALS = [
  'zh',
  'ch',
  'sh',
  'b',
  'p',
  'm',
  'f',
  'd',
  't',
  'n',
  'l',
  'g',
  'k',
  'h',
  'j',
  'q',
  'x',
  'r',
  'z',
  'c',
  's',
  'y',
  'w',
];

/** 双拼里会出现的键：26 个字母加分号（ing）。 */
export function isShuangpinKey(ch: string): boolean {
  return /^[a-z;]$/.test(ch);
}

/** first 后面跟分号是不是合法的音节（ing）：bing ping ming ding ting ning ling jing qing xing ying。 */
export function takesSemicolon(first: string): boolean {
  return first.length === 1 && 'bpmdtnljqxy'.includes(first);
}

/** 全拼音节（无调，ü 记 v）→ 微软双拼两键；不认识的音节返回 null。 */
export function encodeSyllable(py: string): string | null {
  const zero = ZERO_INITIAL[py];
  if (zero) return zero;
  for (const ini of INITIALS) {
    if (!py.startsWith(ini)) continue;
    const fin = FINAL_KEY[py.slice(ini.length)];
    if (!fin) return null;
    return (INITIAL_KEY[ini] ?? ini) + fin;
  }
  return null;
}

/** 双拼两键 → 音节的表，由词库里出现过的音节生成。 */
export class PairTable {
  private readonly table = new Map<string, readonly string[]>();

  constructor(syllables: Iterable<string>) {
    const t = new Map<string, string[]>();
    for (const s of syllables) {
      const k = encodeSyllable(s);
      if (!k) continue;
      const list = t.get(k) ?? [];
      if (!list.includes(s)) list.push(s);
      t.set(k, list);
    }
    for (const [pair, list] of t) this.table.set(pair, list);
    for (const [alt, s] of Object.entries(ZERO_ALT)) {
      if (!this.table.has(alt) && t.has(encodeSyllable(s) ?? '')) this.table.set(alt, [s]);
    }
  }

  /** 两个键对应的音节；不是合法音节返回 undefined。 */
  syllables(pair: string): readonly string[] | undefined {
    return this.table.get(pair);
  }

  /** 第一个键是 key 的全部音节。 */
  syllablesFrom(key: string): string[] {
    return [...new Set([...this.table].flatMap(([pair, sylls]) => (pair[0] === key ? sylls : [])))];
  }

  has(pair: string): boolean {
    return this.table.has(pair);
  }

  get size(): number {
    return this.table.size;
  }
}

/**
 * 把一串双拼键按两个一组切开。两个键固定是一个音节，切分是确定的；
 * 末尾单独一个键是“未完成的键”，只显示字母，不参与解码（docs/architecture.md 4.2）。
 */
export function splitKeys(keys: string): { pairs: string[]; pending: string } {
  const pairs: string[] = [];
  let i = 0;
  for (; i + 1 < keys.length; i += 2) pairs.push(keys.slice(i, i + 2));
  return { pairs, pending: keys.slice(i) };
}
