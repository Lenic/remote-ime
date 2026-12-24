// 全拼音节的规范化和合法性检查，建库时用。
// 系统词库按无调全拼索引，不绑定双拼方案；双拼两键到音节的换算在服务端引擎里做。
// 合法音节的判定和第 0 步原型一致：有声母时韵母要在下面的表里，零声母只认 ZERO_INITIAL_FINALS，
// 这样 m、hm 这类叹词读音和英文、符号条目都会被跳过。n、ng 例外：读它的是汉字时记成 en（entryPinyin）。

const TONE: Record<string, string> = {
  ā: 'a',
  á: 'a',
  ǎ: 'a',
  à: 'a',
  ē: 'e',
  é: 'e',
  ě: 'e',
  è: 'e',
  ê: 'e',
  ī: 'i',
  í: 'i',
  ǐ: 'i',
  ì: 'i',
  ō: 'o',
  ó: 'o',
  ǒ: 'o',
  ò: 'o',
  ū: 'u',
  ú: 'u',
  ǔ: 'u',
  ù: 'u',
  ǖ: 'v',
  ǘ: 'v',
  ǚ: 'v',
  ǜ: 'v',
  ü: 'v',
  ń: 'n',
  ň: 'n',
  ǹ: 'n',
  ḿ: 'm',
};

/** 去声调、小写、ü 记成 v；j/q/x/y 后的 ü 记成 u（词库个别条目写成 jv）。 */
export function stripTone(syllable: string): string {
  let out = '';
  for (const ch of syllable.toLowerCase()) out += TONE[ch] ?? ch;
  return out.replace(/^([jqxy])v/, '$1u');
}

const INITIALS = [
  'zh',
  'ch',
  'sh',
  'b',
  'p',
  'm',
  'f',
  'd',
  't',
  'n',
  'l',
  'g',
  'k',
  'h',
  'j',
  'q',
  'x',
  'r',
  'z',
  'c',
  's',
  'y',
  'w',
];

const FINALS = new Set([
  'a',
  'o',
  'e',
  'i',
  'u',
  'v',
  'ai',
  'ei',
  'ui',
  'ao',
  'ou',
  'iu',
  'ie',
  'ue',
  've',
  'er',
  'an',
  'en',
  'in',
  'un',
  'ang',
  'eng',
  'ing',
  'ong',
  'ia',
  'ua',
  'uo',
  'iao',
  'ian',
  'uan',
  'uai',
  'iang',
  'uang',
  'iong',
]);

const ZERO_INITIAL_FINALS = new Set(['a', 'ai', 'an', 'ang', 'ao', 'e', 'ei', 'en', 'er', 'eng', 'o', 'ou']);

/** 无调全拼音节（stripTone 之后）是否合法。 */
export function isSyllable(py: string): boolean {
  if (ZERO_INITIAL_FINALS.has(py)) return true;
  for (const ini of INITIALS) {
    if (py.startsWith(ini)) {
      const fin = py.slice(ini.length);
      return fin !== '' && FINALS.has(fin);
    }
  }
  return false;
}

const HAN = /^\p{Script=Han}$/u;

/**
 * 词表里一条的无调音节，一个字一个；有不合法的音节、或和字数对不上时返回 null。
 *
 * 万象给“嗯”标的读音只有 n 和 ng，双拼打不出来；大家都按 en 打，所以汉字读 n、ng 时记成 en。
 * 只对汉字这样，字母读 n 的照旧跳过。
 */
export function entryPinyin(text: string, code: string): string[] | null {
  const chars = Array.from(text);
  const codes = code.trim().split(/\s+/).map(stripTone);
  const sylls = codes.map((py, i) => ((py === 'n' || py === 'ng') && HAN.test(chars[i] ?? '') ? 'en' : py));
  return chars.length === sylls.length && sylls.every(isSyllable) ? sylls : null;
}

/** 是不是正好一个汉字。 */
export function isHanChar(text: string): boolean {
  return HAN.test(text);
}
