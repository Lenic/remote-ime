// 把终端送来的字节解析成按键名，写法和键位表一样（Emacs 的 kbd 写法）：
//
//   a A 1 ，        可打印的字符原样
//   SPC RET DEL TAB 空格、回车、退格、Tab
//   C-a … C-z       Ctrl 加字母；C-\ 是 Ctrl 加反斜杠
//   M-f M-S-d       Meta（终端里是 ESC 前缀：macOS 终端要打开“把 Option 当 Meta 用”）；大写字母记成 M-S-小写
//   <left> <right> <up> <down> <prior> <next> <home> <end> <delete> <escape>
//   S-<delete>      Shift+Delete（没有 Meta 时删词的备用键）；别的键带的修饰键不管（Ctrl+→ 也当 →）
//
// 终端里单按 Esc 和 Meta 组合都以 ESC 开头：一次送来只有一个 ESC 就当 <escape>。

const CSI: Record<string, string> = {
  A: '<up>',
  B: '<down>',
  C: '<right>',
  D: '<left>',
  H: '<home>',
  F: '<end>',
  '1~': '<home>',
  '4~': '<end>',
  '7~': '<home>',
  '8~': '<end>',
  '3~': '<delete>',
  '5~': '<prior>',
  '6~': '<next>',
};

/** 一个字符（不带 ESC 前缀）对应的按键名。 */
function plainName(ch: string): string | null {
  const c = ch.codePointAt(0)!;
  if (ch === '\r' || ch === '\n') return 'RET';
  if (ch === '\t') return 'TAB';
  if (ch === '\x7f' || ch === '\b') return 'DEL';
  if (ch === ' ') return 'SPC';
  if (c === 0) return 'C-SPC';
  if (c === 0x1c) return 'C-\\';
  if (c === 0x1d) return 'C-]';
  if (c === 0x1f) return 'C-_';
  if (c >= 1 && c <= 26) return `C-${String.fromCharCode(c + 96)}`;
  if (c < 0x20) return null;
  return ch;
}

export function parseKeys(input: string): string[] {
  const chars = Array.from(input);
  const out: string[] = [];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    if (ch !== '\x1b') {
      const n = plainName(ch);
      if (n) out.push(n);
      continue;
    }
    const next = chars[i + 1];
    if (next === undefined) {
      out.push('<escape>');
      continue;
    }
    if (next === '[' || next === 'O') {
      // 控制序列：读到结尾字节（@ 到 ~）
      let j = i + 2;
      let body = '';
      while (j < chars.length && !/[@-~]/.test(chars[j]!)) body += chars[j++];
      if (j >= chars.length) break;
      body += chars[j];
      // 带修饰键的写法：ESC [ 1 ; 修饰 C、ESC [ 3 ; 修饰 ~（修饰减 1 后，第 1 位是 Shift）
      const mod = /^(\d+);(\d+)([~A-Z])$/.exec(body);
      const base = mod ? (mod[3] === '~' ? `${mod[1]}~` : mod[3]!) : body;
      const name = CSI[base];
      const shift = mod ? ((Number(mod[2]) - 1) & 1) === 1 : false;
      if (name === '<delete>' && shift) out.push('S-<delete>');
      else if (name) out.push(name);
      i = j;
      continue;
    }
    if (next === '\x1b') {
      out.push('<escape>');
      continue;
    }
    i++;
    const n = plainName(next);
    if (!n) continue;
    if (/^[A-Z]$/.test(n)) out.push(`M-S-${n.toLowerCase()}`);
    else out.push(`M-${n}`);
  }
  return out;
}

/** 打开、关掉终端的“括号粘贴”：在终端里粘贴时，内容两头带上标记，认得出不是一个键一个键打的。 */
export const PASTE_ON = '\x1b[?2004h';
export const PASTE_OFF = '\x1b[?2004l';
const PASTE_BEGIN = '\x1b[200~';
const PASTE_END = '\x1b[201~';

/** 把终端送来的字节分成按键和粘贴的内容；一次粘贴可能分几次送来。 */
export class InputSplitter {
  private pasting: string | null = null;

  feed(input: string): ({ keys: string[] } | { paste: string })[] {
    const out: ({ keys: string[] } | { paste: string })[] = [];
    let rest = input;
    while (rest) {
      if (this.pasting === null) {
        const at = rest.indexOf(PASTE_BEGIN);
        const keys = parseKeys(at < 0 ? rest : rest.slice(0, at));
        if (keys.length) out.push({ keys });
        if (at < 0) break;
        this.pasting = '';
        rest = rest.slice(at + PASTE_BEGIN.length);
      }
      // 结尾的标记也可能正好被切成两半，所以接在一起找
      const all: string = this.pasting + rest;
      const end = all.indexOf(PASTE_END);
      if (end < 0) {
        this.pasting = all;
        break;
      }
      out.push({ paste: all.slice(0, end) });
      this.pasting = null;
      rest = all.slice(end + PASTE_END.length);
    }
    return out;
  }
}

/** 按键名是不是一个可打印的字符（直接输入到段里或文档里）。 */
export function printable(name: string): string | null {
  if (name === 'SPC') return ' ';
  return Array.from(name).length === 1 ? name : null;
}

/** 不是单个字符的按键名：SPC RET DEL TAB、C- M- S- 组合、<…>。 */
const KEY_NAME = /^(SPC|RET|DEL|TAB|(C|M|S)-.+|<.+>)$/;

/**
 * --keys 的写法展开成按键名：按空格分开，SPC、RET、C-a、M-S-d、<left> 这类是一个键，
 * 其余的一串字符逐个按（vhsjfg 是 6 个键）。要输入空格写 SPC。
 */
export function expandKeys(spec: string): string[] {
  return spec
    .split(/\s+/)
    .filter(Boolean)
    .flatMap((t) => (KEY_NAME.test(t) ? [t] : Array.from(t)));
}
