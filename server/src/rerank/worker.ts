// 小模型单独的进程（docs/architecture.md 4.8），由 reranker.ts 启动，两边用进程间消息说话。
// 单独一个进程有三个好处：算的时候不挡着按键；关掉开关就整个退出，内存马上还回去；它万一崩了，打字不受影响。
//
// 要打分的文字只经过内存里的管道，用完就没了：不写文件，不写日志。

import type { FromWorker, ToWorker } from './messages.ts';

import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';

import { CharLm } from './char-lm.ts';
import { CHARLM_FILES } from './files.ts';
import { OrtRunner } from './ort-runner.ts';
import { Vocab } from './vocab.ts';

/** 一次计算最多用几个线程：再多也快不了多少，还抢别的程序的。 */
const MAX_THREADS = 4;

const send = (m: FromWorker) => process.send!(m);

async function main(dir: string): Promise<void> {
  const t = performance.now();
  const vocab = new Vocab(readFileSync(join(dir, CHARLM_FILES.vocab)));
  const threads = Math.max(1, Math.min(MAX_THREADS, availableParallelism() - 1));
  const lm = new CharLm(await OrtRunner.open(join(dir, CHARLM_FILES.model), vocab.size, threads));
  await lm.warm(vocab.encode('你好')); // 第一次算要多花一点时间，先跑掉
  lm.reset();

  const handle = async (m: ToWorker) => {
    if (m.type === 'memory') {
      send({ type: 'memory', bytes: process.memoryUsage.rss() });
      return;
    }
    const scores = await lm.score(
      vocab.encode(m.context),
      m.texts.map((s) => vocab.encode(s)),
    );
    send({ type: 'scores', id: m.id, scores });
    lm.tidy();
  };
  // 一条一条来：前一条算完再算下一条
  let last = Promise.resolve();
  process.on('message', (m: ToWorker) => {
    last = last.then(() => handle(m)).catch(fail);
  });
  send({ type: 'ready', ms: Math.round(performance.now() - t) });
}

function fail(err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  process.send?.({ type: 'failed', message } satisfies FromWorker, () => process.exit(1));
}

// 服务端停了（或者崩了）就跟着退出。在终端里按 Ctrl-C 两个进程都会收到，由服务端先收尾，这边等它断开
process.on('disconnect', () => process.exit(0));
process.on('SIGINT', () => {});

main(process.argv[2]!).catch(fail);
