// 经过 WebSocket 的每键延迟（pnpm bench）：起一个服务端（真数据、内存里的 user.db），用 Node 自带的
// WebSocket 当客户端，把评测的 311 句一个键一个键地打进去，量“发出按键到收到 seg.state”的往返时间。
// 和 pnpm eval 不同，这里量的是客户端实际等的时间：JSON 编解码、WebSocket、段状态机、引擎都算在里面。
//
//   pnpm bench                       数据目录默认 ~/.config/remote-ime/（先跑过 pnpm data）
//   pnpm bench --data-dir <目录>
//   pnpm bench --json <文件>         完整结果写成 JSON
//
// 顺带确认整句准确率和 pnpm eval 一样：服务端的整条路径没有改变解码结果。

import type { ServerMessage } from '../../server/src/net/index.ts';

import type { Item } from './eval/annotate.ts';
import type { Stats } from './eval/score.ts';

import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { openCore } from '../../server/src/core.ts';
import { ConfigStore, setPassword, startServer } from '../../server/src/net/index.ts';

import { defaultDataDir } from './data-dir.ts';
import { loadEvalSet } from './eval/annotate.ts';
import { CORPUS_FILE, EVAL_DIR } from './eval/corpus.ts';
import { normalize, round, stats } from './eval/score.ts';
import { fetchFiles } from './fetch.ts';

const USAGE = '用法：pnpm bench [--data-dir <目录>] [--json <文件>]';

/** 一个只发一条、等一条的 WebSocket 客户端。 */
class Client {
  private seq = 0;
  private waiting: ((m: ServerMessage) => void) | null = null;
  private readonly ws: WebSocket;
  constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener('message', (e) => {
      const w = this.waiting;
      this.waiting = null;
      w?.(JSON.parse(String(e.data)) as ServerMessage);
    });
  }

  static async open(url: string): Promise<Client> {
    const ws = new WebSocket(url);
    await new Promise<void>((ok, fail) => {
      ws.addEventListener('open', () => ok(), { once: true });
      ws.addEventListener('error', () => fail(new Error(`连不上 ${url}`)), { once: true });
    });
    return new Client(ws);
  }

  /** 发一条，等回复；返回回复和往返毫秒数。 */
  request(m: Record<string, unknown>): Promise<{ reply: ServerMessage; ms: number }> {
    const t = performance.now();
    return new Promise((ok) => {
      this.waiting = (reply) => ok({ reply, ms: performance.now() - t });
      this.ws.send(JSON.stringify({ seq: ++this.seq, ...m }));
    });
  }

  close(): void {
    this.ws.close();
  }
}

const textOf = (r: ServerMessage): string => (r.type === 'seg.state' ? r.state.text : '');

async function run(c: Client, items: readonly Item[]) {
  const firstKey: number[] = [];
  const secondKey: number[] = [];
  const toStart: number[] = [];
  const pick: number[] = [];
  let exact = 0;
  let n = 0;
  for (const item of items) {
    const segId = `b${n++}`;
    await c.request({ type: 'seg.start', segId, context: '' });
    let last: ServerMessage | null = null;
    for (const pair of item.pairs) {
      firstKey.push((await c.request({ type: 'seg.key', segId, key: pair[0] })).ms);
      const r = await c.request({ type: 'seg.key', segId, key: pair[1] });
      secondKey.push(r.ms);
      last = r.reply;
    }
    if (last && normalize(textOf(last)) === normalize(item.gold)) exact++;
    // 段中间编辑：光标到段首（出候选条），选第一个候选（锁定后重算右边）
    toStart.push((await c.request({ type: 'seg.op', segId, op: 'start' })).ms);
    pick.push((await c.request({ type: 'seg.op', segId, op: 'pick', index: 1 })).ms);
    await c.request({ type: 'seg.op', segId, op: 'cancel' });
  }
  return {
    exact,
    sentenceAccuracy: round((100 * exact) / items.length),
    firstKeyMs: stats(firstKey),
    secondKeyMs: stats(secondKey),
    toStartMs: stats(toStart),
    pickMs: stats(pick),
  };
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      'data-dir': { type: 'string' },
      json: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }
  const dataDir = resolve(values['data-dir'] ?? defaultDataDir());
  await fetchFiles([CORPUS_FILE], join(dataDir, EVAL_DIR));
  const { items } = await loadEvalSet(dataDir);

  const core = openCore({ dataDir, userDb: ':memory:', persist: false });
  const password = 'bench-password';
  setPassword(core.store, password);
  const config = new ConfigStore(core.store);
  const server = await startServer({ core, config, port: 0, log: () => {} });
  const c = await Client.open(`ws://127.0.0.1:${server.port}`);
  try {
    const hello = await c.request({ type: 'hello', version: 2, client: { name: 'bench' }, password });
    if (hello.reply.type !== 'hello.ok') throw new Error(`登录失败：${JSON.stringify(hello.reply)}`);
    // 先打一遍热身（语法模型进系统文件缓存、JIT），第二遍才记数
    await run(c, items);
    const t = performance.now();
    const r = await run(c, items);
    const totalMs = performance.now() - t;
    const ms = (s: Stats) => `中位 ${s.median}，95% 分位 ${s.p95}，最大 ${s.max}`;
    console.log(
      `经过 WebSocket 打完 ${items.length} 句（第二遍），整句准确率 ${r.sentenceAccuracy}%（${r.exact} 句全对）`,
    );
    console.log(`每个音节第一个键，往返（毫秒）：${ms(r.firstKeyMs)}`);
    console.log(`每个音节第二个键，往返（毫秒）：${ms(r.secondKeyMs)}`);
    console.log(`光标到段首、出候选条，往返（毫秒）：${ms(r.toStartMs)}`);
    console.log(`选候选、锁定后重算，往返（毫秒）：${ms(r.pickMs)}`);
    console.log(`共 ${Math.round(totalMs)} 毫秒；Node ${process.version}`);
    if (values.json) {
      await writeFile(
        values.json,
        JSON.stringify(
          { node: process.version, sentences: items.length, ...r, totalMs: Math.round(totalMs) },
          null,
          1,
        ) + '\n',
      );
      console.log(`完整结果：${values.json}`);
    }
  } finally {
    c.close();
    await server.close();
    config.close();
    core.close();
  }
}

try {
  await main();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
