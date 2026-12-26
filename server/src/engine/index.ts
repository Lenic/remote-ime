// 引擎：一段双拼键 → 整句（docs/architecture.md 第 4 节）。
// 全部是普通的同步函数，不用 RxJS，方便量延迟和直接写测试。
//
//   const engine = openEngine(dataDir);
//   const dec = engine.createDecoder();
//   dec.setContext('光标前文字');
//   for (const pair of splitKeys('woxihr').pairs) dec.push(pair);
//   dec.decode().text;              // 整句
//   paginate(dec.candidates(1));    // 光标在第 1 个音节前时的候选页

import type { DecoderOptions } from './decoder.ts';
import type { OctagramOptions } from './gram.ts';
import type { Lexicon } from './sysdict.ts';

import { join } from 'node:path';

import { SentenceDecoder } from './decoder.ts';
import { Octagram } from './gram.ts';
import { SysDict } from './sysdict.ts';

export { alternativesOf, type Alternative, type Change } from './changes.ts';
export { hanziContext } from './context.ts';
export {
  DEFAULT_DECODER_OPTIONS,
  FULL_SCORE_CHARS,
  RAW_PAIR_WEIGHT,
  SentenceDecoder,
  type Candidate,
  type CandidateKind,
  type Decoded,
  type DecoderOptions,
  type Lock,
  type Word,
} from './decoder.ts';
export {
  DEFAULT_GRAM_CACHE_BYTES,
  encodeChars,
  Octagram,
  WANXIANG_GRAMMAR,
  type Grammar,
  type GrammarParams,
  type OctagramOptions,
} from './gram.ts';
export { DEFAULT_PER_PAGE, MAX_PER_PAGE, MIN_PER_PAGE, paginate, wordsPerPage } from './pages.ts';
export {
  BUILTIN_SCHEMES,
  builtinLayout,
  builtinScheme,
  LayoutError,
  MAX_LAYOUT_CHARS,
  MSPY,
  parseLayout,
  type BuiltinScheme,
  type Scheme,
} from './scheme.ts';
export { isShuangpinKey, PairTable, splitKeys } from './shuangpin.ts';
export {
  entryWeight,
  readingsOf,
  SYSDICT_SCHEMA_VERSION,
  SysDict,
  UNKNOWN_WORD_WEIGHT,
  type Entry,
  type Lexicon,
} from './sysdict.ts';

/** 数据目录里系统词库的文件名，和 tools/src/data.ts 一致。 */
export const SYSDICT_FILE = 'sysdict.db';

export interface EngineOptions {
  gram?: OctagramOptions;
  decoder?: Partial<DecoderOptions>;
  /** 在系统词库上叠一层（用户词库，server/src/learn/）；不给就直接用系统词库 */
  lexicon?: (dict: SysDict) => Lexicon;
}

export interface Engine {
  readonly dict: SysDict;
  readonly gram: Octagram;
  /** 解码器查词用的词库：系统词库，或叠了用户词库的那一层 */
  readonly lexicon: Lexicon;
  createDecoder(): SentenceDecoder;
  /** 给另一层词库开解码器：换了双拼方案的（core.ts） */
  decoderFor(lexicon: Lexicon): SentenceDecoder;
  close(): void;
}

/** 打开数据目录里的系统词库和语法模型（语法模型的位置记在词库的 meta 表里）。 */
export function openEngine(dataDir: string, opts: EngineOptions = {}): Engine {
  const dict = new SysDict(join(dataDir, SYSDICT_FILE));
  let gram: Octagram;
  try {
    const gramFile = dict.meta.get('gram_file');
    if (!gramFile) throw new Error('系统词库的 meta 里没有 gram_file，重跑一次 pnpm data build');
    gram = new Octagram(join(dataDir, gramFile), opts.gram);
  } catch (err) {
    dict.close();
    throw err;
  }
  const lexicon = opts.lexicon ? opts.lexicon(dict) : dict;
  const decoderFor = (lex: Lexicon) => new SentenceDecoder(lex, gram, opts.decoder);
  return {
    dict,
    gram,
    lexicon,
    createDecoder: () => decoderFor(lexicon),
    decoderFor,
    close() {
      gram.close();
      dict.close();
    },
  };
}
