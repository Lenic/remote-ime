// 整句解码（docs/architecture.md 4.2）：照 librime poet.cc 的 BeamSearch 写，加上增量重算和锁定。
//
// - 词格：位置是音节序号；从 i 到 j 的边是两键编码 pairs[i..j) 查到的词，每条边最多 maxHomophones 个。
// - 每个位置按“最后一个词”各留一条最好的部分句子；从一个位置往后扩展时只取分数最高的 beam 条。
// - 一个词的分数 = 词库分数 - WORD_COST。词库有用户学到的词间搭配时（Lexicon.pairBonus），
//   再加上“前一个词之后是这个词”的加分。这里不看上下文，哪一句通顺由小模型挑（docs/architecture.md 4.8）。
// - 增量：位置 p 的结果只依赖 p 之前的编码，所以段尾加键只算新位置，中间改动从改动处往右重算。
// - 整段正好是词库里的一个词时直接用它：librime 造句时不用“一个词盖住整串”的边，那边整串是词时另有短语候选，
//   我们没有，照搬的话单独打一个词只能靠短词和单字拼。
// - 锁定：一段 [start, end) 固定成某段文字，搜索里经过这段的边只能是它本身，所以重新转换时锁定的字不变。
//   引擎只管“哪些位置固定成什么字”，锁定词的分组、锁定顺序和撤销由段状态机管。
// - 手机上按偏的键（docs/architecture.md 4.9）：一个音节可以带几种编码（spelling.ts），查词时几种都查，改过的扣分，
//   拼接和挑选照旧。不带的时候和以前完全一样。
// - 不合法的两键（比如 fq）找不到任何字：这个音节原样显示两个字母，也不算“前一个词”。

import type { AlsoKeys, Spelling } from './spelling.ts';
import type { Entry, Lexicon } from './sysdict.ts';

import { addSyllable, NO_SYLLABLES } from './prefixes.ts';
import { spellingsOf } from './spelling.ts';
import { UNKNOWN_WORD_WEIGHT } from './sysdict.ts';

export interface DecoderOptions {
  /** 每条边最多取几个同音词，默认 8 */
  maxHomophones: number;
  /** 每个位置往后扩展时取分数最高的几条，默认 7：再多也不会更准 */
  beam: number;
}

const DEFAULT_DECODER_OPTIONS: Readonly<DecoderOptions> = { maxHomophones: 8, beam: 7 };

/**
 * 每个词扣这么多分，词越少的分法越占便宜；不扣的话，学过几次的单字加了分，整句会拆成一个个单字。
 * 公开语料上 6 最好。
 */
const WORD_COST = 6;

/** 候选要能翻到词库里的每个字、每个同音词，查词时不限个数（一个音最多八百多个字）。 */
const ALL_ENTRIES = 1_000_000;
/**
 * 一个音有几百个字，每个都打全分太慢：先只看词频粗打一遍分，最好的这么多个再打全分，其余的按粗打的分排在后面。
 * 光标左移时，全分多算右边的编码；打字时，全分多看前面的几条部分句子，粗分只看最好的一条。
 */
export const FULL_SCORE_CHARS = 16;

/** 打字时往后猜的词：最多从光标左边几个音节猜起，每个起点取几个词来打分。 */
const GUESS_TYPED_SYLLABLES = 4;
const GUESS_WORDS = 30;
/** 找备选整句时，每个位置留分数最高的几条部分句子。 */
const WIDE_BEAM = 32;

/** 手机说的“不像多少”乘上它，就是改一个键要扣的分。模拟的落点上调出来的（pnpm eval --touch）。 */
const TOUCH_WEIGHT = 4.2;
/** 一个词里几个音节的猜法乘起来，最多留最像的这么多种去查。 */
const MAX_COMBOS = 12;

/** 不合法两键原样显示时的分数：比任何词都低得多，有别的路就不走它。 */
const RAW_PAIR_WEIGHT = -100;

/** 固定的一段：[start, end) 这几个音节必须是 text，text 的字数等于音节数。 */
export interface Lock {
  start: number;
  end: number;
  text: string;
}

export interface Word {
  text: string;
  start: number;
  end: number;
  /** 不合法两键原样显示的字母 */
  raw?: true;
  /** 改过按偏的键时，实际用的是哪几个两键；照按的没有 */
  pairs?: readonly string[];
}

