// 命令行模拟客户端的画面：一屏重画。和真实客户端的显示约定一致（docs/architecture.md 第 3 节）：
//
//   没锁定的字细下划线，锁定的字粗下划线（终端里分不出粗细，用加粗 + 下划线代替）
//   词间画分隔符（配置 separator，默认 ˌ），光标和分隔符在同一位置时光标画在分隔符右边
//   边打边出的候选停下打字才显示；高亮的候选反色
//   状态颜色和 Emacs 的光标颜色一样：中文绿、英文蓝、断开红
//   文档下面是日志（每个操作一行，查询结果也在这里），再下面是候选条和按键说明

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

/** 一个字符或一整个 emoji 在终端里占几列：汉字、全角标点、emoji 占 2 列。 */
export function charWidth(ch: string): number {
  const c = ch.codePointAt(0)!;
  if (c < 0x20) return 0;
  if (/\p{Emoji_Presentation}|\p{Regional_Indicator}|\ufe0f/u.test(ch)) return 2;
  if (
    (c >= 0x1100 && c <= 0x115f) ||
    (c >= 0x2e80 && c <= 0xa4cf) ||
    (c >= 0xac00 && c <= 0xd7a3) ||
    (c >= 0xf900 && c <= 0xfaff) ||
    (c >= 0xfe30 && c <= 0xfe4f) ||
    (c >= 0xff00 && c <= 0xff60) ||
    (c >= 0xffe0 && c <= 0xffe6) ||
    (c >= 0x20000 && c <= 0x3fffd)
  )
    return 2;
  return 1;
}

export const textWidth = (s: string) => graphemes(s).reduce((n, ch) => n + charWidth(ch), 0);

/** 按看见的字切开：一个 emoji 可能有几个码点（❤️、🙆‍♂️、🇨🇳），算一个。 */
const graphemes = (s: string) => Array.from(new Intl.Segmenter().segment(s), (x) => x.segment);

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
    for (const ch of graphemes(u.shown ?? u.text)) cells.push({ ch, sgr });
  });
  // 英文段的引导符：段里还没有内容时画它，光标在它后面
  for (const ch of Array.from(state.leader ?? '')) cells.push({ ch, sgr: style.dim });
  if (state.cursor >= state.units.length) cursorCell = cells.length;
  return { cells, cursorCell };
}

/** 段的纯文字画法（测试和日志用）：分隔符固定写成 ·（不看配置），光标是 |，锁定的字加方括号。 */
export function segmentText(state: SegmentState, separator = '·'): string {
  let s = '';
  state.units.forEach((u, i) => {
    if (u.sep) s += separator;
    if (i === state.cursor) s += '|';
    s += u.lockId !== undefined ? `[${u.text}]` : (u.shown ?? u.text);
  });
  s += state.leader ?? '';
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
  '中文打字母开段  ` 英文段  M-j 转光标前的字母和标点，段里切换中英  C-\\ 切换中英  C-o 切换应用  C-q 查询  C-c 退出',
  '没有段时是文档的键：←→ C-b/C-f  C-a/C-e Home/End  退格 C-d Delete  回车换行',
  '段内：M-f →/← 右/左移一字  M-b 左移一词  C-a/C-e 段首段尾  C-f/C-b ↑↓ 高亮  M-n/M-p PgDn/PgUp 翻页  C-v/C-y 粘贴剪贴板，在终端里直接粘贴也行',
  '      停下打字才出候选，显示着时数字选，Tab 选高亮的下一个（没有高亮选第一个），C-f 马上叫出来；有高亮时空格也选（边打边出的默认没有高亮，空格照打）  段尾空格后打英文，再按空格提交  回车提交  退格/C-d 删字  M-S-d 或 Shift+Delete 删词  C-g/Esc 收起边打边出的候选、撤销锁定',
  '      连按两次 C-g 取消整段；断线时只有回车（按显示的上屏）和 C-g（取消）；M- 要 Option 当 Meta',
];

/** 按显示宽度截断一行（日志一条一行，长了截掉，免得把画面挤乱）。 */
export function clip(s: string, width: number): string {
  if (textWidth(s) <= width) return s;
  const out: string[] = [];
  let w = 0;
  for (const ch of graphemes(s)) {
    const cw = charWidth(ch);
    if (w + cw > width - 1) break; // 留一列给 …
    out.push(ch);
    w += cw;
  }
  return `${out.join('')}…`;
}

