// 粘贴进段里的内容（docs/requirements.md 5.7，docs/architecture.md 2.5）：整理、上限、段里怎么显示、怎么从日志里去掉。
//
// 粘进来的是一整块，全文原样留着，上屏的就是它；段里只画 shown。内容里可能有密码：
// 不写日志，上屏以后服务端留着的副本（退格撤回学习、当上下文用的）里也去掉。

import type { SegmentState, Unit } from './segment.ts';

import { charWidth, graphemes, textWidth } from './width.ts';

/**
 * 一段里粘贴的内容加起来最多几个字（按码点）。段的状态每按一次键就整份发一遍，重连时还要整段发回来，
 * 一条消息最多 64 KB（net/protocol.ts），一个字最多 4 个字节，这个数放得下。客户端也要先查，见各客户端的 maxPaste。
 */
export const MAX_PASTE_CHARS = 10_000;

/** 段里前后加的一对符号，默认值（配置 pasteMarks）。 */
export const DEFAULT_PASTE_MARKS: readonly [string, string] = ['[', ']'];

/** 缩着显示时，开头和结尾各留几列：5 个汉字，或者 10 个半角字符。 */
const SHOWN_END = 10;
/** 开头和结尾中间。 */
const ELLIPSIS = '...';

/** 换行在缩略里画成什么。 */
const NEWLINE = '⏎';

const count = (text: string) => Array.from(text).length;

/**
 * 整理：换行统一成 \n，去掉看不见的控制字符（留下换行和 Tab）。
 * 控制字符进了终端会被当成按键（ESC 开头的能改终端的设置），进了别的应用也没有用。
 */
export function cleanPaste(text: string): string {
  // eslint-disable-next-line no-control-regex -- 要去掉的就是控制字符
  return text.replace(/\r\n?/g, '\n').replace(/[\0-\x08\x0b-\x1f\x7f-\x9f]/g, '');
}

/** 从头往后取，最多占 SHOWN_END 列。 */
function take(chars: readonly string[]): string[] {
  let width = 0;
  const end = chars.findIndex((ch) => (width += charWidth(ch)) > SHOWN_END);
  return end < 0 ? [...chars] : chars.slice(0, end);
}

/**
 * 段里怎么显示：一对符号括起来的开头和结尾，中间三个点（2026-12-25 Lenic 定），看得出是哪一段内容。
 * 缩了不会更短时整个画出来。换行画成 ⏎，Tab 画成空格。例：“[今天下午三...和充电器。]”“[main.ts]”
 */
export function shownPaste(text: string, [left, right]: readonly [string, string] = DEFAULT_PASTE_MARKS): string {
  const chars = graphemes(text.replaceAll('\n', NEWLINE).replaceAll('\t', ' '));
  const head = take(chars).join('');
  const tail = take(chars.toReversed()).reverse().join('');
  const whole = chars.join('');
  const short = `${head}${ELLIPSIS}${tail}`;
  return `${left}${textWidth(whole) <= textWidth(short) ? whole : short}${right}`;
}

/** 一块粘贴的内容在日志、调试查询里写成什么。 */
export function pasteLabel(text: string): string {
  return `〔粘贴 ${count(text)} 字〕`;
}

/** 去掉了粘贴内容的段状态，给日志和调试查询用：只写有几个字。 */
export function redactState(state: SegmentState): SegmentState {
  if (!state.units.some((u) => u.kind === 'paste')) return state;
  const units = state.units.map((u): Unit => (u.kind === 'paste' ? { kind: 'paste', text: pasteLabel(u.text) } : u));
  return { ...state, units, text: units.map((u) => u.text).join('') };
}