export interface Decoded {
  /** 整句文字 */
  text: string;
  /** 每个音节显示的文字：汉字一个字，不合法的两键是那两个字母 */
  units: string[];
  /** 分词：每个词的起止音节 */
  words: Word[];
  weight: number;
}

/** guess：打字时往后猜的词，比打出来的音节长 */
export type CandidateKind = 'longest' | 'word' | 'char' | 'guess';

export interface Candidate {
  text: string;
  /** 选中后占的音节 [start, end) */
  start: number;
  end: number;
  /** 以它开头、把候选范围剩下的编码整段解码的最好分数 */
  score: number;
  kind: CandidateKind;
  /** 占的那几个音节实际用的两键，和照按的不同时才有 */
  pairs?: readonly string[];
  /** guess：还没打的那几个音节的两键，选中后接在光标处；end 算上它们 */
  rest?: readonly string[];
}

interface Line {
  prev: Line | null;
  word: string;
  start: number;
  end: number;
  weight: number;
  raw: boolean;
  pairs?: readonly string[] | undefined;
  /** 起点用：搭配加分时当作“前一个词”的词（候选打分时是候选本身）；段开头没有 */
  tail?: string;
}

/** 段里的一个音节：照按的两键，按偏时还可能是哪几种。 */
interface Code {
  pair: string;
  /** 合法的几种编码；没带落点的是 null，只按 pair 查 */
  spellings: readonly Spelling[] | null;
  /** 缓存用的名字：编码和差多少都一样才一样 */
  id: string;
}

/** 一串音节的一种猜法。 */
interface Combo {
  pairs: readonly string[];
  cost: number;
  /** 每种读音的编号（prefixes.ts） */
  states: readonly number[];
}

type State = Map<string, Line>;
type Tops = (i: number) => readonly Line[] | null;

/** 词格里按整段文字去重的部分句子（alternatives 用）。 */
interface WideLine extends Line {
  prev: WideLine | null;
  /** 从段开头到这里的文字 */
  text: string;
}

const WIDE_START: WideLine = { prev: null, word: '', start: 0, end: 0, weight: 0, raw: false, text: '' };

const START: Line = { prev: null, word: '', start: 0, end: 0, weight: 0, raw: false };

/** 照按的就是一个自造词。 */
const isOwnWord = (e: Entry) => !!e.made && !e.pairs;

const byScore = (a: Candidate, b: Candidate): number => b.score - a.score;

function charCount(s: string): number {
  return Array.from(s).length;
}

/** 一个音节缓存用的名字；没带落点的就是两键本身。 */
export function codeId(pair: string, also?: AlsoKeys): string {
  return also ? `${pair}(${also.map((a) => (a ?? []).map((k) => k.key + k.cost).join()).join('/')})` : pair;
}

export class SentenceDecoder {
  private readonly lexicon: Lexicon;
  private readonly opts: DecoderOptions;

  private codes: Code[] = [];
  private spans: Lock[] = [];

  /** tops[p]：到位置 p 的部分句子里分数最高的 beam 条；tops[0..valid] 已算好 */
  private tops: (readonly Line[] | null)[] = [[START]];
  private valid = 0;
  /** wide[p]：到位置 p 的部分句子里分数最高的 WIDE_BEAM 条，文字各不相同；wide[0..length) 已算好 */
  private wide: WideLine[][] = [[WIDE_START]];
  private version = 0;
  private cached: { version: number; result: Decoded } | null = null;
  private cachedTyped: { version: number; result: Decoded | null } | null = null;
  private cachedWide: { version: number; result: readonly Decoded[] } | null = null;
  /** 从 sentences() 里另挑的一句；内容一变就不算了 */
  private preferred: { version: number; result: Decoded } | null = null;
  private readonly edgeCache = new Map<string, readonly Entry[]>();
  private readonly comboCache = new Map<string, readonly Combo[]>();

  constructor(lexicon: Lexicon, opts: Partial<DecoderOptions> = {}) {
    this.lexicon = lexicon;
    this.opts = { ...DEFAULT_DECODER_OPTIONS, ...opts };
  }

  /** 段里照按的两键编码，一个音节一项。 */
  get pairs(): readonly string[] {
    return this.typed(0, this.codes.length);
  }

  /** 每个音节的名字（codeId），一个音节一项；没带落点的就是两键。 */
  get ids(): readonly string[] {
    return this.codes.map((c) => c.id);
  }

