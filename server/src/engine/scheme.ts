// 双拼方案：全拼音节怎么打成两个键（docs/architecture.md 4.2）。
//
// 每个方案是一份布局文件，格式照 fcitx5（libime）的双拼方案文本，怎么写见 docs/shuangpin.md。
// 内置的七份在 layouts/ 下，用户自己写的一份存在配置里（shuangpinLayout），都由 parseLayout 读。
// 音节一律写无调全拼，ü 记成 v；j、q、x、y 后面的 ü 照拼写记成 u（ju、jue、yuan）。

import { readFileSync } from 'node:fs';

/** 内置的方案，按设置页里列的顺序；第一个是默认的。 */
export const BUILTIN_SCHEMES = ['mspy', 'flypy', 'ziranma', 'sogou', 'abc', 'ziguang', 'jiajia'] as const;
export type BuiltinScheme = (typeof BUILTIN_SCHEMES)[number];

/** 布局文件最长多少个字符：内置的都不到一千。 */
const MAX_LAYOUT_CHARS = 8192;

const INITIALS = 'zh ch sh b p m f d t n l g k h j q x r z c s y w'.split(' ');

const FINALS = new Set(
  (
    'a o e i u v ai ei ui ao ou iu ie ue ve er an en in un ang eng ing ong ' + 'ia ua uo iao ian uan uai iang uang iong'
  ).split(' '),
);

/** 自己就能成一个音节的韵母（零声母）。 */
const ZERO_FINALS = 'a ai an ang ao e ei en eng er o ou'.split(' ');

/**
 * 普通话的全部音节，按声母列出韵母，和现在的词库里的 415 个一样。用来看一个布局有没有打不出来的、
 * 哪些编码对应两个音节、分号能跟在哪些键后面；查词时以词库里的音节为准，不看这张表。
 */
export const SYLLABLES: readonly string[] = Object.entries({
  '': ZERO_FINALS.join(' '),
  b: 'a ai an ang ao ei en eng i ian iang iao ie in ing o u',
  p: 'a ai an ang ao ei en eng i ian iao ie in ing o ou u',
  m: 'a ai an ang ao e ei en eng i ian iao ie in ing iu o ou u',
  f: 'a an ang ei en eng iao o ou u',
  d: 'a ai an ang ao e ei en eng i ia ian iao ie ing iu ong ou u uan ui un uo',
  t: 'a ai an ang ao e ei eng i ian iao ie ing ong ou u uan ui un uo',
  n: 'a ai an ang ao e ei en eng i ian iang iao ie in ing iu ong ou u uan un uo v ve',
  l: 'a ai an ang ao e ei eng i ia ian iang iao ie in ing iu o ong ou u uan un uo v ve',
  g: 'a ai an ang ao e ei en eng ong ou u ua uai uan uang ui un uo',
  k: 'a ai an ang ao e ei en eng ong ou u ua uai uan uang ui un uo',
  h: 'a ai an ang ao e ei en eng ong ou u ua uai uan uang ui un uo',
  j: 'i ia ian iang iao ie in ing iong iu u uan ue un',
  q: 'i ia ian iang iao ie in ing iong iu u uan ue un',
  x: 'i ia ian iang iao ie in ing iong iu u uan ue un',
  zh: 'a ai an ang ao e ei en eng i ong ou u ua uai uan uang ui un uo',
  ch: 'a ai an ang ao e en eng i ong ou u ua uai uan uang ui un uo',
  sh: 'a ai an ang ao e ei en eng i ou u ua uai uan uang ui un uo',
  r: 'an ang ao e en eng i ong ou u ua uan ui un uo',
  z: 'a ai an ang ao e ei en eng i ong ou u uan ui un uo',
  c: 'a ai an ang ao e ei en eng i ong ou u uan ui un uo',
  s: 'a ai an ang ao e en eng i ong ou u uan ui un uo',
  y: 'a an ang ao e i in ing o ong ou u uan ue un',
  w: 'a ai an ang ei en eng o u',
}).flatMap(([ini, finals]) => finals.split(' ').map((fin) => ini + fin));

