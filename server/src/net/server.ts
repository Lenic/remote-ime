// 连接层（docs/architecture.md 第 1、3、6.3、7 节）：一个 HTTP 服务器、一个端口，WebSocket 升级在同一个端口上
// （网页在 /web/ 下，见 web.ts；设置页的接口在 /api/ 下，见 api.ts）。浏览器里别的网页发来的请求在这里先挡掉
// （origin.ts）。远程打字的网页在 /api/typing 上连 WebSocket，见 typing.ts。开了局域网连接（remote）时另有一个加密的端口，除了要证书、密码要够长，和本机的一模一样。
// RxJS 只用在这一层：
//
//   每个连接收到的帧是一个流：第一帧必须是 hello（helloTimeoutMs 内），之后 concatMap 按顺序交给 Session
//   空闲超时：客户端每 heartbeatMs 发一次 ping，超过 heartbeatMs × (heartbeatMisses + 1) 什么都没收到就断开
//   配置推送：ConfigStore 改了以后推给所有已登录的连接；设置页改了某个应用、某个网站的中英设置，推给它正在前台的连接
//
// 段状态机、引擎和学习是同步的，消息一到就算完回复；只有整句小模型要等（Session.refine，有时间上限）。
// concatMap 等前一条回完才处理下一条，所以同一个连接上的回复和请求顺序一致。
// 日志只记连接、登录、断开，不记任何按键和上屏文字。

import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { Server as TlsServer } from 'node:https';
import type { AddressInfo, BlockList } from 'node:net';
import type { RawData, WebSocket } from 'ws';

import type { Core } from '../core.ts';
import type { Scheme } from '../engine/index.ts';
import type { Reranker } from '../rerank/index.ts';

import type { RemoteInfo } from './api-types.ts';
import type { Certificate } from './cert.ts';
import type { Config, ConfigStore } from './config.ts';
import type { HelloErrCode, HelloMsg, ServerMessage } from './protocol.ts';

import { createServer } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { networkInterfaces } from 'node:os';
import {
  concat,
  concatMap,
  distinctUntilChanged,
  from,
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

import { handleApi, sessionId, WebSessions } from './api.ts';
import { hasLongPassword, Lockout, MIN_REMOTE_PASSWORD_LENGTH, PasswordGate, passwordHash } from './auth.ts';
import { schemeOf } from './config.ts';
import { checkHost, checkSameOrigin, isEncrypted, isLoopback, NOT_LAN, sourceOf } from './origin.ts';
import { PhoneWords } from './phone-words.ts';
import { MAX_MESSAGE_BYTES, parseClientMessage, PROTOCOL_VERSION, ProtocolError } from './protocol.ts';
import { Session } from './session.ts';
import { thisComputer, Typing, TYPING_SOCKET } from './typing.ts';
import { BAR_VERSION, serveWeb } from './web.ts';

/** 服务端的名字和版本，随 hello.ok 下发。版本就是整个项目的版本号（CONTRIBUTING.md 第 7 节）。 */
const SERVER_NAME = 'remote-ime';
export const SERVER_VERSION: string = pkg.version;

/** 默认端口：WebSocket 和网页共用（docs/architecture.md 第 9 节）。 */
export const DEFAULT_PORT = 17321;

/** 局域网连接的默认端口：和 17321 分开，本机的客户端照旧（17322 是改页面用的开发服务器）。 */
export const DEFAULT_REMOTE_PORT = 17323;

/** 默认监听地址：只在本机（docs/architecture.md 第 7、9 节）。 */
export const DEFAULT_HOST = '127.0.0.1';

/** 连上后多久内要发 hello。 */
const HELLO_TIMEOUT_MS = 5000;

/** 多久看一次密码改没改（可能是另一个进程改的）：改了就断开从别的设备连着的。 */
const PASSWORD_CHECK_MS = 5000;

/** 核对密码时，最多先替这个连接留几条跟着来的消息。 */
const MAX_EARLY_FRAMES = 64;

/** WebSocket 关闭码（4000 起是应用自己定的）。 */
export const CLOSE_CODES = {
  helloFailed: 4001,
  helloTimeout: 4002,
  idle: 4003,
  passwordChanged: 4004,
  shutdown: 1001,
} as const;

export interface ServerOptions {
  core: Core;
  config: ConfigStore;
  /** 整句小模型，还没开的：这里开，关服务端时也由这里关；不给就只用引擎 */
  reranker?: Reranker;
  host?: string;
  /** 0 表示随便挑一个空闲端口（测试用） */
  port?: number;
  /** 局域网连接：在所有网卡上再开一个加密的端口；不给就只有本机能连。refuse 是不收哪些来源，测试用 */
  remote?: { port?: number; certificate: Certificate; refuse?: BlockList };
  /** 多久看一次密码改没改，测试用 */
  passwordCheckMs?: number;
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
  /** 局域网连接的端口、地址和证书指纹；没开是 null */
  readonly remote: (RemoteInfo & { port: number }) | null;
  /** 已登录的连接数 */
  readonly connections: number;
  /** 断开所有连接、停止监听 */
  close(): Promise<void>;
}

interface Connection {
  ws: WebSocket;
  sub: Subscription;
  /** 登录以后才有 */
  session: Session | null;
  /** 从加密的入口登录时，那一刻的密码哈希 */
  password?: string | undefined;
}

/** 段的回复带上算了多少毫秒（SegStateMsg 的 ms），别的原样。 */
const timed = (m: ServerMessage, ms: number): ServerMessage =>
  m.type === 'seg.state' || m.type === 'seg.committed' || m.type === 'seg.cancelled'
    ? { ...m, ms: Math.round(ms * 10) / 10 }
    : m;

/** 屏幕上的键盘要知道的：放不放分号键、空格上写什么。 */
const schemeInfo = (c: Config) => {
  const { usesSemicolon, name } = schemeOf(c);
  return { semicolonKey: usesSemicolon, scheme: name };
};

const send = (ws: WebSocket, m: ServerMessage) => {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m));
};

