// 下载到的语法模型和固定版本不一致时，看它像不像一份能用的（docs/architecture.md 第 8 节）。
//
// 查三样：文件头是 octagram；长度够文件头说的那么长，没有下到一半；一些到处都有的搭配查得到。
// 最后一样防的是文件头没变、里面的编码或排法变了：那样读起来不报错，只是什么都查不到，
// 装上以后准确率会悄悄掉下来。
// 查不出的是模型变好还是变差，那要跑 `pnpm eval`。

import { statSync } from 'node:fs';

import { Octagram, WANXIANG_GRAMMAR } from '../../server/src/engine/gram.ts';

/** 前面的字、后面的词。都是常用搭配，换哪一版模型都该有。 */
export const PROBES: readonly [context: string, word: string][] = [
  ['我们', '的'],
  ['没有', '问题'],
  ['中华人民', '共和国'],
  ['今天', '天气'],
  ['非常', '感谢'],
  ['不', '知道'],
  ['生日', '快乐'],
  ['人工', '智能'],
  ['新年', '快乐'],
  ['大家', '好'],
];

/** 不像能用的语法模型就抛错，说明哪里不对。 */
export function checkGram(path: string): void {
  const size = statSync(path).size;
  const gram = new Octagram(path); // 太短、文件头不对在这里抛
  try {
    if (size < gram.byteLength) throw new Error(`语法模型不完整：该有 ${gram.byteLength} 字节，只有 ${size} 字节`);
    const found = PROBES.filter(
      ([context, word]) => gram.query(context, word)[0] > WANXIANG_GRAMMAR.nonCollocationPenalty,
    ).length;
    // 上游清理数据时可能删掉个别搭配，所以不要求全中
    if (found < PROBES.length / 2) {
      throw new Error(`语法模型里查不到常用搭配（${PROBES.length} 个里只有 ${found} 个），格式可能变了`);
    }
  } finally {
    gram.close();
  }
}