/** 日志区占几行：屏幕高的三分之一，3 到 12 行。 */
export function logRows(rows: number): number {
  return Math.min(12, Math.max(3, Math.floor(rows / 3)));
}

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
export function renderScreen(
  c: ImeClient,
  url: string,
  cols: number,
  rows: number,
  prompt: string | null = null,
): string {
  const width = Math.max(20, cols);
  const out: string[] = [];
  const lang = c.seg ? c.seg.state.lang : c.mode;
  const color = c.link === 'offline' ? style.red : lang === 'zh' ? style.green : style.blue;
  const link = c.link === 'online' ? '已连接' : c.link === 'connecting' ? '连接中' : '已断开';
  const app = c.appsOn
    ? `  ${style.bold}应用 ${c.app.id}${RESET}${style.dim}（${c.appIndex + 1}/${c.apps.length}）${RESET}`
    : '';
  const rtt = c.lastRtt !== null ? `  上次按键往返 ${c.lastRtt.toFixed(1)} 毫秒` : '';
  out.push(
    `${style.bold}remote-ime 命令行模拟客户端${RESET}  ${color}[${lang === 'zh' ? '中' : '英'}] ${link}${RESET} ${style.dim}${url}${rtt}${RESET}${app}`,
  );
  out.push(c.notice ? `${style.dim}${clip(c.notice, width)}${RESET}` : '');
  out.push(`${style.dim}${'─'.repeat(width)}${RESET}`);

  // 文档 + 段：段插在文档光标处，文档按换行切成逻辑行
  const chars = c.app.chars;
  const before = chars.slice(0, c.docCursor).map((ch) => ({ ch, sgr: '' }));
  const after = chars.slice(c.docCursor).map((ch) => ({ ch, sgr: '' }));
  const seg = c.seg ? segmentCells(c.seg.state, c.config.separator) : { cells: [], cursorCell: 0 };
  const all: Cell[] = [...before, ...seg.cells, ...after];
  const cursorAt = before.length + seg.cursorCell;
  const docLines: Cell[][] = [[]];
  let cursor = { line: 0, cell: 0 };
  all.forEach((cell, i) => {
    if (i === cursorAt) cursor = { line: docLines.length - 1, cell: docLines[docLines.length - 1]!.length };
    if (cell.ch === '\n' && cell.sgr === '') docLines.push([]);
    else docLines[docLines.length - 1]!.push(cell);
  });
  if (cursorAt >= all.length) cursor = { line: docLines.length - 1, cell: docLines[docLines.length - 1]!.length };
  const bar = c.seg
    ? candidateLines({ ...c.seg.state, candidates: c.candidates }, c.config.barOrientation === 'vertical')
    : [];
  // 日志区：最近几条；在输入查询时最后一行是输入框
  const nLog = logRows(rows);
  const logs = c.logs.slice(-(prompt === null ? nLog : nLog - 1)).map((l) => clip(l, width));
  while (logs.length < (prompt === null ? nLog : nLog - 1)) logs.unshift('');
  const logArea = [`${style.dim}${'─'.repeat(width)} 日志${RESET}`, ...logs.map((l) => `${style.dim}${l}${RESET}`)];
  if (prompt !== null) logArea.push(`${style.bold}查询> ${RESET}${prompt}`);
  const footer = [
    ...logArea,
    `${style.dim}${'─'.repeat(width)}${RESET}`,
    ...(bar.length ? bar : [`${style.dim}（没有候选）${RESET}`]),
    `${style.dim}${'─'.repeat(width)}${RESET}`,
    ...HELP.map((h) => `${style.dim}${clip(h, width)}${RESET}`),
  ];
  const body = Math.max(3, rows - out.length - footer.length);
  const { rows: docRows, cur } = layout(docLines, width, cursor);
  // 文档长了只画最后几行，但光标所在的行一定要画出来
  let skip = Math.max(0, docRows.length - body);
  if (cur && cur.row < skip) skip = cur.row;
  const shown = docRows.slice(skip);
  const top = out.length;
  out.push(...shown.map(paint));
  while (out.length < top + body) out.push('');
  out.push(...footer);

  let s = `${ESC}H${ESC}2J` + out.join('\r\n');
  if (prompt !== null) {
    // 输入查询时光标放在输入框里
    const row = top + body + logArea.length;
    s += `${ESC}${row};${textWidth('查询> ') + textWidth(prompt) + 1}H`;
  } else if (cur) s += `${ESC}${top + cur.row - skip + 1};${cur.col + 1}H`;
  return s;
}
