// 候选条的画法（docs/architecture.md 第 1 节、4.3 节）：输入一份候选条（seg.state 的 candidates）和方向，
// 输出 HTML。纯函数，不碰 DOM，所以能在 Node 里测（server/test/net/web.test.ts）。
//
// 页面不连服务端：macOS 客户端的外壳把 seg.state 里的候选交给页面（bar.html 里的 remoteIme.render），
// 页面只负责画。每个客户端因此只有一条协议连接。

/** @param {string} t */
export function escapeHtml(t) {
  return String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);
}

/**
 * 候选条的 HTML：页内序号从 1 开始，高亮的候选加 class hl；不止一页时最后写页码。
 * @param {{ items: { text: string, kind?: string }[], page: number, pages: number, highlight: number }} bar
 * @param {'horizontal' | 'vertical'} [orientation]
 * @returns {string}
 */
export function barHtml(bar, orientation = 'horizontal') {
  const items = bar.items
    .map((it, i) => `<span class="cand${i === bar.highlight ? ' hl' : ''}"><span class="n">${i + 1}</span>${escapeHtml(it.text)}</span>`)
    .join('');
  const pager = bar.pages > 1 ? `<span class="page">${bar.page + 1}/${bar.pages}</span>` : '';
  const dir = orientation === 'vertical' ? 'vertical' : 'horizontal';
  return `<div class="bar ${dir}">${items}${pager}</div>`;
}