  private code(pair: string, also?: AlsoKeys): Code {
    return { pair, spellings: also ? spellingsOf(pair, also, this.lexicon.pairs) : null, id: codeId(pair, also) };
  }

  /** 照按的两键。 */
  private typed(start: number, end: number): string[] {
    return this.codes.slice(start, end).map((c) => c.pair);
  }

  /** 现在显示的这一句，每个音节用的是哪两个键：改过的是改好以后的。 */
  shownPairs(): readonly string[] {
    const out = this.typed(0, this.codes.length);
    for (const w of this.decode().words) w.pairs?.forEach((p, k) => (out[w.start + k] = p));
    return out;
  }

  get locks(): readonly Lock[] {
    return this.spans;
  }

  // ---------- 编辑 ----------

  private invalidate(from: number): void {
    this.version++;
    if (from < this.valid) this.valid = from;
    this.tops.length = this.valid + 1;
    if (this.wide.length > from + 1) this.wide.length = from + 1;
  }

  private checkPos(pos: number, max: number): void {
    if (!Number.isInteger(pos) || pos < 0 || pos > max) throw new RangeError(`位置 ${pos} 超出 0..${max}`);
  }

  /** 在段尾加一个音节；also 是两个键各自还可能是什么。 */
  push(pair: string, also?: AlsoKeys): void {
    this.codes.push(this.code(pair, also));
    this.version++;
  }

  /** 在 pos 处插入一个音节；跨过 pos 的锁定段解除，右边的锁定段跟着右移。 */
  insert(pos: number, pair: string, also?: AlsoKeys): void {
    this.checkPos(pos, this.codes.length);
    this.codes.splice(pos, 0, this.code(pair, also));
    const from = this.dropLock((s) => s.start < pos && pos < s.end, pos);
    this.spans = this.spans.map((s) => (s.start >= pos ? { ...s, start: s.start + 1, end: s.end + 1 } : s));
    this.invalidate(from);
  }

  /** 删掉 pos 处的音节；包含它的锁定段解除，右边的锁定段跟着左移。 */
  remove(pos: number): void {
    this.checkPos(pos, this.codes.length - 1);
    this.codes.splice(pos, 1);
    const from = this.dropLock((s) => s.start <= pos && pos < s.end, pos);
    this.spans = this.spans.map((s) => (s.start > pos ? { ...s, start: s.start - 1, end: s.end - 1 } : s));
    this.invalidate(from);
  }

  /** 去掉 hit 的锁定段，返回要从哪里重算：锁着的时候这一段中间的位置都算成走不通，所以从它的开头算起。 */
  private dropLock(hit: (s: Lock) => boolean, pos: number): number {
    const from = Math.min(pos, ...this.spans.filter(hit).map((s) => s.start));
    this.spans = this.spans.filter((s) => !hit(s));
    return from;
  }

  /** 删掉段尾的音节。 */
  pop(): void {
    if (this.codes.length > 0) this.remove(this.codes.length - 1);
  }

  /** 把 [start, end) 固定成 text；和它重叠的旧锁定段解除。 */
  lock(span: Lock): void {
    const { start, end, text } = span;
    this.checkPos(start, this.codes.length - 1);
    this.checkPos(end, this.codes.length);
    if (end <= start) throw new RangeError(`锁定范围为空：${start}..${end}`);
    if (charCount(text) !== end - start)
      throw new RangeError(`锁定的“${text}”有 ${charCount(text)} 个字，范围是 ${end - start} 个音节`);
    const from = this.dropLock((s) => s.end > start && s.start < end, start);
    this.spans.push({ start, end, text });
    this.spans.sort((a, b) => a.start - b.start);
    this.invalidate(from);
  }

  /** 解除从 start 开始的锁定段。 */
  unlock(start: number): void {
    const before = this.spans.length;
    this.spans = this.spans.filter((s) => s.start !== start);
    if (this.spans.length !== before) this.invalidate(start);
  }

  /**
   * 词库变了（比如 M-S-d 删了一个词）：丢掉查词缓存，整段重算。
   * 词库自己的缓存由词库负责。
   */
  refreshLexicon(): void {
    this.edgeCache.clear();
    this.comboCache.clear();
    this.invalidate(0);
  }

  // ---------- 词格 ----------

