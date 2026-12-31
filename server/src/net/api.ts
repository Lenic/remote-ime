// 设置页的接口（docs/architecture.md 3.3）：HTTP + JSON，和 WebSocket、网页同一个端口，都在 /api/ 下。
//
//   POST   /api/session  { password }  登录，发会话 cookie；密码和客户端用的是同一个
//   DELETE /api/session                退出
//   GET    /api/config                 { config, defaults, limits, server, remote }；remote 是局域网连接的地址和指纹，没开是 null
//   GET    /api/ping                   回 {}：什么都不做，设置页用它量网络来回，远程打字的网页用它看登录了没有
//   PATCH  /api/config   局部配置       改几项，存进 user.db 并推给所有客户端；回 { config }
//   GET    /api/shuangpin              { builtin, custom }：内置双拼方案的布局，自己写的那份有没有打不出来的音节
//   GET    /api/rerank                 { status }：整句小模型开没开起来、占多少内存、每个键花多久；只有数字，没有文字
//   DELETE /api/rerank                 每个键花多久从头数；回的和 GET 一样
//   GET    /api/apps                   { apps, terminals }：记过的应用，自带的终端名单（bundle id → 名字）
//   PATCH  /api/apps     { id, mode }  改一个应用进入时的中英设置；回 { app }
//   DELETE /api/apps     { id }        忘掉一个应用
//   GET    /api/sites                  { sites }：浏览器里切换过中英的网站，id 是域名
//   PATCH  /api/sites    { id, mode }  改一个网站的，和应用一样
//   DELETE /api/sites    { id }        忘掉一个网站；{ all: true } 忘掉全部
//   GET    /api/words                  { counts, words }：用户词库的一页；?kind= 哪一类 &q= 搜索 &sort= &offset= &limit=
//   DELETE /api/words    { words }     忘掉学到的几个词，每个是 { pinyin, text }；回 { count }
//   DELETE /api/hidden   { words }     恢复几个用 M-S-d 删掉的系统词；回 { count }
//   GET    /api/export                 下载用的整份用户数据；?sites=1 带上记下的网站
//   POST   /api/import/check  导出文件  只检查，不改：{ exportedAt, file, now }，后两个是文件里、现在各有多少
//   POST   /api/import        导出文件  先备份，再整份替换；回 { backup, ignored }：备份的位置，没用上的配置项
//   GET    /api/cloud                  R2 上的备份：{ device, settings, status, merge, limits, defaults }；密钥和口令从来不发回来
//   PUT    /api/cloud    连接设置       连接 R2 或改连接，先试一遍再存；空着的密钥、口令沿用原来的；{ force: true } 换新口令
//   PATCH  /api/cloud    { name?, keep?, merge? }  改这台电脑的名字、R2 上留几份、要不要和别的电脑合并词库
//   DELETE /api/cloud                  断开，删掉本机存的密钥和口令
//   POST   /api/cloud/backup           现在就传一份
//   POST   /api/cloud/sync             现在就和别的电脑合并一次；上面五个和这个都回和 GET 一样的内容
//   GET    /api/cloud/backups          { devices }：R2 上每台电脑有哪几天的备份
//   POST   /api/cloud/restore/check  { device, date }  取下来检查，回的和 /api/import/check 一样
//   POST   /api/cloud/restore        { device, date }  取下来导入，回的和 /api/import 一样
//                                    这两个也收 { undo }：跟着别的电脑换之前在本机备份的那份，undo 是 merge.replaced 里的 at
//
// /api/typing 是远程打字的网页用的 WebSocket，见 typing.ts。
//
// 出错回 { error: 中文说明 }：401 没登录或密码不对，400 值不合法，403 不是设置页发来的，404 没有这个应用，429 密码输错太多次，
// 502 R2 那边没成功（code 是 passphrase 时是口令和桶里已有的对不上）。
// 日志只记登录、改了哪几项、导入导出，不记密码、值和词。

import type { IncomingMessage, ServerResponse } from 'node:http';

import type { Cloud } from '../cloud/index.ts';
import type { ImportData } from '../learn/backup.ts';
import type { AppMode, HiddenWord, UserStore } from '../learn/store.ts';
import type { Reranker } from '../rerank/index.ts';

