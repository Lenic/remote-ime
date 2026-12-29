// 给整句再挑一遍的小模型，服务端这一头（docs/architecture.md 4.8）：管那个单独的进程（worker.ts），
// 开、关、崩了再开；没装好、开不起来都只是没有它，打字照常。
//
// 顺便数一数每个键花了多久，给设置页看。只记数字，不记打了什么。

import type { ChildProcess } from 'node:child_process';

import type { FromWorker, ToWorker } from './messages.ts';

import { fork } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { CHARLM_DIR, CHARLM_FILES } from './files.ts';

/** off 关着；missing 没装模型；starting 正在读；ready 能用；failed 开不起来 */
export type RerankState = 'off' | 'missing' | 'starting' | 'ready' | 'failed';

export interface RerankStatus {
  state: RerankState;
  /** failed 的原因 */
  reason?: string;
  /** 读模型花了多久（毫秒） */
  loadMs?: number;
  /** 那个进程现在占多少内存（字节）；没在跑就没有 */
  memory?: number;
  timing: RerankTiming;
}

/** 从收到按键到能回复，花了多久（毫秒）；只算要问模型的那些键。 */
export interface RerankTiming {
  /** 记了几次；最多留最近的 MAX_SAMPLES 次 */
  count: number;
  p50: number;
  p95: number;
  max: number;
  /** 其中几次到了时间上限还没算完，先出了没挑过的 */
  late: number;
}

export interface Scorer {
  /** 能不能用：不能用时别问，照没有它的样子办 */
  readonly ready: boolean;
  /** 接在 context 后面，texts 各有多顺，越大越好；后面又有新的来问、或者出错了，就是 null */
  score(context: string, texts: readonly string[]): Promise<readonly number[] | null>;
  /** 等一下要用这段上文，先算好 */
  warm(context: string): void;
  record(ms: number, late: boolean): void;
}

export interface RerankerOptions {
  dataDir: string;
  log?: (line: string) => void;
  /** 测试里换掉真的进程 */
  spawn?: (dir: string) => ChildProcess;
}

export const MAX_SAMPLES = 2000;
/** 崩了以后隔多久再开、最多开几次。 */
const RETRY_MS = 5000;
const MAX_RETRIES = 3;
/** 这么久没回，当它卡死了。 */
const STUCK_MS = 10_000;

interface Waiting {
  message: ToWorker & { type: 'score' };
  done: (scores: readonly number[] | null) => void;
}

const startWorker = (dir: string) =>
  fork(new URL('./worker.ts', import.meta.url), [dir], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });

export class Reranker implements Scorer {
  private readonly dir: string;
  private readonly log: (line: string) => void;
  private readonly spawn: (dir: string) => ChildProcess;
  private state: RerankState = 'off';
  private reason: string | undefined;
  private loadMs: number | undefined;
  private child: ChildProcess | null = null;
  private retries = 0;
  private retry: NodeJS.Timeout | undefined;
  private watchdog: NodeJS.Timeout | undefined;
  private nextId = 1;
  /** 正在算的，和排在它后面的：只留最新的一个，旧的问了也没用了 */
  private running: Waiting | null = null;
  private queued: Waiting | null = null;
  private memoryAsked: ((bytes: number | undefined) => void)[] = [];
  private samples: number[] = [];
  private late: boolean[] = [];

  constructor(opts: RerankerOptions) {
    this.dir = join(opts.dataDir, CHARLM_DIR);
    this.log = opts.log ?? (() => {});
    this.spawn = opts.spawn ?? startWorker;
  }

  get ready(): boolean {
    return this.state === 'ready';
  }

  /** 按设置里的开关来。关了再开会从头试一遍，刚装好模型时也用不着重启服务端。 */
  setEnabled(on: boolean): void {
    if (!on) {
      if (this.state !== 'off') this.stop('off');
      return;
    }
    if (this.child) return;
    this.retries = 0;
    this.start();
  }

  private start(): void {
    clearTimeout(this.retry);
    if (!existsSync(join(this.dir, CHARLM_FILES.info))) {
      this.state = 'missing';
      this.log('整句小模型还没装：跑一次 pnpm data model，再重启服务端；现在照没有它的样子转换');
      return;
    }
    this.state = 'starting';
    this.reason = undefined;
    const child = this.spawn(this.dir);
    this.child = child;
    child.on('message', (m) => child === this.child && this.receive(m as FromWorker));
    child.on('error', (err) => this.lost(child, err.message));
    child.on('exit', (code, signal) => this.lost(child, `进程退出了（${signal ?? code}）`));
  }

