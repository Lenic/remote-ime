// 整句解码（docs/architecture.md 4.2）：照 librime poet.cc 的 BeamSearch 写，加上增量重算和锁定。
//
// - 词格：位置是音节序号；从 i 到 j 的边是两键编码 pairs[i..j) 查到的词，每条边最多 maxHomophones 个。
// - 每个位置按“最后一个词”各留一条最好的部分句子；从一个位置往后扩展时只取分数最高的 beam 条。
// - 一个词的分数 = 词库分数 + 语法模型按“前面的词 + 这个词”查到的分数；最后一个词用句尾分数。
//   段开头的第一个词用左侧上下文（光标前文字，只留汉字）。
//   词库有用户学到的词间搭配时（Lexicon.pairBonus），再加上“前一个词之后是这个词”的加分。
// - 增量：位置 p 的结果只依赖 p 之前的编码，所以段尾加键只算新位置，中间改动从改动处往右重算。
//   句尾分数只在最后单独算，不写进缓存，这样加键时前面的结果不用重算。
// - 整段正好是词库里的一个词时直接用它：librime 造句时不用“一个词盖住整串”的边，那边整串是词时另有短语候选，
//   我们没有，照搬的话单独打一个词只能靠短词和单字拼。
// - 锁定：一段 [start, end) 固定成某段文字，搜索里经过这段的边只能是它本身，所以重新转换时锁定的字不变。
//   引擎只管“哪些位置固定成什么字”，锁定词的分组、锁定顺序和撤销由段状态机管。
// - 不合法的两键（比如 fq）找不到任何字：这个音节原样显示两个字母，不参与语法打分，也不当上下文。

import type { Grammar } from './gram.ts';
import type { Entry, Lexicon } from './sysdict.ts';

import { hanziContext } from './context.ts';
import { UNKNOWN_WORD_WEIGHT } from './sysdict.ts';

export interface DecoderOptions {
  /** 每条边最多取几个同音词，默认 8 */
  maxHomophones: number;
  /** 每个位置往后扩展时取分数最高的几条，默认 7（第 0 步：3 条和 7 条只差 2 句，16 条和 7 条一样） */
  beam: number;
}

export const DEFAULT_DECODER_OPTIONS: Readonly<DecoderOptions> = { maxHomophones: 8, beam: 7 };

/** 候选要能翻到词库里的每个字、每个同音词，查词时不限个数（一个音最多八百多个字）。 */
const ALL_ENTRIES = 1_000_000;
/**
 * 一个音有几百个字，每个都打全分太慢：先粗打一遍分（词频加上左侧上下文），最好的这么多个再打全分，
 * 其余的按粗打的分排在后面。光标左移时，全分多算右边的编码；打字时，全分多看前面的几条部分句子，粗分只看最好的一条。
 */
export const FULL_SCORE_CHARS = 16;

/** 打字时往后猜的词：最多从光标左边几个音节猜起，每个起点取几个词来打分。 */
export const GUESS_TYPED_SYLLABLES = 4;
export const GUESS_WORDS = 30;
/**
 * 往后猜时语法模型分数的权重。读音还没打出来，候选之间差得远，照整句的权重算，
 * 少见的固定搭配会压过常用词：三份语料上，锁定后只打一个音节，前三个里猜中的比例从 0（不看上下文）到 1 之间，
 * 0.3 最高或并列最高。
 */
export const GUESS_GRAMMAR_WEIGHT = 0.3;

/** 找备选整句时，每个位置留分数最高的几条部分句子。 */
export const WIDE_BEAM = 16;

/** 不合法两键原样显示时的分数：比任何词都低得多，有别的路就不走它。 */
export const RAW_PAIR_WEIGHT = -100;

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
  /** 以它开头、把候选范围剩下的编码整段解码的最好分数（含左侧上下文） */
  score: number;
  kind: CandidateKind;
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
  /** 起点用：搭配加分时当作“前一个词”的词（候选打分时是候选本身）；段开头没有 */
  tail?: string;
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

const byScore = (a: Candidate, b: Candidate): number => b.score - a.score;

