// 中文状态下的标点（docs/requirements.md 第 7 节，docs/architecture.md 4.4）。
//
// 半角 → 全角的表从 v1 的 emacs/ime.el 搬来（和 pyim-punctuation-dict 默认值一致），
// 改了三处：^ 出“……”（架构 4.4 把省略号算作结束标点，用两个字符的中文省略号）；
// 反引号不在表里（架构 3：段内按反引号就是输入反引号）；- * # + = % & @ | ~ 不在表里，中文状态下保持半角
// （需求第 7 节：行首打清单、标题不用切英文）。macOS 客户端的 ImeClient.punctKeys 要和这张表一致。
// 成对的引号左右交替：光标左边（段里的，加上段前面同一行的）左引号比右引号多，就出右引号，否则出左引号。

const TABLE: Readonly<Record<string, string | readonly [string, string]>> = {
  "'": ['‘', '’'],
  '"': ['“', '”'],
  _: '——',
  '^': '……',
  ']': '】',
  '[': '【',
  '?': '？',
  '>': '》',
  '<': '《',
  ';': '；',
  ':': '：',
  '/': '、',
  '.': '。',
  ',': '，',
  ')': '）',
  '(': '（',
  $: '￥',
  '!': '！',
  '}': '』',
  '{': '『',
};

/** 中文状态下也保持半角的符号：中英文里都这么用，所以看光标左边判断中英文时跳过它们（需求第 8 节）。 */
const HALF_WIDTH = new Set('-*#+=%&@|~');

export function isHalfWidthSymbol(ch: string): boolean {
  return HALF_WIDTH.has(ch);
}

/** 左右都是数字时算数字的一部分、用半角的全角标点（1,000、10:30，需求第 7 节）。 */
export const NUMBER_PUNCT: Readonly<Record<string, string>> = { '，': ',', '：': ':' };

/**
 * 一串字母、数字、符号以符号开头或结尾、那一头紧挨着汉字时，要不要加空格（需求第 8 节“自动加空格”）。
 * 只认下面这些：它们属于这一串（5%、#1、@lenic、c++、C#、1.、-5），隔开更好读。别的符号两边连着写
 * （价格=5、和/or、.txt），或者看不出朝哪边（引号），都不加。- 也当成这一串的：三 -5 天、3- 五天（Lenic 定）。
 */
export function spaceBeforeSymbol(run: string): boolean {
  return /^[-+%#@$([{]/.test(run);
}

export function spaceAfterSymbol(run: string): boolean {
  return /[-%#+.,:;!?)\]}]$/.test(run);
}

/**
 * 单独一个符号夹在两个汉字中间时，两边都加空格的那几个（六合彩 - 七尾，需求第 8 节“自动加空格”）。
 * * 不在里面：它成对写时是强调（这是*重点*吗），加了空格就不算强调了。
 */
export function spaceAroundSymbol(ch: string): boolean {
  return /^[-+=&|]$/.test(ch);
}

/** 默认会提交整段的结束标点（架构第 9 节的配置项）。 */
export const DEFAULT_END_PUNCT: readonly string[] = ['。', '？', '！', '……'];

/** 成对的标点：左半边 → 右半边。段里有没配对的左半边时，结束标点不提交（架构 4.4）。 */
const PAIRS: Readonly<Record<string, string>> = {
  '“': '”',
  '‘': '’',
  '（': '）',
  '《': '》',
  '「': '」',
  '『': '』',
  '【': '】',
};

const FULL: ReadonlySet<string> = new Set(Object.values(TABLE).flat());

/** 是不是半角键会换成的那些全角标点；“——”“……”是两个字符。手机键盘上写的就是全角标点，直接发它。 */
export function isFullWidthPunct(s: string): boolean {
  return FULL.has(s);
}

/** 这个半角键在中文状态下是不是标点。 */
export function isPunctKey(ch: string): boolean {
  return Object.hasOwn(TABLE, ch);
}

/**
 * 半角键对应的全角标点。before 是光标左边已有的标点（段里的，和段前面还没闭合的引号），用来决定引号出左边还是右边。
 * 不是标点的键返回 null。
 */
export function fullWidth(ch: string, before: readonly string[]): string | null {
  const v = TABLE[ch];
  if (v === undefined) return null;
  if (typeof v === 'string') return v;
  const [open, close] = v;
  let depth = 0;
  for (const p of before) {
    if (p === open) depth++;
    else if (p === close && depth > 0) depth--;
  }
  return depth > 0 ? close : open;
}

/** text 最后一行里还没闭合的左引号，按先后。段上屏以后，靠它知道下一个引号该出左边还是右边。 */
export function openQuotes(text: string): string {
  const open: string[] = [];
  for (const ch of text.slice(text.lastIndexOf('\n') + 1)) {
    if (ch === '“' || ch === '‘') open.push(ch);
    else if (ch === '”' || ch === '’') {
      const i = open.lastIndexOf(ch === '”' ? '“' : '‘');
      if (i >= 0) open.splice(i, 1); // 没有左边的不管：’ 也当撇号用
    }
  }
  return open.join('');
}

/**
 * 段里切换中英时能跟着转成全角的英文符号：在中文里当标点用的那些。
 * - / + * # % _ ~ 这类英文里多半是词的一部分（c++、a/b、100%），不转。
 * $ 转成 ￥：Emacs 里写网页时汉字后面的 $ 是半角的，要能按 M-j 变成全角（2026-12-25 Lenic 定）。
 */
const CONVERTIBLE = new Set([...',.?!:;^\'"()<>[]{}$']);
const HALF_OPEN: Readonly<Record<string, string>> = { ')': '(', '>': '<', ']': '[', '}': '{' };

/**
 * 段里切换中英时，英文符号 ch 转成的全角标点；不转的返回 null。half 是它左边段里的英文字符，full 是左边的全角标点。
 * 右括号、引号在左边有没配对的半角的另一半时不转，免得一半全角一半半角（foo() 不变成 foo(）），设计选择。
 */
export function convertSymbol(ch: string, half: string, full: readonly string[]): string | null {
  if (!CONVERTIBLE.has(ch)) return null;
  const open = HALF_OPEN[ch];
  if (open) {
    let depth = 0;
    for (const c of half) {
      if (c === open) depth++;
      else if (c === ch && depth > 0) depth--;
    }
    if (depth > 0) return null;
  } else if (ch === '"' || ch === "'") {
    // 左边有奇数个，说明这个是右边那半；don't 里的撇号不是引号，不数
    if (half.replace(/([A-Za-z])'(?=[A-Za-z])/g, '$1').split(ch).length % 2 === 0) return null;
  }
  return fullWidth(ch, full);
}

/** 段里的标点有没有没配对的左半边（引号或括号还没闭合）。 */
export function hasUnclosed(puncts: readonly string[]): boolean {
  const depth = new Map<string, number>();
  const closers = new Map(Object.entries(PAIRS).map(([o, c]) => [c, o] as const));
  for (const p of puncts) {
    if (Object.hasOwn(PAIRS, p)) depth.set(p, (depth.get(p) ?? 0) + 1);
    else {
      const o = closers.get(p);
      if (o && (depth.get(o) ?? 0) > 0) depth.set(o, depth.get(o)! - 1);
    }
  }
  for (const d of depth.values()) if (d > 0) return true;
  return false;
}
