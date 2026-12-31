// 远程打字的网页怎么收键：把浏览器的按键事件写成键位表用的写法（C-a、M-S-d、<left>），认出单按一下切换键。
// 规则照 macOS 客户端（clients/core 的 KeyName.swift），只有两处不同：
//   - ⌘ 和 ⌥ 都当 M-：⌘N、⌘W 归浏览器，网页拿不到，可以改按 ⌥N
//   - 带修饰键的只收键位表里有的，别的（⌘R、⌘T……）留给浏览器
// 不碰页面，测试直接用。

import type { TypingKeys } from '../../src/net/api-types.ts';

/** 要看的几样，KeyboardEvent 里都有。 */
export interface KeyEvent {
  altKey: boolean;
  code: string;
  ctrlKey: boolean;
  isComposing: boolean;
  key: string;
  metaKey: boolean;
  repeat: boolean;
  shiftKey: boolean;
}

/** send 送过去；paste 是粘贴的键，swallow 是没有用的键，都只拦下、不送；leave 不管，留给浏览器。 */
export type KeyAction = { send: string } | 'leave' | 'paste' | 'swallow';

/** 切换中英，见 server/src/net/protocol.ts 的 RemoteKeyMsg。 */
export const TOGGLE = 'C-\\';

const NAMED: Readonly<Record<string, string>> = {
  Enter: 'RET',
  Tab: 'TAB',
  ' ': 'SPC',
  Backspace: 'DEL',
  Delete: '<delete>',
  Escape: '<escape>',
  ArrowLeft: '<left>',
  ArrowRight: '<right>',
  ArrowUp: '<up>',
  ArrowDown: '<down>',
  PageUp: '<prior>',
  PageDown: '<next>',
  Home: '<home>',
  End: '<end>',
};

/** 美式键盘上符号键的位置 → 不带 Shift 时的字符。 */
const SYMBOLS: Readonly<Record<string, string>> = {
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  Comma: ',',
  Period: '.',
  Slash: '/',
};

/** 带修饰键时按位置认，不按字符认：⌥ 会把字母变成别的字符（⌥N 是 ˜）。 */
const baseOf = (code: string) =>
  /^(?:Key([A-Z])|Digit(\d))$/.exec(code)?.slice(1).join('').toLowerCase() ?? SYMBOLS[code];

export function keyAction(e: KeyEvent, keys: Pick<TypingKeys, 'ops' | 'paste'>): KeyAction {
  // 输入法正在拼字：不该发生，发生了也不能把拼到一半的字母送过去
  if (e.isComposing) return 'leave';
  const named = NAMED[e.key];
  const held = e.ctrlKey || e.metaKey || e.altKey;
  if (!held) {
    // Shift+Tab 留着，只用键盘的人靠它离开输入框
    if (named) return e.key === 'Tab' && e.shiftKey ? 'leave' : { send: named };
    return Array.from(e.key).length === 1 ? { send: e.key } : 'leave';
  }
  // 段里没有这些键，macOS 上也是按了没反应。⌘← 在浏览器里是后退，不拦住就离开这一页了
  if (named) return e.key === 'Tab' || e.key === ' ' ? 'leave' : 'swallow';
  const base = baseOf(e.code);
  if (!base || (e.ctrlKey && (e.metaKey || e.altKey))) return 'leave';
  const name = `${e.ctrlKey ? 'C-' : 'M-'}${e.shiftKey ? 'S-' : ''}${base}`;
  if (keys.paste.includes(name)) return 'paste';
  return name === TOGGLE || keys.ops.includes(name) ? { send: name } : 'leave';
}

/** 每个切换键是哪几个实际的键。 */
const TOGGLE_CODES: Readonly<Record<TypingKeys['toggle'], readonly string[]>> = {
  shift: ['ShiftLeft', 'ShiftRight'],
  'left-shift': ['ShiftLeft'],
  'right-shift': ['ShiftRight'],
  'right-command': ['MetaRight'],
  'right-option': ['AltRight'],
};

const MODIFIER = /^(?:Shift|Control|Alt|Meta)(?:Left|Right)$/;

/** 认“单按一下切换键”：只按下它、中间没按别的键、没点鼠标就松开。 */
export class LoneTap {
  private readonly held = new Set<string>();
  /** 正按着、还算数的那个键 */
  private code: string | null = null;

  down(e: Pick<KeyEvent, 'code' | 'repeat'>, toggle: TypingKeys['toggle']): void {
    if (e.repeat) return;
    const alone = this.held.size === 0;
    if (MODIFIER.test(e.code)) this.held.add(e.code);
    this.code = alone && TOGGLE_CODES[toggle].includes(e.code) ? e.code : null;
  }

  /** 松开了一个键；true 是刚刚单按了一下。 */
  up(e: Pick<KeyEvent, 'code'>): boolean {
    this.held.delete(e.code);
    const tapped = this.code !== null && this.code === e.code;
    if (tapped) this.code = null;
    return tapped;
  }

  /** 中间点了鼠标。 */
  cancel(): void {
    this.code = null;
  }

  /** 离开了：之后的松开这里收不到。 */
  reset(): void {
    this.held.clear();
    this.code = null;
  }
}
