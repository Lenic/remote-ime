// 给小模型看的上文（docs/architecture.md 4.8）：每个应用里最近的 180 个字，刚上屏的，加上那时光标前读到的。
// 只在内存里，一个连接一份，连接断开、服务端停了就没有；不写文件，不写日志，不上传。
//
// 不留的：粘贴进来的内容；一个汉字都没有的段（命令、验证码这类多半是英文和数字）。

import type { Unit } from '../segment/index.ts';

import { committedContext } from '../segment/index.ts';

/** 最多看这么多个字。 */
export const RECENT_CHARS = 180;
/**
 * 满了以后只留最后这么多个，不是每次只丢最前面的几个：开头不变，模型就能接着用算过的（char-lm.ts），
 * 每段只多算刚打的几个字；开头每次都变，每段都要把一百多个字重算一遍。
 */
const KEEP_CHARS = 120;
/** 最多记几个应用的，再多就去掉最久没用的。 */
const MAX_APPS = 50;

const HAN = /\p{Script=Han}/u;

/** 粘贴的内容在 committedContext 里换成的占位字。 */
const PASTED = /\ufffc+/g;

function fit(text: string): string {
  const chars = Array.from(text);
  return chars.length > RECENT_CHARS ? chars.slice(-KEEP_CHARS).join('') : text;
}

export interface CursorText {
  /** 客户端读到的光标前文字；读不到就没有 */
  context?: string;
  /** 读不到时：上一段里有几个字还在光标前；光标挪过、或者不知道就没有 */
  kept?: number;
}

export class RecentText {
  private readonly texts = new Map<string, { text: string; last: string }>();

  /** 一段上屏了；before 是这一段开始时光标前面的（before() 给的那份）。 */
  add(place: string, before: string, units: readonly Unit[], autoSpace: boolean): void {
    const last = committedContext(units, autoSpace);
    if (!HAN.test(last)) return;
    this.texts.delete(place); // 重新放到最后
    this.texts.set(place, { text: fit(before + last.replace(PASTED, '')), last });
    if (this.texts.size > MAX_APPS) this.texts.delete(this.texts.keys().next().value!);
  }

  /** 光标前面有什么。 */
  before(place: string, { context, kept }: CursorText): string {
    const recent = this.texts.get(place);
    if (context) {
      if (!recent) return fit(context);
      // 读到的就是刚打的那些的结尾：客户端只读几十个字，用这边记着的更长的
      const read = context.trimEnd();
      return read && recent.text.endsWith(read) ? recent.text + context.slice(read.length) : fit(context);
    }
    if (!recent) return '';
    // 读不到，但光标还跟在上一段后面：删掉了的字去掉
    if (context === undefined && kept) {
      const gone = Array.from(Array.from(recent.last).slice(kept).join('').replace(PASTED, '')).length;
      return gone ? Array.from(recent.text).slice(0, -gone).join('') : recent.text;
    }
    // 前面是空的（多半是刚发出去一条），或者不知道光标在哪：当作另起一行
    return `${recent.text}\n`;
  }

  clear(): void {
    this.texts.clear();
  }
}