/** 音节拆成声母和韵母，零声母的声母是空串；不是音节的写法返回 null。 */
function split(py: string): [initial: string, final: string] | null {
  if (ZERO_FINALS.includes(py)) return ['', py];
  const ini = INITIALS.find((i) => py.startsWith(i));
  return ini !== undefined && FINALS.has(py.slice(ini.length)) ? [ini, py.slice(ini.length)] : null;
}

/** 布局文件里读出来的东西：左边是拼音，右边是它的键，先写的在前。 */
interface Layout {
  name: string;
  /** 零声母标识：几个首键，和 *（见 docs/shuangpin.md）；空的是没有，零声母全写在 syllables 里 */
  zero: string;
  initials: ReadonlyMap<string, readonly string[]>;
  finals: ReadonlyMap<string, readonly string[]>;
  syllables: ReadonlyMap<string, readonly string[]>;
}

/** 一个双拼方案。 */
export class Scheme {
  readonly name: string;
  /** 分号是不是编码（微软、搜狗、紫光的 ing）；不是的话，分号永远是标点 */
  readonly usesSemicolon: boolean;
  /** 打不出来的音节 */
  readonly missing: readonly string[];
  /** 一个编码对应几个音节的：[编码, 音节] */
  readonly shared: readonly (readonly [code: string, syllables: readonly string[]])[];
  private readonly layout: Layout;
  /** 按 * 规则照全拼打的零声母（ai、ou）里，和按键推出来的撞了的，以按键为准：en 在 r 上时 er 是 en，不是 er */
  private readonly taken: ReadonlySet<string>;
  /** 后面跟分号能成音节的键 */
  private readonly beforeSemicolon: ReadonlySet<string>;

  constructor(layout: Layout) {
    this.name = layout.name;
    this.layout = layout;
    const spelled = ZERO_FINALS.filter((f) => f.length === 2);
    // 每个音节的打法只算一遍：手机上打开引擎时，这里占的时间看得出来
    const derived = SYLLABLES.map((s) => [s, this.codes(s, false)] as const);
    this.taken = new Set(spelled.filter((f) => derived.some(([s, codes]) => s !== f && codes.includes(f))));
    const table = new Map<string, string[]>();
    const missing: string[] = [];
    for (const s of SYLLABLES) {
      const codes = this.codes(s);
      if (!codes.length) missing.push(s);
      for (const c of codes) table.set(c, [...(table.get(c) ?? []), s]);
    }
    this.missing = missing;
    this.shared = [...table].filter(([, sylls]) => sylls.length > 1);
    this.beforeSemicolon = new Set([...table.keys()].filter((c) => c[1] === ';').map((c) => c[0]!));
    this.usesSemicolon = this.beforeSemicolon.size > 0;
  }

  private keys(final: string): readonly string[] {
    const { finals } = this.layout;
    const own = finals.get(final);
    if (own) return own;
    // 没写的单字母韵母就是它自己；üe 只写了 ue、ve 中的一个时，两个都用它
    if (final.length === 1) return [final];
    return (final === 've' ? finals.get('ue') : final === 'ue' ? finals.get('ve') : undefined) ?? [];
  }

  private zeroCodes(final: string, spelled: boolean): string[] {
    const { zero } = this.layout;
    const keys = this.keys(final);
    const out: string[] = [];
    if (zero.includes('*')) {
      if (final.length === 1) out.push(...keys.map((k) => k + k));
      else {
        if (spelled && final.length === 2 && !this.taken.has(final)) out.push(final);
        out.push(...keys.map((k) => this.keys(final[0]!)[0]! + k));
      }
    }
    for (const z of zero) if (z !== '*') out.push(...keys.map((k) => z + k));
    return out;
  }

  /** 一个音节的全部打法，最常用的在前；打不出来、不认识的音节是空数组。 */
  codes(py: string, spelled = true): string[] {
    const parts = split(py);
    if (!parts) return [];
    const [ini, fin] = parts;
    const initials = [...(this.layout.initials.get(ini) ?? []), ...(ini.length === 1 ? [ini] : [])];
    const out = ini ? initials.flatMap((i) => this.keys(fin).map((f) => i + f)) : this.zeroCodes(fin, spelled);
    // 首键不能是分号：分号开头的是标点
    return [...new Set([...out, ...(this.layout.syllables.get(py) ?? [])])].filter((c) => c[0] !== ';');
  }

