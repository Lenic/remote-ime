// 引擎：一段双拼键 → 整句（docs/architecture.md 第 4 节）。
// 全部是普通的同步函数，不用 RxJS，方便量延迟和直接写测试。
//
//   const engine = openEngine(dataDir);
//   const dec = engine.createDecoder();
//   for (const pair of splitKeys('woxihr').pairs) dec.push(pair);
//   dec.decode().text;              // 整句
//   paginate(dec.candidates(1));    // 光标在第 1 个音节前时的候选页

import type { DecoderOptions } from './decoder.ts';
import type { Lexicon } from './sysdict.ts';

import { join } from 'node:path';

import { SentenceDecoder } from './decoder.ts';
import { SysDict } from './sysdict.ts';

export { SentenceDecoder, type Candidate, type DecoderOptions } from './decoder.ts';
export { paginate } from './pages.ts';
export {
  BUILTIN_SCHEMES,
  builtinLayout,
  builtinScheme,
  MSPY,
  parseLayout,
  type BuiltinScheme,
  type Scheme,
} from './scheme.ts';
export { splitKeys } from './shuangpin.ts';
export type { AlsoKey } from './spelling.ts';
export { readingsOf, SysDict, type Lexicon } from './sysdict.ts';

/** 数据目录里系统词库的文件名，和 tools/src/data.ts 一致。 */
export const SYSDICT_FILE = 'sysdict.db';

export interface EngineOptions {
  decoder?: Partial<DecoderOptions>;
  /** 在系统词库上叠一层（用户词库，server/src/learn/）；不给就直接用系统词库 */
  lexicon?: (dict: SysDict) => Lexicon;
}

export interface Engine {
  readonly dict: SysDict;
  /** 解码器查词用的词库：系统词库，或叠了用户词库的那一层 */
  readonly lexicon: Lexicon;
  createDecoder(): SentenceDecoder;
  /** 给另一层词库开解码器：换了双拼方案的（core.ts） */
  decoderFor(lexicon: Lexicon): SentenceDecoder;
  close(): void;
}

/** 打开数据目录里的系统词库。 */
export function openEngine(dataDir: string, opts: EngineOptions = {}): Engine {
  const dict = new SysDict(join(dataDir, SYSDICT_FILE));
  const lexicon = opts.lexicon ? opts.lexicon(dict) : dict;
  const decoderFor = (lex: Lexicon) => new SentenceDecoder(lex, opts.decoder);
  return { dict, lexicon, createDecoder: () => decoderFor(lexicon), decoderFor, close: () => dict.close() };
}
