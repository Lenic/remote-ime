// 万象的 emoji 词表（opencc/wanxiang/emoji.txt，OpenCC 的格式）：每行“词<TAB>词 emoji emoji…”。
//
// 值里混着不是 emoji 的符号（美元 → $），去掉；同一个字符有的带、有的不带“画成 emoji”的标记（U+FE0F），
// 不带时有的程序会画成黑白的文字符号，统一补上再去重。
// 单字对着的“把这个字画在框里”的 emoji（有 🈶、可 🉑、无 🈚️）也去掉：这几个字太常见，没人想要它；
// 在词上的留着（可以 🉑、祝福 ㊗️）。

const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u;
/** 框里一个汉字的 emoji。 */
const BOXED = /[\u3297\u3299\u{1f200}-\u{1f2ff}]/u;

/** 单独一个默认画成文字的字符（☀、✔）补上 U+FE0F；别的原样。 */
function asEmoji(s: string): string {
  return Array.from(s).length === 1 && !/\p{Emoji_Presentation}/u.test(s) ? `${s}\ufe0f` : s;
}

/** 词 → 它的 emoji，按词表里的顺序；一个 emoji 都没有的词不要。 */
export function parseEmoji(content: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const line of content.split(/\r?\n/)) {
    const [word, value] = line.split('\t');
    if (!word || !value || word.startsWith('#')) continue;
    const single = Array.from(word).length === 1;
    const list = out.get(word) ?? [];
    for (const s of value.split(' ')) {
      if (s === word || !EMOJI.test(s) || (single && BOXED.test(s))) continue;
      const e = asEmoji(s);
      if (!list.includes(e)) list.push(e);
    }
    if (list.length) out.set(word, list);
  }
  return out;
}
