// 全拼音节的规范化和合法性检查，建库时用。
// 系统词库按无调全拼索引，不绑定双拼方案；双拼两键到音节的换算在服务端引擎里做。
// 合法音节的判定和第 0 步原型一致：有声母时韵母要在下面的表里，零声母只认 ZERO_INITIAL_FINALS，
// 这样 m、n、ng、hm 这类叹词读音和英文、符号条目都会被跳过。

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

/**
 * 把词库里带声调、空格分隔的拼音转成无调音节列表；有不合法的音节返回 null。
 */
export function normalizePinyin(code: string): string[] | null {
  const sylls = code.trim().split(/\s+/).map(stripTone);
  if (sylls.length === 0 || sylls[0] === '') return null;
  return sylls.every(isSyllable) ? sylls : null;
}
