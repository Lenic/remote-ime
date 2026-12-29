// 配置（docs/architecture.md 第 9 节）：服务端地址和密码存在各客户端本地，其余都存在服务端，
// 随 hello.ok 下发，改了以后推给所有连接。改配置的地方是设置页（web/settings.html，接口在 api.ts）。
//
// user.db 的 setting 表里只存和默认值不同的项（键 'config'，一个 JSON 对象），
// 所以以后改默认值，没改过的人自动跟着变。终端名单只存加了哪些、去了哪些，道理一样：
// 你加过一个终端以后，我们再往自带的名单里加新的，你也能用上。

import type { Observable } from 'rxjs';

import type { Scheme } from '../engine/index.ts';
import type { UserStore } from '../learn/store.ts';
import type { SegmentOptions } from '../segment/segment.ts';

import { BehaviorSubject } from 'rxjs';

import { DEFAULT_PER_PAGE, MAX_PER_PAGE, MIN_PER_PAGE } from '../engine/pages.ts';
import { BUILTIN_SCHEMES, builtinScheme, parseLayout } from '../engine/scheme.ts';
import { CONFIG_SETTING } from '../learn/store.ts';
import { DEFAULT_PASTE_MARKS } from '../segment/paste.ts';
import { DEFAULT_END_PUNCT } from '../segment/punct.ts';
import { DEFAULT_FIX_GAP } from '../segment/segment.ts';

import { MAX_CONTEXT_CHARS } from './protocol.ts';

/**
 * 键位表：段内操作 → 按键，Emacs 的 kbd 写法（`M-f`、`C-g`、`<left>`、`M-S-d`）。
 * 一个操作可以有几个键；M- 在 macOS 普通应用里按配置 macosMeta 对应 ⌘ 或 ⌥。
 * toggleLang 是段里切换中英；macosToggleKey、emacsToggleKey 是没有段时的切换键，在段里也管用。
 * 数字键选候选和改法、连按两次取消（cancel）是固定的，不在表里配：数字键原样用 seg.key 发，
 * 服务端在出候选条时当选择；连按两次 undoLock 的键在 doubleCancelMs 内就发 cancel。
 */
export type Keymap = Partial<
  Record<
    | 'right'
    | 'left'
    | 'wordRight'
    | 'wordLeft'
    | 'start'
    | 'end'
    | 'candNext'
    | 'candPrev'
    | 'pageNext'
    | 'pagePrev'
    | 'space'
    | 'accept'
    | 'deleteLeft'
    | 'deleteRight'
    | 'deleteWordRight'
    | 'deleteToEnd'
    | 'deleteWord'
    | 'undoLock'
    | 'commit'
    | 'toggleLang'
    | 'paste',
    string[]
  >
>;

/** 默认键位表，按需求 5.2：C- 按字、M- 按词，C-n C-p 管候选，和 Emacs 的习惯一样（2026-12-27 Lenic 定）；不带修饰键的 ← → ↑ ↓ PageUp PageDown 是备用键（架构第 2 节）。 */
export const DEFAULT_KEYMAP: Readonly<Required<Keymap>> = {
  right: ['C-f', '<right>'],
  left: ['C-b', '<left>'],
  wordRight: ['M-f'],
  wordLeft: ['M-b'],
  start: ['C-a'],
  end: ['C-e'],
  candNext: ['C-n', '<down>'],
  candPrev: ['C-p', '<up>'],
  pageNext: ['M-n', '<next>'],
  pagePrev: ['M-p', '<prior>'],
  space: ['SPC'],
  accept: ['TAB'],
  deleteLeft: ['DEL'],
  deleteRight: ['C-d'],
  deleteWordRight: ['M-d'],
  deleteToEnd: ['C-k'],
  deleteWord: ['M-S-d'],
  undoLock: ['C-g', '<escape>'],
  commit: ['RET'],
  toggleLang: ['M-j'],
  // macOS 和 Emacs 各自的习惯都认；没有段时这几个键归应用（和 Emacs）自己
  paste: ['C-v', 'C-y', 'M-v'],
};