  /** 关掉服务端时也调它。 */
  close(): void {
    this.stop('off');
  }

  private stop(state: RerankState): void {
    this.state = state;
    clearTimeout(this.retry);
    clearTimeout(this.watchdog);
    const { child } = this;
    this.child = null;
    child?.kill('SIGKILL'); // 里面没有要收尾的东西
    for (const w of [this.running, this.queued]) w?.done(null);
    this.running = this.queued = null;
    for (const f of this.memoryAsked.splice(0)) f(undefined);
  }

  /** 进程没了：打不开的不再试，用着用着崩了的过一会儿再开。 */
  private lost(child: ChildProcess, why: string): void {
    if (child !== this.child) return;
    const was = this.state;
    this.reason ??= why;
    this.stop('failed');
    const again = was === 'ready' && this.retries < MAX_RETRIES;
    this.log(`整句小模型停了：${this.reason}${again ? '，过几秒再开' : ''}；现在照没有它的样子转换`);
    if (!again) return;
    this.retries++;
    this.retry = setTimeout(() => this.start(), RETRY_MS);
    this.retry.unref();
  }

  private receive(m: FromWorker): void {
    switch (m.type) {
      case 'ready':
        this.state = 'ready';
        this.loadMs = m.ms;
        this.log(`整句小模型开好了，读了 ${m.ms} 毫秒`);
        break;
      case 'failed':
        this.reason = m.message;
        this.lost(this.child!, m.message);
        break;
      case 'memory':
        for (const f of this.memoryAsked.splice(0)) f(m.bytes);
        break;
      case 'scores': {
        const { running } = this;
        if (running?.message.id !== m.id) break;
        clearTimeout(this.watchdog);
        this.running = null;
        running.done(m.scores);
        this.next();
      }
    }
  }

  private next(): void {
    const w = this.queued;
    if (!w || this.running || !this.child) return;
    this.queued = null;
    this.running = w;
    const { child } = this;
    this.watchdog = setTimeout(() => this.lost(child, '很久没有算出来'), STUCK_MS);
    this.watchdog.unref();
    this.child.send(w.message);
  }

  score(context: string, texts: readonly string[]): Promise<readonly number[] | null> {
    if (!this.ready) return Promise.resolve(null);
    return new Promise((done) => {
      this.queued?.done(null);
      this.queued = { message: { type: 'score', id: this.nextId++, context, texts }, done };
      this.next();
    });
  }

  warm(context: string): void {
    // 有要打分的在等就算了，它自己会算上文
    if (context && !this.queued) void this.score(context, []);
  }

  record(ms: number, late: boolean): void {
    this.samples.push(ms);
    this.late.push(late);
    if (this.samples.length > MAX_SAMPLES) {
      this.samples.shift();
      this.late.shift();
    }
  }

  /** 从头数。 */
  resetTiming(): void {
    this.samples = [];
    this.late = [];
  }

  private get timing(): RerankTiming {
    const s = [...this.samples].sort((a, b) => a - b);
    const at = (p: number) => Math.round((s[Math.ceil(s.length * p) - 1] ?? 0) * 10) / 10;
    return { count: s.length, p50: at(0.5), p95: at(0.95), max: at(1), late: this.late.filter(Boolean).length };
  }

  private memory(): Promise<number | undefined> {
    const { child } = this;
    if (!child || !this.ready) return Promise.resolve(undefined);
    return new Promise((ok) => {
      this.memoryAsked.push(ok);
      child.send({ type: 'memory' } satisfies ToWorker);
    });
  }

  async status(): Promise<RerankStatus> {
    const memory = await this.memory();
    return {
      state: this.state,
      ...(this.reason !== undefined && this.state === 'failed' ? { reason: this.reason } : {}),
      ...(this.loadMs !== undefined && this.ready ? { loadMs: this.loadMs } : {}),
      ...(memory !== undefined ? { memory } : {}),
      timing: this.timing,
    };
  }
}
