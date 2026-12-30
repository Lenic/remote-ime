// 候选条的画法（docs/architecture.md 第 1 节、4.3 节）：输入一份候选条（seg.state 的 candidates）和方向，
// 输出 HTML。纯函数，不碰 DOM，所以能在 Node 里测（server/test/net/web.test.ts）。
//
// 页面不连服务端：macOS 客户端的外壳把 seg.state 里的候选交给页面（bar.html 里的 remoteIme.render），
// 页面只负责画。每个客户端因此只有一条协议连接。

/** @param {string} t */
export function escapeHtml(t) {
  return String(t).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
  );
}

/**
 * 一个能按数字选的：序号和字。字在 data-t 里再放一份，给皮肤占加粗的宽度用（skins/macos.css）。
 * @param {string} cls @param {number} n @param {string} text
 */
const numbered = (cls, n, text) =>
  `<span class="${cls}"><span class="n">${n}</span><span class="t" data-t="${escapeHtml(text)}">${escapeHtml(text)}</span></span>`;

/** @param {string} inner @param {string} [orientation] @param {string} [cls] */
const barOf = (inner, orientation, cls = '') =>
  `<div class="bar ${orientation === 'vertical' ? 'vertical' : 'horizontal'}${cls}">${inner}</div>`;

/**
 * 候选那一块的 HTML：页内序号从 1 开始，高亮的候选加 class hl；不止一页时最后写页码。
 * @param {{ items: { text: string, kind?: string }[], page: number, pages: number, highlight: number }} bar
 * @param {'horizontal' | 'vertical'} [orientation]
 * @returns {string}
 */
export function barHtml(bar, orientation) {
  const items = bar.items.map((it, i) => numbered(i === bar.highlight ? 'cand hl' : 'cand', i + 1, it.text)).join('');
  const pager = bar.pages > 1 ? `<span class="page">${bar.page + 1}/${bar.pages}</span>` : '';
  return barOf(items + pager, orientation);
}

/**
 * 可能转错的词那一块的 HTML（state.changes）：digit 是按哪个数字；改上去了的加 class on。
 * @param {{ digit: number, text: string, applied?: boolean }[]} changes
 * @param {'horizontal' | 'vertical'} [orientation]
 * @returns {string}
 */
export function changesHtml(changes, orientation) {
  const items = changes.map((c) => numbered(c.applied ? 'fix on' : 'fix', c.digit, c.text)).join('');
  return barOf(items, orientation, ' fixes');
}

/**
 * 段的 HTML（终端里段画在悬浮条里，docs/architecture.md 1.2 第 5 个 PR）：没锁定的字细下划线（class ul），
 * 锁定的字粗下划线（class lk），词间分隔符画在 sep 的单元前面，光标是一条竖线；光标和分隔符在同一位置时画在分隔符右边。
 * 英文段的引导符由外壳当一个单元交进来。
 * range 是只画第几个到第几个单元（segmentWindow 算的），哪一边藏了东西就画一个 …。
 * @param {{ units: { text: string, locked?: boolean, sep?: boolean }[], cursor: number, separator?: string }} seg
 * @param {{ start: number, end: number }} [range]
 * @returns {string}
 */
export function segmentHtml(seg, range = { start: 0, end: seg.units.length }) {
  const caret = '<span class="caret"></span>';
  const sep = escapeHtml(seg.separator ?? 'ˌ');
  const more = '<span class="more">…</span>';
  let h = range.start > 0 ? more : '';
  seg.units.slice(range.start, range.end).forEach((u, k) => {
    const i = range.start + k;
    if (u.sep) h += `<span class="ul sep">${sep}</span>`;
    if (i === seg.cursor) h += caret;
    h += `<span class="${u.locked ? 'lk' : 'ul'}">${escapeHtml(u.text)}</span>`;
  });
  if (seg.cursor >= range.end) h += caret;
  if (range.end < seg.units.length) h += more;
  return `<div class="seg">${h}</div>`;
}

/**
 * 段太长时露出哪几个单元（docs/architecture.md 1.2“普通模式和悬浮条的宽度”）。能整段放下就整段放。
 * 不整页翻：从上次露出的地方 from 开始，光标离边上不到 margin 才挪，挪到正好差 margin 为止，所以一次只挪几个字。
 * @param {number[]} widths 每个单元多宽（前面的分隔符算在里面）
 * @param {number} cursor 光标在第几个单元前面
 * @param {{ max: number, more: number, margin: number, from?: number }} o max 最多多宽，more 是 … 多宽，from 是上次从第几个开始
 * @returns {{ start: number, end: number }}
 */
export function segmentWindow(widths, cursor, { max, more, margin, from = 0 }) {
  const n = widths.length;
  const left = [0];
  for (const w of widths) left.push(left[left.length - 1] + w);
  const fits = (a, b) => left[b] - left[a] + (a > 0 ? more : 0) + (b < n ? more : 0) <= max;
  if (fits(0, n)) return { start: 0, end: n };
  /** 从 a 开始最多露到哪；一个都放不下也露一个 */
  const endOf = (a) => {
    let b = Math.min(a + 1, n);
    for (let c = n; c > b; c--) if (fits(a, c)) b = c;
    return b;
  };
  const at = Math.min(Math.max(cursor, 0), n);
  let start = Math.min(Math.max(from, 0), at);
  while (start > 0 && left[at] - left[start] < margin) start--;
  let end = endOf(start);
  while (start < at && end < n && left[end] - left[at] < margin) end = endOf(++start);
  // 右边到头了还有空：左边多露一点（在段尾删字时）
  while (end === n && start > 0 && fits(start - 1, n)) start--;
  return { start, end };
}

/** 按看到的字切开：带肤色、连起来的 emoji 不切成两半 */
const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' });
/** @param {string} text @returns {string[]} */
export const graphemes = (text) => [...segmenter.segment(text)].map((s) => s.segment);

/**
 * 把好几个字的单元（粘贴进来的一整块）拆成一个字一个，段太长时能只露它的一截：
 * 不拆的话它要么全露要么全藏，藏着时那一行能空出半行。光标跟着换成在第几个字前面。
 * @param {{ units: { text: string, locked?: boolean, sep?: boolean }[], cursor: number, separator?: string }} seg
 */
export function splitUnits(seg) {
  const units = [];
  let cursor = 0;
  seg.units.forEach((u, i) => {
    graphemes(u.text).forEach((text, k) => units.push({ ...u, text, sep: k === 0 && !!u.sep }));
    if (i < seg.cursor) cursor = units.length;
  });
  return { ...seg, units, cursor };
}

/**
 * 中间省略：一共留 keep 个字，开头多留一个。
 * @param {string[]} chars graphemes 切好的
 * @param {number} keep
 */
export function shorten(chars, keep) {
  if (keep >= chars.length) return chars.join('');
  const tail = Math.floor(keep / 2);
  return `${chars.slice(0, keep - tail).join('')}…${tail ? chars.slice(-tail).join('') : ''}`;
}

/**
 * 几个候选一共要窄 excess 时，每个最多多宽：只缩最长的那几个，短的不动。
 * @param {number[]} widths
 * @param {number} excess
 */
export function capFor(widths, excess) {
  const w = [...widths].sort((a, b) => b - a);
  let sum = 0;
  for (let k = 1; k <= w.length; k++) {
    sum += w[k - 1];
    const cap = (sum - excess) / k;
    if (k === w.length || cap >= w[k]) return cap;
  }
  return 0;
}