  private remember<T>(cache: Map<string, T>, key: string, make: () => T): T {
    let v = cache.get(key);
    if (v === undefined) {
      v = make();
      cache.set(key, v);
      if (cache.size > 20000) cache.delete(cache.keys().next().value!);
    }
    return v;
  }

  /** 照这几个两键查词。 */
  private lookup(pairs: readonly string[], limit: number): readonly Entry[] {
    return this.remember(this.edgeCache, `${pairs.join('')}#${limit}`, () => this.lexicon.lookup(pairs, limit));
  }

  /** 从 i 到 j 的编码按几种猜法查词，同一个词留分数高的。没带落点时就是照按的查。 */
  private lookupAny(i: number, j: number, limit: number): readonly Entry[] {
    const codes = this.codes.slice(i, j);
    if (!codes.some((c) => c.spellings)) return this.lookup(this.typed(i, j), limit);
    const typed = this.typed(i, j).join('');
    return this.remember(this.edgeCache, `${codes.map((c) => c.id).join(' ')}#${limit}`, () => {
      const best = new Map<string, Entry>();
      for (const { pairs, cost } of this.combos(i, j)) {
        for (const e of this.lookup(pairs, limit)) {
          const weight = e.weight - TOUCH_WEIGHT * cost;
          if ((best.get(e.text)?.weight ?? -Infinity) < weight)
            best.set(e.text, pairs.join('') === typed ? e : { ...e, weight, pairs });
        }
      }
      return [...best.values()].sort((a, b) => b.weight - a.weight).slice(0, limit);
    });
  }

  /** 从 i 到 j 的几种猜法，最像的在前。在前一个音节留下的上面接着猜，没有词这样开头的当场去掉。 */
  private combos(i: number, j: number): readonly Combo[] {
    const key = this.codes
      .slice(i, j)
      .map((c) => c.id)
      .join(' ');
    return this.remember(this.comboCache, key, () => {
      const { pair, spellings } = this.codes[j - 1]!;
      const before = j - 1 > i ? this.combos(i, j - 1) : [{ pairs: [], cost: 0, states: [NO_SYLLABLES] }];
      const out: Combo[] = [];
      for (const b of before) {
        for (const s of spellings ?? [{ pair, cost: 0 }]) {
          const syllables = this.lexicon.pairs.syllables(s.pair) ?? [];
          let states = b.states.flatMap((state) => syllables.map((x) => addSyllable(state, x)));
          if (j - i > 1 && this.lexicon.begins) states = states.filter((x) => this.lexicon.begins!(x));
          if (states.length) out.push({ pairs: [...b.pairs, s.pair], cost: b.cost + s.cost, states });
        }
      }
      return out.sort((a, b) => a.cost - b.cost).slice(0, MAX_COMBOS);
    });
  }

  /** 从 i 到 j 的边上的词；spans 是要遵守的锁定段。给了 exact 就只照它查。 */
  private edges(i: number, j: number, spans: readonly Lock[], exact?: readonly string[]): readonly Entry[] {
    for (const s of spans) {
      if (s.end <= i || s.start >= j) continue;
      if (s.start !== i || s.end !== j) return [];
      const hit = this.lookup(this.typed(i, j), 64).find((e) => e.text === s.text);
      return [{ text: s.text, weight: hit ? hit.weight : UNKNOWN_WORD_WEIGHT }];
    }
    const { maxHomophones } = this.opts;
    return exact ? this.lookup(exact.slice(i, j), maxHomophones) : this.lookupAny(i, j, maxHomophones);
  }

  private isRaw(i: number, j: number, spans: readonly Lock[], exact?: readonly string[]): boolean {
    if (j !== i + 1 || this.lexicon.pairs.has(exact?.[i] ?? this.codes[i]!.pair)) return false;
    return !spans.some((s) => s.start <= i && i < s.end);
  }

  /** 搭配加分里接在 line 后面的词的“前一个词”：原样字母和段开头都算没有。 */
  private static prevWord(line: Line): string {
    if (line.raw) return '';
    return line.word || line.tail || '';
  }

  /** line 后面接上 e 以后的分数。 */
  private extend(line: Line, e: Entry): number {
    return line.weight + e.weight - WORD_COST + this.pairBonus(SentenceDecoder.prevWord(line), e.text);
  }

  private pairBonus(prev: string, word: string): number {
    return this.lexicon.pairBonus?.(prev, word) ?? 0;
  }

