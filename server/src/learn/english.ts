// 英文候选用的词（docs/requirements.md 第 8 节“英文候选”，docs/architecture.md 4.5）：
// 系统英文词表，加上你打过的英文词。
//
// 打过的英文词和中文词放在 user.db 的同一张 word 表里，读音写成 EN_PINYIN（不是拼音，查中文时碰不到）；
// 用 M-S-d 删掉的词表里的词同样记进 hidden 表。所以备份、导出、撤回学习都不用另写一套。
//
// 全部是普通的同步函数。

import type { SysDict } from '../engine/sysdict.ts';

import type { UserStore } from './store.ts';

import { learnedBonus, unixNow } from './lexicon.ts';

/** user.db 里英文词的“读音”。 */
export const EN_PINYIN = '@en';

/** 打过的词加分：EN_WORD_BONUS × ln(1 + 次数) × 衰减。比中文的大：词表的词频差得远，常用的词几次就该排到前面。 */
export const EN_WORD_BONUS = 4;
/** 自造词的基础分相当于词频多少。 */
export const EN_MADE_FREQ = 100;

/** 自造词最长几个字符。 */
export const MAX_EN_WORD_CHARS = 30;

/** 自造词：字母开头，中间可以有 . _ - ' + # 连着字母数字，结尾可以是 + #（C++、C#）。 */
const EN_WORD = /^[A-Za-z][A-Za-z0-9]*(?:[._'+#-][A-Za-z0-9]+)*[+#]*$/;

/** 常见的域名后缀，只认小写：example.com 是网址，ASP.NET 不是。socket.io 这样的产品名和域名分不开，也不记。 */
const DOMAIN = /\.(?:com|org|net|edu|gov|io|dev|app|ai|co|cn|jp|info)$/;

/**
 * 像网址、文件名、版本号、哈希的串，不造成新词（词表里有的照样记次数，如 raindrop.io）：
 * www. 开头、常见域名结尾、中间隔着两个点（file.tar.gz；U.S.A. 这种单个字母的不算）、v1.2.3、a1b2c3d。
 * 只有一个点的（Node.js、README.md）照记：分不清是名字还是文件名，记错了用 M-S-d 删。
 */
export function isAddressLike(word: string): boolean {
  return (
    /^www\./i.test(word) ||
    DOMAIN.test(word) ||
    /\.[^.]{2,}\./.test(word) ||
    /^v\d+(?:\.\d+)+$/i.test(word) ||
    /^(?=.*\d)[0-9a-f]{7,}$/.test(word)
  );
}

/**
 * 一串不含空格的英文字符里要学的词：去掉两头的标点；纯数字、网址、路径、很长的串、
 * 数字太多的串（多半是编号、哈希）和单个字母不学，返回 null。
 */
export function englishWordIn(token: string): string | null {
  if (/[/\\@:]\S/.test(token)) return null; // 网址、路径、邮箱、10:30 这类
  const w = token.replace(/^[^A-Za-z0-9]+/, '').replace(/[^A-Za-z0-9+#]+$/, '');
  if (w.length < 2 || w.length > MAX_EN_WORD_CHARS || !EN_WORD.test(w)) return null;
  return w.replace(/[^0-9]/g, '').length > 4 ? null : w;
}

export class EnglishLexicon {
  readonly sys: SysDict;
  readonly store: UserStore;
  private readonly now: () => number;
  private readonly cache = new Map<string, string[]>();
  private cacheVersion = -1;

  constructor(sys: SysDict, store: UserStore, opts: { now?: () => number } = {}) {
    this.sys = sys;
    this.store = store;
    this.now = opts.now ?? unixNow;
  }

  /**
   * 以 prefix 开头的词，不分大小写，按词频和打过的次数排，最多 limit 个；和 prefix 一模一样的不出。
   * 全是小写时，就差大小写的词排最前面（ai → AI）；有大写字母时，大小写对得上的排前面（Win → Windows，再是 window）。
   */
  complete(prefix: string, limit: number): readonly string[] {
    if (this.cacheVersion !== this.store.version) {
      this.cache.clear();
      this.cacheVersion = this.store.version;
    }
    const key = `${limit}#${prefix}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    const out = this.query(prefix, limit);
    this.cache.set(key, out);
    if (this.cache.size > 1024) this.cache.delete(this.cache.keys().next().value!);
    return out;
  }

  private query(prefix: string, limit: number): string[] {
    const lower = prefix.toLowerCase();
    const now = this.now();
    const hidden = this.store.hiddenAt(EN_PINYIN);
    const score = new Map<string, number>();
    const add = (text: string, freq: number) => score.set(text, Math.log(freq + 1));
    const hasCase = lower !== prefix;
    // 有大写时大小写对得上的可能词频很低，多取一些再排
    for (const w of this.sys.englishPrefix(prefix, (hasCase ? limit * 10 : limit) + (hidden?.size ?? 0) + 1))
      add(w.text, w.freq);
    for (const w of this.store.wordsAt(EN_PINYIN)) {
      if (!w.text.toLowerCase().startsWith(lower)) continue;
      if (!score.has(w.text)) add(w.text, w.made ? EN_MADE_FREQ : (this.sys.englishFreq(w.text) ?? 0));
      score.set(w.text, score.get(w.text)! + learnedBonus(EN_WORD_BONUS, w.count, w.last, now));
    }
    score.delete(prefix);
    const rank = (text: string) => ((hasCase ? text.startsWith(prefix) : text.length === prefix.length) ? 1 : 0);
    return [...score]
      .filter(([text]) => !hidden?.has(text))
      .sort(([a, x], [b, y]) => rank(b) - rank(a) || y - x) // 分数一样时保持词表里的顺序
      .slice(0, limit)
      .map(([text]) => text);
  }

  /** 这个词认不认得：词表里有（没隐藏），或者自造过。 */
  private known(text: string): boolean {
    return (
      !!this.store.word(EN_PINYIN, text)?.made ||
      (this.sys.englishFreq(text) !== undefined && !this.store.isHidden(EN_PINYIN, text))
    );
  }

  /**
   * 打过的词 word 记到哪个词上、是不是自造词。句首大写的（The）算到小写的那个词（the）上，
   * 免得每个词都多出一条大写的；用 M-S-d 删掉的词表里的词不学回来，返回 null。
   */
  target(word: string): { text: string; made: boolean } | null {
    if (!this.known(word)) {
      const lower = word[0]!.toLowerCase() + word.slice(1);
      if (lower !== word) {
        if (this.known(lower)) return { text: lower, made: !!this.store.word(EN_PINYIN, lower)?.made };
        if (this.store.isHidden(EN_PINYIN, lower)) return null; // 删了 there，句首的 There 也不学回来
      }
      if (isAddressLike(word)) return null;
    }
    if (this.store.isHidden(EN_PINYIN, word)) return null;
    return { text: word, made: this.sys.englishFreq(word) === undefined };
  }

  /** M-S-d：从候选里删掉一个词。自造词真的删掉，词表里的记进隐藏表。 */
  remove(text: string): void {
    this.store.deleteWord(EN_PINYIN, text);
    if (this.sys.englishFreq(text) !== undefined) this.store.hide(EN_PINYIN, text);
  }
}
