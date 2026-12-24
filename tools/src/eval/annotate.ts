// 读评测语料、切句、注音、转成双拼两键。作为工作线程跑（见 eval.ts），也可以直接调用。

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';

import { encodeSyllable, SYSDICT_FILE } from '../../../server/src/engine/index.ts';

import { CORPUS_FILE, EVAL_DIR, evalSentences } from './corpus.ts';
import { annotate, bestReadings } from './score.ts';

export interface Item {
  gold: string;
  /** 每个音节的微软双拼两键 */
  pairs: string[];
}

export interface EvalSet {
  /** 切句过滤后的句数（应该是 311） */
  sentences: number;
  /** 注不上音或转不成双拼的句数 */
  unencodable: number;
  items: Item[];
}

export function buildEvalSet(dataDir: string): EvalSet {
  const text = readFileSync(join(dataDir, EVAL_DIR, CORPUS_FILE.name), 'utf8');
  const sentences = evalSentences(text);
  const db = new DatabaseSync(join(dataDir, SYSDICT_FILE), { readOnly: true });
  let readings;
  try {
    readings = bestReadings(
      db.prepare('SELECT text, pinyin, freq FROM word ORDER BY rowid').iterate() as Iterable<{
        text: string;
        pinyin: string;
        freq: number;
      }>,
    );
  } finally {
    db.close();
  }
  const items: Item[] = [];
  let unencodable = 0;
  for (const gold of sentences) {
    const pairs = annotate(gold, readings)?.map(encodeSyllable);
    if (!pairs || pairs.some((p) => !p)) {
      unencodable++;
      continue;
    }
    items.push({ gold, pairs: pairs as string[] });
  }
  return { sentences: sentences.length, unencodable, items };
}

if (!isMainThread && parentPort) {
  parentPort.postMessage(buildEvalSet((workerData as { dataDir: string }).dataDir));
}

/**
 * 在工作线程里建评测集（eval.ts、bench.ts 用）：注音要把整张词表读进内存（一百七十多万条），
 * 放在主线程里会让之后量的延迟带上垃圾回收的抖动，所以放进一个工作线程，做完连同它的内存一起丢掉。
 */
export function loadEvalSet(dataDir: string): Promise<EvalSet> {
  return new Promise((ok, fail) => {
    const w = new Worker(new URL('./annotate.ts', import.meta.url), { workerData: { dataDir } });
    w.once('message', (m: EvalSet) => {
      w.terminate().then(() => ok(m), fail);
    });
    w.once('error', fail);
  });
}