  private static topOf(state: State, k: number): Line[] {
    return [...state.values()].sort((a, b) => b.weight - a.weight).slice(0, k);
  }

  /**
   * 到位置 j 的各条部分句子，按最后一个词各留最好的一条。
   * tops(i) 给出位置 i 的前 beam 条；从 wholeFrom 起的词盖住整段，其中有用户自造词时只看自造词
   * （设计选择：你改字造出来的人名，单独打时不该又变回同音的常用词）；改过按偏的键才对上的自造词不算。
   * 给了 exact 就只照这些两键查（一个音节一项），不猜按偏的键。
   */
  private stateAt(
    j: number,
    from: number,
    tops: Tops,
    spans: readonly Lock[],
    { wholeFrom = -1, exact }: { wholeFrom?: number; exact?: readonly string[] } = {},
  ): State {
    const st: State = new Map();
    const lo = Math.max(from, j - this.lexicon.maxSyllables);
    for (let i = j - 1; i >= lo; i--) {
      const lines = tops(i);
      if (!lines || lines.length === 0) continue;
      if (this.isRaw(i, j, spans, exact)) {
        // 不合法的两键：每条部分句子原样接上两个字母；按偏的，下面还有别的猜法
        const word = exact?.[i] ?? this.codes[i]!.pair;
        for (const line of lines) {
          const weight = line.weight + RAW_PAIR_WEIGHT;
          const key = '\u0000' + word;
          const cur = st.get(key);
          if (!cur || cur.weight < weight) st.set(key, { prev: line, word, start: i, end: j, weight, raw: true });
        }
      }
      let entries = this.edges(i, j, spans, exact);
      if (i === wholeFrom && entries.some(isOwnWord)) entries = entries.filter(isOwnWord);
      if (entries.length === 0) continue;
      for (const line of lines) {
        for (const e of entries) {
          const weight = this.extend(line, e);
          const cur = st.get(e.text);
          if (!cur || cur.weight < weight)
            st.set(e.text, { prev: line, word: e.text, start: i, end: j, weight, raw: false, pairs: e.pairs });
        }
      }
    }
    return st;
  }

  private ensureStates(): void {
    const n = this.codes.length;
    const tops: Tops = (i) => this.tops[i] ?? null;
    for (let j = this.valid + 1; j <= n; j++) {
      const st = this.stateAt(j, 0, tops, this.spans);
      this.tops[j] = st.size ? SentenceDecoder.topOf(st, this.opts.beam) : null;
    }
    this.valid = n;
  }

  private static toDecoded(line: Line | null): Decoded {
    const words: Word[] = [];
    for (let l = line; l && l.word; l = l.prev) {
      const { word: text, start, end, pairs } = l;
      words.unshift({ text, start, end, ...(l.raw ? { raw: true as const } : {}), ...(pairs ? { pairs } : {}) });
    }
    const units: string[] = [];
    for (const w of words) {
      if (w.raw) units.push(w.text);
      else units.push(...Array.from(w.text));
    }
    return { text: units.join(''), units, words, weight: line ? line.weight : 0 };
  }

  /** 整段转成的一句：分数最高的，或者 prefer() 指定的。没改动时直接返回上次的结果。 */
  decode(): Decoded {
    return this.preferred?.version === this.version ? this.preferred.result : this.best();
  }

  /** 从 sentences() 里另挑一句当 decode() 的结果，候选也照它出；编码、锁定一变就失效。null 是不挑了。 */
  prefer(sentence: Decoded | null): void {
    this.preferred = sentence && { version: this.version, result: sentence };
  }

  /** 分数最高的一句。 */
  private best(): Decoded {
    if (this.cached && this.cached.version === this.version) return this.cached.result;
    const result = this.decodeUncached();
    this.cached = { version: this.version, result };
    return result;
  }

  private decodeUncached(): Decoded {
    const n = this.codes.length;
    if (n === 0) return { text: '', units: [], words: [], weight: 0 };
    this.ensureStates();
    const tops: Tops = (i) => this.tops[i] ?? null;
    const fin = this.stateAt(n, 0, tops, this.spans, { wholeFrom: 0 });
    let best: Line | null = null;
    for (const l of fin.values()) if (!best || l.weight > best.weight) best = l;
    return SentenceDecoder.toDecoded(best);
  }

  // ---------- 备选整句（docs/architecture.md 4.7） ----------

