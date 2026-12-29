// 连接层（docs/architecture.md 第 1、3、6.3、7 节）：一个 HTTP 服务器、一个端口，WebSocket 升级在同一个端口上
// （网页在 /web/ 下，见 web.ts；设置页的接口在 /api/ 下，见 api.ts）。浏览器里别的网页发来的请求在这里先挡掉
// （origin.ts）。RxJS 只用在这一层：
//
//   每个连接收到的帧是一个流：第一帧必须是 hello（helloTimeoutMs 内），之后 concatMap 按顺序交给 Session
//   空闲超时：客户端每 heartbeatMs 发一次 ping，超过 heartbeatMs × (heartbeatMisses + 1) 什么都没收到就断开
//   配置推送：ConfigStore 改了以后推给所有已登录的连接；设置页改了某个应用、某个网站的中英设置，推给它正在前台的连接
//
// 段状态机、引擎和学习是同步的，消息一到就算完回复；只有整句小模型要等（Session.refine，有时间上限）。
// concatMap 等前一条回完才处理下一条，所以同一个连接上的回复和请求顺序一致。
// 日志只记连接、登录、断开，不记任何按键和上屏文字。

import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { RawData, WebSocket } from 'ws';

import type { Core } from '../core.ts';
import type { Scheme } from '../engine/index.ts';
import type { Reranker } from '../rerank/index.ts';

import type { Config, ConfigStore } from './config.ts';
import type { HelloErrCode, HelloMsg, ServerMessage } from './protocol.ts';

import { createServer } from 'node:http';
import {
  concatMap,
  distinctUntilChanged,
  map,
  Observable,
  of,
  share,
  skip,
  Subject,
  Subscription,
  switchMap,
  take,
  timeout,
} from 'rxjs';
import { WebSocketServer } from 'ws';

import pkg from '../../../package.json' with { type: 'json' };

import { handleApi, WebSessions } from './api.ts';
import { checkPassword, Lockout, passwordHash } from './auth.ts';
import { checkHost, isLoopback } from './origin.ts';
import { MAX_MESSAGE_BYTES, parseClientMessage, PROTOCOL_VERSION, ProtocolError } from './protocol.ts';
import { Session } from './session.ts';
import { BAR_VERSION, serveWeb } from './web.ts';

/** 服务端的名字和版本，随 hello.ok 下发。版本就是整个项目的版本号（CONTRIBUTING.md 第 7 节）。 */
export const SERVER_NAME = 'remote-ime';
export const SERVER_VERSION: string = pkg.version;

/** 默认端口：WebSocket 和网页共用，沿用 v1 的默认值（docs/architecture.md 第 9 节）。 */
export const DEFAULT_PORT = 17321;

/** 默认监听地址：只在本机（docs/architecture.md 第 7、9 节）。 */
export const DEFAULT_HOST = '127.0.0.1';

/** 连上后多久内要发 hello。 */
export const HELLO_TIMEOUT_MS = 5000;

/** WebSocket 关闭码（4000 起是应用自己定的）。 */
export const CLOSE_CODES = {
  helloFailed: 4001,
  helloTimeout: 4002,
  idle: 4003,
  shutdown: 1001,
} as const;

export interface ServerOptions {
  core: Core;
  config: ConfigStore;
  /** 整句小模型；不给就没有，设置页里写着没有 */
  reranker?: Reranker;
  host?: string;
  /** 0 表示随便挑一个空闲端口（测试用） */
  port?: number;
  helloTimeoutMs?: number;
  lockout?: Lockout;
  /** 日志，默认打到 stderr；只会收到连接、登录、断开这类事件 */
  log?: (line: string) => void;
  /** 毫秒时间，测试用 */
  now?: () => number;
}

export interface ImeServer {
  readonly host: string;
  readonly port: number;
  /** 已登录的连接数 */
  readonly connections: number;
  /** 断开所有连接、停止监听 */
  close(): Promise<void>;
}

const send = (ws: WebSocket, m: ServerMessage) => {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m));
};