function charCount(s: string): number {
  return Array.from(s).length;
}

export class SentenceDecoder {
  private readonly lexicon: Lexicon;
  private readonly grammar: Grammar;
  private readonly opts: DecoderOptions;

  private codes: string[] = [];
  private spans: Lock[] = [];
  private preceding = '';

  /** tops[p]：到位置 p 的部分句子里分数最高的 beam 条；tops[0..valid] 已算好 */
  private tops: (readonly Line[] | null)[] = [[START]];
  private valid = 0;
  /** wide[p]：到位置 p 的部分句子里分数最高的 WIDE_BEAM 条，文字各不相同；wide[0..length) 已算好 */
  private wide: WideLine[][] = [[WIDE_START]];
  private version = 0;
  private cached: { version: number; result: Decoded } | null = null;
  private cachedWide: { version: number; result: readonly Decoded[] } | null = null;
  /** 从 sentences() 里另挑的一句；内容一变就不算了 */
  private preferred: { version: number; result: Decoded } | null = null;
  private readonly edgeCache = new Map<string, readonly Entry[]>();
  private readonly gramCache = new Map<string, readonly [number, number]>();

  constructor(lexicon: Lexicon, grammar: Grammar, opts: Partial<DecoderOptions> = {}) {
    this.lexicon = lexicon;
    this.grammar = grammar;
    this.opts = { ...DEFAULT_DECODER_OPTIONS, ...opts };
  }

  /** 段里的两键编码，一个音节一项。 */
  get pairs(): readonly string[] {
    return this.codes;
  }

  get locks(): readonly Lock[] {
    return this.spans;
  }