/** 这台电脑在局域网里的 IPv4 地址，别人的网络分给它的公网地址不算；每次现取，换了网络就跟着变。 */
function lanAddresses(): string[] {
  return Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .filter((a) => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.') && !NOT_LAN.check(a.address))
    .map((a) => a.address);
}

/** 开始监听；端口被占时报一句看得懂的错。flag 是换端口用的参数。 */
function listen(server: Server | TlsServer, port: number, host: string, flag: string): Promise<void> {
  return new Promise((ok, reject) => {
    const fail = (err: NodeJS.ErrnoException) =>
      reject(
        err.code === 'EADDRINUSE'
          ? new Error(`端口 ${port} 已经有程序在用：多半是服务端已经在跑了；要换端口用 ${flag}`, { cause: err })
          : err,
      );
    server.once('error', fail);
    server.listen(port, host, () => {
      server.off('error', fail);
      ok();
    });
  });
}

export async function startServer(opts: ServerOptions): Promise<ImeServer> {
  const host = opts.host ?? DEFAULT_HOST;
  if (!isLoopback(host)) {
    throw new Error(`--host 只能是本机地址（127.0.0.1、::1、localhost）；要让局域网里的设备连上，用 --remote`);
  }
  const log = opts.log ?? ((line) => console.error(`[remote-ime] ${line}`));
  const gate = new PasswordGate(opts.lockout ?? new Lockout());
  const helloTimeoutMs = opts.helloTimeoutMs ?? HELLO_TIMEOUT_MS;
  const { core, config } = opts;
  const certificate = opts.remote?.certificate;

  const sessions = new WebSessions({
    password: () => passwordHash(core.store),
    ...(opts.now ? { now: opts.now } : {}),
  });
  opts.reranker?.start();
  const appChanges = new Subject<{ app: string } | { site: string }>();
  const api = {
    store: core.store,
    config,
    backupDir: core.backupDir,
    cloud: () => core.cloud,
    ...(opts.reranker ? { reranker: opts.reranker } : {}),
    ...(opts.now ? { now: opts.now } : {}),
    changed: (what: { app: string } | { site: string }) => appChanges.next(what),
    gate,
    sessions,
    log,
    server: { name: SERVER_NAME, version: SERVER_VERSION },
    remote: () => {
      const info = remoteInfo();
      return info && { urls: info.urls, fingerprint: info.fingerprint };
    },
  };
  const text = (res: ServerResponse, status: number, line: string) => {
    res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(`${line}\n`);
  };
  /** 加密的入口，监听成功以后才有 */
  let tls: TlsServer | undefined;
  const remoteInfo = () => {
    const at = tls?.address() as AddressInfo | null | undefined;
    if (!at || !certificate) return null;
    const urls = lanAddresses().map((a) => `wss://${a}:${at.port}`);
    return { urls, fingerprint: certificate.fingerprint, port: at.port };
  };
  const checkEntry = (req: IncomingMessage) => checkHost(req, isEncrypted(req) ? certificate?.x509 : undefined);
  const onRequest = (req: IncomingMessage, res: ServerResponse) => {
    const bad = checkEntry(req);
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
  };
  const live = new Set<Connection>();
  const typing = new Typing(config);
  const typingConfig = config.changes.pipe(skip(1)).subscribe(() => typing.configChanged());
  const dropped = new Map<string, Scheme>();
  let nextId = 1;

  const onConnection = (ws: WebSocket, req: IncomingMessage) => {
    const id = nextId++;
    const source = sourceOf(req);
    const conn: Connection = { ws, sub: new Subscription(), session: null };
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

    const login = async (data: RawData | null) => {
      if (gate.isLocked(source)) return fail('locked_out', '密码输错次数太多，请稍后再试', CLOSE_CODES.helloFailed);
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
      if (isEncrypted(req) && !hasLongPassword(core.store)) {
        const message = `从别的设备连接，密码要至少 ${MIN_REMOTE_PASSWORD_LENGTH} 个字符，先换一个长的`;
        return fail('bad_password', message, CLOSE_CODES.helloFailed, hello.seq);
      }
      // 核对密码要等一会儿，这期间跟着来的消息先留着，登录后按顺序处理
      const early: (RawData | null)[] = [];
      const holding = frames$.subscribe((d) => {
        if (early.push(d) > MAX_EARLY_FRAMES) ws.terminate();
      });
      const password = passwordHash(core.store);
      const result = await gate.check(source, hello.password, password);
      holding.unsubscribe();
      if (ws.readyState !== ws.OPEN) return;
      if (result !== 'ok') {
        const tried = result !== 'locked';
        const locked = result !== 'wrong';
        if (tried) log(`${who}密码错误${locked ? '，这个来源暂时锁定' : ''}`);
        return fail(
          locked ? 'locked_out' : 'bad_password',
          locked ? '密码输错次数太多，请稍后再试' : '密码不对',
          CLOSE_CODES.helloFailed,
          hello.seq,
          tried,
        );
      }
      if (isEncrypted(req)) conn.password = password;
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
        server: { name: SERVER_NAME, version: SERVER_VERSION, bar: BAR_VERSION, computer: thisComputer() },
        config: config.get(),
        ...schemeInfo(config.get()),
      });
      const words = new PhoneWords(core, hello.client);

      // 之后的帧按顺序交给会话
      conn.sub.add(
        concat(from(early), frames$)
          .pipe(
            concatMap((d) => {
              if (d === null) return of(new ProtocolError('bad_message', '只收文字帧').toMessage());
              try {
                const started = performance.now();
                const m = parseClientMessage(d.toString());
                if (m.type === 'typing.capture' || m.type === 'typing.key') {
                  typing.fromClient(ws, m);
                  return of<ServerMessage>({ type: 'ack', seq: m.seq });
                }
                if (m.type === 'learn.put' || m.type === 'learn.get') return of(words.handle(m));
                const reply = session.handle(m);
                const done = session.needsModel(reply) ? from(session.refine(reply, started)) : of(reply);
                return done.pipe(map((r) => timed(r, performance.now() - started)));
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
      conn.sub.add(
        config.changes.pipe(skip(1)).subscribe((c) => send(ws, { type: 'config', config: c, ...schemeInfo(c) })),
      );
      conn.sub.add(
        appChanges.subscribe((c) => {
          const m = 'app' in c ? session.appChanged(c.app) : session.siteChanged(c.site);
          if (m) send(ws, m);
        }),
      );
      conn.sub.add(typing.attach(ws, hello.client, source));
    };

    // 第一帧：hello，限时
    conn.sub.add(
      frames$.pipe(take(1), timeout({ first: helloTimeoutMs })).subscribe({
        next: (data) => {
          login(data).catch((err: unknown) => {
            log(`${who}登录时出错：${err instanceof Error ? err.message : String(err)}`);
            ws.terminate();
          });
        },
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
  };

  const isTyping = (req: IncomingMessage) => new URL(req.url ?? '/', 'http://x').pathname === TYPING_SOCKET;
  /**
   * 浏览器发起的 WebSocket 一定带 Origin，各客户端都不带：带了就是网页，不让连，免得别的网页来试密码、把客户端也锁在外面。
   * 只有远程打字的网页例外：要是服务端自己的网页，而且登录过。
   */
  const mayConnect = (req: IncomingMessage) => {
    if (checkEntry(req)) return false;
    if (!isTyping(req)) return req.headers.origin === undefined;
    return req.headers.origin !== undefined && !checkSameOrigin(req) && sessions.has(sessionId(req));
  };

  /** 在一个 HTTP 服务器上接 WebSocket。 */
  const attach = (server: Server | TlsServer) => {
    const wss = new WebSocketServer({
      server,
      maxPayload: MAX_MESSAGE_BYTES,
      verifyClient: ({ req }: { req: IncomingMessage }) => mayConnect(req),
    });
    // ws 会把 HTTP 服务器的错误再发一遍，没人接就让整个进程崩掉；监听失败由 listen() 报
    wss.on('error', (err) => {
      if (server.listening) log(`服务器出错：${err.message}`);
    });
    wss.on('connection', (ws, req) => {
      if (!isTyping(req)) return onConnection(ws, req);
      const id = sessionId(req);
      typing.open(ws, sourceOf(req), () => sessions.has(id));
    });
    return { server, wss };
  };
  const http = createServer(onRequest);
  const entries = [attach(http)];
  await listen(http, opts.port ?? DEFAULT_PORT, host, '--port');

  if (certificate) {
    // 只收局域网里的，别的来源在握手以前就断开。只听 IPv4：不少家用宽带给每台电脑一个公网的 IPv6 地址，
    // 路由器又不拦，听了就等于放到公网上
    const blockList = opts.remote?.refuse ?? NOT_LAN;
    const server = createTlsServer({ cert: certificate.cert, key: certificate.key, blockList }, onRequest);
    entries.push(attach(server));
    try {
      await listen(server, opts.remote?.port ?? DEFAULT_REMOTE_PORT, '0.0.0.0', '--remote-port');
      tls = server;
    } catch (err) {
      http.close();
      throw err;
    }
  }
  // 改了密码，以前从别的设备连上来的就断开：手机丢了，换个密码就行。本机的不断，照旧下次连接才用新密码
  const passwordCheck = tls
    ? setInterval(() => {
        const now = passwordHash(core.store);
        for (const c of live)
          if (c.session && c.password !== undefined && c.password !== now)
            c.ws.close(CLOSE_CODES.passwordChanged, 'password_changed');
      }, opts.passwordCheckMs ?? PASSWORD_CHECK_MS)
    : undefined;
  const addr = http.address() as AddressInfo;

  return {
    host,
    port: addr.port,
    get remote() {
      return remoteInfo();
    },
    get connections() {
      return [...live].filter((c) => c.session).length;
    },
    close: async () => {
      clearInterval(passwordCheck);
      opts.reranker?.close();
      typingConfig.unsubscribe();
      typing.close();
      for (const c of live) c.ws.close(CLOSE_CODES.shutdown, 'shutdown');
      // 还没关掉的连接一秒后强制断开，免得关服务端时卡住
      setTimeout(() => {
        for (const c of live) c.ws.terminate();
        typing.terminate();
        for (const { server } of entries) server.closeAllConnections();
      }, 1000).unref();
      await Promise.all(
        entries.map(({ server, wss }) => {
          wss.close();
          return new Promise<void>((ok) => server.close(() => ok()));
        }),
      );
    },
  };
}
