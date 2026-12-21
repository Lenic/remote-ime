// 左侧上下文的整理（docs/architecture.md 4.2）：
// 语法模型里没有标点和英文，标点一进上下文就查不到任何搭配（第 0 步实测），
// 所以非汉字一律跳过，只用汉字当上下文。

const HAN = /\p{Script=Han}/u;

/** 只留汉字，保留最后 maxChars 个。 */
export function hanziContext(text: string, maxChars = 50): string {
  const out: string[] = [];
  for (const ch of text) if (HAN.test(ch)) out.push(ch);
  return out.slice(-maxChars).join('');
}