  /**
   * 到位置 j 的部分句子，文字相同的只留分数最高的那种分法，好的在前。
   * 和 stateAt 不同：那边最后一个词相同的只留一条，前面有不同写法的都丢了，找不出“只有前面一个词不同”的整句。
   */
  private wideAt(j: number, whole = false): WideLine[] {
    const best = new Map<string, WideLine>();
    const put = (l: WideLine) => {
      const cur = best.get(l.text);
      if (!cur || cur.weight < l.weight) best.set(l.text, l);
    };
    for (let i = j - 1; i >= Math.max(0, j - this.lexicon.maxSyllables); i--) {
      const lines = this.wide[i]!;
      if (!lines.length) continue;
      const common = { start: i, end: j };
      if (this.isRaw(i, j, this.spans)) {
        const word = this.codes[i]!.pair;
        for (const l of lines)
          put({ ...common, prev: l, word, raw: true, weight: l.weight + RAW_PAIR_WEIGHT, text: l.text + word });
      }
      let entries = this.edges(i, j, this.spans);
      if (whole && i === 0 && entries.some(isOwnWord)) entries = entries.filter(isOwnWord);
      if (entries.length === 0) continue;
      for (const l of lines)
        for (const e of entries)
          put({
            ...common,
            prev: l,
            word: e.text,
            raw: false,
            weight: this.extend(l, e),
            text: l.text + e.text,
            pairs: e.pairs,
          });
    }
    return [...best.values()].sort((a, b) => b.weight - a.weight).slice(0, WIDE_BEAM);
  }

  /**
   * 除了 decode() 的那一句，还有哪些整句分数也高：比它低不过 maxGap 的，好的在前。锁定的字和它一样。
   * 前面位置的结果留着，所以段尾加一个音节只多算两个位置。
   */
  alternatives(maxGap: number): readonly Decoded[] {
    const first = this.decode();
    return this.wideAll().filter((d) => d.text !== first.text && first.weight - d.weight <= maxGap);
  }

  /** 分数最高的 limit 种整句，文字各不相同，好的在前；最好的那句一定在里面。 */
  sentences(limit: number): readonly Decoded[] {
    if (this.codes.length === 0) return [];
    const best = this.best();
    const others = this.wideAll().filter((d) => d.text !== best.text);
    return [best, ...others.slice(0, limit - 1)].sort((a, b) => b.weight - a.weight);
  }

  /** 一句里的词你自己用得比一般人多多少，加起来（Lexicon.ownUse）。 */
  ownUse(sentence: Decoded): number {
    return sentence.words.reduce((sum, w) => sum + (w.raw ? 0 : this.wordOwnUse(w)), 0);
  }

  /** 一个词或一个候选，和 ownUse() 一样。 */
  wordOwnUse({
    text,
    start,
    end,
    rest = [],
    pairs,
  }: Pick<Candidate, 'text' | 'start' | 'end' | 'rest' | 'pairs'>): number {
    return this.lexicon.ownUse?.([...(pairs ?? this.typed(start, end)), ...rest], text) ?? 0;
  }

  private wideAll(): readonly Decoded[] {
    const n = this.codes.length;
    if (n === 0) return [];
    if (this.cachedWide?.version === this.version) return this.cachedWide.result;
    for (let j = this.wide.length; j < n; j++) this.wide[j] = this.wideAt(j);
    const result = this.wideAt(n, true).map((l) => SentenceDecoder.toDecoded(l));
    this.cachedWide = { version: this.version, result };
    return result;
  }

  // ---------- 候选条（docs/architecture.md 4.3） ----------

  /**
   * 光标在第 cursor 个音节前时，候选范围的右端：下一个开头在光标右边的锁定段（不越过它），没有就到段尾。
   * 光标停在某个锁定段开头时，这一段本身也在范围里，可以重新选；光标在锁定段中间时，它右边的部分也在范围里。
   */
  candidateEnd(cursor: number): number {
    for (const s of this.spans) if (s.start > cursor) return s.start;
    return this.codes.length;
  }