/** 候选条的皮肤：每个名字一个样式文件 server/web/skins/<名字>.css（怎么加见 server/web/README.md 第 5 节）。 */
export const BAR_SKINS = ['macos', 'glass', 'plain'] as const;

/**
 * macOS 客户端切换中英的键：单按一个修饰键。没有段时按修饰键加字母的组合键，多半先被应用拿走，所以不能选。
 * 只收右边的 ⌘ 和 ⌥：左边的和 ⌃ 整天用来按快捷键，按下又反悔就会误切。
 */
export const MACOS_TOGGLE_KEYS = ['shift', 'left-shift', 'right-shift', 'right-command', 'right-option'] as const;

/** 双拼方案的选项：内置的几种，custom 是用户自己写的布局（shuangpinLayout）。 */
export const SHUANGPIN_CHOICES = [...BUILTIN_SCHEMES, 'custom'] as const;

export interface Config {
  /** 双拼方案；换了以后从下一段起用新的 */
  shuangpin: (typeof SHUANGPIN_CHOICES)[number];
  /** 用户自己写的布局，整份文件的内容（格式见 docs/shuangpin.md）；没写过是空串 */
  shuangpinLayout: string;
  /** 提交时英文和中文之间自动加空格 */
  autoSpace: boolean;
  /** 在段里打英文时出候选；关掉时也不学英文词 */
  englishCandidates: boolean;
  /** 打中文时边打边出候选；光标左移以后的候选不归它管 */
  chineseCandidates: boolean;
  /** 中文候选里带 emoji */
  emojiCandidates: boolean;
  /** 提示可能转错的词：备选整句的分数低多少以内才算，越大提示得越多，0 是不提示 */
  fixGap: number;
  /** 引擎转出几种整句以后，让小模型（rerank/）再挑一遍；没装模型时开着也没用 */
  rerank: boolean;
  /** 每个键最多等小模型多久（毫秒），到了就先出没挑过的 */
  rerankWaitMs: number;
  /** 候选条方向 */
  barOrientation: 'horizontal' | 'vertical';
  /** 候选条的皮肤（只有 macOS 客户端用） */
  barSkin: (typeof BAR_SKINS)[number];
  /**
   * macOS：悬浮条里的每一行最多多宽，按几个汉字算（一个英文字母约半个）。
   * 段更长时只露光标附近，候选更长时中间省略；屏幕放不下这么宽时以屏幕为准
   */
  barMaxWidth: number;
  /** 开启英文段的键 */
  englishKey: string;
  /** 会提交整段的中文结束标点 */
  endPunct: string[];
  /** 连按两次 C-g / Esc 取消整段的间隔（毫秒，客户端计时） */
  doubleCancelMs: number;
  /** 开始一段时发送的光标前文字长度（字） */
  contextChars: number;
  /** macOS 其他应用里 M- 对应的键 */
  macosMeta: 'command' | 'option';
  /** 每页候选数，5 到 9；剩下的数字键留给可能转错的词的改法 */
  perPage: number;
  /** 段内词间分隔符 */
  separator: string;
  /** Emacs 和 macOS 内嵌显示：锁定的词前后加的一对符号 [左, 右]，各一个字符 */
  lockMarks: [string, string];
  /** 粘贴进段里的内容前后加的一对符号 [左, 右]，各一个字符；只是显示，不上屏 */
  pasteMarks: [string, string];
  /** 客户端发心跳的间隔（毫秒） */
  heartbeatMs: number;
  /** 连续几次心跳没回就判定断开 */
  heartbeatMisses: number;
  /** 按了键多久没回复就判定断开（毫秒） */
  keyTimeoutMs: number;
  /** 上屏后按退格撤回学习的时间窗（毫秒，客户端计时） */
  undoWindowMs: number;
  /** 读不到光标前文字时，上次提交的段在服务端内存里保留多久（毫秒） */
  lastCommitTtlMs: number;
  /** macOS：没上屏的段画在哪：inline 内嵌，画在应用里；panel 普通，和候选一起画在客户端自己的悬浮条里 */
  segmentDisplay: 'inline' | 'panel';
  /** macOS：不管 segmentDisplay 是什么，始终用普通模式的应用（bundle id），默认是终端 */
  panelApps: string[];
  /**
   * macOS：panelApps 里不是终端的那些，上屏时换行照旧。别的都当终端：换行、Tab 换成空格，免得命令马上执行。
   * 名单反着记，漏了也只是少个换行；自带的终端写进来也不算（客户端判断）
   */
  notTerminals: string[];
  /** macOS：切换中英的键，段里段外都是它 */
  macosToggleKey: (typeof MACOS_TOGGLE_KEYS)[number];
  /** Emacs：切换中英的键（kbd 写法），没有段时绑在 ime-mode 里，段里也管用 */
  emacsToggleKey: string;
  keymap: Required<Keymap>;
}