  get context(): string {
    return this.preceding;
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

  /** 设置段左侧的上下文（光标前文字或上次提交的那段）；只留汉字。 */
  setContext(text: string): void {
    const ctx = hanziContext(text);
    if (ctx === this.preceding) return;
    this.preceding = ctx;
    this.invalidate(0);
  }

  /** 在段尾加一个音节。 */
  push(pair: string): void {
    this.codes.push(pair);
    this.version++;
  }

  /** 在 pos 处插入一个音节；跨过 pos 的锁定段解除，右边的锁定段跟着右移。 */
  insert(pos: number, pair: string): void {
    this.checkPos(pos, this.codes.length);
    this.codes.splice(pos, 0, pair);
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
    this.invalidate(0);
  }

  // ---------- 词格 ----------

  private lexiconLookup(i: number, j: number, limit: number): readonly Entry[] {
    const code = this.codes.slice(i, j);
    const key = code.join('') + '#' + limit;
    let e = this.edgeCache.get(key);
    if (!e) {
      e = this.lexicon.lookup(code, limit);
      this.edgeCache.set(key, e);
      if (this.edgeCache.size > 20000) this.edgeCache.delete(this.edgeCache.keys().next().value!);
    }
    return e;
  }

  /** 从 i 到 j 的边上的词；spans 是要遵守的锁定段。 */
  private edges(i: number, j: number, spans: readonly Lock[]): readonly Entry[] {
    for (const s of spans) {
      if (s.end <= i || s.start >= j) continue;
      if (s.start !== i || s.end !== j) return [];
      const hit = this.lexiconLookup(i, j, 64).find((e) => e.text === s.text);
      return [{ text: s.text, weight: hit ? hit.weight : UNKNOWN_WORD_WEIGHT }];
    }
    return this.lexiconLookup(i, j, this.opts.maxHomophones);
  }

  private isRaw(i: number, j: number, spans: readonly Lock[]): boolean {
    if (j !== i + 1 || this.lexicon.pairs.has(this.codes[i]!)) return false;
    return !spans.some((s) => s.start <= i && i < s.end);
  }

  private query(ctx: string, word: string): readonly [number, number] {
    const key = ctx + '\u0001' + word;
    let q = this.gramCache.get(key);
    if (!q) {
      q = this.grammar.query(ctx, word);
      this.gramCache.set(key, q);
      if (this.gramCache.size > 200000) this.gramCache.delete(this.gramCache.keys().next().value!);
    }
    return q;
  }

  /** 接在 line 后面的词要查的上下文：前两个词（librime 的做法）；段开头用左侧上下文；原样字母跳过。 */
  private contextOf(line: Line, preceding: string): string {
    if (line.raw) return line.prev ? this.contextOf(line.prev, preceding) : '';
    if (!line.prev && line.word === '') return preceding;
    const prev = line.prev && line.prev.word && !line.prev.raw ? line.prev.word : '';
    return prev + line.word;
  }

  /** 搭配加分里接在 line 后面的词的“前一个词”：原样字母和段开头都算没有。 */
  private static prevWord(line: Line): string {
    if (line.raw) return '';
    return line.word || line.tail || '';
  }

  private bonus(line: Line, word: string): number {
    return this.lexicon.pairBonus ? this.lexicon.pairBonus(SentenceDecoder.prevWord(line), word) : 0;
  }

  private static topOf(state: State, k: number): Line[] {
    return [...state.values()].sort((a, b) => b.weight - a.weight).slice(0, k);
  }

  /**
   * 到位置 j 的各条部分句子，按最后一个词各留最好的一条。
   * tops(i) 给出位置 i 的前 beam 条；从 wholeFrom 起的词盖住整段，其中有用户自造词时只看自造词
   * （设计选择：你改字造出来的人名，单独打时不该又变回同音的常用词）。
   */
  private stateAt(
    j: number,
    from: number,
    tops: Tops,
    preceding: string,
    rear: boolean,
    spans: readonly Lock[],
    wholeFrom = -1,
  ): State {
    const st: State = new Map();
    const lo = Math.max(from, j - this.lexicon.maxSyllables);
    for (let i = j - 1; i >= lo; i--) {
      const lines = tops(i);
      if (!lines || lines.length === 0) continue;
      if (this.isRaw(i, j, spans)) {
        // 不合法的两键：每条部分句子原样接上两个字母
        for (const line of lines) {
          const weight = line.weight + RAW_PAIR_WEIGHT;
          const key = '\u0000' + this.codes[i]!;
          const cur = st.get(key);
          if (!cur || cur.weight < weight)
            st.set(key, { prev: line, word: this.codes[i]!, start: i, end: j, weight, raw: true });
        }
        continue;
      }
      let entries = this.edges(i, j, spans);
      if (i === wholeFrom && entries.some((e) => e.made)) entries = entries.filter((e) => e.made);
      if (entries.length === 0) continue;
      for (const line of lines) {
        const ctx = this.contextOf(line, preceding);
        for (const e of entries) {
          const q = this.query(ctx, e.text);
          const weight = line.weight + e.weight + (rear ? q[1] : q[0]) + this.bonus(line, e.text);
          const cur = st.get(e.text);
          if (!cur || cur.weight < weight)
            st.set(e.text, { prev: line, word: e.text, start: i, end: j, weight, raw: false });
        }
      }
    }
    return st;
  }

  private ensureStates(): void {
    const n = this.codes.length;
    const tops: Tops = (i) => this.tops[i] ?? null;
    for (let j = this.valid + 1; j <= n; j++) {
      const st = this.stateAt(j, 0, tops, this.preceding, false, this.spans);
      this.tops[j] = st.size ? SentenceDecoder.topOf(st, this.opts.beam) : null;
    }
    this.valid = n;
  }

  private static toDecoded(line: Line | null): Decoded {
    const words: Word[] = [];
    for (let l = line; l && l.word; l = l.prev) {
      words.unshift(
        l.raw ? { text: l.word, start: l.start, end: l.end, raw: true } : { text: l.word, start: l.start, end: l.end },
      );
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

  /** 从 sentences() 里另挑一句当 decode() 的结果，候选也照它出；编码、锁定、上下文一变就失效。null 是不挑了。 */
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
    const fin = this.stateAt(n, 0, tops, this.preceding, true, this.spans, 0);
    let best: Line | null = null;
    for (const l of fin.values()) if (!best || l.weight > best.weight) best = l;
    return SentenceDecoder.toDecoded(best);
  }

  // ---------- 备选整句（docs/architecture.md 4.7） ----------

  /**
   * 到位置 j 的部分句子，文字相同的只留分数最高的那种分法，好的在前。
   * 和 stateAt 不同：那边最后一个词相同的只留一条，前面有不同写法的都丢了，找不出“只有前面一个词不同”的整句。
   */
  private wideAt(j: number, rear: boolean): WideLine[] {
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
        const word = this.codes[i]!;
        for (const l of lines)
          put({ ...common, prev: l, word, raw: true, weight: l.weight + RAW_PAIR_WEIGHT, text: l.text + word });
        continue;
      }
      let entries = this.edges(i, j, this.spans);
      if (rear && i === 0 && entries.some((e) => e.made)) entries = entries.filter((e) => e.made);
      if (entries.length === 0) continue;
      for (const l of lines) {
        const ctx = this.contextOf(l, this.preceding);
        for (const e of entries) {
          const q = this.query(ctx, e.text);
          const weight = l.weight + e.weight + (rear ? q[1] : q[0]) + this.bonus(l, e.text);
          put({ ...common, prev: l, word: e.text, raw: false, weight, text: l.text + e.text });
        }
      }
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
    const { lexicon } = this;
    if (!lexicon.ownUse) return 0;
    return sentence.words.reduce(
      (sum, { start, end }) =>
        sum + lexicon.ownUse!(this.codes.slice(start, end), sentence.units.slice(start, end).join('')),
      0,
    );
  }

  private wideAll(): readonly Decoded[] {
    const n = this.codes.length;
    if (n === 0) return [];
    if (this.cachedWide?.version === this.version) return this.cachedWide.result;
    for (let j = this.wide.length; j < n; j++) this.wide[j] = this.wideAt(j, false);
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

  /** 从 from 到 to 的最好接续分数，开头的上下文是 ctx，前一个词是 tail（搭配加分用）。 */
  private suffixBest(
    from: number,
    to: number,
    ctx: string,
    tail: string,
    rearAtEnd: boolean,
    spans: readonly Lock[],
  ): number {
    if (from >= to) return 0;
    const local: (readonly Line[] | null)[] = [];
    local[from] = [{ ...START, start: from, end: from, tail }];
    const tops: Tops = (i) => local[i] ?? null;
    for (let j = from + 1; j <= to; j++) {
      const st = this.stateAt(j, from, tops, ctx, rearAtEnd && j === to, spans);
      local[j] = st.size ? SentenceDecoder.topOf(st, this.opts.beam) : null;
    }
    const end = local[to];
    return end && end.length ? end[0]!.weight : -1e9;
  }

  /**
   * 光标在第 cursor 个音节前时的候选，已排好序：第一个是从光标开始能查到的最长的词（同长取分数高的），
   * 其余的词和单字各按分数排。分数 = 以它开头、把候选范围剩下的编码整段解码的最好结果，
   * 只看左侧上下文（光标左边的字，光标在段首时是段左侧的上下文），不看范围右边。
   * 范围里的锁定段在打分时不算，因为选中候选会改掉它们。
   */
  candidates(cursor: number, end = this.candidateEnd(cursor)): Candidate[] {
    const n = this.codes.length;
    this.checkPos(cursor, n);
    this.checkPos(end, n);
    if (cursor >= end) return [];
    const cur = this.decode();
    const left = hanziContext(this.preceding + cur.units.slice(0, cursor).join(''));
    // 搭配加分的“前一个词”：当前分词里正好在光标处结束的词；光标在词中间或段首时没有
    const before = cur.words.find((w) => w.end === cursor && !w.raw);
    const prevText = before && cursor > 0 ? before.text : '';
    const rearAtEnd = end === n;
    const spans = this.spans.filter((s) => s.end <= cursor || s.start >= end);
    const scored: Candidate[] = [];
    let restChars: Candidate[] = [];
    let longestLen = 0;
    for (let len = end - cursor; len >= 1; len--) {
      if (this.codes.slice(cursor, cursor + len).some((p) => !this.lexicon.pairs.has(p))) continue;
      const entries = this.lexiconLookup(cursor, cursor + len, ALL_ENTRIES);
      if (entries.length === 0) continue;
      if (!longestLen) longestLen = len;
      const isEnd = cursor + len === end;
      // 先只看左边
      let own = entries.map((e): Candidate => {
        const q = this.query(left, e.text);
        const score =
          e.weight +
          (isEnd && rearAtEnd ? q[1] : q[0]) +
          (this.lexicon.pairBonus ? this.lexicon.pairBonus(prevText, e.text) : 0);
        return { text: e.text, start: cursor, end: cursor + len, score, kind: len === 1 ? 'char' : 'word' };
      });
      if (len === 1 && !isEnd && own.length > FULL_SCORE_CHARS) {
        own.sort(byScore);
        restChars = own.slice(FULL_SCORE_CHARS);
        own = own.slice(0, FULL_SCORE_CHARS);
      }
      for (const c of own)
        scored.push({ ...c, score: c.score + this.suffixBest(c.end, end, left + c.text, c.text, rearAtEnd, spans) });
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
   * 光标右边还有音节时不看它们，只是最后这一步不加句尾分数。
   */
  typedCandidates(at: number, slots: number): Candidate[] {
    this.checkPos(at, this.codes.length);
    const cur = this.decode();
    const n = at;
    const atEnd = at === this.codes.length;
    // 光标在一个锁定段中间时，它左边那半也算锁定的
    const from = Math.max(0, ...this.spans.filter((s) => s.start < at).map((s) => Math.min(s.end, at)));
    const words: Candidate[] = [];
    let chars: Candidate[] = [];
    let restChars: Candidate[] = [];
    const guesses: Candidate[] = [];
    const last = (q: readonly [number, number]) => (atEnd ? q[1] : q[0]);
    const score = (i: number, text: string, weight: number, grammar = last, lines = this.tops[i]!) =>
      Math.max(
        ...lines.map(
          (l) => l.weight + weight + grammar(this.query(this.contextOf(l, this.preceding), text)) + this.bonus(l, text),
        ),
      );
    /** 从光标往左 max 个音节以内、能接在前面的起点；碰到不合法的两键就停 */
    const starts = (max: number) => {
      const out: number[] = [];
      for (let i = n - 1; i >= Math.max(from, n - max) && this.lexicon.pairs.has(this.codes[i]!); i--)
        if (this.tops[i]?.length) out.push(i);
      return out;
    };
    for (const i of starts(this.lexicon.maxSyllables)) {
      const shown = cur.units.slice(i, n).join('');
      const entries = this.lexiconLookup(i, n, ALL_ENTRIES).filter((e) => e.text !== shown);
      if (i < n - 1) {
        for (const e of entries)
          words.push({ text: e.text, start: i, end: n, score: score(i, e.text, e.weight), kind: 'word' });
        continue;
      }
      const best = this.tops[i]!.slice(0, 1);
      const rough = entries
        .map((e) => ({ e, score: score(i, e.text, e.weight, last, best) }))
        .sort((a, b) => b.score - a.score);
      const all = rough.map((r): Candidate => ({ text: r.e.text, start: i, end: n, score: r.score, kind: 'char' }));
      chars = all.slice(0, FULL_SCORE_CHARS).map((c, k) => ({ ...c, score: score(i, c.text, rough[k]!.e.weight) }));
      restChars = all.slice(FULL_SCORE_CHARS);
    }
    if (words.length < slots && this.lexicon.complete) {
      for (const i of starts(GUESS_TYPED_SYLLABLES)) {
        for (const e of this.lexicon.complete(this.codes.slice(i, n), GUESS_WORDS)) {
          guesses.push({
            text: e.text,
            start: i,
            end: n + e.rest.length,
            rest: e.rest,
            kind: 'guess',
            score: score(i, e.text, e.weight, (q) => GUESS_GRAMMAR_WEIGHT * q[0]),
          });
        }
      }
    }
    return [
      ...words.sort(byScore),
      ...guesses.sort(byScore).slice(0, Math.max(0, slots - words.length)),
      ...chars.sort(byScore),
      ...restChars,
    ];
  }
}
