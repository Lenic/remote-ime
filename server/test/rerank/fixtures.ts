// 假的小模型进程，和一个看起来装好了模型的数据目录：测试里不用真的模型。

import type { FromWorker, ToWorker } from '../../src/rerank/messages.ts';

import { EventEmitter } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { CHARLM_DIR, CHARLM_FILES } from '../../src/rerank/index.ts';
import { tempDir } from '../engine/fixtures.ts';

export function fakeModelDir(): { dir: string; cleanup: () => void } {
  const t = tempDir();
  mkdirSync(join(t.dir, CHARLM_DIR));
  writeFileSync(join(t.dir, CHARLM_DIR, CHARLM_FILES.info), '{}');
  return t;
}

/** 假的进程：记下收到什么，由测试决定什么时候答。 */
export class FakeChild extends EventEmitter {
  readonly got: ToWorker[] = [];
  killed = false;
  send(m: ToWorker): boolean {
    this.got.push(m);
    return true;
  }
  kill(): boolean {
    this.killed = true;
    return true;
  }
  say(m: FromWorker): void {
    this.emit('message', m);
  }
}

/** 自己会答的：马上就开好，占 512 MB，每种转法都一样顺。 */
export class ReadyChild extends FakeChild {
  constructor() {
    super();
    setImmediate(() => this.say({ type: 'ready', ms: 400 }));
  }
  override send(m: ToWorker): boolean {
    super.send(m);
    setImmediate(() =>
      this.say(
        m.type === 'memory'
          ? { type: 'memory', bytes: 512 * 1048576 }
          : { type: 'scores', id: m.id, scores: m.texts.map(() => 0) },
      ),
    );
    return true;
  }
}