/** 改配置时给的局部配置：键位表也可以只给几个操作。 */
export type ConfigPatch = Partial<Omit<Config, 'keymap'>> & { keymap?: Keymap };

/** 自带的终端名单（docs/architecture.md 第 9 节）：bundle id → 名字，还没用过的终端在设置页里也写得出名字。 */
export const BUILTIN_TERMINALS: Readonly<Record<string, string>> = {
  'com.apple.Terminal': 'Terminal',
  'com.googlecode.iterm2': 'iTerm2',
  'com.mitchellh.ghostty': 'Ghostty',
  'com.github.wez.wezterm': 'WezTerm',
  'org.alacritty': 'Alacritty',
  'net.kovidgoyal.kitty': 'kitty',
  'dev.warp.Warp-Stable': 'Warp',
};

/** 默认的悬浮条应用：自带的终端，设置页可以加进或移出。 */
export const DEFAULT_PANEL_APPS: readonly string[] = Object.keys(BUILTIN_TERMINALS);

/** user.db 里存的终端名单：和自带的名单比，加了哪些、去了哪些。 */
interface PanelAppsChange {
  added: string[];
  removed: string[];
}

function panelAppsChange(list: readonly string[]): PanelAppsChange {
  return {
    added: [...new Set(list)].filter((a) => !DEFAULT_PANEL_APPS.includes(a)),
    removed: DEFAULT_PANEL_APPS.filter((a) => !list.includes(a)),
  };
}

function applyPanelApps({ added, removed }: PanelAppsChange): string[] {
  return [...new Set([...DEFAULT_PANEL_APPS.filter((a) => !removed.includes(a)), ...added])];
}

const isPanelAppsChange = (v: unknown): v is PanelAppsChange =>
  typeof v === 'object' &&
  v !== null &&
  'added' in v &&
  Array.isArray(v.added) &&
  'removed' in v &&
  Array.isArray(v.removed);

export const DEFAULT_CONFIG: Readonly<Config> = {
  shuangpin: 'mspy',
  shuangpinLayout: '',
  autoSpace: true,
  englishCandidates: true,
  chineseCandidates: true,
  emojiCandidates: true,
  fixGap: DEFAULT_FIX_GAP,
  rerank: true,
  rerankWaitMs: 100,
  barOrientation: 'horizontal',
  barSkin: 'macos',
  barMaxWidth: 40,
  englishKey: '`',
  endPunct: [...DEFAULT_END_PUNCT],
  doubleCancelMs: 500,
  contextChars: 50,
  macosMeta: 'command',
  perPage: DEFAULT_PER_PAGE,
  separator: 'ˌ', // U+02CC，画在两个字之间靠下的位置，比中点窄
  lockMarks: ['‹', '›'], // U+2039、U+203A，窄，平时很少有人打
  pasteMarks: [...DEFAULT_PASTE_MARKS],
  heartbeatMs: 5000,
  heartbeatMisses: 2,
  keyTimeoutMs: 1000,
  undoWindowMs: 2000,
  lastCommitTtlMs: 60_000,
  segmentDisplay: 'inline',
  panelApps: [...DEFAULT_PANEL_APPS],
  notTerminals: [],
  macosToggleKey: 'shift',
  emacsToggleKey: 'M-j',
  keymap: structuredClone(DEFAULT_KEYMAP) as Required<Keymap>,
};

