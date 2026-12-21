// 命令行模拟客户端的画面：一屏重画。和真实客户端的显示约定一致（docs/architecture.md 第 3 节）：
//
//   没锁定的字细下划线，锁定的字粗下划线（终端里分不出粗细，用加粗 + 下划线代替）
//   词间画分隔符（配置 separator，默认中点），光标和分隔符在同一位置时光标画在分隔符右边
//   光标在段尾时不出中文候选条；高亮的候选反色
//   状态颜色和 Emacs 的光标颜色一样：中文绿、英文蓝、断开红

import type { SegmentState } from '../../../server/src/segment/index.ts';
import type { ImeClient } from './client.ts';

const ESC = '\x1b[';
const RESET = `${ESC}0m`;
const style = {
  thin: `${ESC}4m`,
  thick: `${ESC}1;4m`,
  dim: `${ESC}2m`,
  inverse: `${ESC}7m`,
  green: `${ESC}32m`,
  blue: `${ESC}34m`,
  red: `${ESC}31m`,
  bold: `${ESC}1m`,
};

/** 一个字符在终端里占几列：汉字、全角标点占 2 列。 */
export function charWidth(ch: string): number {
  const c = ch.codePointAt(0)!;
  if (c < 0x20) return 0;
  if (
    (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3)
    || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60)
    || (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x20000 && c <= 0x3fffd)
  ) return 2;
  return 1;
}

export const textWidth = (s: string) => Array.from(s).reduce((n, ch) => n + charWidth(ch), 0);

/** 一个格子：要显示的字符和它的样式。 */
interface Cell {
  ch: string;
  sgr: string;
}

/** 把段画成格子，同时给出光标在第几个格子前面。 */
export function segmentCells(state: SegmentState, separator: string): { cells: Cell[]; cursorCell: number } {
  const cells: Cell[] = [];
  let cursorCell = 0;
  state.units.forEach((u, i) => {
    if (u.sep) cells.push({ ch: separator, sgr: style.dim });
    if (i === state.cursor) cursorCell = cells.length;
    const sgr = u.lockId !== undefined ? style.thick : style.thin;
    for (const ch of Array.from(u.text)) cells.push({ ch, sgr });
  });
  if (state.cursor >= state.units.length) cursorCell = cells.length;
  return { cells, cursorCell };
}

/** 段的纯文字画法（测试和日志用）：分隔符照画，光标是 |，锁定的字加方括号。 */
export function segmentText(state: SegmentState, separator = '·'): string {
  let s = '';
  state.units.forEach((u, i) => {
    if (u.sep) s += separator;
    if (i === state.cursor) s += '|';
    s += u.lockId !== undefined ? `[${u.text}]` : u.text;
  });
  if (state.cursor >= state.units.length) s += '|';
  return s;
}

/** 候选条一行（或竖排时几行）。 */
export function candidateLines(state: SegmentState, vertical: boolean): string[] {
  const bar = state.candidates;
  if (!bar) return [];
  const items = bar.items.map((c, i) => {
    const s = `${i + 1}.${c.text}`;
    return i === bar.highlight ? `${style.inverse}${s}${RESET}` : s;
  });
  const page = `${style.dim}${bar.page + 1}/${bar.pages}${RESET}`;
  return vertical ? [...items, page] : [`${items.join('  ')}  ${page}`];
}

export const HELP = [
  '中文状态下打字母开始一段；` 开英文段；M-j 把左边的字母转成一段；C-\\ 切换中英；C-c 退出',
  '段内：M-f/M-b 移一个字  C-a/C-e 段首/段尾  C-f/C-b 移高亮  M-n/M-p 翻页  空格或 1-5 选',
  '回车提交  退格/C-d 删字  M-S-d 删词  C-g 撤销锁定（0.5 秒内连按两次取消整段）',
  'M- 要终端把 Option 当 Meta；也可以用方向键、PageUp/PageDown 代替',
];

