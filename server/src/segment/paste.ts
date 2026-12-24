// 粘贴进段里的内容（docs/requirements.md 5.7，docs/architecture.md 2.5）：整理、上限、段里怎么缩着显示、怎么从日志里去掉。
//
// 粘进来的是一整块，全文原样留着，上屏的就是它；段里只画 shown。内容里可能有密码：
// 不写日志，上屏以后服务端留着的副本（退格撤回学习、当上下文用的）里也去掉。

import type { SegmentState, Unit } from './segment.ts';

/**
 * 一段里粘贴的内容加起来最多几个字（按码点）。段的状态每按一次键就整份发一遍，重连时还要整段发回来，
 * 一条消息最多 64 KB（net/protocol.ts），一个字最多 4 个字节，这个数放得下。客户端也要先查，见各客户端的 maxPaste。
 */
export const MAX_PASTE_CHARS = 10_000;

/** 单行、不超过这么多个字时原样显示。 */
const SHOWN_WHOLE = 30;
/** 缩着显示时，开头和结尾各留几个字。 */
const SHOWN_END = 12;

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

/**
 * 段里怎么显示：太长时画开头、总字数、结尾，看得出复制得全不全（Lenic 定的顺序）；不长但有换行时整个画出来，
 * 后面写总字数。不用改样子时返回 undefined。例：“const a = 1;…（共 1234 字）…turn total;⏎”
 */
export function shownPaste(text: string): string | undefined {
  const chars = Array.from(text);
  if (chars.length <= SHOWN_WHOLE && !/[\n\t]/.test(text)) return undefined;
  const line = (part: string[]) => part.join('').replaceAll('\n', NEWLINE).replaceAll('\t', ' ');
  const total = `（共 ${chars.length} 字）`;
  if (chars.length <= SHOWN_WHOLE) return line(chars) + total;
  return `${line(chars.slice(0, SHOWN_END))}…${total}…${line(chars.slice(-SHOWN_END))}`;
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
