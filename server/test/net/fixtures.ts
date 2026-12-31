// 连接层测试用的小数据：一个小系统词库、内存里的 user.db、设好的密码，和一个能收发的测试客户端。

import type { Core } from '../../src/core.ts';
import type { ImeServer, ServerMessage, ServerOptions } from '../../src/net/index.ts';

import { join } from 'node:path';
import { WebSocket as WsClient } from 'ws';

import { openCore } from '../../src/core.ts';
import { ConfigStore, setPassword, startServer } from '../../src/net/index.ts';
import { FAST } from '../cloud/fake-r2.ts';
import { tempDir, writeSysDict } from '../engine/fixtures.ts';
import { WORDS } from '../learn/fixtures.ts';
import { EMOJI, ENGLISH } from '../segment/fixtures.ts';

export const PASSWORD = 'secret-pw';

export interface TestCore {
  core: Core;
  config: ConfigStore;
  close(): void;
}

/** 双拼键：我 wo、喜 xi、欢 hr、你 ni、好 hk、张 vh、三 sj、风/丰 fg、天 tm、气 qi（见 learn/fixtures.ts）。 */
export function openTestCore(): TestCore {
  const t = tempDir();
  writeSysDict(join(t.dir, 'sysdict.db'), {
    words: WORDS,
    english: ENGLISH,
    emoji: EMOJI,
    maxSyllables: 3,
  });
  const core = openCore({
    dataDir: t.dir,
    userDb: ':memory:',
    persist: false,
    cloud: { ...FAST, machine: () => 'test', log: () => {} },
  });
  setPassword(core.store, PASSWORD);
  const config = new ConfigStore(core.store);
  return {
    core,
    config,
    close() {
      config.close();
      core.close();
      t.cleanup();
    },
  };
}

export interface TestServer extends TestCore {
  server: ImeServer;
  url: string;
  logs: string[];
  stop(): Promise<void>;
}

export async function startTestServer(opts: Partial<ServerOptions> = {}): Promise<TestServer> {
  const tc = openTestCore();
  const logs: string[] = [];
  const server = await startServer({ core: tc.core, config: tc.config, port: 0, log: (l) => logs.push(l), ...opts });
  return {
    ...tc,
    server,
    url: `ws://127.0.0.1:${server.port}`,
    logs,
    async stop() {
      await server.close();
      tc.close();
    },
  };
}

/** 测试客户端：自动加 seq，按顺序收消息。 */
export class TestSocket {
  readonly ws: WebSocket;
  private seq = 0;
  private readonly inbox: ServerMessage[] = [];
  private waiters: ((m: ServerMessage) => void)[] = [];
  readonly opened: Promise<void>;
  readonly closed: Promise<{ code: number; reason: string }>;

  /** 给地址就用自带的 WebSocket 连；加密的那种自己建好了给进来 */
  constructor(to: string | WebSocket) {
    this.ws = typeof to === 'string' ? new WebSocket(to) : to;
    this.opened = new Promise((ok, fail) => {
      this.ws.addEventListener('open', () => ok(), { once: true });
      this.ws.addEventListener('error', () => fail(new Error('连不上')), { once: true });
    });
    this.closed = new Promise((ok) =>
      this.ws.addEventListener('close', (e) => ok({ code: e.code, reason: e.reason }), { once: true }),
    );
    this.ws.addEventListener('message', (e) => {
      const m = JSON.parse(String(e.data)) as ServerMessage;
      const w = this.waiters.shift();
      if (w) w(m);
      else this.inbox.push(m);
    });
  }

  static async open(url: string): Promise<TestSocket> {
    const s = new TestSocket(url);
    await s.opened;
    return s;
  }

  /** 登录成功的连接。 */
  static async login(url: string): Promise<TestSocket> {
    const s = await TestSocket.open(url);
    const r = await s.request({ type: 'hello', version: 2, client: { name: 'test' }, password: PASSWORD });
    if (r.type !== 'hello.ok') throw new Error(`登录失败：${JSON.stringify(r)}`);
    return s;
  }

  send(m: Record<string, unknown>): number {
    const seq = ++this.seq;
    this.ws.send(JSON.stringify({ seq, ...m }));
    return seq;
  }

  sendRaw(s: string): void {
    this.ws.send(s);
  }

  next(timeoutMs = 2000): Promise<ServerMessage> {
    const m = this.inbox.shift();
    if (m) return Promise.resolve(m);
    return new Promise((ok, fail) => {
      const t = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== done);
        fail(new Error('等消息超时'));
      }, timeoutMs);
      const done = (msg: ServerMessage) => {
        clearTimeout(t);
        ok(msg);
      };
      this.waiters.push(done);
    });
  }

  async request(m: Record<string, unknown>): Promise<ServerMessage> {
    this.send(m);
    return this.next();
  }

  close(): void {
    this.ws.close();
  }
}

const pageOrigin = (port: number) => `http://127.0.0.1:${port}`;

/** 在网页上登录，返回 cookie。 */
export async function webLogin(port: number, password: string): Promise<string> {
  const origin = pageOrigin(port);
  const r = await fetch(`${origin}/api/session`, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  return r.headers.get('set-cookie')!.split(';')[0]!;
}

/** 远程打字的网页连服务端用的 WebSocket。 */
export const typingSocket = (port: number, cookie: string): WsClient =>
  new WsClient(`ws://127.0.0.1:${port}/api/typing`, { headers: { origin: pageOrigin(port), cookie } });

/** 等到 cond() 为真，最多 ms 毫秒。 */
export async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('等待超时');
    await new Promise((r) => setTimeout(r, 10));
  }
}