import type {
  AppsReply,
  CloudBackupsReply,
  CloudReply,
  ConfigReply,
  ConfigSaved,
  CountReply,
  ErrorReply,
  ImportCheck,
  ImportResult,
  RemoteInfo,
  RerankReply,
  ShuangpinReply,
  SitesReply,
  Tally,
  WordsReply,
} from './api-types.ts';
import type { PasswordGate } from './auth.ts';
import type { ConfigPatch, ConfigStore } from './config.ts';

import { randomBytes } from 'node:crypto';

import {
  CLOUD_KEEP_LIMITS,
  CloudError,
  DEFAULT_CLOUD_KEEP,
  MIN_PASSPHRASE_LENGTH,
  S3Error,
  SealError,
} from '../cloud/index.ts';
import { BUILTIN_SCHEMES, builtinLayout, builtinScheme, parseLayout } from '../engine/index.ts';
import { exportUserData, importUserData, parseExport } from '../learn/backup.ts';
import { APP_MODES } from '../learn/store.ts';
import { forgetWords, listWords, restoreWords, WORD_KINDS, WORD_SORTS } from '../learn/words.ts';

import { hasLongPassword, MIN_REMOTE_PASSWORD_LENGTH, passwordHash } from './auth.ts';
import { BUILTIN_TERMINALS, CONFIG_LIMITS, DEFAULT_CONFIG, KeyConflictError } from './config.ts';
import { checkSameOrigin, isEncrypted, sourceOf } from './origin.ts';
import { isSite } from './protocol.ts';

const API_PREFIX = '/api/';

/** 登录一次管多久。会话只在内存里，服务端重启也要重新登录。 */
export const SESSION_TTL_MS = 7 * 24 * 3600_000;

/** 请求正文的上限（字节）。 */
const MAX_BODY_BYTES = 64 * 1024;

/** 导入文件的上限：几十万个词和搭配也够了。 */
const MAX_IMPORT_BYTES = 64 * 1024 * 1024;

/** 一页最多几个词，也是一次最多删几个。 */
const MAX_WORDS = 200;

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
  /** 导入前的备份放在哪 */
  backupDir: string;
  /** R2 上的备份；用到时才取 */
  cloud: () => Cloud;
  /** 整句小模型；没有就不给 */
  reranker?: Reranker;
  /** 改了或删了一个应用、一个网站的设置：告诉它正在前台的客户端 */
  changed: (what: { app: string } | { site: string }) => void;
  /** 和 WebSocket 登录共用一份：两边加起来输错太多次就锁 */
  gate: PasswordGate;
  sessions: WebSessions;
  log: (line: string) => void;
  server: { name: string; version: string };
  /** 局域网连接的地址和证书指纹；没开是 null */
  remote: () => RemoteInfo | null;
  /** 毫秒时间，测试用 */
  now?: () => number;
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

/** 请求带的会话号。 */
export function sessionId(req: IncomingMessage): string | undefined {
  const name = `${cookieName(req)}=`;
  return req.headers.cookie
    ?.split(/;\s*/)
    .find((c) => c.startsWith(name))
    ?.slice(name.length);
}

/** HttpOnly：页面里的脚本读不到；SameSite=Strict：别的网站发来的请求不带；加密的入口再加 Secure：只走加密的连接。 */
function setCookie(req: IncomingMessage, value: string, maxAgeSec: number): string {
  return `${cookieName(req)}=${value}; Path=${API_PREFIX}; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}${isEncrypted(req) ? '; Secure' : ''}`;
}

async function readJson(
  req: IncomingMessage,
  { max = MAX_BODY_BYTES, what = '正文' } = {},
): Promise<Record<string, unknown>> {
  if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) throw new HttpError(415, `${what}应是 JSON`);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > max) throw new HttpError(413, `${what}太大`);
    chunks.push(chunk);
  }
  let v: unknown;
  try {
    v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, `${what}不是合法的 JSON`);
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new HttpError(400, `${what}应是一个 JSON 对象`);
  return v as Record<string, unknown>;
}

