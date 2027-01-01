// 段状态机：一段未确认的文字（docs/requirements.md 第 5–8 节，docs/architecture.md 4.3、4.4）。
//
// 一段是一串“项”，光标停在两项之间：
//
//   音节   两个双拼键，显示成一个汉字（不合法的两键原样显示字母）；可以被锁定成某个字
//   未完成 只敲了一个键，显示这个字母
//   英文   一个原样的字符（英文状态下的字母、空格、符号，段尾按的空格，中文状态下的大写字母和数字）
//   标点   中文状态下的全角标点
//   emoji  选 emoji 候选换上来的，几个码点也算一项
//   粘贴   粘进来的一整块，不管多长、有没有标点都是一项（paste.ts）
//
// 连续的音节是一个“中文串”，每个中文串由一个引擎的解码器整句解码，再由小模型从几种转法里挑
// （judge.ts）。标点、英文、emoji 和粘贴的内容把段切成几串，不参与解码；小模型看得到它们。
//
// 锁定记在音节上：fixed 是固定成的字，lockId 是哪一次选择锁的（越大越晚）。
// 同一个 lockId 的连续几个字在引擎里是一个锁定段，也就是一个词；
// 锁定词的分组、首字标记和 C-g 撤销都在这里管，引擎只知道哪些音节固定成什么字。
//
// 全部是普通的同步函数，不用 RxJS；连接层（net/session.ts）把协议消息转成这里的 key / op。

import type { Alternative } from '../engine/changes.ts';
import type { Candidate, Decoded, SentenceDecoder } from '../engine/decoder.ts';
import type { Scheme } from '../engine/scheme.ts';
import type { AlsoKey, AlsoKeys } from '../engine/spelling.ts';

import type { Question, Ranked } from './judge.ts';

import { alternativesOf, changesBetween } from '../engine/changes.ts';
import { codeId } from '../engine/decoder.ts';
import { paginate, wordsPerPage, DEFAULT_PER_PAGE } from '../engine/pages.ts';
import { MSPY } from '../engine/scheme.ts';
import { splitKeys } from '../engine/shuangpin.ts';

import {
  closestTo,
  FIX_GAP_SCALE,
  Judge,
  JUDGED_CANDIDATES,
  PICK_WEIGHT,
  POOL,
  TYPED_BONUS,
  TYPED_WEIGHT,
} from './judge.ts';
import { cleanPaste, DEFAULT_PASTE_MARKS, MAX_PASTE_CHARS, shownPaste } from './paste.ts';
import {
  convertSymbol,
  DEFAULT_END_PUNCT,
  fullWidth,
  hasUnclosed,
  isFullWidthPunct,
  isHalfWidthSymbol,
  isPunctKey,
  NUMBER_PUNCT,
  openQuotes,
  spaceAfterSymbol,
  spaceAroundSymbol,
  spaceBeforeSymbol,
} from './punct.ts';

export type Lang = 'zh' | 'en';

export type UnitKind = 'hanzi' | 'raw' | 'pending' | 'en' | 'punct' | 'emoji' | 'paste';

/** 段里的一个单元，一项对一个单元。光标用“在第几个单元前面”表示。 */
export interface Unit {
  kind: UnitKind;
  /** 显示的文字：汉字一个字；raw 是不合法两键的两个字母；pending 是一个字母；en 一个字符；punct 一个全角标点；emoji 一个 emoji，可能有几个码点；paste 粘进来的全文 */
  text: string;
  /** paste：段里画的是这个（一对符号括起来的开头和结尾），上屏的仍是 text；别的单元没有，画 text */
  shown?: string;
  /** hanzi / raw：这个音节的两个双拼键；改过按偏的键时是改好以后的，学习和重连都照它 */
  keys?: string;
  /** 改过按偏的键的：照按的是哪两个键。客户端靠它认点的词还在不在原处：keys 会跟着后面打的变，它不变 */
  typed?: string;
  /** 锁定的字：哪一次选择锁的，越大越晚；同一个 lockId 的字是一个锁定词 */
  lockId?: number;
  /** 锁定词的首字（锁定标记画在这里） */
  lockStart?: true;
  /** 锁定的字和锁定前显示的不一样，也就是你改过的字，学新词用 */
  edited?: true;
  /** 在这个单元前面画词间分隔符 */
  sep?: true;
}

export interface CandidateBar {
  /** 当前页的候选；en 是英文候选；emoji 每页最多一个，在最后 */
  items: { text: string; kind: Candidate['kind'] | 'en' | 'emoji' }[];
  /** 第几页，从 0 开始 */
  page: number;
  pages: number;
  /** 当前页里高亮的是第几个，从 0 开始；-1 是没有高亮（打字时边打边出的候选默认不高亮，需求第 6、8 节） */
  highlight: number;
  /** 现在按 C-g / Esc 只取消高亮或收起这个候选条，客户端不要把它算进“连按两次取消整段” */
  dismiss?: true;
}

/** 一处可能转错的词的改法（需求第 6 节“可能转错的词”），画在普通候选下面（Emacs、命令行是后面）。 */
export interface ChangeHint {
  /** 按哪个数字键改上去、改回来，画在前面：接在一页候选的后面，默认是 6 到 9 */
  digit: number;
  /** 写成“时间→事件”；同一个词在两处都要这样改时是“时间→事件 ×2” */
  text: string;
  /** 已经改上去了，再切换一次就改回来 */
  applied?: true;
}

export interface SegmentState {
  units: Unit[];
  cursor: number;
  lang: Lang;
  /** 选词状态下是光标右边那个字的，输入状态下是光标左边正在打的词的；没有时为 null（候选条不显示） */
  candidates: CandidateBar | null;
  /** 可能转错的词，最多四处，按各自的数字改上去或改回来；没有候选条时也可能有，这时候选条里只画它们 */
  changes?: ChangeHint[];
  /**
   * 这一段现在按回车会上屏的文字：显示的文字加上自动加的中英间空格。
   * 客户端自己上屏时用它（断线时按回车、macOS 上段失去焦点），和服务端提交、学习用的是同一份。
   */
  text: string;
  /**
   * 英文段的引导符（配置 englishKey，默认反引号）：段里还什么都没有时显示它，打了第二个字符就没有了。
   * 只给客户端画，不是段的内容，不在 units 和 text 里，也永远不上屏（需求第 8 节）。
   */
  leader?: string;
  /**
   * 选词状态：光标是移到段中间来的，候选是光标右边那个字的；没有就是输入状态（需求 5.5）。
   * 重连时客户端原样发回，不然分不清是在段中间打字，还是把光标移到了那里。
   */
  picking?: true;
}

export type SegmentResult =
  | { type: 'state'; state: SegmentState }
  /** text 是上屏的文字（已加中英间空格）；units 是上屏的那些单元（段尾按空格提交时不含最后那个空格），学习用 */
  | { type: 'committed'; text: string; units: Unit[] }
  | { type: 'cancelled' };

/** 段内操作，对应需求 5.2 的按键（docs/architecture.md 第 3 节 seg.op）。 */
export type SegmentOp =
  | { op: 'right' }
  | { op: 'left' }
  /** 到右边下一个词的词首 */
  | { op: 'wordRight' }
  /** 到左边那个词的词首 */
  | { op: 'wordLeft' }
  | { op: 'start' }
  | { op: 'end' }
  /** 到第 index 个单元（从 1 开始）所在的词前面，出它的候选：手机上点段里的词 */
  | { op: 'toWord'; index: number }
  | { op: 'candNext' }
  | { op: 'candPrev' }
  | { op: 'pageNext' }
  | { op: 'pagePrev' }
  | { op: 'space' }
  /** 选当前页第 index 个候选，从 1 开始（数字键） */
  | { op: 'pick'; index: number }
  /** 接受建议（Tab）：出着英文补全时选高亮的那个，没有高亮选第一个；否则和 toggleChange 1 一样 */
  | { op: 'accept' }
  /** 第 index 处可能转错的词（state 的 changes），从 1 开始：改上去，已经改了的改回来 */
  | { op: 'toggleChange'; index: number }
  | { op: 'deleteLeft' }
  | { op: 'deleteRight' }
  /** 删到右边那个词的词尾 */
  | { op: 'deleteWordRight' }
  /** 删到段尾 */
  | { op: 'deleteToEnd' }
  | { op: 'deleteWord' }
  | { op: 'undoLock' }
  | { op: 'cancel' }
  | { op: 'commit' }
  | { op: 'toggleLang' };

export type SegmentOpName = SegmentOp['op'];

/** 除了 op 什么都不带的操作。 */
export type PlainOp = Exclude<SegmentOp, { index: number }>;

/** 按键时客户端才知道的几件事，见 protocol.ts 的 SegKeyMsg。 */
export interface KeyOptions {
  /** 紧接着上一个打字的键按的，来不及看清边打边出的候选条（需求 5.3），这时数字就是数字 */
  unseen?: boolean | undefined;
  /** 这个数字对应的改法客户端没有画出来（Emacs 一行里放不下），当作没有那一处 */
  hidden?: boolean | undefined;
  /** 键上写的就是这个字（手机的 123 页）：数字永远是数字，半角符号不换成全角 */
  literal?: boolean | undefined;
  /** 手指落在哪里说明还可能是哪几个键（手机键盘，docs/architecture.md 4.9）；滑过去选的、长按出来的没有 */
  also?: readonly AlsoKey[] | undefined;
}

export interface SegmentOptions {
  /** 每页候选数，5 到 9，默认 5 */
  perPage: number;
  /** 提交时英文和中文之间自动加 ASCII 空格，默认开 */
  autoSpace: boolean;
  /** 会提交整段的中文结束标点，默认 。？！…… */
  endPunct: readonly string[];
  /** 开启英文段的键，段里还没有内容时当引导符显示 */
  englishKey: string;
  /** 打英文时出候选，默认开 */
  englishCandidates: boolean;
  /** 打中文时边打边出候选，默认开；光标左移以后的候选不归它管 */
  chineseCandidates: boolean;
  /** 中文候选里带 emoji，默认开 */
  emojiCandidates: boolean;
  /** 备选整句的分数比现在这一句低多少以内，才拿来找可能转错的词（架构 4.7）；越大提示得越多，0 是不提示 */
  fixGap: number;
  /** 粘贴的内容在段里前后加的一对符号 [左, 右]，只是显示，不上屏 */
  pasteMarks: readonly [string, string];
}

/** fixGap 的默认值，怎么定的见架构 4.7（用 pnpm eval --changes 量）。 */
export const DEFAULT_FIX_GAP = 2;

const DEFAULT_SEGMENT_OPTIONS: Readonly<SegmentOptions> = {
  perPage: DEFAULT_PER_PAGE,
  autoSpace: true,
  endPunct: DEFAULT_END_PUNCT,
  englishKey: '`',
  englishCandidates: true,
  chineseCandidates: true,
  emojiCandidates: true,
  fixGap: DEFAULT_FIX_GAP,
  pasteMarks: DEFAULT_PASTE_MARKS,
};

/** 要从词库删除的词（M-S-d）。 */
export interface DeletedWord {
  text: string;
  /** 每个字的两个双拼键 */
  pairs: string[];
}

export interface SegmentDeps {
  /** 每个中文串一个解码器 */
  createDecoder(): SentenceDecoder;
  /** 双拼方案，要和解码器用的一样；默认微软 */
  scheme?: Scheme;
  /**
   * M-S-d 把词从词库删除：用户词库里的删掉，系统词藏起来。
   * 返回后词库里应该已经没有这个词，段里的解码器随即丢掉查词缓存重算。
   */
  deleteWord?(word: DeletedWord): void;
  /** 英文候选从哪来（server/src/learn/english.ts）；不给就没有英文候选 */
  english?: {
    /** 以 prefix 开头的词，不分大小写，好的在前；不含 prefix 本身 */
    complete(prefix: string, limit: number): readonly string[];
    /** M-S-d：以后不再出这个候选 */
    remove(text: string): void;
  };
  /** 一个词的 emoji，好的在前（系统词库的 emoji 表）；不给就没有 emoji 候选 */
  emoji?(word: string): readonly string[];
}

