// 文字画在等宽的格子里占几列：粘贴内容的缩略（paste.ts）和命令行客户端用。

/** 按看见的字切开：一个 emoji 可能有几个码点（❤️、🙆‍♂️、🇨🇳），算一个。 */
export const graphemes = (s: string): string[] => Array.from(new Intl.Segmenter().segment(s), (x) => x.segment);

/** 一个字符或一整个 emoji 占几列：汉字、全角标点、emoji 占 2 列。 */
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

export const textWidth = (s: string): number => graphemes(s).reduce((n, ch) => n + charWidth(ch), 0);