/** 数字配置项的范围 [最小, 最大]，都是整数。设置页的输入框也用这份（GET /api/config 一起下发）。 */
export const CONFIG_LIMITS = {
  doubleCancelMs: [100, 2000],
  contextChars: [0, MAX_CONTEXT_CHARS],
  barMaxWidth: [20, 100],
  perPage: [MIN_PER_PAGE, MAX_PER_PAGE],
  fixGap: [0, 10],
  rerankWaitMs: [10, 500],
  heartbeatMs: [1000, 60_000],
  heartbeatMisses: [1, 10],
  keyTimeoutMs: [200, 10_000],
  undoWindowMs: [0, 10_000],
  lastCommitTtlMs: [0, 3_600_000],
} as const satisfies Partial<Record<keyof Config, readonly [number, number]>>;

const inLimits = (k: keyof typeof CONFIG_LIMITS) => (v: unknown) =>
  typeof v === 'number' && Number.isInteger(v) && v >= CONFIG_LIMITS[k][0] && v <= CONFIG_LIMITS[k][1];
const isAppList = (v: unknown) =>
  Array.isArray(v) && v.length <= 200 && v.every((a) => typeof a === 'string' && a.length > 0 && a.length <= 256);
/** 一个看得见的字符：控制字符、换行画不出来，不收。 */
const oneChar = (v: unknown) => typeof v === 'string' && Array.from(v).length === 1 && !/[\p{C}\p{Zl}\p{Zp}]/u.test(v);
const charPair = (v: unknown) => Array.isArray(v) && v.length === 2 && v.every(oneChar);

