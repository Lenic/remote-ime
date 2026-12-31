// 网页（docs/architecture.md 第 1、3 节）：和 WebSocket 共用一个端口，文件在 server/web/ 下：
// macOS 客户端的候选条（bar.html 和它用的 bar-render.js、skins/ 下的皮肤）和设置页（settings.html）、
// 远程打字的网页（typing.html），后两个是构建出来的，见 settings-page.ts。
//
// 只提供名单里的文件，不按路径去读磁盘，免得 ../ 这类路径读到别的文件。候选条的名单写在这里，设置页的就是构建产物。
// 两边的文件都读一次、之后不变：更新代码后服务端还没重启时，照发旧的一整套，不会发出新页面、却不认识它要的新文件
// （2026-12-23 皮肤刚加时就是这样，候选条成了光秃秃的字）。Cache-Control: no-cache 让浏览器每次加载都问一次。

import type { IncomingMessage, ServerResponse } from 'node:http';

import type { PageFile, PageFiles } from './settings-page.ts';

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { BAR_SKINS } from './config.ts';
import { buildSettingsPage } from './settings-page.ts';

/** 网页的 URL 前缀：http://127.0.0.1:17321/web/bar.html */
export const WEB_PREFIX = '/web/';

/** 设置页的路径。 */
export const SETTINGS_PATH = `${WEB_PREFIX}settings.html`;

/** 远程打字的网页（docs/architecture.md 3.4）。和设置页一起构建，用同一套样式。 */
export const TYPING_PATH = `${WEB_PREFIX}typing.html`;

/** 打包的两个页面。 */
const BUILT_PAGES: readonly string[] = [SETTINGS_PATH, TYPING_PATH];

const HTML = 'text/html; charset=utf-8';
const JS = 'text/javascript; charset=utf-8';
const CSS = 'text/css; charset=utf-8';

const WEB_DIR = new URL('../../web/', import.meta.url);
const local = (name: string) => new URL(name, WEB_DIR);

/** 候选条的文件：URL 里的名字 → 类型和启动时读好的内容。 */
const BAR_FILES: PageFiles = new Map(
  [
    ['bar.html', HTML] as const,
    ['bar-render.js', JS] as const,
    // “简洁”写在 bar.html 里，没有单独的文件
    ...BAR_SKINS.filter((s) => s !== 'plain').map((s) => [`skins/${s}.css`, CSS] as const),
  ].map(([name, type]) => [name, { type, body: readFileSync(local(name)) }]),
);

/**
 * 候选条页面的版本（内容的哈希），随 hello.ok 下发。macOS 客户端把它写进页面地址，
 * 所以服务端更新、重启以后，一直开着的客户端也会换上新页面。
 */
export const BAR_VERSION = [...BAR_FILES]
  .reduce((h, [name, { body }]) => h.update(`${name} ${body.length}\n`).update(body), createHash('sha256'))
  .digest('hex')
  .slice(0, 12);

/**
 * 设置页的内容安全策略：脚本、样式、请求都只能是服务端自己的，不能被别的网页嵌进框里。
 * 就算哪天页面里混进了别人的内容，也跑不了外来的脚本、发不出数据。
 */
const SETTINGS_HEADERS = {
  'content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'referrer-policy': 'no-referrer',
};

let settings: Promise<PageFiles> | null = null;

/**
 * 设置页的文件。第一次叫时准备好（源码变了要先构建），之后都是同一份。
 * 没构建成就记下原因、抛错，下次再叫重新试：改好了刷新页面就行，不用重启服务端。
 */
export function settingsPage(log: (line: string) => void): Promise<PageFiles> {
  settings ??= buildSettingsPage(log).catch((err: unknown) => {
    settings = null;
    log(`设置页没有构建成，输入法不受影响。原因：${err instanceof Error ? err.message : String(err)}`);
    throw err;
  });
  return settings;
}

/** 处理一个 HTTP 请求；不是 /web/ 下的路径返回 false，交给别的处理。 */
export async function serveWeb(
  req: IncomingMessage,
  res: ServerResponse,
  log: (line: string) => void = () => {},
): Promise<boolean> {
  const path = new URL(req.url ?? '/', 'http://x').pathname;
  if (!path.startsWith(WEB_PREFIX)) return false;
  const text = (status: number, line: string, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...headers });
    res.end(`${line}\n`);
    return true;
  };
  const name = path.slice(WEB_PREFIX.length);
  let file: PageFile | undefined = BAR_FILES.get(name);
  if (!file && (BUILT_PAGES.includes(path) || name.startsWith('settings/'))) {
    try {
      file = (await settingsPage(log)).get(name);
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      return text(503, `设置页没有构建成，输入法不受影响。改好以后刷新这一页，会重新构建。\n\n${why}`);
    }
  }
  if (!file) return text(404, '没有这个页面');
  if (req.method !== 'GET' && req.method !== 'HEAD') return text(405, '只能 GET', { allow: 'GET, HEAD' });
  res.writeHead(200, {
    'content-type': file.type,
    'content-length': file.body.length,
    'cache-control': 'no-cache',
    'x-content-type-options': 'nosniff',
    ...(BUILT_PAGES.includes(path) ? SETTINGS_HEADERS : {}),
  });
  res.end(req.method === 'HEAD' ? undefined : file.body);
  return true;
}
