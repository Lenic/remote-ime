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
 * 候选条的 HTML：页内序号从 1 开始，高亮的候选加 class hl；不止一页时最后写页码。
 * 候选的字在 data-t 里再放一份，给皮肤占加粗的宽度用（skins/macos.css）。
 * @param {{ items: { text: string, kind?: string }[], page: number, pages: number, highlight: number }} bar
 * @param {'horizontal' | 'vertical'} [orientation]
 * @returns {string}
 */
export function barHtml(bar, orientation = 'horizontal') {
  const items = bar.items
    .map(
      (it, i) =>
        `<span class="cand${i === bar.highlight ? ' hl' : ''}"><span class="n">${i + 1}</span><span class="t" data-t="${escapeHtml(it.text)}">${escapeHtml(it.text)}</span></span>`,
    )
    .join('');
  const pager = bar.pages > 1 ? `<span class="page">${bar.page + 1}/${bar.pages}</span>` : '';
  const dir = orientation === 'vertical' ? 'vertical' : 'horizontal';
  return `<div class="bar ${dir}">${items}${pager}</div>`;
}

/**
 * 段的 HTML（终端里段画在悬浮条里，docs/architecture.md 1.2 第 5 个 PR）：没锁定的字细下划线（class ul），
 * 锁定的字粗下划线（class lk），词间分隔符画在 sep 的单元前面，光标是一条竖线；光标和分隔符在同一位置时画在分隔符右边。
 * 英文段的引导符由外壳当一个单元交进来。
 * @param {{ units: { text: string, locked?: boolean, sep?: boolean }[], cursor: number, separator?: string }} seg
 * @returns {string}
 */
export function segmentHtml(seg) {
  const caret = '<span class="caret"></span>';
  const sep = escapeHtml(seg.separator ?? 'ˌ');
  let h = '';
  seg.units.forEach((u, i) => {
    if (u.sep) h += `<span class="ul sep">${sep}</span>`;
    if (i === seg.cursor) h += caret;
    h += `<span class="${u.locked ? 'lk' : 'ul'}">${escapeHtml(u.text)}</span>`;
  });
  if (seg.cursor >= seg.units.length) h += caret;
  return `<div class="seg">${h}</div>`;
}