const CHECKS: { [K in keyof Config]: (v: unknown) => boolean } = {
  shuangpin: (v) => (SHUANGPIN_CHOICES as readonly unknown[]).includes(v),
  shuangpinLayout: (v) => typeof v === 'string', // 写得对不对见 parseLayout，要说清楚是哪一行
  autoSpace: (v) => typeof v === 'boolean',
  englishCandidates: (v) => typeof v === 'boolean',
  chineseCandidates: (v) => typeof v === 'boolean',
  emojiCandidates: (v) => typeof v === 'boolean',
  fixGap: inLimits('fixGap'),
  rerank: (v) => typeof v === 'boolean',
  rerankWaitMs: inLimits('rerankWaitMs'),
  barOrientation: (v) => v === 'horizontal' || v === 'vertical',
  barSkin: (v) => (BAR_SKINS as readonly unknown[]).includes(v),
  barMaxWidth: inLimits('barMaxWidth'),
  // 字母、数字、空格当了开启键就打不出来了
  englishKey: (v) => typeof v === 'string' && /^[!-/:-@[-`{-~]$/.test(v),
  endPunct: (v) => Array.isArray(v) && v.every((p) => typeof p === 'string' && p.length > 0 && p.length <= 4),
  doubleCancelMs: inLimits('doubleCancelMs'),
  contextChars: inLimits('contextChars'),
  macosMeta: (v) => v === 'command' || v === 'option',
  perPage: inLimits('perPage'),
  separator: oneChar,
  lockMarks: charPair,
  pasteMarks: charPair,
  heartbeatMs: inLimits('heartbeatMs'),
  heartbeatMisses: inLimits('heartbeatMisses'),
  keyTimeoutMs: inLimits('keyTimeoutMs'),
  undoWindowMs: inLimits('undoWindowMs'),
  lastCommitTtlMs: inLimits('lastCommitTtlMs'),
  segmentDisplay: (v) => v === 'inline' || v === 'panel',
  panelApps: isAppList,
  notTerminals: isAppList,
  macosToggleKey: (v) => (MACOS_TOGGLE_KEYS as readonly unknown[]).includes(v),
  emacsToggleKey: (v) => typeof v === 'string', // 是不是能用的键见 checkEmacsToggleKey，要说清楚哪里不对
  keymap: (v) =>
    typeof v === 'object' &&
    v !== null &&
    !Array.isArray(v) &&
    Object.entries(v).every(
      ([op, keys]) =>
        Object.hasOwn(DEFAULT_KEYMAP, op) && Array.isArray(keys) && keys.every((k) => typeof k === 'string'),
    ),
};

// ---------- 键位表里的按键 ----------

/** 各客户端都认得的、不是单个字符的键（Emacs 写法）。 */
const NAMED_KEYS = new Set([
  'SPC',
  'RET',
  'DEL',
  'TAB',
  '<delete>',
  '<escape>',
  '<left>',
  '<right>',
  '<up>',
  '<down>',
  '<prior>',
  '<next>',
  '<home>',
  '<end>',
]);

/**
 * 按键的统一写法，用来比较是不是同一个键：修饰键排好序，大写字母记成 S- 加小写（M-D 就是 M-S-d）。
 * 不认识的写法返回 null。
 */
export function canonicalKey(kbd: string): string | null {
  const m = /^((?:[CMSsA]-)*)(<[a-z]+>|[A-Z]{3}|[!-~])$/.exec(kbd);
  if (!m) return null;
  const mods = new Set(m[1]!.split('-').filter(Boolean));
  let base = m[2]!;
  if (base.length > 1 && !NAMED_KEYS.has(base)) return null;
  if (/^[A-Z]$/.test(base)) {
    mods.add('S');
    base = base.toLowerCase();
  }
  return (
    [...mods]
      .sort()
      .map((x) => `${x}-`)
      .join('') + base
  );
}

/** 没有键就没法收场的操作：提交、取消。 */
const NEED_KEY: readonly (keyof Keymap)[] = ['commit', 'undoLock'];

/** 同一个键给了两个操作；conflict 是已经用着它的那个操作（设置页据此写出它的中文名）。 */
export class KeyConflictError extends RangeError {
  readonly conflict: keyof Keymap;
  constructor(key: string, conflict: keyof Keymap) {
    super(`${key} 已经用在别的操作上了`);
    this.conflict = conflict;
  }
}

/**
 * 检查 patch 叠在现在的键位表 base 上以后的整张表；有问题抛 RangeError，说明是哪个键。
 * 先登记没改的操作，再看改了的，这样撞键时报的是原来就用着这个键的那个操作。
 */
function checkKeymap(base: Keymap, patch: Keymap): void {
  const km = mergeConfig({ keymap: { ...base, ...patch } }).keymap;
  const ops = (Object.keys(km) as (keyof Keymap)[]).sort((a, b) => Number(a in patch) - Number(b in patch));
  const owner = new Map<string, keyof Keymap>();
  for (const op of ops) {
    const keys = km[op];
    if (!keys.length && NEED_KEY.includes(op)) throw new RangeError('这个操作至少要留一个键');
    for (const k of keys) {
      const c = canonicalKey(k);
      if (c === null) throw new RangeError(`不认识的按键 ${k}`);
      if (/^(S-)?[!-~]$/.test(c)) throw new RangeError(`${k} 要用来打字，前面得加 C- 或 M-`);
      const other = owner.get(c);
      if (other === op) throw new RangeError(`${k} 写了两次`);
      if (other !== undefined) throw new KeyConflictError(k, other);
      owner.set(c, op);
    }
  }
}

/**
 * 当了切换键 Emacs 就没法用的键：前缀键（绑了以后 C-x、C-c、C-h 开头的全都按不了）、取消、M-x；
 * C-i C-m C-[ 在终端里就是 TAB RET ESC；M-[ M-O 是终端里方向键的开头。
 */
const EMACS_NEEDS = new Set(['C-x', 'C-c', 'C-h', 'C-g', 'M-x', 'C-i', 'C-m', 'C-[', 'M-[', 'M-S-o']);

/**
 * 存着的键位表里，有个键现在成了另一个操作的默认键（后来的版本加了操作、换了默认键，比如 C-f 从移高亮换成移光标）：
 * 归你原来给的操作，新操作先不占这个键。不让的话两边撞键，整张表都会被当成不合法丢掉。
 * toggle 是换过的 Emacs 切换键，也一样让给它。
 */
function yieldNewDefaults(km: Keymap, toggle?: string): Keymap {
  const yours = new Set([...Object.values(km).flat(), ...(toggle !== undefined ? [toggle] : [])].map(canonicalKey));
  const out: Keymap = { ...km };
  for (const [op, keys] of Object.entries(DEFAULT_KEYMAP) as [keyof Keymap, string[]][]) {
    const left = keys.filter((k) => !yours.has(canonicalKey(k)));
    if (!(op in km) && left.length < keys.length) out[op] = left;
  }
  return out;
}

/** 换了名字的操作：Tab 原来是选高亮的下一个候选（pickNext），2026-12-27 起是接受建议。自己给它定的键接着用。 */
function renameOps(km: Keymap): Keymap {
  const { pickNext, ...rest } = km as Keymap & { pickNext?: string[] };
  return pickNext === undefined ? km : { accept: pickNext, ...rest };
}

/** 检查 Emacs 的切换键：写法、是不是 Emacs 离不开的、段里有没有别的用处；有问题抛 RangeError。 */
function checkEmacsToggleKey(key: string, keymap: Required<Keymap>): void {
  const c = canonicalKey(key);
  if (c === null) throw new RangeError(key.trim().includes(' ') ? '只能填一个键' : `不认识的按键 ${key}`);
  if (!/^(?:[ACMSs]-)*(?:[!-~]|SPC)$/.test(c) || !/[ACMs]-./.test(c)) {
    throw new RangeError(`${key} 不行，要用 C- 或 M- 加一个字母、符号或 SPC`);
  }
  if (/S-(?:s-)?[^a-z]$/.test(c)) throw new RangeError(`${key} 按不出来：按住 Shift 打出的符号直接写，比如 M-!`);
  if (EMACS_NEEDS.has(c)) throw new RangeError(`${key} 在 Emacs 里有别的用处，换了就没法用了`);
  for (const [op, keys] of Object.entries(keymap) as [keyof Keymap, string[]][]) {
    if (op !== 'toggleLang' && keys.some((k) => canonicalKey(k) === c)) throw new KeyConflictError(key, op);
  }
}

/**
 * 换过的切换键要和键位表对得上：同一个键在段里不能是别的操作。没换过的（M-j）不查：
 * 以前就能把段里的 M-j 给别的操作，这时段里归那个操作，没有段时照样切换。
 */
function checkToggleAgainstKeymap(patch: ConfigPatch): void {
  const key = patch.emacsToggleKey;
  if (key !== undefined && key !== DEFAULT_CONFIG.emacsToggleKey) checkEmacsToggleKey(key, mergeConfig(patch).keymap);
}

/** 检查一份局部配置；不合法的项抛 RangeError。不认识的项也算错，免得拼错了没发现。 */
export function checkConfig(patch: ConfigPatch): void {
  for (const [k, v] of Object.entries(patch)) {
    // 用 hasOwn：constructor、toString 这类名字在对象上本来就有，不能当成配置项
    const check = Object.hasOwn(CHECKS, k) ? CHECKS[k as keyof Config] : undefined;
    if (!check) throw new RangeError(`不认识的配置项 ${k}`);
    if (!check(v)) throw new RangeError(`配置项 ${k} 的值不合法：${JSON.stringify(v)}`);
    if (k === 'shuangpinLayout' && v) parseLayout(v as string);
  }
}

/** 选了自己的布局，就得有一份。 */
function checkCustomScheme({ shuangpin, shuangpinLayout }: ConfigPatch): void {
  if (shuangpin === 'custom' && !shuangpinLayout) throw new RangeError('还没有自己的双拼布局，先写一份');
}

let custom: { text: string; scheme: Scheme } | undefined;

/** 配置里选的双拼方案；同一份布局每次给的是同一个对象。 */
export function schemeOf({ shuangpin, shuangpinLayout: text }: Config): Scheme {
  if (shuangpin !== 'custom') return builtinScheme(shuangpin);
  if (custom?.text !== text) custom = { text, scheme: parseLayout(text) };
  return custom.scheme;
}

/** 去掉了的配置项：user.db 和以前的导出文件里还会有，不用报“不合法”。 */
const RETIRED = new Set(['candidateDelayMs']); // 停下打字多久才出候选，2026-12-25 改成不等

/** 局部配置叠在默认值上；键位表按操作叠（只改了一个操作的键，别的操作仍是默认）。 */
export function mergeConfig(patch: ConfigPatch): Config {
  return {
    ...structuredClone(DEFAULT_CONFIG),
    ...structuredClone(patch),
    keymap: { ...structuredClone(DEFAULT_KEYMAP), ...structuredClone(patch.keymap ?? {}) } as Required<Keymap>,
  } as Config;
}

/** 局部配置换成存进 user.db 的样子。 */
function toStored({ panelApps, ...rest }: ConfigPatch): Record<string, unknown> {
  return structuredClone({ ...rest, ...(panelApps ? { panelApps: panelAppsChange(panelApps) } : {}) });
}

/** 段状态机用到的那几项。 */
export function segmentOptions(c: Config): SegmentOptions {
  return {
    perPage: c.perPage,
    autoSpace: c.autoSpace,
    endPunct: c.endPunct,
    englishKey: c.englishKey,
    englishCandidates: c.englishCandidates,
    chineseCandidates: c.chineseCandidates,
    emojiCandidates: c.emojiCandidates,
    fixGap: c.fixGap,
    pasteMarks: c.pasteMarks,
  };
}

/** 配置存在 user.db 的 setting 表里；改了以后 changes 发出新配置。 */
export class ConfigStore {
  private readonly store: UserStore;
  private patch: ConfigPatch;
  private readonly subject: BehaviorSubject<Config>;

  constructor(store: UserStore) {
    this.store = store;
    this.patch = this.read().patch;
    this.subject = new BehaviorSubject(mergeConfig(this.patch));
  }

  /** 从 user.db 读存着的配置；ignored 是丢掉了的项。 */
  private read(): { patch: ConfigPatch; ignored: string[] } {
    const patch: ConfigPatch = {};
    const ignored: string[] = [];
    const raw = this.store.setting(CONFIG_SETTING);
    if (raw === undefined) return { patch, ignored };
    try {
      const p = JSON.parse(raw) as ConfigPatch;
      // 存着的配置里有不合法或不认识的项（比如以后去掉的配置）时只丢掉那一项
      const toggle =
        typeof p.emacsToggleKey === 'string' && p.emacsToggleKey !== DEFAULT_CONFIG.emacsToggleKey
          ? p.emacsToggleKey
          : undefined;
      if (toggle !== undefined && p.keymap === undefined) {
        const km = yieldNewDefaults({}, toggle);
        if (Object.keys(km).length) patch.keymap = km;
      }
      for (const [k, stored] of Object.entries(p)) {
        if (RETIRED.has(k)) continue;
        let v: unknown = k === 'panelApps' && isPanelAppsChange(stored) ? applyPanelApps(stored) : stored;
        if (k === 'keymap' && typeof v === 'object' && v !== null) v = renameOps(v);
        try {
          checkConfig({ [k]: v });
          if (k === 'keymap') checkKeymap({}, (v = yieldNewDefaults(v as Keymap, toggle)) as Keymap);
          (patch as Record<string, unknown>)[k] = v;
        } catch {
          ignored.push(k);
          console.error(`[remote-ime] 配置项 ${k} 不合法，已忽略`);
        }
      }
      try {
        checkToggleAgainstKeymap(patch);
      } catch {
        delete patch.emacsToggleKey;
        ignored.push('emacsToggleKey');
        console.error('[remote-ime] 配置项 emacsToggleKey 不合法，已忽略');
      }
      try {
        checkCustomScheme(patch);
      } catch {
        delete patch.shuangpin;
        ignored.push('shuangpin');
        console.error('[remote-ime] 选了自己的双拼布局，但布局没有或不合法，已改用默认的方案');
      }
      // 2026-12-23 之前存的是整份名单：趁自带的名单还没变过，换成只存增减
      if (Array.isArray(p.panelApps)) this.save(patch);
    } catch {
      console.error('[remote-ime] user.db 里的配置不是合法的 JSON，已改用默认配置');
    }
    return { patch, ignored };
  }

  /** user.db 里的配置被整份换掉了（导入）：重读，推给订阅者。返回丢掉了的项。 */
  reload(): string[] {
    const { patch, ignored } = this.read();
    this.patch = patch;
    this.subject.next(mergeConfig(patch));
    return ignored;
  }

  /** 现在的完整配置。 */
  get(): Config {
    return this.subject.value;
  }

  /** 现在的配置和之后的每次改动。 */
  get changes(): Observable<Config> {
    return this.subject.asObservable();
  }

  /** 改几项配置：检查、写进 user.db，再推给订阅者。值等于默认值的项从存着的配置里去掉。 */
  set(patch: ConfigPatch): Config {
    checkConfig(patch);
    const next: ConfigPatch = { ...this.patch, ...structuredClone(patch) };
    checkCustomScheme(next);
    if (patch.keymap) {
      // 键位表按操作叠，和默认一样的操作不存
      checkKeymap(this.patch.keymap ?? {}, patch.keymap);
      const km: Keymap = { ...this.patch.keymap, ...structuredClone(patch.keymap) };
      for (const op of Object.keys(km) as (keyof Keymap)[]) {
        if (JSON.stringify(km[op]) === JSON.stringify(DEFAULT_KEYMAP[op])) delete km[op];
      }
      if (Object.keys(km).length) next.keymap = km;
      else delete next.keymap;
    }
    try {
      checkToggleAgainstKeymap(next);
    } catch (err) {
      // 改的是键位表：撞上的是切换键，不是表里的操作
      if (err instanceof KeyConflictError && patch.emacsToggleKey === undefined) {
        throw new RangeError(`${next.emacsToggleKey} 已经用作 Emacs 切换中英文的键了`, { cause: err });
      }
      throw err;
    }
    if (patch.panelApps) next.panelApps = applyPanelApps(panelAppsChange(patch.panelApps)); // 去掉重复的，自带的排前面
    for (const k of Object.keys(next) as (keyof Config)[]) {
      if (k !== 'keymap' && JSON.stringify(next[k]) === JSON.stringify(DEFAULT_CONFIG[k])) delete next[k];
    }
    this.save(next);
    this.patch = next;
    const config = mergeConfig(next);
    this.subject.next(config);
    return config;
  }

  /** 存着的配置：只有改过的项，终端名单是增减。导出用。 */
  stored(): Record<string, unknown> {
    return toStored(this.patch);
  }

  private save(patch: ConfigPatch): void {
    const stored = toStored(patch);
    this.store.setSetting(CONFIG_SETTING, Object.keys(stored).length ? JSON.stringify(stored) : undefined);
  }

  /** 全部改回默认值。 */
  reset(): Config {
    this.store.setSetting(CONFIG_SETTING, undefined);
    this.patch = {};
    const config = mergeConfig({});
    this.subject.next(config);
    return config;
  }

  close(): void {
    this.subject.complete();
  }
}
