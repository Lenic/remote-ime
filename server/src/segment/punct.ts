// 中文状态下的标点（docs/requirements.md 第 7 节，docs/architecture.md 4.4）。
//
// 半角 → 全角的表从 v1 的 emacs/ime.el 搬来（和 pyim-punctuation-dict 默认值一致），
// 只改了两处：^ 出“……”（架构 4.4 把省略号算作结束标点，用两个字符的中文省略号），
// 反引号不在表里（架构 3：段内按反引号就是输入反引号）。
// 成对的引号左右交替：段里光标左边的左引号比右引号多，就出右引号，否则出左引号。

const TABLE: Readonly<Record<string, string | readonly [string, string]>> = {
  "'": ['‘', '’'], '"': ['“', '”'], _: '——', '^': '……', ']': '】', '[': '【',
  '@': '◎', '?': '？', '>': '》', '=': '＝', '<': '《', ';': '；', ':': '：',
  '/': '、', '.': '。', '-': '－', ',': '，', '+': '＋', '*': '×', ')': '）',
  '(': '（', '&': '※', '%': '％', $: '￥', '#': '＃', '!': '！',
  '~': '～', '}': '』', '|': '÷', '{': '『',
};

/** 默认会提交整段的结束标点（架构第 9 节的配置项）。 */
export const DEFAULT_END_PUNCT: readonly string[] = ['。', '？', '！', '……'];

/** 成对的标点：左半边 → 右半边。段里有没配对的左半边时，结束标点不提交（架构 4.4）。 */
export const PAIRS: Readonly<Record<string, string>> = {
  '“': '”', '‘': '’', '（': '）', '《': '》', '「': '」', '『': '』', '【': '】',
};

/** 这个半角键在中文状态下是不是标点。 */
export function isPunctKey(ch: string): boolean {
  return Object.hasOwn(TABLE, ch);
}

/**
 * 半角键对应的全角标点。before 是光标左边段里已有的标点，用来决定引号出左边还是右边。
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