function send<T extends object>(
  res: ServerResponse,
  status: number,
  body: T,
  headers: Record<string, string> = {},
): void {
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
  const { pathname: path, searchParams } = new URL(req.url ?? '/', 'http://x');
  if (!path.startsWith(API_PREFIX)) return false;
  try {
    // 先看是不是设置页发来的，再看密码：别的网页连“输错一次”都不能替你记上
    const bad = checkSameOrigin(req);
    if (bad) throw new HttpError(403, bad);
    await route(`${req.method} ${path}`, searchParams, req, res, deps);
  } catch (err) {
    if (err instanceof HttpError) {
      // 正文可能还没读完，回完就断开这个连接
      send<ErrorReply>(res, err.status, { error: err.message }, err.status === 413 ? { connection: 'close' } : {});
    } else if (err instanceof RangeError) {
      send<ErrorReply>(res, 400, {
        error: err.message,
        ...(err instanceof KeyConflictError ? { conflict: err.conflict } : {}),
      });
    } else if (err instanceof CloudError || err instanceof S3Error || err instanceof SealError) {
      send<ErrorReply>(res, 502, {
        error: err.message,
        ...(err instanceof CloudError && err.code ? { code: err.code } : {}),
      });
    } else throw err;
  }
  return true;
}

async function route(
  what: string,
  params: URLSearchParams,
  req: IncomingMessage,
  res: ServerResponse,
  deps: ApiDeps,
): Promise<void> {
  const { config, sessions, store, log } = deps;

  if (what === 'POST /api/session') {
    const { password } = await readJson(req);
    await login(req, typeof password === 'string' ? password : '', deps);
    return send(res, 200, {}, { 'set-cookie': setCookie(req, sessions.create(), SESSION_TTL_MS / 1000) });
  }

  if (!sessions.has(sessionId(req))) throw new HttpError(401, '还没有登录，或者登录已经过期');

  switch (what) {
    case 'DELETE /api/session':
      sessions.delete(sessionId(req));
      log('设置页退出登录');
      return send(res, 200, {}, { 'set-cookie': setCookie(req, '', 0) });
    case 'GET /api/ping':
      return send(res, 200, {});
    case 'GET /api/config':
      return send<ConfigReply>(res, 200, {
        config: config.get(),
        defaults: DEFAULT_CONFIG,
        limits: CONFIG_LIMITS,
        server: deps.server,
        remote: deps.remote(),
      });
    case 'PATCH /api/config': {
      const patch = (await readJson(req)) as ConfigPatch;
      const next = config.set(patch);
      log(`设置页改了配置：${Object.keys(patch).join('、')}`);
      return send<ConfigSaved>(res, 200, { config: next });
    }
    case 'GET /api/shuangpin': {
      const { shuangpinLayout } = config.get();
      const own = shuangpinLayout ? parseLayout(shuangpinLayout) : null;
      return send<ShuangpinReply>(res, 200, {
        builtin: BUILTIN_SCHEMES.map((id) => ({ id, name: builtinScheme(id).name, layout: builtinLayout(id) })),
        custom: own && { name: own.name, missing: own.missing, shared: own.shared },
      });
    }
    case 'DELETE /api/rerank':
      deps.reranker?.resetTiming();
      return send<RerankReply>(res, 200, { status: (await deps.reranker?.status()) ?? null });
    case 'GET /api/rerank':
      return send<RerankReply>(res, 200, { status: (await deps.reranker?.status()) ?? null });
    case 'GET /api/apps':
      return send<AppsReply>(res, 200, { apps: store.apps(), terminals: BUILTIN_TERMINALS });
    case 'PATCH /api/apps': {
      const { id, mode } = await readJson(req);
      const row = typeof id === 'string' ? store.app(id) : undefined;
      if (!row) throw new HttpError(404, '没有记过这个应用，可能已经在别处删掉了');
      const app = { ...row, mode: checkMode(mode) };
      store.putApp(app);
      deps.changed({ app: app.id });
      log('设置页改了一个应用的中英设置');
      return send(res, 200, { app });
    }
    case 'DELETE /api/apps': {
      const { id } = await readJson(req);
      if (typeof id !== 'string') throw new HttpError(400, 'id 应是字符串');
      store.deleteApp(id);
      deps.changed({ app: id });
      log('设置页删了一个应用的记录');
      return send(res, 200, {});
    }
    case 'GET /api/sites':
      return send<SitesReply>(res, 200, { sites: store.sites() });
    case 'PATCH /api/sites': {
      const { id, mode } = await readJson(req);
      if (!isSite(id)) throw new HttpError(400, 'id 应是域名');
      store.setSiteMode(id, checkMode(mode));
      deps.changed({ site: id });
      log('设置页改了一个网站的中英设置');
      return send(res, 200, {});
    }
    case 'DELETE /api/sites': {
      const { id, all } = await readJson(req);
      if (all !== true && !isSite(id)) throw new HttpError(400, '要给 id（域名），或者 all: true');
      const ids = all === true ? store.sites().map((r) => r.id) : [id as string];
      for (const site of ids) {
        store.deleteSite(site);
        deps.changed({ site });
      }
      log(all === true ? '设置页删掉了全部网站的记录' : '设置页删了一个网站的记录');
      return send(res, 200, {});
    }
    case 'GET /api/words':
      return send<WordsReply>(
        res,
        200,
        listWords(store, {
          kind: oneOf(WORD_KINDS, params.get('kind') ?? 'made', 'kind'),
          q: params.get('q') ?? '',
          sort: oneOf(WORD_SORTS, params.get('sort') ?? 'last', 'sort'),
          offset: natural(params.get('offset') ?? '0', 'offset', Number.MAX_SAFE_INTEGER),
          limit: natural(params.get('limit') ?? '20', 'limit', MAX_WORDS),
        }),
      );
    case 'DELETE /api/words': {
      const count = forgetWords(store, checkWords((await readJson(req)).words));
      log(`设置页删了 ${count} 个用户词`);
      return send<CountReply>(res, 200, { count });
    }
    case 'DELETE /api/hidden': {
      const count = restoreWords(store, checkWords((await readJson(req)).words));
      log(`设置页恢复了 ${count} 个删掉的系统词`);
      return send<CountReply>(res, 200, { count });
    }
    case 'GET /api/export': {
      const sites = params.get('sites') === '1';
      log(`设置页导出了用户数据${sites ? '，带着网站' : ''}`);
      return send(
        res,
        200,
        exportUserData(store, new Date(deps.now?.() ?? Date.now()), { config: config.stored(), sites }),
      );
    }
    case 'POST /api/import/check':
      return send(res, 200, compare(await readImport(req), deps));
    case 'POST /api/import':
      return send(res, 200, replaceAll((await readImport(req)).data, deps));
    case 'GET /api/cloud':
      return sendCloud(res, deps);
    case 'PUT /api/cloud': {
      const { force, ...input } = await readJson(req);
      await deps.cloud().configure(input, force === true);
      return sendCloud(res, deps);
    }
    case 'PATCH /api/cloud': {
      const { name, keep, merge } = await readJson(req);
      if (name !== undefined) await deps.cloud().rename(name);
      if (keep !== undefined) await deps.cloud().setKeep(keep);
      if (merge !== undefined) await deps.cloud().setMerge(merge);
      return sendCloud(res, deps);
    }
    case 'DELETE /api/cloud':
      await deps.cloud().disconnect();
      return sendCloud(res, deps);
    case 'POST /api/cloud/backup':
      await deps.cloud().backup();
      return sendCloud(res, deps);
    case 'POST /api/cloud/sync':
      await deps.cloud().sync();
      return sendCloud(res, deps);
    case 'GET /api/cloud/backups':
      return send<CloudBackupsReply>(res, 200, { devices: await deps.cloud().list() });
    case 'POST /api/cloud/restore/check':
    case 'POST /api/cloud/restore': {
      const { device, date, undo } = await readJson(req);
      const got = await fileErrors(() =>
        undo !== undefined ? deps.cloud().beforeReplaced(undo) : deps.cloud().download(device, date),
      );
      return send(res, 200, what.endsWith('/check') ? compare(got, deps) : replaceAll(got.data, deps));
    }
    default:
      throw new HttpError(404, '没有这个接口');
  }
}