  /** 只照 exact 这些两键，从 from 到 to 最好的接法，前一个词是 tail（搭配加分用）。 */
  private bestWithin(
    from: number,
    to: number,
    tail: string,
    spans: readonly Lock[],
    exact: readonly string[],
    wholeFrom = -1,
  ): Line | null {
    const local: (readonly Line[] | null)[] = [];
    local[from] = [{ ...START, start: from, end: from, tail }];
    const tops: Tops = (i) => local[i] ?? null;
    for (let j = from + 1; j <= to; j++) {
      const st = this.stateAt(j, from, tops, spans, { exact, wholeFrom: j === to ? wholeFrom : -1 });
      local[j] = st.size ? SentenceDecoder.topOf(st, this.opts.beam) : null;
    }
    return local[to]?.[0] ?? null;
  }

  /** 一个按偏的键都不改的整句，锁定的照旧；没带落点，或者照按的里有不合法的两键，就没有。 */
  typedSentence(): Decoded | null {
    const n = this.codes.length;
    if (!this.codes.some((c) => c.spellings && c.spellings.length > 1)) return null;
    if (this.cachedTyped?.version === this.version) return this.cachedTyped.result;
    const line = this.bestWithin(0, n, '', this.spans, this.typed(0, n), 0);
    const d = SentenceDecoder.toDecoded(line);
    const result = line && !d.words.some((w) => w.raw) ? d : null;
    this.cachedTyped = { version: this.version, result };
    return result;
  }

  /** [start, end) 照按的是什么，不改按偏的键；前一个词还是现在显示的那个。 */
  asTyped(start: number, end: number): readonly Word[] {
    const before = this.decode().words.find((w) => w.end === start && !w.raw);
    const line = this.bestWithin(start, end, before?.text ?? '', [], this.typed(0, this.codes.length));
    return SentenceDecoder.toDecoded(line).words;
  }

  /** [start, end) 显示时用的两键，和照按的不同才有。 */
  private corrected(shown: readonly string[], start: number, end: number): { pairs?: readonly string[] } {
    const pairs = shown.slice(start, end);
    return pairs.some((p, k) => p !== this.codes[start + k]!.pair) ? { pairs } : {};
  }

  /** 改过的键一共扣了多少分。 */
  private correctionCost(shown: readonly string[], start: number, end: number): number {
    let cost = 0;
    for (let i = start; i < end; i++) cost += this.codes[i]!.spellings?.find((s) => s.pair === shown[i])?.cost ?? 0;
    return TOUCH_WEIGHT * cost;
  }

  /**
   * 光标在第 cursor 个音节前时的候选，已排好序：第一个是从光标开始能查到的最长的词（同长取分数高的），
   * 其余的词和单字各按分数排。分数 = 以它开头、把候选范围剩下的编码整段解码的最好结果，
   * 左边只看前一个词（搭配加分），不看范围右边。
   * 范围里的锁定段在打分时不算，因为选中候选会改掉它们。
   * 按偏的键改过的，照改好以后的编码出候选，不再猜别的：要照按的，改法那一行的第一个就是。
   */
  candidates(cursor: number, end = this.candidateEnd(cursor)): Candidate[] {
    const n = this.codes.length;
    this.checkPos(cursor, n);
    this.checkPos(end, n);
    if (cursor >= end) return [];
    const cur = this.decode();
    // 搭配加分的“前一个词”：当前分词里正好在光标处结束的词；光标在词中间或段首时没有
    const before = cur.words.find((w) => w.end === cursor && !w.raw);
    const prevText = before && cursor > 0 ? before.text : '';
    const spans = this.spans.filter((s) => s.end <= cursor || s.start >= end);
    const exact = this.shownPairs();
    const used = (from: number, to: number) => this.corrected(exact, from, to);
    const scored: Candidate[] = [];
    let restChars: Candidate[] = [];
    let longestLen = 0;
    for (let len = end - cursor; len >= 1; len--) {
      if (exact.slice(cursor, cursor + len).some((p) => !this.lexicon.pairs.has(p))) continue;
      const entries = this.lookup(exact.slice(cursor, cursor + len), ALL_ENTRIES);
      if (entries.length === 0) continue;
      if (!longestLen) longestLen = len;
      const isEnd = cursor + len === end;
      // 先只看左边
      let own = entries.map((e): Candidate => {
        const score = e.weight - WORD_COST + this.pairBonus(prevText, e.text);
        const kind = len === 1 ? 'char' : 'word';
        return { text: e.text, start: cursor, end: cursor + len, score, kind, ...used(cursor, cursor + len) };
      });
      if (len === 1 && !isEnd && own.length > FULL_SCORE_CHARS) {
        own.sort(byScore);
        restChars = own.slice(FULL_SCORE_CHARS);
        own = own.slice(0, FULL_SCORE_CHARS);
      }
      for (const c of own) {
        const rest = c.end < end ? (this.bestWithin(c.end, end, c.text, spans, exact)?.weight ?? -1e9) : 0;
        scored.push({ ...c, score: c.score + rest });
      }
    }
    if (!longestLen) return [];
    let longest: Candidate | undefined;
    for (const c of scored) if (c.end - c.start === longestLen && (!longest || c.score > longest.score)) longest = c;
    const others = scored.filter((c) => c !== longest);
    const words = others.filter((c) => c.kind === 'word').sort(byScore);
    const chars = others.filter((c) => c.kind === 'char').sort(byScore);
    return [{ ...longest!, kind: 'longest' }, ...words, ...chars, ...restChars];
  }