export interface SegmentStart {
  /** 起始语言，默认中文；反引号开启的英文段传 'en' */
  lang?: Lang;
  /** 光标前的文字，读不到时是上次提交的那段：看同一行里有没有还没配对的引号、括号；转换不看它 */
  context?: string;
  /**
   * 给小模型看的上文（judge.ts），比 context 长；不给就不问模型，全照引擎的。
   * 给了的，每次操作以后要接着 ask()，把模型的回答用 answer() 告诉这一段。
   */
  longContext?: string;
  /** 段前面同一行里还没闭合的左引号（punct.ts 的 openQuotes）；不给就从 context 里数 */
  openQuotes?: string;
  /** 初始编码：按中文双拼键处理；分号只当音节的第二个键，不在第二位就原样留下 */
  keys?: string;
  /** keys 是一个键时，它还可能是哪几个键 */
  also?: readonly AlsoKey[];
  /** 从应用里收进段的英文（Emacs 没有段时的 M-j），原样留在段里，接着用 toggleLang 转成中文 */
  text?: string;
}

/** 断线重连时客户端发回的副本（docs/architecture.md 第 2 节 seg.resume）。 */
export interface SegmentResume {
  lang: Lang;
  cursor: number;
  context?: string;
  /** 和 SegmentStart 的一样；服务端自己给，不是客户端发来的 */
  longContext?: string;
  units: Pick<Unit, 'kind' | 'text' | 'keys' | 'lockId' | 'edited'>[];
  /** 副本里的 picking，照样发回 */
  picking?: true;
}

// ---------- 内部的项 ----------

interface Syl {
  kind: 'syl';
  pair: string;
  fixed?: string;
  lockId?: number;
  edited?: boolean;
  /** 问模型时：上次给你看的是哪个字，见 judge.ts 的 closestTo */
  seen?: string;
  /**
   * 两个键各自还可能是什么。选定、锁住以后就没有了，pair 换成那时用的编码，以后不再猜。
   * 只在内存里，跟着这一段，上屏或取消就没了；不发给客户端，不写日志
   */
  also?: AlsoKeys;
  /** pair 换成改好的编码以后，记着照按的是哪两个键（Unit.typed） */
  typed?: string;
}
interface Pending {
  kind: 'pending';
  key: string;
  also?: readonly AlsoKey[];
}
interface En {
  kind: 'en';
  ch: string;
  /** 中文状态下打的逗号、冒号，现在两边都是数字所以是半角；两边不都是数字时变回全角（fixNumberPunct） */
  number?: true;
  /** 中文状态下按的“键上写什么就是什么”的符号（literal）：看光标左边判断中英文时跳过它 */
  zh?: true;
}
interface Punct {
  kind: 'punct';
  ch: string;
}
interface Emoji {
  kind: 'emoji';
  text: string;
}
interface Paste {
  kind: 'paste';
  text: string;
  shown: string;
}
type Item = Syl | Pending | En | Punct | Emoji | Paste;

/** 一次选择锁定：撤销时用来恢复选之前的样子。 */
interface LockRecord {
  /** 这次锁的几个词；选候选时只有一个，改可能转错的词时可能有好几个 */
  ids: number[];
  /** 这次选择改动的音节原来的锁定状态 */
  displaced: Map<Syl, Omit<Syl, 'kind' | 'seen' | 'typed'>>;
  /** 选之前的光标；undefined 表示不知道（重连重建的段）或没挪过（改可能转错的词），撤销时光标不动 */
  from?: CursorMark;
  /** 选了往后猜的词：多出来的音节，和它们用掉的没打完的键 */
  guessed?: { added: Syl[]; pending: Pending | undefined };
}

/** 选之前光标在哪：右边是哪一项（null 是段尾），是不是选词状态。 */
interface CursorMark {
  right: Item | null;
  picking: boolean;
}

/** 选了一个英文或 emoji 候选，把 before 换成了 after：C-g 用来换回去。 */
interface ReplacePick {
  kind: 'en' | 'emoji';
  before: Item[];
  after: Item[];
  /** emoji：选之前的光标，撤销后回到那里 */
  from?: CursorMark;
}

/** 一个英文候选：选中后换掉光标左边从 start 开始的项。 */
interface EnglishCandidate {
  text: string;
  kind: 'en';
  start: number;
}

/** 一个 emoji 候选：选中后换掉 [start, end) 这几个音节。 */
interface EmojiCandidate {
  text: string;
  kind: 'emoji';
  start: number;
  end: number;
}

type ChineseCandidate = Candidate | EmojiCandidate;

/** 一处可能转错的词的改法；同一个词在几处都要这样改时合成一处，一起改。 */
interface Fix {
  /** 显示的样子，见 ChangeHint 的 text */
  text: string;
  /** 换上来的词，start、end 是项的下标 */
  words: FixWord[];
}

interface FixWord {
  text: string;
  start: number;
  end: number;
  /** 改上去以后每个音节用的两键，和照按的不同时才有 */
  pairs?: readonly string[];
  /** 换回照按的：不是你选的字，不当成新词学；raw 是不合法的两键，原样显示字母 */
  typed?: true;
  raw?: true;
}

/**
 * 现在显示的候选条，不会同时有两种：
 *   pick   选词状态，光标右边那个字的中文候选，默认高亮第一个
 *   typed  输入状态，光标左边刚打的中文的候选
 *   en     输入状态，正在打的英文词的候选
 * 后两种边打边出，默认没有高亮，不去动空格。
 */
type Bar = { kind: 'pick' | 'typed'; pages: ChineseCandidate[][] } | { kind: 'en'; pages: EnglishCandidate[][] };

interface Run {
  /** 项的下标 [start, end) */
  start: number;
  end: number;
  decoder: SentenceDecoder;
  /** 给模型看的上文，到这一串为止；不问模型时用不着 */
  read: string;
  /** 模型挑过的：各种转法排好了，第一个就是显示的；'engine' 是照引擎的来，不问模型 */
  ranked?: Ranked[] | 'engine';
}

/** 光标处的中文候选，好的在前；question 是顺序还要问模型的，先给的是引擎的顺序。 */
interface Found {
  run?: Run;
  list: readonly Candidate[];
  question?: Question;
}

/** 解码后的排版：每一项显示什么、在哪个串的第几个音节、是不是词首。 */
interface Layout {
  version: number;
  runs: Run[];
  text: string[];
  raw: boolean[];
  wordStart: boolean[];
  /** 项 → [串的序号, 串里第几个音节]；不是音节为 undefined */
  where: ([number, number] | undefined)[];
  /** 每个音节用的两键：改过按偏的键时和照按的不同；不是音节是空的 */
  pairs: string[];
  /** 项所在的词（解码结果里的词）在项下标上的范围 */
  word: ([number, number] | undefined)[];
  /** 还要问模型的；先显示的是凑合的 */
  question?: Question;
}

/** 一个音节显示的是什么、用的是哪两个键。 */
interface ShownChar {
  text: string;
  pair: string;
}

/** 最多提示几处可能转错的词；一页候选占掉的数字键多时，剩几个数字就提示几处。 */
const MAX_FIXES = 4;
/** 其中最多几处是换回照按的，离光标近的优先。 */
const MAX_TYPED_BACK = 2;

/** 改着可能转错的词时，这几个操作自己管要不要选定；别的先选定再做。 */
const KEEP_TRYING: ReadonlySet<SegmentOp['op']> = new Set([
  'toggleChange',
  'undoLock',
  'cancel',
  'space',
  'pick',
  'accept',
]);

/** 两处改法有没有碰到同一个字。 */
const overlaps = (a: Fix, b: Fix) => a.words.some((x) => b.words.some((y) => x.start < y.end && y.start < x.end));

/** 一个音节显示的文字；不合法的两键是那两个字母。 */
const charsOf = (w: FixWord) => (w.raw ? [w.text] : Array.from(w.text));

/** 改上去以后，哪几个字和 text 不一样了：[项的下标, 换成的字]。 */
const changedChars = (f: Fix, text: readonly string[]) =>
  new Map(
    f.words.flatMap((w) => charsOf(w).map((ch, k) => [w.start + k, ch] as const)).filter(([i, ch]) => ch !== text[i]),
  );

/** list 里互不重叠的几处都改上去，是不是正好和只改 f 一样。 */
function composedOf(list: readonly Fix[], f: Fix, text: readonly string[]): boolean {
  const want = changedChars(f, text);
  const parts = list
    .map((fix) => ({ fix, chars: changedChars(fix, text) }))
    .filter(({ chars }) => [...chars].every(([i, ch]) => want.get(i) === ch));
  const covers = (from: number, used: Fix[], left: number): boolean =>
    left === 0 ||
    parts.some(
      ({ fix, chars }, i) =>
        i >= from && !used.some((u) => overlaps(u, fix)) && covers(i + 1, [...used, fix], left - chars.size),
    );
  return covers(0, [], want.size);
}