const sendCloud = (res: ServerResponse, { cloud }: ApiDeps) =>
  send<CloudReply>(res, 200, {
    ...cloud().view,
    limits: { keep: CLOUD_KEEP_LIMITS, passphrase: MIN_PASSPHRASE_LENGTH },
    defaults: { keep: DEFAULT_CLOUD_KEEP },
  });

interface Imported {
  data: ImportData;
  exportedAt: string | null;
}

/** 读导入文件，检查格式；文件里没有的那几类，结果里也没有。 */
async function readImport(req: IncomingMessage): Promise<Imported> {
  const json = await readJson(req, { max: MAX_IMPORT_BYTES, what: '文件' });
  return fileErrors(() => ({
    data: parseExport(json),
    exportedAt: typeof json.exportedAt === 'string' ? json.exportedAt : null,
  }));
}

/** 文件格式不对是 400，说明哪里不对。 */
async function fileErrors<T>(read: () => T | Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (err) {
    if (err instanceof TypeError) throw new HttpError(400, err.message);
    throw err;
  }
}

/** 导入前的对照：文件里、现在各有多少。 */
function compare({ data, exportedAt }: Imported, { store, config }: ApiDeps): ImportCheck {
  const now = { ...store.snapshot(), apps: store.apps(), sites: store.sites(), config: config.stored() };
  return { exportedAt, file: tally(data), now: tally(now) };
}