  /**
   * 打字时光标左边的候选（需求第 6 节），光标在第 at 个音节后面；词在前、单字在后，各按分数排：
   * - 以光标结尾、不越过上一个锁定段的词和单字。分数 = 前面最好的一句接上它的整句分数，
   *   词格里每个位置的前几条部分句子已经算好，只多算最后这一步。和现在显示的一样的不出，它已经在段里了。
   * - 这样的词不够 slots 个时，用往后猜的词补：以光标左边几个音节开头、比它们长的词。
   *   guesses 是最多给几个，比要补的多是为了让小模型从里面挑。
   * 光标右边还有音节时不看它们。
   */
  typedCandidates(at: number, slots: number, guesses = slots): Candidate[] {
    this.checkPos(at, this.codes.length);
    const cur = this.decode();
    const n = at;
    // 光标在一个锁定段中间时，它左边那半也算锁定的
    const from = Math.max(0, ...this.spans.filter((s) => s.start < at).map((s) => Math.min(s.end, at)));
    const words: Candidate[] = [];
    let chars: Candidate[] = [];
    let restChars: Candidate[] = [];
    const guessed: Candidate[] = [];
    const exact = this.shownPairs();
    // tops 里前面几个音节改过的已经扣了分，这几个也要扣，不然短的词吃亏
    const score = (i: number, e: Entry, lines = this.tops[i]!) =>
      Math.max(...lines.map((l) => this.extend(l, e))) - this.correctionCost(exact, i, n);
    /** 从光标往左 max 个音节以内、能接在前面的起点；碰到不合法的两键就停 */
    const starts = (max: number) => {
      const out: number[] = [];
      for (let i = n - 1; i >= Math.max(from, n - max) && this.lexicon.pairs.has(exact[i]!); i--)
        if (this.tops[i]?.length) out.push(i);
      return out;
    };
    for (const i of starts(this.lexicon.maxSyllables)) {
      const shown = cur.units.slice(i, n).join('');
      const used = this.corrected(exact, i, n);
      const entries = this.lookup(exact.slice(i, n), ALL_ENTRIES).filter((e) => e.text !== shown);
      if (i < n - 1) {
        for (const e of entries)
          words.push({ text: e.text, start: i, end: n, score: score(i, e), kind: 'word', ...used });
        continue;
      }
      const best = this.tops[i]!.slice(0, 1);
      const rough = entries.map((e) => ({ e, score: score(i, e, best) })).sort((a, b) => b.score - a.score);
      const all = rough.map((r): Candidate => ({
        text: r.e.text,
        start: i,
        end: n,
        score: r.score,
        kind: 'char',
        ...used,
      }));
      chars = all.slice(0, FULL_SCORE_CHARS).map((c, k) => ({ ...c, score: score(i, rough[k]!.e) }));
      restChars = all.slice(FULL_SCORE_CHARS);
    }
    if (words.length < slots && this.lexicon.complete) {
      for (const i of starts(GUESS_TYPED_SYLLABLES)) {
        for (const e of this.lexicon.complete(exact.slice(i, n), GUESS_WORDS)) {
          guessed.push({
            text: e.text,
            start: i,
            end: n + e.rest.length,
            rest: e.rest,
            kind: 'guess',
            score: score(i, e),
            ...this.corrected(exact, i, n),
          });
        }
      }
    }
    return [
      ...words.sort(byScore),
      ...guessed.sort(byScore).slice(0, Math.max(0, guesses - words.length)),
      ...chars.sort(byScore),
      ...restChars,
    ];
  }
}