  /** 全拼音节（无调，ü 记 v）→ 两个键；打不出来、不认识的音节返回 null。 */
  encode(py: string): string | null {
    return this.codes(py)[0] ?? null;
  }

  /** 编码是 pair 的音节，有没有哪种打法是用 first 这个键开头的。内置的方案每个音节只有一种打法，自己写的布局可以有几种。 */
  canStart(pair: string, first: string): boolean {
    return SYLLABLES.some((s) => {
      const codes = this.codes(s);
      return codes.includes(pair) && codes.some((c) => c[0] === first);
    });
  }

  /** first 后面跟分号是不是合法的音节：微软双拼里是 bing ping ming ding ting ning ling jing qing xing ying。 */
  takesSemicolon(first: string): boolean {
    return this.beforeSemicolon.has(first);
  }
}

/** 布局文件里有写错的地方；说明里写着是第几行。 */
export class LayoutError extends RangeError {}

/** 读一份布局文件。有一行写错就抛 LayoutError，说明是第几行、错在哪。 */
export function parseLayout(text: string): Scheme {
  if (Array.from(text).length > MAX_LAYOUT_CHARS) throw new LayoutError(`布局太长了，最多 ${MAX_LAYOUT_CHARS} 个字符`);
  let name = '自定义';
  let zero = 'o';
  const initials = new Map<string, string[]>();
  const finals = new Map<string, string[]>();
  const syllables = new Map<string, string[]>();
  const add = (to: Map<string, string[]>, py: string, keys: string) => {
    const list = to.get(py) ?? [];
    if (!list.includes(keys)) list.push(keys);
    to.set(py, list);
  };

  text
    .replace(/^\ufeff/, '')
    .split(/\r\n?|\n/)
    .forEach((raw, i) => {
      const line = raw.trim();
      // 分节的标题只是给人看的，一行是什么看它自己
      if (!line || line.startsWith('#') || /^\[.*\]$/.test(line)) return;
      const bad = (why: string) => new LayoutError(`布局第 ${i + 1} 行“${line.slice(0, 40)}”：${why}`);
      const eq = line.indexOf('=');
      if (eq < 0) throw bad('没有等号，要写成“ang=h”这样');
      const left = line.slice(0, eq).trim().toLowerCase().replaceAll('ü', 'v');
      const right = line.slice(eq + 1).trim();
      if (left === '方案名称') {
        if (right) name = Array.from(right).slice(0, 20).join('');
        return;
      }
      const keys = right.toLowerCase();
      if (!left) {
        if (!/^[a-z*]*$/.test(keys)) throw bad('零声母标识只能是字母和 *');
        zero = keys; // 空的就是没有：零声母全写在音节里
        return;
      }
      if (!/^[a-z;]{1,2}$/.test(keys)) throw bad('等号右边要是一个或两个键，只能用字母和分号');
      if (keys.length === 1) {
        if (FINALS.has(left)) add(finals, left, keys);
        else if (!INITIALS.includes(left)) throw bad(`“${left}”不是声母也不是韵母`);
        else if (keys === ';') throw bad('分号只能当第二个键，不能当声母');
        else add(initials, left, keys);
        return;
      }
      const py = left.replace(/^([nl])ue$/, '$1ve').replace(/^([jqxy])v/, '$1u');
      if (!split(py)) throw bad(`“${left}”不是一个音节`);
      if (keys[0] === ';') throw bad('分号只能当第二个键');
      add(syllables, py, keys);
    });
  if (!initials.size && !finals.size && !syllables.size) throw new LayoutError('布局里一个键位都没有');
  return new Scheme({ name, zero, initials, finals, syllables });
}

/** 内置方案的布局文件，设置页拿它当自己写的底稿。 */
export function builtinLayout(id: BuiltinScheme): string {
  return readFileSync(new URL(`./layouts/${id}.txt`, import.meta.url), 'utf8');
}

const loaded = new Map<BuiltinScheme, Scheme>();

export function builtinScheme(id: BuiltinScheme): Scheme {
  let s = loaded.get(id);
  if (!s) loaded.set(id, (s = parseLayout(builtinLayout(id))));
  return s;
}

/** 微软双拼：默认的方案，词库的样本和评测也用它。 */
export const MSPY = builtinScheme('mspy');
