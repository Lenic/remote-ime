// 设置页的接口（docs/architecture.md 3.3）：HTTP + JSON，和 WebSocket、网页同一个端口，都在 /api/ 下。
//
//   POST   /api/session  { password }  登录，发会话 cookie；密码和客户端用的是同一个
//   DELETE /api/session                退出
//   GET    /api/config                 { config, defaults, limits, server }
//   PATCH  /api/config   局部配置       改几项，存进 user.db 并推给所有客户端；回 { config }
//
// 出错回 { error: 中文说明 }：401 没登录或密码不对，400 值不合法，403 不是设置页发来的，429 密码输错太多次。
// 日志只记登录和改了哪几项，不记密码和值。

import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

import type { UserStore } from '../learn/store.ts';
import { checkPassword, type Lockout } from './auth.ts';
import { CONFIG_LIMITS, DEFAULT_CONFIG, KeyConflictError, type ConfigPatch, type ConfigStore } from './config.ts';
import { checkSameOrigin } from './origin.ts';

export const API_PREFIX = '/api/';

/** 登录一次管多久。会话只在内存里，服务端重启也要重新登录。 */
export const SESSION_TTL_MS = 7 * 24 * 3600_000;

/** 请求正文的上限（字节）。 */
const MAX_BODY_BYTES = 64 * 1024;

/** 最多同时有几个会话，再登录就去掉最早的。 */
const MAX_SESSIONS = 50;

/** 登录过的浏览器：随机的会话号 → 到期时间，和登录时密码的哈希（改了密码，以前的登录就作废）。 */
export class WebSessions {
  private readonly sessions = new Map<string, { until: number; password: string | undefined }>();
  private readonly now: () => number;
  private readonly password: () => string | undefined;

  constructor(opts: { now?: () => number; password?: () => string | undefined } = {}) {
    this.now = opts.now ?? Date.now;
    this.password = opts.password ?? (() => undefined);
  }

  create(): string {
    const t = this.now();
    for (const [id, s] of this.sessions) if (s.until <= t) this.sessions.delete(id);
    while (this.sessions.size >= MAX_SESSIONS) this.sessions.delete(this.sessions.keys().next().value!);
    const id = randomBytes(32).toString('base64url');
    this.sessions.set(id, { until: t + SESSION_TTL_MS, password: this.password() });
    return id;
  }

  has(id: string | undefined): boolean {
    const s = id === undefined ? undefined : this.sessions.get(id);
    return s !== undefined && s.until > this.now() && s.password === this.password();
  }

  delete(id: string | undefined): void {
    if (id !== undefined) this.sessions.delete(id);
  }
}

export interface ApiDeps {
  store: UserStore;
  config: ConfigStore;
  /** 和 WebSocket 登录共用一份：两边加起来输错太多次就锁 */
  lockout: Lockout;
  sessions: WebSessions;
  log: (line: string) => void;
  server: { name: string; version: string };
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** cookie 不分端口：名字里带上端口，同一台机器上开两个服务端时互不顶掉。 */
const cookieName = (req: IncomingMessage) => `remote_ime_${req.socket.localPort}`;

function sessionId(req: IncomingMessage): string | undefined {
  const name = `${cookieName(req)}=`;
  return req.headers.cookie?.split(/;\s*/).find((c) => c.startsWith(name))?.slice(name.length);
}

/** HttpOnly：页面里的脚本读不到；SameSite=Strict：别的网站发来的请求不带。现在只有本机的 http，加了 TLS 后再加 Secure。 */
function setCookie(req: IncomingMessage, value: string, maxAgeSec: number): string {
  return `${cookieName(req)}=${value}; Path=${API_PREFIX}; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}`;
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) throw new HttpError(415, '正文应是 JSON');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, '正文太大');
    chunks.push(chunk);
  }
  let v: unknown;
  try {
    v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, '正文不是合法的 JSON');
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new HttpError(400, '正文应是一个 JSON 对象');
  return v as Record<string, unknown>;
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...headers,
  });
  res.end(JSON.stringify(body));
}

/** 处理一个请求；不是 /api/ 下的路径返回 false，交给别的处理。 */
export async function handleApi(req: IncomingMessage, res: ServerResponse, deps: ApiDeps): Promise<boolean> {
  const path = new URL(req.url ?? '/', 'http://x').pathname;
  if (!path.startsWith(API_PREFIX)) return false;
  try {
    // 先看是不是设置页发来的，再看密码：别的网页连“输错一次”都不能替你记上
    const bad = checkSameOrigin(req);
    if (bad) throw new HttpError(403, bad);
    await route(`${req.method} ${path}`, req, res, deps);
  } catch (err) {
    if (err instanceof HttpError) {
      // 正文可能还没读完，回完就断开这个连接
      send(res, err.status, { error: err.message }, err.status === 413 ? { connection: 'close' } : {});
    } else if (err instanceof RangeError) {
      send(res, 400, { error: err.message, ...(err instanceof KeyConflictError ? { conflict: err.conflict } : {}) });
    } else throw err;
  }
  return true;
}

async function route(what: string, req: IncomingMessage, res: ServerResponse, deps: ApiDeps): Promise<void> {
  const { config, sessions, log } = deps;

  if (what === 'POST /api/session') {
    const { password } = await readJson(req);
    login(req, typeof password === 'string' ? password : '', deps);
    return send(res, 200, {}, { 'set-cookie': setCookie(req, sessions.create(), SESSION_TTL_MS / 1000) });
  }

  if (!sessions.has(sessionId(req))) throw new HttpError(401, '还没有登录，或者登录已经过期');

  switch (what) {
    case 'DELETE /api/session':
      sessions.delete(sessionId(req));
      log('设置页退出登录');
      return send(res, 200, {}, { 'set-cookie': setCookie(req, '', 0) });
    case 'GET /api/config':
      return send(res, 200, { config: config.get(), defaults: DEFAULT_CONFIG, limits: CONFIG_LIMITS, server: deps.server });
    case 'PATCH /api/config': {
      const patch = (await readJson(req)) as ConfigPatch;
      const next = config.set(patch);
      log(`设置页改了配置：${Object.keys(patch).join('、')}`);
      return send(res, 200, { config: next });
    }
    default:
      throw new HttpError(404, '没有这个接口');
  }
}

/** 核对密码；不对就抛错，错太多次锁住这个来源。 */
function login(req: IncomingMessage, password: string, { store, lockout, log }: ApiDeps): void {
  const source = req.socket.remoteAddress ?? '?';
  const tooMany = () => new HttpError(429, '密码输错次数太多，请一分钟后再试');
  if (lockout.isLocked(source)) throw tooMany();
  if (!checkPassword(store, password)) {
    const locked = lockout.fail(source);
    log(`设置页（${source}）密码错误${locked ? '，这个来源暂时锁定' : ''}`);
    throw locked ? tooMany() : new HttpError(401, '密码不对');
  }
  lockout.succeed(source);
  log(`设置页（${source}）已登录`);
}