/** 先备份，再整份替换；配置马上推给所有客户端。 */
function replaceAll(data: ImportData, { store, config, cloud, backupDir, log, now }: ApiDeps): ImportResult {
  let backup: string;
  try {
    backup = importUserData(store, data, backupDir, new Date(now?.() ?? Date.now()));
  } catch (err) {
    throw new HttpError(500, `没有导入，现在的数据没有变。原因：${err instanceof Error ? err.message : String(err)}`);
  }
  const ignored = data.config ? config.reload() : [];
  log(`设置页导入了用户数据，导入前的备份是 ${backup}`);
  cloud().imported();
  return { backup, ignored };
}

/** 每一类各有多少，给导入前的确认看；没有的那几类是 null。 */
function tally(d: ImportData): Tally {
  return {
    words: d.words.length,
    made: d.words.filter((w) => w.made).length,
    pairs: d.pairs.length,
    hidden: d.hidden.length,
    apps: d.apps?.length ?? null,
    sites: d.sites?.length ?? null,
    config: d.config ? Object.keys(d.config).length : null,
  };
}

function oneOf<T extends string>(all: readonly T[], v: string, what: string): T {
  if (!(all as readonly string[]).includes(v)) throw new HttpError(400, `${what} 应是 ${all.join('、')} 之一`);
  return v as T;
}

function natural(v: string, what: string, max: number): number {
  const n = /^\d+$/.test(v) ? Number(v) : NaN;
  if (!(n <= max)) throw new HttpError(400, `${what} 应是 0 到 ${max} 的整数`);
  return n;
}

function checkWords(v: unknown): HiddenWord[] {
  const ok =
    Array.isArray(v) &&
    v.length <= MAX_WORDS &&
    v.every((w) => typeof w === 'object' && w !== null && typeof w.pinyin === 'string' && typeof w.text === 'string');
  if (!ok) throw new HttpError(400, `words 应是 { pinyin, text } 的列表，一次最多 ${MAX_WORDS} 个`);
  return v as HiddenWord[];
}

function checkMode(mode: unknown): AppMode {
  if (!(APP_MODES as readonly unknown[]).includes(mode))
    throw new HttpError(400, `mode 应是 ${APP_MODES.join('、')} 之一`);
  return mode as AppMode;
}

/** 核对密码；不对就抛错，错太多次锁住这个来源。 */
async function login(req: IncomingMessage, password: string, { store, gate, log }: ApiDeps): Promise<void> {
  const source = sourceOf(req);
  if (isEncrypted(req) && !hasLongPassword(store))
    throw new HttpError(403, `从别的设备登录，密码要至少 ${MIN_REMOTE_PASSWORD_LENGTH} 个字符，先换一个长的`);
  const result = await gate.check(source, password, passwordHash(store));
  if (result === 'wrong' || result === 'now-locked')
    log(`设置页（${source}）密码错误${result === 'now-locked' ? '，这个来源暂时锁定' : ''}`);
  if (result === 'wrong') throw new HttpError(401, '密码不对');
  if (result !== 'ok') throw new HttpError(429, '密码输错次数太多，请一分钟后再试');
  log(`设置页（${source}）已登录`);
}