/** 把逻辑行按终端宽度折行，返回画出来的行和光标所在的行列（从 0 开始）。 */
function layout(lines: Cell[][], width: number, cursor: { line: number; cell: number } | null) {
  const rows: Cell[][] = [];
  let cur: { row: number; col: number } | null = null;
  lines.forEach((line, li) => {
    let row: Cell[] = [];
    let col = 0;
    const atCursor = (ci: number) => cursor && cursor.line === li && cursor.cell === ci;
    line.forEach((cell, ci) => {
      const w = charWidth(cell.ch);
      if (col + w > width) {
        rows.push(row);
        row = [];
        col = 0;
      }
      if (atCursor(ci)) cur = { row: rows.length, col };
      row.push(cell);
      col += w;
    });
    if (atCursor(line.length)) {
      if (col >= width) {
        rows.push(row);
        row = [];
        col = 0;
      }
      cur = { row: rows.length, col };
    }
    rows.push(row);
  });
  return { rows, cur: cur as { row: number; col: number } | null };
}

const paint = (row: Cell[]) => {
  let s = '';
  let sgr = '';
  for (const c of row) {
    if (c.sgr !== sgr) {
      s += RESET + c.sgr;
      sgr = c.sgr;
    }
    s += c.ch;
  }
  return s + RESET;
};

/** 整屏的字符串：清屏、画、把光标放到段里光标的位置（没有段时放在文档末尾）。 */
export function renderScreen(c: ImeClient, url: string, cols: number, rows: number): string {
  const width = Math.max(20, cols);
  const out: string[] = [];
  const lang = c.seg ? c.seg.state.lang : c.mode;
  const color = c.link === 'offline' ? style.red : lang === 'zh' ? style.green : style.blue;
  const link = c.link === 'online' ? '已连接' : c.link === 'connecting' ? '连接中' : '已断开';
  const rtt = c.lastRtt !== null ? `  上次按键往返 ${c.lastRtt.toFixed(1)} 毫秒` : '';
  out.push(`${style.bold}remote-ime 命令行模拟客户端${RESET}  ${color}[${lang === 'zh' ? '中' : '英'}] ${link}${RESET} ${style.dim}${url}${rtt}${RESET}`);
  out.push(c.notice ? `${style.dim}${c.notice}${RESET}` : '');
  out.push(`${style.dim}${'─'.repeat(width)}${RESET}`);

  // 文档 + 段：文档按换行切成逻辑行，段接在最后一行后面
  const docLines: Cell[][] = c.doc.split('\n').map((l) => Array.from(l).map((ch) => ({ ch, sgr: '' })));
  const last = docLines[docLines.length - 1]!;
  let cursor = { line: docLines.length - 1, cell: last.length };
  if (c.seg) {
    const seg = segmentCells(c.seg.state, c.config.separator);
    cursor = { line: docLines.length - 1, cell: last.length + seg.cursorCell };
    last.push(...seg.cells);
  }
  const bar = c.seg ? candidateLines(c.seg.state, c.config.barOrientation === 'vertical') : [];
  const footer = [`${style.dim}${'─'.repeat(width)}${RESET}`, ...(bar.length ? bar : [`${style.dim}（没有候选）${RESET}`]), `${style.dim}${'─'.repeat(width)}${RESET}`, ...HELP.map((h) => `${style.dim}${h}${RESET}`)];
  const body = Math.max(3, rows - out.length - footer.length);
  const { rows: docRows, cur } = layout(docLines, width, cursor);
  const skip = Math.max(0, docRows.length - body);
  const shown = docRows.slice(skip);
  const top = out.length;
  out.push(...shown.map(paint));
  while (out.length < top + body) out.push('');
  out.push(...footer);

  let s = `${ESC}H${ESC}2J` + out.join('\r\n');
  if (cur) s += `${ESC}${top + cur.row - skip + 1};${cur.col + 1}H`;
  return s;
}