const HAN = /\p{Script=Han}/u;
/** 这一行光标前面没有字。 */
const nothingBefore = (text: string) => /(^|\n)\s*$/.test(text);
const ALNUM = /^[A-Za-z0-9]$/;
/** 英文候选一共最多出几个（翻页看）。 */
const MAX_EN_CANDIDATES = 45;
/** 候选里排在前面的这么多个词、这么多个单字才带出 emoji：后面的越来越生僻，每页都冒一个不相干的。 */
const EMOJI_SOURCES = 16;
/** ASCII 的符号（不是字母、数字、空格）。 */
const SYMBOL = /^[!-/:-@[-`{-~]$/;

/** 能当双拼键转换的项（段里 toggleLang 用）：没打完的键、英文字母和分号；别的返回 null。 */
function codeKey(it: Item): string | null {
  if (it.kind === 'pending') return it.key;
  return it.kind === 'en' && /^[A-Za-z;]$/.test(it.ch) ? it.ch : null;
}

function pasteItem(text: string, marks: SegmentOptions['pasteMarks']): Paste {
  return { kind: 'paste', text, shown: shownPaste(text, marks) };
}

/** 按词走时跳过的：标点、emoji、空格。 */
const isGap = (it: Item) => it.kind === 'punct' || it.kind === 'emoji' || (it.kind === 'en' && it.ch === ' ');

/** 这一项是不是英文字母或数字。 */
function isAlnum(it: Item | undefined): boolean {
  return it?.kind === 'en' && ALNUM.test(it.ch);
}

/** 这一项是不是数字。 */
function isDigit(it: Item | undefined): boolean {
  return it?.kind === 'en' && /^[0-9]$/.test(it.ch);
}

export class SegmentClosedError extends Error {
  constructor() {
    super('段已经提交或取消');
  }
}

export class Segment {
  private readonly deps: SegmentDeps;
  private readonly opts: SegmentOptions;
  private items: Item[] = [];
  private cursor = 0;
  /** 接下来打的是中文还是英文。移动光标或删除后按光标左边重新定（langAt），平常打字不变 */
  private lang: Lang;
  /** 这一段是怎么开始的：光标在段首时用它 */
  private readonly startLang: Lang;
  /**
   * 选词状态（需求 5.5，docs/architecture.md 2.3）：光标移到了段中间，候选是光标右边那个字的，空格选高亮的那个。
   * 一打字、删字、粘贴、切换中英文，或者按 C-g 收起候选，就是输入状态（false），和光标在段尾时一样。
   */
  private picking = false;
  /** 刚选完一个候选时的 version：内容没再变、光标没再挪，现在显示的就是下一个词的候选；0 是没有 */
  private pickedAt = 0;
  /**
   * 改上去、还没选定的改法：on 是 list 里的第几个，按改上去的先后。null 是一处都没改。
   * 这时只是换了显示（units 里换），什么都没有锁定，候选条和 list 也都不变；做别的操作就是选定（settle）。
   */
  private trying: { list: Fix[]; on: number[] } | null = null;
  /** 上一个键就是改上去或改回来：那一排还是原样，紧接着按别的数字也看得清，不算按得太快 */
  private toggled = false;
  /** 可能转错的词提示着没有：按 C-g 收起候选时一起收起，内容再变（只打了一半的键不算）、光标挪了再出 */
  private fixesOpen = true;
  /**
   * 正在打的这个英文词的候选：closed 是按 C-g 收起了，打完这个词才再出，这样能打 mp3；
   * idle 是刚选了一个、刚挪了光标，接着打字或删字就再出。
   */
  private enBar: 'open' | 'closed' | 'idle' = 'open';
  /** 边打边出的中文候选开着没有：打完一个音节就开，按 C-g、挪光标、撤销锁定就收起，再打完一个音节才再开 */
  private typedOpen = false;
  /** 问过模型的结果；null 是不问模型 */
  private judge: Judge | null;
  /** 正在提交：看到的是哪一句，上屏的就是哪一句，哪怕模型刚刚又挑了别的 */
  private committing = false;
  /** 光标前的文字，见 SegmentStart */
  private readonly context: string;
  /** 给小模型看的上文，见 SegmentStart */
  readonly longContext: string | undefined;
  /** 段前面同一行里还没闭合的左引号：段里的引号出左边还是右边要接着它算 */
  readonly openQuotes: string;
  private records: (LockRecord | ReplacePick)[] = [];
  private nextLockId = 1;
  private decoders: SentenceDecoder[] = [];
  private version = 0;
  private layoutCache: Layout | null = null;
  private candCache: {
    version: number;
    cursor: number;
    picking: boolean;
    pages: ChineseCandidate[][];
    /** 候选的顺序还要问模型的 */
    question?: Question;
  } | null = null;
  /** 候选和整句一起问的时候，前面显示的是哪些字 */
  private askedWith: { version: number; text: readonly string[] } | null = null;
  private fixCache: { version: number; cursor: number; picking: boolean; list: Fix[] } | null = null;
  private enCache: { version: number; cursor: number; pages: EnglishCandidate[][] } | null = null;
  private page = 0;
  /** 移动过的高亮在当前页第几个；null 是还没移动：选词状态是第一个，输入状态是没有高亮 */
  private highlight: number | null = null;
  private closed = false;
  /** 刚把字母转成中文：再按一次切换键时还原。按了别的键就清掉 */
  private converted: { start: number; count: number; before: Item[] } | null = null;

  constructor(deps: SegmentDeps, start: SegmentStart = {}, opts: Partial<SegmentOptions> = {}) {
    this.deps = deps;
    this.opts = { ...DEFAULT_SEGMENT_OPTIONS, ...opts };
    paginate([], this.opts.perPage); // 检查每页个数
    this.context = start.context ?? '';
    this.longContext = start.longContext;
    this.judge = start.longContext === undefined ? null : new Judge(start.longContext);
    this.openQuotes = start.openQuotes ?? openQuotes(this.context);
    this.lang = 'zh';
    for (const ch of start.keys ?? '') {
      if (/^[a-z]$/.test(ch) || (ch === ';' && this.semicolonIsCode(this.items.at(-1))))
        this.typeShuangpin(ch, start.keys!.length === 1 ? start.also : undefined);
      else this.insert({ kind: 'en', ch });
    }
    for (const ch of start.text ?? '') this.insert({ kind: 'en', ch });
    if (start.text) this.enBar = 'idle'; // 收进来是要转成中文的，不是正在打的英文
    this.lang = start.lang ?? 'zh';
    // 从应用里收进来的英文是要转成中文的，段首按中文算
    this.startLang = start.text ? 'zh' : this.lang;
  }

  /** 用客户端发回的副本重建一段（重连后接着编辑）。锁定的先后按 lockId 排。 */
  static resume(deps: SegmentDeps, r: SegmentResume, opts: Partial<SegmentOptions> = {}): Segment {
    // 副本里没有段是怎么开始的：第一个单元是英文就当英文开始的（只影响光标在段首时）
    const first = r.units[0];
    const startLang = first ? (first.kind === 'en' ? 'en' : 'zh') : r.lang;
    const { longContext } = r;
    const seg = new Segment(
      deps,
      { lang: startLang, context: r.context ?? '', ...(longContext === undefined ? {} : { longContext }) },
      opts,
    );
    const ids = new Set<number>();
    const shown = new Map<Item, ShownChar>();
    for (const u of r.units) {
      switch (u.kind) {
        case 'hanzi':
        case 'raw': {
          if (!u.keys || u.keys.length !== 2) throw new RangeError(`音节单元的 keys 应是两个键：${JSON.stringify(u)}`);
          const syl: Syl = { kind: 'syl', pair: u.keys };
          if (u.lockId !== undefined) {
            if (u.kind !== 'hanzi' || Array.from(u.text).length !== 1)
              throw new RangeError(`锁定的单元应是一个汉字：${JSON.stringify(u)}`);
            syl.fixed = u.text;
            syl.lockId = u.lockId;
            if (u.edited) syl.edited = true;
            ids.add(u.lockId);
          } else if (u.kind === 'hanzi' && Array.from(u.text).length === 1) {
            shown.set(syl, { text: u.text, pair: u.keys });
            syl.seen = u.text;
          }
          seg.items.push(syl);
          break;
        }
        case 'pending':
          if (u.text.length !== 1) throw new RangeError(`未完成的键应是一个字母：${JSON.stringify(u)}`);
          seg.items.push({ kind: 'pending', key: u.text });
          break;
        case 'en':
          seg.items.push({ kind: 'en', ch: u.text });
          break;
        case 'punct':
          seg.items.push({ kind: 'punct', ch: u.text });
          break;
        case 'emoji':
          seg.items.push({ kind: 'emoji', text: u.text });
          break;
        case 'paste':
          if (!u.text) throw new RangeError('粘贴的内容是空的');
          seg.items.push(pasteItem(u.text, seg.opts.pasteMarks));
          break;
        default:
          throw new RangeError(`不认识的单元：${JSON.stringify(u)}`);
      }
    }
    if (!Number.isInteger(r.cursor) || r.cursor < 0 || r.cursor > seg.items.length)
      throw new RangeError(`光标 ${r.cursor} 超出 0..${seg.items.length}`);
    seg.cursor = r.cursor;
    for (const id of [...ids].sort((a, b) => a - b)) seg.records.push({ ids: [id], displaced: new Map() });
    seg.nextLockId = Math.max(0, ...ids) + 1;
    seg.lang = r.lang;
    // 副本里也没有逗号、冒号是在哪种状态下打的：在数字中间、那里按规则是中文，就当中文状态下打的
    seg.items.forEach((it, i) => {
      if (it.kind === 'en' && /^[,:]$/.test(it.ch) && seg.betweenDigits(i) && seg.langAt(i) === 'zh') it.number = true;
    });
    seg.picking = r.picking === true;
    seg.enBar = 'idle'; // 副本里没有候选是不是收起了：先不出，接着打字或删字再出
    seg.changed();
    // 断线时有改上去、还没选定的改法：显示的和解码出来的不一样，照显示的留下，当作选定了
    if (seg.items.some((it, i) => shown.has(it) && shown.get(it)!.text !== seg.layout().text[i]))
      seg.lockShown(shown, []);
    return seg;
  }

  /** 开段时的配置：提交后学习要按同一份，段开着时改了配置也不会两边不一样。 */
  get options(): Readonly<SegmentOptions> {
    return this.opts;
  }

  /** 这一段的双拼方案：开段时定下，段开着时换了方案也不变。 */
  get scheme(): Scheme {
    return this.deps.scheme ?? MSPY;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  // ---------- 对外接口 ----------

  state(): SegmentState {
    this.checkOpen();
    const units = this.units();
    const changes = this.changeHints();
    return {
      units,
      cursor: this.cursor,
      lang: this.lang,
      candidates: this.candidateBar(),
      ...(changes ? { changes } : {}),
      text: this.commitText(units),
      ...(units.length === 0 && this.lang === 'en' ? { leader: this.opts.englishKey } : {}),
      ...(this.picking ? { picking: true as const } : {}),
    };
  }

  // ---------- 小模型（架构 4.8） ----------

  /** 每次操作以后问一下：有没有要让模型打分的；没有就是 null。答完一个可能还有下一个。 */
  ask(): Question | null {
    // 正在试改法时显示的不动，等选定了再说
    if (!this.judge || this.closed || this.trying) return null;
    const { question } = this.layout();
    this.candidatePages();
    const order = this.candCache?.question;
    if (!question) return order ?? null;
    // 整句和候选的顺序一起问，省一趟
    if (order?.context !== question.context) return question;
    this.askedWith = { version: this.version, text: this.layout().text };
    return { ...question, texts: [...question.texts, ...order.texts] };
  }

  /** 模型答了，显示的跟着换。 */
  answer(q: Question, scores: readonly number[]): void {
    this.judge?.add(q, scores);
    this.relayout();
  }

  /** 等不及了：就用现在显示的，这一次不再问。 */
  giveUp(): void {
    if (!this.judge) return;
    const L = this.layout();
    delete L.question;
    this.saw(L);
    // 候选也定下来：给你看过的顺序不再变，不然按数字会选错
    this.candidatePages();
    if (this.candCache) delete this.candCache.question;
  }

  /** giveUp() 以后才答的：显示的已经给你看了，不换；接着打字时再用上。 */
  answerLate(q: Question, scores: readonly number[]): void {
    this.judge?.add(q, scores);
  }

  /** 这一段接下来不问模型了（模型停了）。 */
  dropJudge(): void {
    if (!this.judge) return;
    this.judge = null;
    this.relayout();
  }

  private relayout(): void {
    this.layoutCache = null;
    this.candCache = null;
    this.fixCache = null;
  }

  private saw(L: Layout): void {
    this.items.forEach((it, i) => {
      if (it.kind === 'syl') it.seen = L.text[i]!;
    });
  }

  /** 在光标处输入一个字符：字母、数字、标点、空格；全角标点也行，这时不管中英文都是它。 */
  key(ch: string, { unseen, hidden, literal, also }: KeyOptions = {}): SegmentResult {
    this.checkOpen();
    const full = isFullWidthPunct(ch);
    if (!full && Array.from(ch).length !== 1) throw new RangeError(`一次只输入一个字符：${JSON.stringify(ch)}`);
    this.converted = null;
    if (ch === ' ') return this.space();
    if (/^[\p{Cc}]$/u.test(ch)) return this.result(); // Tab、回车等控制字符不起作用（回车是 commit 操作）
    // 看得见候选时数字就是选候选，不管现在是中文还是英文；边打边出的候选没有这么多个时照常输入
    const bar = !literal && /^[0-9]$/.test(ch) ? this.bar() : null;
    // 有高亮的是在选词，按得再快也是选；刚改过一处的，候选和改法都没变，也看得清
    const fast = unseen && !this.toggled && !(bar && this.highlightOf(bar) >= 0);
    const fix = hidden || literal ? -1 : (this.changeHints() ?? []).findIndex((c) => `${c.digit}` === ch);
    if (fix >= 0 && !fast) return this.toggleChange(fix + 1);
    this.toggled = false;
    if (bar && !fast && (bar.kind === 'pick' || bar.pages[this.page]![Number(ch) - 1])) return this.pick(Number(ch));
    this.settle();
    if (full) return this.punct(ch);
    if (this.lang === 'en' || literal) {
      this.insert({ kind: 'en', ch, ...(this.lang === 'zh' ? { zh: true as const } : {}) });
      return this.result();
    }
    if (/^[a-z]$/.test(ch) || (ch === ';' && this.semicolonIsCode(this.items[this.cursor - 1]))) {
      this.typeShuangpin(ch, also);
      return this.result();
    }
    if (ch === '.' && isDigit(this.items[this.cursor - 1])) {
      this.insert({ kind: 'en', ch }); // 数字后面的点先按小数点输入（3.14、1.买菜）
      return this.result();
    }
    if (ch === '.' && this.afterNumberDot()) this.items.splice(--this.cursor, 1); // 再按一次：换成句号
    if (isPunctKey(ch)) return this.punct(this.fullWidthHere(ch));
    // 数字、大写字母（按住 Shift）、反引号和其他符号原样输入，不切换中英文
    this.insert({ kind: 'en', ch });
    return this.result();
  }

  /**
   * 在光标处粘贴一整块（需求 5.7）：原样保留，里面有结束标点也不提交整段，不改变接下来打中文还是英文。
   * 光标在一个词中间时和打一个数字一样，词从这里断开，删掉它就连回去。
   * 没有能粘的字时段不变；一段里加起来超过 MAX_PASTE_CHARS 时抛 RangeError，段也不变。
   */
  paste(raw: string): SegmentResult {
    this.checkOpen();
    const item = pasteItem(cleanPaste(raw), this.opts.pasteMarks);
    if (!item.text) return this.result();
    const total = [...this.items, item].reduce(
      (n, it) => (it.kind === 'paste' ? n + Array.from(it.text).length : n),
      0,
    );
    if (total > MAX_PASTE_CHARS) throw new RangeError(`一段里最多粘贴 ${MAX_PASTE_CHARS} 个字`);
    this.converted = null;
    this.settle();
    this.insert(item);
    return this.result();
  }

  op(o: SegmentOp): SegmentResult {
    this.checkOpen();
    if (o.op !== 'toggleLang') this.converted = null;
    this.toggled = false;
    if (!KEEP_TRYING.has(o.op)) this.settle();
    switch (o.op) {
      case 'right':
        return this.moveTo(this.cursor + 1);
      case 'left':
        return this.moveTo(this.cursor - 1);
      case 'wordRight':
        return this.moveTo(this.wordRightOf(this.cursor));
      case 'wordLeft':
        return this.moveTo(this.wordLeftOf(this.cursor));
      case 'start':
        return this.moveTo(0);
      case 'end':
        return this.moveTo(this.items.length);
      case 'toWord':
        return this.toWord(o.index - 1);
      case 'candNext':
        return this.moveHighlight(1);
      case 'candPrev':
        return this.moveHighlight(-1);
      case 'pageNext':
        return this.turnPage(1);
      case 'pagePrev':
        return this.turnPage(-1);
      case 'space':
        return this.space();
      case 'pick':
        return this.pick(o.index);
      case 'accept':
        return this.accept();
      case 'toggleChange':
        return this.toggleChange(o.index);
      case 'deleteLeft':
        // 段里什么都没有（只有引导符）：删掉引导符，段结束
        if (this.items.length === 0) return this.finishEmpty();
        return this.deleteItems(this.cursor - 1, this.cursor);
      case 'deleteRight':
        return this.deleteItems(this.cursor, this.cursor + 1);
      case 'deleteWordRight':
        return this.deleteItems(this.cursor, this.wordEndAfter(this.cursor));
      case 'deleteToEnd':
        return this.deleteItems(this.cursor, this.items.length);
      case 'deleteWord':
        return this.deleteWord();
      case 'undoLock':
        return this.undoLock();
      case 'cancel':
        this.closed = true;
        return { type: 'cancelled' };
      case 'commit':
        return this.commit();
      case 'toggleLang':
        return this.toggleLang();
      default:
        throw new RangeError(`不认识的段内操作：${JSON.stringify(o)}`);
    }
  }

  // ---------- 编辑 ----------

  private checkOpen(): void {
    if (this.closed) throw new SegmentClosedError();
  }

  /** 段的内容变了（每次增删、替换项以后都要调）。 */
  private changed(): void {
    this.fixNumberPunct();
    this.version++;
    this.page = 0;
    this.highlight = null;
    if (this.cursor === this.items.length) this.picking = false; // 段尾没有右边的字可选
    if (this.items[this.cursor - 1]?.kind !== 'pending') this.fixesOpen = true;
  }

  private result(): SegmentResult {
    return { type: 'state', state: this.state() };
  }

  private insert(item: Item): void {
    this.items.splice(this.cursor, 0, item);
    this.cursor++;
    this.picking = false;
    if (this.enBar === 'idle' || !isAlnum(item)) this.enBar = 'open';
    this.changed();
  }

  /** 跟在 prev 后面的分号是不是编码：这个方案用分号，而且 prev 是没打完的键。 */
  private semicolonIsCode(prev: Item | undefined): boolean {
    return prev?.kind === 'pending' && this.scheme.usesSemicolon;
  }

  /** 双拼键：光标左边是未完成的键就和它合成一个音节，否则成为新的未完成键。 */
  private typeShuangpin(ch: string, also?: readonly AlsoKey[]): void {
    const prev = this.items[this.cursor - 1];
    if (prev?.kind === 'pending') {
      this.items[this.cursor - 1] = {
        kind: 'syl',
        pair: prev.key + ch,
        ...(prev.also || also ? { also: [prev.also, also] as const } : {}),
      };
      this.picking = false;
      this.typedOpen = true;
      this.changed();
    } else {
      this.insert({ kind: 'pending', key: ch, ...(also ? { also } : {}) });
    }
  }

  /** 光标左边紧挨着的是不是数字后面的英文点（需求第 7 节）。 */
  private afterNumberDot(): boolean {
    const it = this.items[this.cursor - 1];
    return it?.kind === 'en' && it.ch === '.' && isDigit(this.items[this.cursor - 2]);
  }

  private betweenDigits(i: number): boolean {
    return isDigit(this.items[i - 1]) && isDigit(this.items[i + 1]);
  }

  /**
   * 中文状态下打的逗号、冒号：左右都是数字时是数字的一部分，用半角（1,000、10:30），否则用全角（需求第 7 节）。
   * 只看现在左右两边是什么，不管是打字、删除还是转换变成这样的；英文状态下打的不动。一个换一个，光标不用动。
   */
  private fixNumberPunct(): void {
    this.items.forEach((it, i) => {
      if (it.kind === 'punct') {
        const half = NUMBER_PUNCT[it.ch];
        if (half && this.betweenDigits(i)) this.items[i] = { kind: 'en', ch: half, number: true };
      } else if (it.kind === 'en' && it.number && !this.betweenDigits(i)) {
        this.items[i] = { kind: 'punct', ch: fullWidth(it.ch, [])! };
      }
    });
  }

  /** 半角标点键在光标这里换成的全角标点；引号看左边有没有没闭合的。 */
  private fullWidthHere(ch: string): string {
    const before = this.items.slice(0, this.cursor).flatMap((it) => (it.kind === 'punct' ? [it.ch] : []));
    return fullWidth(ch, [...this.openQuotes, ...before])!;
  }

  private punct(p: string): SegmentResult {
    const first = this.items.length === 0;
    this.insert({ kind: 'punct', ch: p });
    // 标点不开段（需求第 7 节，2026-12-25）：段里还什么都没有时按的标点，不管是哪个都直接上屏
    if (first) return this.commit();
    // 结束标点：光标在段尾、引号括号都已闭合时，连同这个标点提交整段（需求第 7 节，架构 4.4）
    if (this.opts.endPunct.includes(p) && this.cursor === this.items.length) {
      const all = this.items.flatMap((it) => (it.kind === 'punct' ? [it.ch] : []));
      if (!hasUnclosed(all)) return this.commit();
    }
    return this.result();
  }

  private moveTo(pos: number): SegmentResult {
    this.pickedAt = 0;
    const p = Math.max(0, Math.min(this.items.length, pos));
    // 已经在段首了还往左：光标不动，但也是要选词（按 C-g 收起候选以后，这样能再叫出来）；手动切换过中英的不算
    if (p === this.cursor && p < this.items.length && this.lang === this.langAt(p)) this.picking = true;
    this.setCursor(p);
    return this.result();
  }

  /** 点了第 i 个单元：光标到它所在的词前面选词。标点、emoji、空格不属于哪个词，就到它自己前面。 */
  private toWord(i: number): SegmentResult {
    const it = this.items[i];
    if (!it) throw new RangeError(`没有第 ${i + 1} 个单元，一共 ${this.items.length} 个`);
    let p = it.kind === 'syl' ? this.layout().word[i]![0] : i;
    const inWord = (x: Item | undefined) => x?.kind === 'en' && !isGap(x);
    if (inWord(it)) while (inWord(this.items[p - 1])) p--;
    this.pickedAt = 0;
    if (p === this.cursor && !this.picking) {
      // 光标本来就在这里、但是在打字（或者刚收起候选）：也是要选词，翻到的页是打字那时候的
      this.page = 0;
      this.highlight = null;
      this.enBar = 'idle';
      this.typedOpen = false;
      this.fixesOpen = true;
      this.picking = true;
      this.lang = this.langAt(p);
    }
    this.setCursor(p);
    return this.result();
  }

  /** 光标真的挪了才重新判断中英文；到头了再按 C-e 之类的不算，手动切换的留着。 */
  private setCursor(p: number): void {
    if (p === this.cursor) return;
    this.cursor = p;
    this.page = 0;
    this.highlight = null;
    this.picking = p < this.items.length;
    this.enBar = 'idle';
    this.typedOpen = false;
    this.fixesOpen = true;
    this.lang = this.langAt(p);
  }

  // ---------- 中英文跟着光标走（需求第 8 节，架构 2.3） ----------

  /**
   * 光标停在 pos 时接下来打什么：左边是汉字、全角标点、emoji、没打完的双拼键是中文，英文字母、空格、别的半角符号是英文；
   * 数字（含 3.14、10:30 里的点和冒号）、中文里也用半角的符号（5%、3-5）和粘贴的内容跳过，看它们前面；段首看这一段是怎么开始的。
   */
  private langAt(pos: number): Lang {
    let p = pos;
    while (p > 0) {
      const it = this.items[p - 1]!;
      if (it.kind === 'paste') {
        p--; // 不是打出来的：粘之前打什么，后面还打什么
        continue;
      }
      if (it.kind !== 'en') return 'zh';
      const skip =
        it.zh || isDigit(it) || isHalfWidthSymbol(it.ch) || (/^[.,:]$/.test(it.ch) && isDigit(this.items[p - 2]));
      if (!skip) return 'en';
      p--;
    }
    return this.startLang;
  }

  /**
   * M-b：往左到词首（需求 5.2）。光标在词中间时先到这个词的词首，已经在词首就到左边那个词的词首。
   * 词按显示的分词（分隔符）算；一串连着的英文字符（不含空格）算一个词，没打完的键、粘贴的一整块各算一个；
   * 标点、emoji、空格和只有半角符号的一串（“你-我”的 -）跳过，不停在它们前面（那里没有候选可改，设计选择）。
   */
  private wordLeftOf(pos: number): number {
    let p = pos;
    for (;;) {
      while (p > 0 && isGap(this.items[p - 1]!)) p--;
      if (p === 0) return 0;
      const it = this.items[p - 1]!;
      if (it.kind === 'syl') return this.layout().word[p - 1]![0];
      if (it.kind === 'pending' || it.kind === 'paste') return p - 1;
      let start = p;
      while (start > 0 && this.items[start - 1]!.kind === 'en' && !isGap(this.items[start - 1]!)) start--;
      if (this.items.slice(start, p).some((x) => x.kind === 'en' && !SYMBOL.test(x.ch))) return start;
      p = start;
    }
  }

  /** M-f：往右到下一个词的词首，后面没有词了就到段尾。跳过哪些和 M-b 一样，所以停的都是有候选可改的地方。 */
  private wordRightOf(pos: number): number {
    const next = this.skipGaps(pos)[0];
    return next > pos ? next : this.skipGaps(this.wordEndAfter(pos))[0];
  }

  /** pos 右边那个词的词尾，中间的标点、空格一起跨过去；光标在词中间时就是这个词的词尾。M-d 删到这里，和 Emacs 一样。 */
  private wordEndAfter(pos: number): number {
    return this.skipGaps(pos)[1];
  }

  /** 从 pos 起往右，第一个不用跳过的词从哪到哪；没有就都是段尾。 */
  private skipGaps(pos: number): [start: number, end: number] {
    const n = this.items.length;
    let p = pos;
    for (;;) {
      while (p < n && isGap(this.items[p]!)) p++;
      const it = this.items[p];
      if (!it) return [n, n];
      if (it.kind === 'syl') return [p, this.layout().word[p]![1]];
      if (it.kind === 'pending' || it.kind === 'paste') return [p, p + 1];
      let end = p;
      while (this.items[end]?.kind === 'en' && !isGap(this.items[end]!)) end++;
      if (this.items.slice(p, end).some((x) => x.kind === 'en' && !SYMBOL.test(x.ch))) return [p, end];
      p = end;
    }
  }

  /** 段里没有内容了：段结束，没有东西上屏（设计选择）。 */
  private finishEmpty(): SegmentResult {
    this.closed = true;
    return { type: 'cancelled' };
  }

  /** 删 [start, end) 这几项：光标左边的一项，或者从光标往右的几项。 */
  private deleteItems(start: number, end: number): SegmentResult {
    if (start < 0 || start >= Math.min(end, this.items.length)) return this.result();
    this.items.splice(start, end - start);
    if (start < this.cursor) this.cursor--;
    if (this.enBar === 'idle' || !isAlnum(this.items[this.cursor - 1])) this.enBar = 'open';
    this.picking = false; // 删字是在改，不是在选词
    this.changed();
    this.lang = this.langAt(this.cursor);
    return this.items.length === 0 ? this.finishEmpty() : this.result();
  }

  /**
   * 空格（需求 5.3）：有高亮的候选时选它；没有就是输入一个空格，不管右边是什么，这一段接下来打的是英文。
   * 段尾已经是空格时再按才提交，最后这个空格不上屏；在段中间连按就是几个空格。
   */
  private space(): SegmentResult {
    const h = this.candidateBar()?.highlight ?? -1;
    if (h >= 0) return this.pick(h + 1);
    this.settle();
    const last = this.items[this.cursor - 1];
    if (this.cursor === this.items.length && last?.kind === 'en' && last.ch === ' ') return this.commit(true);
    this.lang = 'en';
    this.insert({ kind: 'en', ch: ' ' });
    return this.result();
  }

  // ---------- 切换中英和转换（需求第 8 节） ----------

  /**
   * 段里切换中英（macOS 单按 Shift、Emacs 的 M-j）：
   *   中文 → 英文   只切换
   *   英文 → 中文   光标左边紧挨着双拼字母或英文标点时，先把它们转成中文；不看它们当初是怎么打进来的
   *   刚转换完      还原成字母，留在中文状态，可以接着打中文
   */
  private toggleLang(): SegmentResult {
    const c = this.converted;
    this.converted = null;
    this.enBar = 'open';
    this.picking = false; // 换语言是要打字了
    // 换了语言，候选条就换了一个：翻到的页和移动过的高亮不能带过去
    this.page = 0;
    this.highlight = null;
    if (c) {
      this.items.splice(c.start, c.count, ...c.before);
      this.cursor = c.start + c.before.length;
      this.changed();
    } else if (this.lang === 'zh') {
      this.lang = 'en';
    } else {
      this.lang = 'zh';
      this.convertBeforeCursor();
    }
    return this.result();
  }

  /**
   * 把光标左边的双拼字母转成中文，结果和在中文状态下打同样的键一样。
   * 范围：往左到段首，或者第一个空格、汉字、数字、标点、别的符号的右边。从范围的左边起两键一组：
   * 分号只有是一组的第二个键、而且这一组是合法音节（t; 是 ting）时才算编码，否则是普通的英文分号，范围从它右边重新算起；
   * 不合法的一组原样显示，最后单独一个键是没打完的键。范围里有大写字母时当英文单词，不转换。
   * 范围左边紧挨着（没有字母时就是光标左边紧挨着）一个英文标点时，多转这一个字符：react, → react，。
   * 转出来的句号、问号、叹号不提交整段，转错了还能再按一次还原。
   */
  private convertBeforeCursor(): void {
    let start = this.cursor;
    while (start > 0 && codeKey(this.items[start - 1]!) !== null) start--;
    const run = this.items.slice(start, this.cursor).map((it) => codeKey(it)!);
    let from = 0;
    for (let i = 0; i < run.length;) {
      if (run[i] === ';') from = ++i;
      else if (run[i + 1] === ';' && !this.scheme.takesSemicolon(run[i]!)) from = i += 2;
      else i += 2;
    }
    start += from;
    const keys = run.slice(from).join('');
    if (/[A-Z]/.test(keys)) return;
    const after: Item[] = [];
    const punct = this.punctBefore(start);
    if (punct) {
      start--;
      after.push({ kind: 'punct', ch: punct });
    }
    const before = this.items.slice(start, this.cursor);
    if (!before.some((it) => it.kind === 'en')) return;
    const { pairs, pending } = splitKeys(keys);
    for (const pair of pairs) after.push({ kind: 'syl', pair });
    if (pending) after.push({ kind: 'pending', key: pending });
    this.items.splice(start, before.length, ...after);
    this.cursor = start + after.length;
    this.converted = { start, count: after.length, before };
    this.typedOpen = pairs.length > 0;
    this.changed();
  }

  /** pos 左边紧挨着的英文标点转成的全角标点；不是英文标点、不该转（如 3.14 里的点）时返回 null。 */
  private punctBefore(pos: number): string | null {
    const it = this.items[pos - 1];
    if (it?.kind !== 'en') return null;
    const left = this.items.slice(0, pos - 1);
    // 数字的一部分：小数点，左右都是数字的逗号、冒号
    if (isDigit(left.at(-1)) && (it.ch === '.' || (/^[,:]$/.test(it.ch) && isDigit(this.items[pos])))) return null;
    // 段前面同一行里没配对的左半边也算：“你好" → “你好”；半角的 "hi" 右边那个不转，免得一半全角一半半角
    const before = this.context.slice(this.context.lastIndexOf('\n') + 1);
    const half = before + left.map((x) => (x.kind === 'en' ? x.ch : ' ')).join('');
    return convertSymbol(it.ch, half, [...this.openQuotes, ...left.flatMap((x) => (x.kind === 'punct' ? [x.ch] : []))]);
  }

  // ---------- 解码和排版 ----------

  private layout(): Layout {
    if (this.layoutCache?.version === this.version) return this.layoutCache;
    const n = this.items.length;
    const text: string[] = new Array(n).fill('');
    const raw: boolean[] = new Array(n).fill(false);
    const wordStart: boolean[] = new Array(n).fill(false);
    const where: ([number, number] | undefined)[] = new Array(n).fill(undefined);
    const pairs: string[] = this.items.map((it) => (it.kind === 'syl' ? it.pair : ''));
    const word: ([number, number] | undefined)[] = new Array(n).fill(undefined);
    const runs: Run[] = [];
    /** 给模型看的上文：带标点，不带粘贴的内容和没打完的键 */
    let read = this.judge?.context ?? '';
    let question: Question | undefined;
    for (let i = 0; i < n;) {
      const it = this.items[i]!;
      if (it.kind !== 'syl') {
        text[i] = it.kind === 'pending' ? it.key : it.kind === 'emoji' || it.kind === 'paste' ? it.text : it.ch;
        if (it.kind !== 'paste' && it.kind !== 'pending') read += text[i];
        i++;
        continue;
      }
      let j = i;
      while (j < n && this.items[j]!.kind === 'syl') j++;
      const r = runs.length;
      const decoder = (this.decoders[r] ??= this.deps.createDecoder());
      const syls = this.items.slice(i, j) as Syl[];
      this.syncDecoder(decoder, syls);
      if (!this.judge) decoder.prefer(null);
      const ranked = this.judge ? this.choose(this.judge, decoder, syls, read) : 'engine';
      const asking = typeof ranked === 'object' && 'texts' in ranked;
      if (asking) question ??= ranked;
      const dec = decoder.decode();
      for (const w of dec.words) {
        for (let k = w.start; k < w.end; k++) {
          const idx = i + k;
          where[idx] = [r, k];
          word[idx] = [i + w.start, i + w.end];
          raw[idx] = !!w.raw;
          if (w.pairs) pairs[idx] = w.pairs[k - w.start]!;
          text[idx] = w.raw ? w.text : Array.from(w.text)[k - w.start]!;
          wordStart[idx] = k === w.start;
        }
      }
      runs.push({ start: i, end: j, decoder, read, ...(asking ? {} : { ranked }) });
      read += text.slice(i, j).join('');
      i = j;
    }
    this.decoders.length = runs.length;
    this.layoutCache = { version: this.version, runs, text, raw, wordStart, where, pairs, word };
    if (question) this.layoutCache.question = question;
    else if (this.judge) this.saw(this.layoutCache);
    return this.layoutCache;
  }

  /** 这一串显示哪一句：模型打过分的按两边加起来的分数挑，返回排好的；没打过的先凑合一句，返回要问的。 */
  private choose(
    judge: Judge,
    decoder: SentenceDecoder,
    syls: readonly Syl[],
    context: string,
  ): Ranked[] | 'engine' | Question {
    decoder.prefer(null);
    // 只有一个词，这一行前面又没有字：模型没有依据，会把“缓存”挑成“还存”，不如词频准
    const typed = decoder.typedSentence();
    const best = decoder.decode();
    if (nothingBefore(context) && best.words.length === 1) {
      if (typed && typed.weight + TYPED_BONUS >= best.weight) decoder.prefer(typed);
      return 'engine';
    }
    let all = decoder.sentences(POOL);
    // 照按的那一句总要在里面；字一样的只留它
    if (typed) all = [typed, ...all.filter((d) => d.text !== typed.text)];
    if (all.length < 2) return [];
    const own = (d: Decoded) => decoder.ownUse(d);
    const sentences = judge.shortlist(context, all, own, typed);
    const ranked = this.committing ? null : judge.rank(context, sentences, own, typed);
    decoder.prefer(
      ranked?.[0]!.sentence ??
        closestTo(
          syls.map((s) => s.seen),
          sentences,
        ),
    );
    return ranked ?? { context, texts: sentences.map((d) => d.text) };
  }

  /** 让解码器的编码、锁定和这一串一致；尽量只做增量改动，保住解码器里的缓存。 */
  private syncDecoder(dec: SentenceDecoder, syls: readonly Syl[]): void {
    const want = syls.map((s) => codeId(s.pair, s.also));
    const have = dec.ids;
    let p = 0;
    while (p < want.length && p < have.length && want[p] === have[p]) p++;
    let s = 0;
    while (s < want.length - p && s < have.length - p && want[want.length - 1 - s] === have[have.length - 1 - s]) s++;
    if (p === have.length) {
      for (let k = p; k < want.length; k++) dec.push(syls[k]!.pair, syls[k]!.also);
    } else {
      for (let k = have.length - s - 1; k >= p; k--) dec.remove(k);
      for (let k = p; k < want.length - s; k++) dec.insert(k, syls[k]!.pair, syls[k]!.also);
    }
    // 锁定段：同一个 lockId 的连续几个固定字是一段
    const spans: { start: number; end: number; text: string }[] = [];
    for (let k = 0; k < syls.length;) {
      const id = syls[k]!.lockId;
      if (syls[k]!.fixed === undefined || id === undefined) {
        k++;
        continue;
      }
      let e = k;
      let t = '';
      while (e < syls.length && syls[e]!.lockId === id && syls[e]!.fixed !== undefined) t += syls[e++]!.fixed;
      spans.push({ start: k, end: e, text: t });
      k = e;
    }
    const key = (x: { start: number; end: number; text: string }) => `${x.start}:${x.end}:${x.text}`;
    const wantKeys = new Set(spans.map(key));
    for (const l of [...dec.locks]) if (!wantKeys.has(key(l))) dec.unlock(l.start);
    const haveKeys = new Set(dec.locks.map(key));
    for (const l of spans) if (!haveKeys.has(key(l))) dec.lock(l);
  }

  private units(): Unit[] {
    const L = this.layout();
    const tried = this.triedText();
    const firstOfLock = new Set<number>();
    const out: Unit[] = [];
    this.items.forEach((it, i) => {
      if (it.kind !== 'syl') {
        out.push({
          kind: it.kind,
          text: L.text[i]!,
          ...(it.kind === 'paste' ? { shown: it.shown } : {}),
        });
        return;
      }
      const t = tried.chars.get(i);
      const u: Unit = {
        kind: (t ? t.raw : L.raw[i]) ? 'raw' : 'hanzi',
        text: t?.text ?? L.text[i]!,
        keys: t?.pair ?? L.pairs[i]!,
      };
      const typed = it.typed ?? it.pair;
      if (typed !== u.keys) u.typed = typed;
      if (it.fixed !== undefined && it.lockId !== undefined) {
        u.lockId = it.lockId;
        if (!firstOfLock.has(it.lockId)) {
          firstOfLock.add(it.lockId);
          u.lockStart = true;
        }
        if (it.edited) u.edited = true;
      }
      if ((tried.start.get(i) ?? L.wordStart[i]) && this.items[i - 1]?.kind === 'syl') u.sep = true;
      out.push(u);
    });
    return out;
  }

  // ---------- 候选条（需求第 6 节，架构 4.3） ----------

  /**
   * 中文候选的分页，没有时是 null。选词状态从光标右边那个字开始选；输入状态打中文时出光标左边的（typedRun），
   * 打英文时不出。
   */
  private candidatePages(): ChineseCandidate[][] | null {
    if (!this.picking && (this.lang === 'en' || !this.opts.chineseCandidates || !this.typedOpen)) return null;
    const c = this.candCache;
    if (c && c.version === this.version && c.cursor === this.cursor && c.picking === this.picking)
      return c.pages.length ? c.pages : null;
    const L = this.layout();
    const { run, list, question } = this.picking ? this.pickCandidates(L) : this.typedCandidates(L);
    const pages = run ? this.withEmoji(list, this.emojiFor(L, run, list)) : [];
    this.candCache = { version: this.version, cursor: this.cursor, picking: this.picking, pages };
    if (question) this.candCache.question = question;
    return pages.length ? pages : null;
  }

  /** 选词状态的候选：光标右边的，第一个是最长的词。 */
  private pickCandidates(L: Layout): Found {
    const w = L.where[this.cursor];
    const run = w && L.runs[w[0]];
    if (!run) return { list: [] };
    const list = run.decoder.candidates(w[1]);
    // 光标在段首、前面又没有字：模型没有依据
    if (nothingBefore(run.read) && w[1] === 0) return { run, list };
    const size = (c: Candidate) => c.end - c.start;
    const groups = [list.filter((c) => size(c) > 1), list.filter((c) => size(c) === 1)];
    const ranked = this.rankCandidates(L, run, groups, PICK_WEIGHT);
    if (!ranked) return { run, list };
    if ('texts' in ranked) return { run, list, question: ranked };
    const all = ranked.flat();
    const longest = Math.max(...all.map(size));
    const first = all.find((c) => size(c) === longest)!;
    const rest = all.filter((c) => c !== first).map((c): Candidate => ({ ...c, kind: size(c) > 1 ? 'word' : 'char' }));
    return { run, list: [{ ...first, kind: 'longest' }, ...rest] };
  }

  /** 边打边出的候选：光标左边的；词不够时用往后猜的补满第一页的词位。 */
  private typedCandidates(L: Layout): Found {
    const typed = this.typedRun(L);
    const { run } = typed;
    if (!run) return { list: [] };
    const slots = wordsPerPage(this.opts.perPage);
    const at = typed.end - run.start;
    const plain = () => run.decoder.typedCandidates(at, slots);
    if (!this.judge) return { run, list: plain() };
    const list = run.decoder.typedCandidates(at, slots, JUDGED_CANDIDATES);
    const of = (kind: Candidate['kind']) => list.filter((c) => c.kind === kind);
    const words = of('word');
    const ranked = this.rankCandidates(L, run, [words, of('guess'), of('char')], TYPED_WEIGHT);
    if (!ranked) return { run, list: plain() };
    if ('texts' in ranked) return { run, list: plain(), question: ranked };
    const [best, guesses, chars] = ranked;
    return { run, list: [...best!, ...guesses!.slice(0, Math.max(0, slots - words.length)), ...chars!] };
  }

  /**
   * 让模型排候选：每一组里引擎排在前面的 JUDGED_CANDIDATES 个加上模型的分数重新排，其余的跟在后面。
   * 还没答的返回要问的；不该问的是 null，照引擎的。
   */
  private rankCandidates(
    L: Layout,
    run: Run,
    groups: readonly (readonly Candidate[])[],
    weight: number,
  ): Candidate[][] | Question | null {
    // 整句没问模型的（单独一个词、前面又没有字），候选也不问，道理一样
    if (!this.judge || run.ranked === 'engine') return null;
    const heads = groups.map((g) => g.slice(0, JUDGED_CANDIDATES));
    const asked = heads.flat();
    if (asked.length < 2) return null;
    const after = (text: readonly string[]) => ({
      context: run.read,
      texts: asked.map((c) => text.slice(run.start, run.start + c.start).join('') + c.text),
    });
    const question = after(L.text);
    const own = (c: Candidate) => run.decoder.wordOwnUse(c);
    // 和整句一起问的，答完前面可能换了几个字：候选之间谁更顺差不多，就用那时的，不为它再问一次
    const { askedWith } = this;
    const scored =
      this.judge.rescore(question, asked, weight, own) ??
      (askedWith?.version === this.version ? this.judge.rescore(after(askedWith.text), asked, weight, own) : null);
    if (!scored) return question;
    let at = 0;
    return groups.map((g, i) => [
      ...scored.slice(at, (at += heads[i]!.length)).sort((a, b) => b.score - a.score),
      ...g.slice(JUDGED_CANDIDATES),
    ]);
  }

  /**
   * 每页放哪个 emoji，好的在前：先是显示着的文字里挨着光标的那几个字的，长的在前（生日快乐 → 快乐），不管分词怎么切
   * （“喝咖啡”是一个词，也出 ☕）；单字只有自己是一个词时才算（“关心”不出 ❤️）。再是候选里的词的；
   * 候选里的单字的从第二页起才放，不然第一页打几个音节就冒一个不相干的；往后猜的词不出（架构 4.3）。
   */
  private emojiFor(L: Layout, run: Run, found: readonly Candidate[]): (EmojiCandidate | undefined)[] {
    const emoji = this.deps.emoji;
    if (!emoji || !this.opts.emojiCandidates) return [];
    const out = new Map<string, EmojiCandidate>();
    const lockOf = (i: number) => (this.items[i] as Syl | undefined)?.lockId;
    const add = (word: string, start: number, end: number) => {
      // 和别的候选一样不盖住后面的锁定词；也不把一个锁定词从中间切开
      if (lockOf(end) !== undefined && lockOf(end) === lockOf(end - 1)) return;
      for (let i = start + 1; i < end; i++) if (lockOf(i) !== undefined && lockOf(i) !== lockOf(start)) return;
      for (const text of emoji(word)) if (!out.has(text)) out.set(text, { text, kind: 'emoji', start, end });
    };
    const shown = (start: number, end: number) => {
      if (end - start > 1 || (L.word[start]![0] === start && L.word[start]![1] === end))
        add(L.text.slice(start, end).join(''), start, end);
    };
    if (this.picking) {
      for (let e = run.end; e > this.cursor; e--) shown(this.cursor, e);
    } else {
      const { end } = this.typedRun(L);
      let from = end;
      while (from > run.start && lockOf(from - 1) === undefined) from--;
      for (let i = from; i < end; i++) shown(i, end);
    }
    const from = (c: Candidate) => add(c.text, run.start + c.start, run.start + c.end);
    found
      .filter((c) => c.kind === 'word' || c.kind === 'longest')
      .slice(0, EMOJI_SOURCES)
      .forEach(from);
    const first = out.size > 0;
    found
      .filter((c) => c.kind === 'char')
      .slice(0, EMOJI_SOURCES)
      .forEach(from);
    return first ? [...out.values()] : [undefined, ...out.values()];
  }

  /** 每页最后放一个 emoji，占掉一个单字的位置；页不够多时剩下的不出；一个候选都没有时也不出，免得它成了第一个。 */
  private withEmoji(found: readonly Candidate[], emoji: readonly (EmojiCandidate | undefined)[]): ChineseCandidate[][] {
    return paginate(found, this.opts.perPage, (p) => !!emoji[p]).map((p, i) => (emoji[i] ? [...p, emoji[i]] : p));
  }

  /**
   * 光标左边正在打的那一串音节，到第 end 项为止，和它后面没打完的键。
   * 出候选时当作没打这个键（需求第 6 节）：候选不会每隔一键换一次，选的是前面那几个音节。
   */
  private typedRun(L: Layout): { run: Run | undefined; end: number; pending: Pending | undefined } {
    const last = this.items[this.cursor - 1];
    const pending = last?.kind === 'pending' ? last : undefined;
    const end = this.cursor - (pending ? 1 : 0);
    const w = L.where[end - 1];
    return { run: w && L.runs[w[0]], end, pending };
  }

  /**
   * 正在打的英文词的候选（需求第 8 节“英文候选”，架构 4.5）：光标紧挨在字母后面、又不在一个词中间时，
   * 拿光标左边的一到三个词当前缀去查，配上的词多的排前面；像 console.log 这样中间有符号的，最后那截也单独查。
   * 当前缀的词至少两个字母；多个词时最后一个词打一个字母就行。
   */
  private englishPages(): EnglishCandidate[][] | null {
    const source = this.deps.english;
    if (!source || !this.opts.englishCandidates || this.picking || this.lang !== 'en' || this.enBar !== 'open')
      return null;
    const last = this.items[this.cursor - 1];
    if (last?.kind !== 'en' || !/^[A-Za-z]$/.test(last.ch) || isAlnum(this.items[this.cursor])) return null;
    const c = this.enCache;
    if (c && c.version === this.version && c.cursor === this.cursor) return c.pages.length ? c.pages : null;

    let from = this.cursor;
    while (from > 0 && this.items[from - 1]!.kind === 'en') from--;
    const chars = this.items.slice(from, this.cursor).map((it) => (it as En).ch);
    /** 从第 p 个字符开始的词，跳过开头的括号、引号。 */
    const skipOpen = (p: number) => {
      while (!ALNUM.test(chars[p]!)) p++;
      return p;
    };
    const wordAt = chars.lastIndexOf(' ') + 1;
    const starts: number[] = [];
    for (let p = wordAt; starts.length < 2 && p >= 2 && chars[p - 2] !== ' ';) {
      p = chars.lastIndexOf(' ', p - 2) + 1;
      if (skipOpen(p) >= wordAt) break; // 前面那串只有符号（-- g），不是词
      starts.unshift(skipOpen(p));
    }
    const word = skipOpen(wordAt);
    if (chars.length - word >= 2) starts.push(word);
    let tail = chars.length;
    while (tail > word && /^[A-Za-z0-9']$/.test(chars[tail - 1]!)) tail--;
    if (tail > word && chars.length - tail >= 2) starts.push(tail);

    const found = new Map<string, EnglishCandidate>();
    for (const p of starts) {
      for (const text of source.complete(chars.slice(p).join(''), MAX_EN_CANDIDATES)) {
        if (!found.has(text)) found.set(text, { text, kind: 'en', start: from + p });
      }
    }
    const all = [...found.values()].slice(0, MAX_EN_CANDIDATES);
    const pages: EnglishCandidate[][] = [];
    for (let i = 0; i < all.length; i += this.opts.perPage) pages.push(all.slice(i, i + this.opts.perPage));
    this.enCache = { version: this.version, cursor: this.cursor, pages };
    return pages.length ? pages : null;
  }

  private bar(): Bar | null {
    const zh = this.candidatePages();
    if (zh) return { kind: this.picking ? 'pick' : 'typed', pages: zh };
    const en = this.englishPages();
    return en && { kind: 'en', pages: en };
  }

  /** 当前页高亮的是第几个，没有高亮是 -1。 */
  private highlightOf(bar: Bar): number {
    return this.highlight ?? (bar.kind === 'pick' ? 0 : -1);
  }

  private candidateBar(): CandidateBar | null {
    const bar = this.bar();
    if (!bar) return null;
    return {
      items: bar.pages[this.page]!.map((c) => ({ text: c.text, kind: c.kind })),
      page: this.page,
      pages: bar.pages.length,
      highlight: this.highlightOf(bar),
      ...(this.dismissOnly(bar) ? { dismiss: true as const } : {}),
    };
  }

  /**
   * 现在按 C-g 算不算“连按两次取消整段”里的一下：true 是不算（需求 5.4）。
   * 中文候选几乎一直在，收起它的那一下平常要算，不然快速按两次就取消不了整段了；
   * 刚选完词的不算（2026-12-25 Lenic 定）：这时多半是选错了，快按两下是要退回去，不是要丢掉整段；
   * 有改上去、还没选定的改法时也不算，道理一样：这一下是改回来。
   */
  private dismissOnly(bar: Bar): boolean {
    if (bar.kind === 'en' || this.trying) return true;
    return bar.kind === 'typed' ? this.highlight !== null : this.pickedAt === this.version;
  }

  /**
   * C-n / C-p：在候选之间移动高亮，走到页边就翻到下一页 / 上一页的头 / 尾（设计选择）。
   * 边打边出的候选从没有高亮开始，在第一个上再按 C-p 回到没有高亮。
   */
  private moveHighlight(d: 1 | -1): SegmentResult {
    const bar = this.bar();
    if (!bar) return this.result();
    const h = this.highlightOf(bar) + d;
    if (h >= 0 && h < bar.pages[this.page]!.length) this.highlight = h;
    else if (d > 0 && this.page + 1 < bar.pages.length) {
      this.page++;
      this.highlight = 0;
    } else if (d < 0 && this.page > 0) {
      this.page--;
      this.highlight = bar.pages[this.page]!.length - 1;
    } else if (d < 0) this.highlight = null;
    return this.result();
  }

  /** M-n / M-p：翻页，高亮回到页首（没有高亮时还是没有）；到头就不动。 */
  private turnPage(d: 1 | -1): SegmentResult {
    const bar = this.bar();
    if (!bar) return this.result();
    const p = this.page + d;
    if (p >= 0 && p < bar.pages.length) {
      this.page = p;
      if (this.highlight !== null) this.highlight = 0;
    }
    return this.result();
  }

  /** 选一个英文候选：换掉打的那几个字母，光标到词尾。候选条收起，不自动加空格。 */
  private pickEnglish(c: EnglishCandidate): SegmentResult {
    const after = Array.from(c.text, (ch): Item => ({ kind: 'en', ch }));
    const before = this.items.splice(c.start, this.cursor - c.start, ...after);
    this.cursor = c.start + after.length;
    this.enBar = 'idle';
    this.records.push({ kind: 'en', before, after });
    this.changed();
    return this.result();
  }

  /** 现在的光标，记在选择里，撤销时回到这里。 */
  private cursorMark(): CursorMark {
    return { right: this.items[this.cursor] ?? null, picking: this.picking };
  }

  /** 选一个 emoji：换掉那个词，光标到它后面（后面有没打完的键时还在键后面）。换掉的字不上屏，也就不会学。 */
  private pickEmoji(c: EmojiCandidate): SegmentResult {
    const from = this.cursorMark();
    const after: Item[] = [{ kind: 'emoji', text: c.text }];
    const before = this.items.splice(c.start, c.end - c.start, ...after);
    this.cursor = this.picking ? c.start + 1 : this.cursor - before.length + 1;
    this.lang = 'zh';
    this.records.push({ kind: 'emoji', before, after, from });
    this.changed();
    this.pickedAt = this.version;
    return this.result();
  }

  /**
   * 选当前页第 index 个候选（从 1 开始）：插入、锁定（需求 5.3，架构 4.3）。选词状态下光标到词尾，接着选下一个；
   * 输入状态下选的是光标左边的，光标留在原处接着打。往后猜的词，还没打的音节接在后面，一起锁定；
   * 打了一半的键正好是它下一个音节的第一个键时用掉，否则留在后面。
   */
  private pick(index: number): SegmentResult {
    const cand = this.bar()?.pages[this.page]?.[index - 1];
    if (!cand) return this.result(); // 候选条没显示或没有这一个：不起作用
    this.settle(); // 改着的时候候选条没变过，cand 照样对得上
    if (cand.kind === 'en') return this.pickEnglish(cand);
    if (cand.kind === 'emoji') return this.pickEmoji(cand);
    const L = this.layout();
    const left = this.typedRun(L);
    const run = this.picking ? L.runs[L.where[this.cursor]![0]]! : left.run!;
    const p = run.start + cand.start;
    const e = run.start + cand.end;
    const chars = Array.from(cand.text);
    const id = this.nextLockId++;
    const rec: LockRecord = { ids: [id], displaced: new Map(), from: this.cursorMark() };
    if (cand.rest) {
      const added = cand.rest.map((pair, i): Syl => ({
        kind: 'syl',
        pair,
        fixed: chars[chars.length - cand.rest!.length + i]!,
        lockId: id,
      }));
      const used = left.pending && this.scheme.canStart(cand.rest[0]!, left.pending.key) ? left.pending : undefined;
      this.items.splice(left.end, used ? 1 : 0, ...added);
      this.cursor += added.length - (used ? 1 : 0);
      rec.guessed = { added, pending: used };
    }
    const typed = cand.rest ? left.end : e; // 往后猜的字已经是锁定的样子了，下面只管打出来的
    const touch = (i: number) => {
      const s = this.items[i] as Syl;
      if (!rec.displaced.has(s)) rec.displaced.set(s, before(s));
      // 改过按偏的键的，按改好以后的编码定下来
      respell(s, L.pairs[i]!);
      return s;
    };
    const wd = L.word[p];
    if (chars.length === 1 && wd && wd[0] < p && !L.raw[p]) {
      // 在一个词中间选单字：只换这个字，词的边界不变，整个词作为一个锁定词固定
      for (let i = wd[0]; i < wd[1]; i++) {
        const s = touch(i);
        const ch = i === p ? chars[0]! : L.text[i]!;
        s.edited = wasEdited(s, L.text[i]!, ch);
        s.fixed = ch;
        s.lockId = id;
      }
      if (this.picking) this.cursor = p + 1;
    } else {
      // 原来光标所在的锁定词：左边部分保留（成为单独的锁定词），候选右边剩下的字解除锁定
      const old = (this.items[p] as Syl).lockId;
      if (old !== undefined) {
        for (let i = e; i < run.end && (this.items[i] as Syl).lockId === old; i++) {
          const s = touch(i);
          delete s.fixed;
          delete s.lockId;
          delete s.edited;
        }
      }
      for (let i = p; i < typed; i++) {
        const s = touch(i);
        const ch = chars[i - p]!;
        s.edited = wasEdited(s, L.text[i]!, ch);
        s.fixed = ch;
        s.lockId = id;
      }
      if (this.picking) this.cursor = e;
    }
    this.lang = 'zh'; // 光标在刚选的字后面
    this.records.push(rec);
    this.changed();
    this.pickedAt = this.version;
    return this.result();
  }

  /** Tab：接受建议（需求 5.3）。出着英文补全时选高亮的，没有高亮选第一个；否则改第一处可能转错的词，没有就不起作用。 */
  private accept(): SegmentResult {
    const bar = this.bar();
    return bar?.kind === 'en' ? this.pick(Math.max(this.highlightOf(bar), 0) + 1) : this.toggleChange(1);
  }

  // ---------- 可能转错的词（需求第 6 节，架构 4.7） ----------

  /** 画在普通候选下面的那几处，按数字的先后。 */
  private changeHints(): ChangeHint[] | undefined {
    if (this.trying) {
      const { list, on } = this.trying;
      return list.map((f, i) => ({ ...this.hint(f, i), ...(on.includes(i) ? { applied: true as const } : {}) }));
    }
    const list = this.fixes();
    return list.length ? list.map((f, i) => this.hint(f, i)) : undefined;
  }

  private hint(f: Fix, i: number): ChangeHint {
    return { digit: this.opts.perPage + 1 + i, text: f.text };
  }

  /**
   * 句子里可能转错的词，最可疑的在前：把分数接近的备选整句拆成一处一处的改法，一样的合成一处，
   * 前面几处一起改就能得到的不单列。
   * 段里有几个中文串时放在一起比；锁定的字已经定了，不会在里面。
   * 选词状态下正在选的那个词不算：它的候选已经列在眼前了。
   * 刚打的是英文、数字、空格时先不提示：接着按的数字多半就是数字（iPhone 6、16），按 Tab 是要补全。
   * 手机上改过按偏的键时，换回照按的放在最前面，关掉了提示（fixGap 是 0）也有：改错了要退得回去。
   */
  private fixes(): Fix[] {
    const max = Math.min(MAX_FIXES, 9 - this.opts.perPage);
    if (!this.fixesOpen) return [];
    if (!this.picking && this.items[this.cursor - 1]?.kind === 'en') return [];
    const c = this.fixCache;
    if (c && c.version === this.version && c.cursor === this.cursor && c.picking === this.picking) return c.list;
    const L = this.layout();
    const picked = this.picking ? L.word[this.cursor] : undefined;
    const list = this.typedBack(L);
    const found = (this.opts.fixGap > 0 ? L.runs : [])
      .flatMap((r) =>
        this.alternatives(r).flatMap(({ changes, gap }) =>
          changes.map((ch) => ({
            gap,
            label: `${ch.from}→${ch.text}`,
            start: r.start + ch.start,
            end: r.start + ch.end,
            words: ch.words.map((w): FixWord => ({ ...w, start: r.start + w.start, end: r.start + w.end })),
          })),
        ),
      )
      .filter((ch) => !picked || ch.end <= picked[0] || ch.start >= picked[1])
      .sort((a, b) => a.gap - b.gap);
    const byLabel = new Map<string, typeof found>();
    for (const ch of found) {
      const same = byLabel.get(ch.label) ?? [];
      if (same.every((o) => ch.end <= o.start || ch.start >= o.end)) byLabel.set(ch.label, [...same, ch]);
    }
    for (const [label, places] of byLabel) {
      if (list.length >= max) break;
      const fix = {
        text: places.length > 1 ? `${label} ×${places.length}` : label,
        words: places.flatMap((ch) => ch.words),
      };
      if (!composedOf(list, fix, L.text)) list.push(fix);
    }
    this.fixCache = { version: this.version, cursor: this.cursor, picking: this.picking, list };
    return list;
  }

  /** 改过按偏的键的那几处，各怎么换回照按的；按整个词换，挨着的合成一处。离光标近的在前。 */
  private typedBack(L: Layout): Fix[] {
    const ranges: [number, number][] = [];
    this.items.forEach((it, i) => {
      if (it.kind !== 'syl' || L.pairs[i] === it.pair) return;
      const [start, end] = L.word[i]!;
      const last = ranges.at(-1);
      if (last && last[1] >= start && L.where[last[0]]![0] === L.where[i]![0]) last[1] = end;
      else ranges.push([start, end]);
    });
    const far = ([start, end]: [number, number]) =>
      this.cursor < start ? start - this.cursor : Math.max(0, this.cursor - end);
    return ranges
      .sort((a, b) => far(a) - far(b))
      .flatMap(([start, end]): Fix[] => {
        const run = L.runs[L.where[start]![0]]!;
        const words = run.decoder
          .asTyped(start - run.start, end - run.start)
          .map((w): FixWord => ({ ...w, start: run.start + w.start, end: run.start + w.end, typed: true }));
        const from = L.text.slice(start, end).join('');
        const text = words.map((w) => w.text).join('');
        return text && text !== from ? [{ text: `${from}→${text}`, words }] : [];
      })
      .slice(0, MAX_TYPED_BACK);
  }

  /** 一串里分数接近的备选整句；问模型的，按两边加起来的分数比，还没答的先不提示。 */
  private alternatives(r: Run): Alternative[] {
    const { fixGap } = this.opts;
    if (r.ranked === 'engine') return alternativesOf(r.decoder, fixGap);
    const [first, ...others] = r.ranked ?? [];
    return others
      .map(({ sentence, score }) => ({
        changes: changesBetween(first!.sentence, sentence),
        gap: (first!.score - score) / FIX_GAP_SCALE,
      }))
      .filter((a) => a.gap <= fixGap && a.changes.length > 0);
  }

  /**
   * 第 index 处（从 1 开始）改上去，已经改了的改回来；几处可以都改，碰到同一个字的只留最后改的那个。
   * 光标、中英文、候选条都不动，列出来的那几处也不变。
   */
  private toggleChange(index: number): SegmentResult {
    const list = this.trying?.list ?? this.fixes();
    const fix = list[index - 1];
    if (!fix) return this.result();
    const was = this.trying?.on ?? [];
    const on = was.includes(index - 1)
      ? was.filter((i) => i !== index - 1)
      : [...was.filter((i) => !overlaps(list[i]!, fix)), index - 1];
    this.trying = on.length ? { list, on } : null;
    this.toggled = true;
    return this.result();
  }

  /** 改上去的几处换掉了哪些字、那里的词从哪开始。 */
  private triedText(): { chars: Map<number, ShownChar & { raw: boolean }>; start: Map<number, boolean> } {
    const chars = new Map<number, ShownChar & { raw: boolean }>();
    const start = new Map<number, boolean>();
    for (const w of this.triedWords()) {
      charsOf(w).forEach((text, k) => {
        const i = w.start + k;
        chars.set(i, { text, pair: w.pairs?.[k] ?? (this.items[i] as Syl).pair, raw: !!w.raw });
        start.set(i, k === 0);
      });
      start.set(w.end, true);
    }
    return { chars, start };
  }

  /** 改上去的几处换上来的词。 */
  private triedWords(): Fix['words'] {
    return this.trying?.on.flatMap((i) => this.trying!.list[i]!.words) ?? [];
  }

  /** 选定改上去的几处：换过的词锁定。一处都没改时什么都不做。 */
  private settle(): void {
    if (!this.trying) return;
    const words = this.triedWords();
    const L = this.layout();
    const { chars } = this.triedText();
    const shown = new Map(
      this.items.flatMap((it, i): [Item, ShownChar][] =>
        it.kind === 'syl' ? [[it, chars.get(i) ?? { text: L.text[i]!, pair: L.pairs[i]! }]] : [],
      ),
    );
    this.trying = null;
    this.lockShown(shown, words);
  }

  /**
   * 锁定 words 这几个词，记成一次选择。锁定以后解码器可能把别处也跟着改，
   * 变了的也按 shown 锁住：看到的是哪一句，留下的就是哪一句。
   * 换回照按的里有不合法的两键时没有字可锁，只是以后不再猜它。
   */
  private lockShown(shown: ReadonlyMap<Item, ShownChar>, words: Fix['words']): void {
    const rec: LockRecord = { ids: [], displaced: new Map() };
    this.records.push(rec);
    for (let todo = words; ;) {
      const was = this.layout();
      for (const { start, end, typed, raw } of todo) {
        const id = this.nextLockId++;
        rec.ids.push(id);
        for (let i = start; i < end; i++) {
          const s = this.items[i] as Syl;
          const ch = shown.get(s) ?? { text: was.text[i]!, pair: was.pairs[i]! };
          if (!rec.displaced.has(s)) rec.displaced.set(s, before(s));
          respell(s, ch.pair);
          if (raw) continue;
          s.edited = !typed && wasEdited(s, was.text[i]!, ch.text);
          s.fixed = ch.text;
          s.lockId = id;
        }
      }
      if (todo.length) this.changed();
      const L = this.layout();
      const off = this.items.flatMap((it, i) =>
        shown.has(it) && shown.get(it)!.text !== L.text[i] ? [L.word[i]!] : [],
      );
      if (!off.length) return;
      todo = [...new Map(off.map(([start, end]) => [start, { text: '', start, end }])).values()];
    }
  }

  // ---------- 撤销锁定（需求 5.4） ----------

  /**
   * C-g：候选条显示着时先收起它，变成输入状态；边打边出的有高亮时先取消高亮（算不算连按看 state 的 dismiss）。
   * 没有候选条时，撤销最近一次还在的锁定，那个词和光标恢复到选之前的样子。
   * 没有锁定时只收起可能转错的词。
   * 有改上去、还没选定的改法时，先改回最后改的那一处。
   */
  private undoLock(): SegmentResult {
    if (this.trying) {
      const on = this.trying.on.slice(0, -1);
      this.trying = on.length ? { ...this.trying, on } : null;
      return this.result();
    }
    const bar = this.bar();
    if (bar) {
      if (bar.kind === 'pick') this.picking = false;
      else if (this.highlight !== null) {
        this.highlight = null;
        return this.result();
      } else if (bar.kind === 'en') this.enBar = 'closed';
      else this.typedOpen = false;
      if (bar.kind !== 'en') this.fixesOpen = false;
      this.page = 0;
      this.highlight = null;
      return this.result();
    }
    if (!this.records.length) this.fixesOpen = false;
    while (this.records.length) {
      const rec = this.records.pop()!;
      if ('after' in rec) {
        if (this.undoReplace(rec)) break;
        continue;
      }
      const alive = this.items.some(
        (it) =>
          it.kind === 'syl' &&
          (rec.ids.includes(it.lockId!) || (it.lockId === undefined && !it.also && !!rec.displaced.get(it)?.also)),
      );
      if (!alive) continue;
      if (rec.guessed) this.undoGuess(rec.guessed, rec);
      for (const it of this.items) {
        if (it.kind !== 'syl' || !rec.ids.includes(it.lockId!)) continue;
        const prev = rec.displaced.get(it);
        delete it.fixed;
        delete it.lockId;
        delete it.edited;
        if (prev) Object.assign(it, prev);
      }
      for (const [s, prev] of rec.displaced) {
        if (s.lockId === undefined && this.items.includes(s)) Object.assign(s, prev);
      }
      this.typedOpen = false; // 按错数字选了候选时，撤销后接着打数字就行
      if (rec.from) this.restoreCursor(rec.from);
      this.changed();
      break;
    }
    return this.result();
  }

  /** 光标回到选之前的地方和状态；右边那一项已经删掉时停在 fallback（不给就不动）。 */
  private restoreCursor({ right, picking }: CursorMark, fallback = this.cursor): void {
    const i = right ? this.items.indexOf(right) : this.items.length;
    this.cursor = -1; // 光标可能没挪，也要重新判断中英文
    this.setCursor(i >= 0 ? i : fallback);
    this.picking &&= picking;
  }

  /** 拿掉往后猜的词多出来的音节，还给它用掉的那个键；后来改过或删掉的不管。 */
  private undoGuess({ added, pending }: NonNullable<LockRecord['guessed']>, { ids: [id], from }: LockRecord): void {
    const at = this.items.indexOf(added[0]!);
    const intact = at >= 0 && added.every((s, i) => this.items[at + i] === s && s.lockId === id);
    if (intact && pending && (this.items[at + added.length] ?? null) === from?.right) {
      this.items.splice(at + added.length, 0, pending);
      if (this.cursor >= at + added.length) this.cursor++;
    }
    const gone = new Set<Item>(added.filter((s) => s.lockId === id));
    this.cursor -= this.items.slice(0, this.cursor).filter((it) => gone.has(it)).length;
    this.items = this.items.filter((it) => !gone.has(it));
  }

  /** 选的英文词或 emoji 还原样在段里时，换回原来打的；候选条不再冒出来，按错数字选了候选时接着打数字就行。 */
  private undoReplace({ before, after, from }: ReplacePick): boolean {
    const at = this.items.indexOf(after[0]!);
    if (at < 0 || !after.every((it, i) => this.items[at + i] === it)) return false;
    this.items.splice(at, after.length, ...before);
    if (from) {
      this.restoreCursor(from, at + before.length);
      this.changed();
      return true;
    }
    this.cursor = at + before.length;
    this.lang = 'en';
    this.picking = false;
    this.enBar = 'closed';
    this.changed();
    return true;
  }

  // ---------- 删词（M-S-d，架构 4.3） ----------

  /**
   * 删光标所在的词（以分隔符为界）：选词状态是光标右边那个字的，输入状态是左边那个字的：从词库删除、解锁、按删除后的词库重新解码。
   * 单字不从词库删，不起作用。正在打英文时只删高亮的那个英文候选；没有高亮、候选收起了都不起作用，
   * 不能去删光标旁边的中文词。
   */
  private deleteWord(): SegmentResult {
    const bar = this.bar();
    if (bar?.kind === 'en') {
      if (this.highlight !== null) {
        this.deps.english!.remove(bar.pages[this.page]![this.highlight]!.text);
        this.enCache = null;
        this.page = 0;
        this.highlight = null;
      }
      return this.result();
    }
    if (!this.picking && this.lang === 'en') return this.result();
    const L = this.layout();
    const at = this.picking ? this.cursor : this.cursor - 1;
    const wd = L.word[at];
    if (!wd || L.raw[at] || wd[1] - wd[0] < 2) return this.result();
    const syls = this.items.slice(wd[0], wd[1]) as Syl[];
    const text = L.text.slice(wd[0], wd[1]).join('');
    this.deps.deleteWord?.({ text, pairs: L.pairs.slice(wd[0], wd[1]) });
    for (const s of syls) {
      delete s.fixed;
      delete s.lockId;
      delete s.edited;
    }
    for (const d of this.decoders) d.refreshLexicon();
    this.changed();
    return this.result();
  }

  // ---------- 提交（需求 5.3、第 8 节，架构 4.4） ----------

  /** 提交整段。dropSpace：段尾按空格提交，最后那个空格不上屏；别的提交（回车、结束标点）照显示的上屏。 */
  private commit(dropSpace = false): SegmentResult {
    this.committing = true;
    const units = this.units();
    if (dropSpace) units.pop();
    this.closed = true;
    return { type: 'committed', text: this.commitText(units), units };
  }

  private commitText(units: readonly Unit[]): string {
    return committedText(units, this.opts.autoSpace).text;
  }
}

/**
 * 提交时上屏的文字（已加中英间空格），以及每个单元在这段文字里结束的位置（按 Unicode 码点数）。
 * 上屏后按退格撤回学习时，学习模块据此知道删掉了哪些单元（docs/architecture.md 第 3 节）。
 */
export function committedText(units: readonly Unit[], autoSpace: boolean): { text: string; ends: number[] } {
  const spaced = autoSpace ? autoSpaces(units) : new Set<number>();
  let out = '';
  let len = 0;
  const ends: number[] = [];
  units.forEach((u, i) => {
    if (spaced.has(i)) {
      out += ' ';
      len++;
    }
    out += u.text;
    len += Array.from(u.text).length;
    ends.push(len);
  });
  return { text: out, ends };
}

/** 定下一个音节的编码，以后不再猜。 */
function respell(s: Syl, pair: string): void {
  s.typed ??= s.pair;
  s.pair = pair;
  delete s.also;
}

/** 一个音节现在的样子，撤销时照它恢复。 */
function before({ pair, also, fixed, lockId, edited }: Syl): Omit<Syl, 'kind' | 'seen' | 'typed'> {
  return {
    pair,
    ...(also ? { also } : {}),
    ...(fixed === undefined ? {} : { fixed }),
    ...(lockId === undefined ? {} : { lockId }),
    ...(edited === undefined ? {} : { edited }),
  };
}

/** 锁定成 ch 的字算不算改过：锁定前显示的不是它，或者它本来就是改过之后锁定的同一个字。 */
function wasEdited(s: Syl, shown: string, ch: string): boolean {
  return shown !== ch || (!!s.edited && s.fixed === ch);
}

/**
 * 上屏的文字，粘贴的内容换成同样多的占位字符：服务端留着当下一段的上下文，但不留粘贴的内容。
 * 字数不变，客户端按字数说光标前还有几个字时才对得上。
 */
export function committedContext(units: readonly Unit[], autoSpace: boolean): string {
  const { text, ends } = committedText(units, autoSpace);
  if (!units.some((u) => u.kind === 'paste')) return text;
  const chars = Array.from(text);
  units.forEach((u, i) => {
    if (u.kind === 'paste') chars.fill('\ufffc', ends[i]! - Array.from(u.text).length, ends[i]!);
  });
  return chars.join('');
}

/** 判断加不加空格时看的一个字：汉字、能连成一串的半角字符，还是别的。 */
interface Cell {
  kind: 'han' | 'run' | 'other';
  ch: string;
  /** 它是第几个单元的第一个字；在一个单元中间时没有，那里不能加空格 */
  unit?: number;
}

/** 粘贴的内容一个字一个字地看，别的单元一个算一个字。 */
function spacingCells(units: readonly Unit[]): Cell[] {
  return units.flatMap((u, unit): Cell[] => {
    const half = (ch: string) => ALNUM.test(ch) || SYMBOL.test(ch);
    if (u.kind === 'paste') {
      return Array.from(u.text, (ch, k) => ({
        kind: HAN.test(ch) ? 'han' : half(ch) ? 'run' : 'other',
        ch,
        ...(k === 0 ? { unit } : {}),
      }));
    }
    const kind = u.kind === 'hanzi' && HAN.test(u.text) ? 'han' : u.kind === 'en' && half(u.text) ? 'run' : 'other';
    return [{ kind, ch: u.text, unit }];
  });
}

/**
 * 哪些单元前面要自动加一个空格（需求第 8 节“自动加空格”）。
 * 连着的半角字母、数字、符号是一串，里面有字母或数字时，串的哪一头紧挨着汉字，那一头就加一个。
 * 串的那一头是符号时，只有 spaceBeforeSymbol / spaceAfterSymbol 认的才加：“价格=5”“foo(你好)”不加。
 * 整串只有一个符号、两边都紧挨着汉字时，spaceAroundSymbol 认的两边都加：“六合彩 - 七尾”。
 * 全角标点不是汉字，空格把串断开，所以挨着标点不加，已经有空格也不再加。
 * 粘贴的内容照样看它两头的字，但里面不加，原样保留。
 */
function autoSpaces(units: readonly Unit[]): Set<number> {
  const at = new Set<number>();
  const cells = spacingCells(units);
  const add = (i: number) => {
    const unit = cells[i]!.unit;
    if (unit !== undefined) at.add(unit);
  };
  for (let i = 0; i < cells.length; i++) {
    if (cells[i]!.kind !== 'run') continue;
    let end = i + 1;
    while (cells[end]?.kind === 'run') end++;
    const run = cells
      .slice(i, end)
      .map((c) => c.ch)
      .join('');
    const hanBefore = cells[i - 1]?.kind === 'han';
    const hanAfter = cells[end]?.kind === 'han';
    if (/[A-Za-z0-9]/.test(run)) {
      if (hanBefore && (ALNUM.test(run[0]!) || spaceBeforeSymbol(run))) add(i);
      if (hanAfter && (ALNUM.test(run.at(-1)!) || spaceAfterSymbol(run))) add(end);
    } else if (run.length === 1 && spaceAroundSymbol(run) && hanBefore && hanAfter) {
      add(i);
      add(end);
    }
    i = end;
  }
  return at;
}