export async function startServer(opts: ServerOptions): Promise<ImeServer> {
  const host = opts.host ?? DEFAULT_HOST;
  if (!isLoopback(host)) {
    throw new Error(`现在只能监听本机地址（127.0.0.1、::1、localhost）：监听 ${host} 要先有 TLS，放在第 4 步`);
  }
  const log = opts.log ?? ((line) => console.error(`[remote-ime] ${line}`));
  const lockout = opts.lockout ?? new Lockout();
  const helloTimeoutMs = opts.helloTimeoutMs ?? HELLO_TIMEOUT_MS;
  const { core, config } = opts;

  const sessions = new WebSessions({
    password: () => passwordHash(core.store),
    ...(opts.now ? { now: opts.now } : {}),
  });
  const reranking = opts.reranker
    ? config.changes
        .pipe(
          map((c) => c.rerank),
          distinctUntilChanged(),
        )
        .subscribe((on) => opts.reranker!.setEnabled(on))
    : null;
  const appChanges = new Subject<{ app: string } | { site: string }>();
  const api = {
    store: core.store,
    config,
    backupDir: core.backupDir,
    cloud: () => core.cloud,
    ...(opts.reranker ? { reranker: opts.reranker } : {}),
    ...(opts.now ? { now: opts.now } : {}),
    changed: (what: { app: string } | { site: string }) => appChanges.next(what),
    lockout,
    sessions,
    log,
    server: { name: SERVER_NAME, version: SERVER_VERSION },
  };
  const text = (res: ServerResponse, status: number, line: string) => {
    res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(`${line}\n`);
  };
  const http: Server = createServer((req, res) => {
    const bad = checkHost(req);
    if (bad) return text(res, 403, bad);
    // /api/ 是设置页的接口，/web/ 下是网页（候选条、设置页），别的路径只回一行字
    handleApi(req, res, api)
      .then((done) => done || serveWeb(req, res, log))
      .then((done) => {
        if (!done) text(res, 200, `${SERVER_NAME} ${SERVER_VERSION}：WebSocket 协议版本 ${PROTOCOL_VERSION}`);
      })
      .catch((err: unknown) => {
        log(`网页出错：${err instanceof Error ? err.message : String(err)}`);
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
  });
  const wss = new WebSocketServer({
    server: http,
    maxPayload: MAX_MESSAGE_BYTES,
    // 浏览器发起的 WebSocket 一定带 Origin，各客户端都不带：带了就是网页，不让连，免得别的网页来试密码、把客户端也锁在外面
    verifyClient: ({ req }: { req: IncomingMessage }) => !checkHost(req) && req.headers.origin === undefined,
  });
  // ws 会把 HTTP 服务器的错误再发一遍，没人接就让整个进程崩掉；监听失败由下面的 http.once('error') 报
  wss.on('error', (err) => {
    if (http.listening) log(`服务器出错：${err.message}`);
  });
  const live = new Set<{ ws: WebSocket; sub: Subscription; session: Session | null }>();
  const dropped = new Map<string, Scheme>();
  let nextId = 1;

  wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
    const id = nextId++;
    const source = req.socket.remoteAddress ?? '?';
    const conn = { ws, sub: new Subscription(), session: null as Session | null };
    live.add(conn);
    let who = `连接 #${id}（${source}）`;

    const frames$ = new Observable<RawData | null>((sub) => {
      const onMessage = (data: RawData, isBinary: boolean) => sub.next(isBinary ? null : data);
      const onClose = () => sub.complete();
      ws.on('message', onMessage);
      ws.on('close', onClose);
      return () => {
        ws.off('message', onMessage);
        ws.off('close', onClose);
      };
    }).pipe(share());

    const fail = (code: HelloErrCode, message: string, closeCode: number, seq?: number, logged = false) => {
      // 登录失败都记一行（密码错在调用处已经记了），客户端连不上时看终端就知道原因
      if (!logged) log(`${who}登录失败（${code}）：${message}`);
      send(ws, { type: 'hello.err', ...(seq !== undefined ? { seq } : {}), code, message });
      ws.close(closeCode, code);
    };

    const login = (data: RawData | null) => {
      if (lockout.isLocked(source)) return fail('locked_out', '密码输错次数太多，请稍后再试', CLOSE_CODES.helloFailed);
      let hello: HelloMsg;
      try {
        if (data === null) throw new ProtocolError('bad_message', '只收文字帧');
        const m = parseClientMessage(data.toString());
        if (m.type !== 'hello') throw new ProtocolError('bad_message', '第一条消息应是 hello', m.seq);
        hello = m;
      } catch (err) {
        const seq = err instanceof ProtocolError ? err.seq : undefined;
        return fail('bad_hello', err instanceof Error ? err.message : String(err), CLOSE_CODES.helloFailed, seq);
      }
      if (hello.version !== PROTOCOL_VERSION) {
        return fail(
          'bad_version',
          `协议版本不对：服务端是 ${PROTOCOL_VERSION}，客户端是 ${hello.version}`,
          CLOSE_CODES.helloFailed,
          hello.seq,
        );
      }
      if (!checkPassword(core.store, hello.password)) {
        const locked = lockout.fail(source);
        log(`${who}密码错误${locked ? '，这个来源暂时锁定' : ''}`);
        return fail(
          locked ? 'locked_out' : 'bad_password',
          locked ? '密码输错次数太多，请稍后再试' : '密码不对',
          CLOSE_CODES.helloFailed,
          hello.seq,
          true,
        );
      }
      lockout.succeed(source);
      who = `连接 #${id}（${source}，${hello.client.name}${hello.client.version ? ' ' + hello.client.version : ''}）`;
      log(`${who}已登录`);
      const session = new Session({
        core,
        config: () => config.get(),
        dropped,
        ...(opts.reranker ? { reranker: opts.reranker } : {}),
        ...(opts.now ? { now: opts.now } : {}),
      });
      conn.session = session;
      send(ws, {
        type: 'hello.ok',
        seq: hello.seq,
        version: PROTOCOL_VERSION,
        server: { name: SERVER_NAME, version: SERVER_VERSION, bar: BAR_VERSION },
        config: config.get(),
      });

      // 之后的帧按顺序交给会话
      conn.sub.add(
        frames$
          .pipe(
            concatMap((d) => {
              if (d === null) return of(new ProtocolError('bad_message', '只收文字帧').toMessage());
              try {
                const started = performance.now();
                const reply = session.handle(parseClientMessage(d.toString()));
                return session.needsModel(reply) ? session.refine(reply, started) : of(reply);
              } catch (err) {
                if (err instanceof ProtocolError) return of(err.toMessage());
                throw err;
              }
            }),
          )
          .subscribe((reply) => send(ws, reply)),
      );
      // 空闲超时：心跳停了就断开（客户端那边按自己的规则判定断开、自动重连）
      const idleMs = (c: Config) => c.heartbeatMs * (c.heartbeatMisses + 1);
      // 心跳的配置改了就按新的间隔重新计时，客户端收到推送也会跟着改
      conn.sub.add(
        config.changes
          .pipe(
            map(idleMs),
            distinctUntilChanged(),
            switchMap((ms) => frames$.pipe(timeout({ each: ms }))),
          )
          .subscribe({
            error: () => {
              log(`${who}超过 ${idleMs(config.get()) / 1000} 秒没有消息，断开`);
              ws.close(CLOSE_CODES.idle, 'idle');
            },
          }),
      );
      // 配置推送：第一份已经随 hello.ok 发过，只推之后的改动
      conn.sub.add(config.changes.pipe(skip(1)).subscribe((c) => send(ws, { type: 'config', config: c })));
      conn.sub.add(
        appChanges.subscribe((c) => {
          const m = 'app' in c ? session.appChanged(c.app) : session.siteChanged(c.site);
          if (m) send(ws, m);
        }),
      );
    };

    // 第一帧：hello，限时
    conn.sub.add(
      frames$.pipe(take(1), timeout({ first: helloTimeoutMs })).subscribe({
        next: login,
        error: () => fail('timeout', `${helloTimeoutMs / 1000} 秒内没有收到 hello`, CLOSE_CODES.helloTimeout),
      }),
    );

    ws.on('error', (err) => log(`${who}出错：${err.message}`));
    ws.on('close', (code) => {
      conn.sub.unsubscribe();
      conn.session?.close();
      live.delete(conn);
      if (conn.session) log(`${who}断开（${code}）`);
      else log(`${who}没登录就断开（${code}）`);
    });
  });

  await new Promise<void>((ok, reject) => {
    const port = opts.port ?? DEFAULT_PORT;
    const fail = (err: NodeJS.ErrnoException) =>
      reject(
        err.code === 'EADDRINUSE'
          ? new Error(`端口 ${port} 已经有程序在用：多半是服务端已经在跑了；要换端口用 --port`, { cause: err })
          : err,
      );
    http.once('error', fail);
    http.listen(port, host, () => {
      http.off('error', fail);
      ok();
    });
  });
  const addr = http.address() as AddressInfo;

  return {
    host,
    port: addr.port,
    get connections() {
      return [...live].filter((c) => c.session).length;
    },
    close: () =>
      new Promise<void>((ok) => {
        reranking?.unsubscribe();
        opts.reranker?.close();
        for (const c of live) c.ws.close(CLOSE_CODES.shutdown, 'shutdown');
        wss.close();
        http.close(() => ok());
        // 还没关掉的连接一秒后强制断开，免得关服务端时卡住
        setTimeout(() => {
          for (const c of live) c.ws.terminate();
          http.closeAllConnections();
        }, 1000).unref();
      }),
  };
}
