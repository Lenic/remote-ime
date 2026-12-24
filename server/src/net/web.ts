// 网页（docs/architecture.md 第 1、3 节）：和 WebSocket 共用一个端口，文件在 server/web/ 下：
// macOS 客户端的候选条（bar.html 和它用的 bar-render.js、skins/ 下的皮肤）和设置页（settings.html 和 settings/ 下的文件）。
//
// 只提供白名单里的文件，不按路径去读磁盘，免得 ../ 这类路径读到别的文件。
// 设置页的文件每次请求都重读（很小），改了页面刷新就生效；Cache-Control: no-cache 让浏览器每次加载都问一次。
// 候选条的文件启动时读一次、之后不变：更新代码后服务端还没重启时，不会发出新页面、却不认识它要的新文件
// （2026-12-23 皮肤刚加时就是这样，候选条成了光秃秃的字）。

import type { IncomingMessage, ServerResponse } from 'node:http';

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';

import { BAR_SKINS } from './config.ts';

/** 网页的 URL 前缀：http://127.0.0.1:17321/web/bar.html */
export const WEB_PREFIX = '/web/';

/** 设置页的路径。 */
export const SETTINGS_PATH = `${WEB_PREFIX}settings.html`;

const HTML = 'text/html; charset=utf-8';
const JS = 'text/javascript; charset=utf-8';
const CSS = 'text/css; charset=utf-8';

const WEB_DIR = new URL('../../web/', import.meta.url);
const local = (name: string) => new URL(name, WEB_DIR);

/** 能提供的文件：URL 里的名字 → 类型和磁盘上的位置。 */
export const WEB_FILES: Readonly<Record<string, { type: string; file: URL }>> = {
  'bar.html': { type: HTML, file: local('bar.html') },
  'bar-render.js': { type: JS, file: local('bar-render.js') },
  // “简洁”写在 bar.html 里，没有单独的文件
  ...Object.fromEntries(
    BAR_SKINS.filter((s) => s !== 'plain').map((s) => [`skins/${s}.css`, { type: CSS, file: local(`skins/${s}.css`) }]),
  ),
  'settings.html': { type: HTML, file: local('settings.html') },
  'settings/style.css': { type: CSS, file: local('settings/style.css') },
  'settings/app.js': { type: JS, file: local('settings/app.js') },
  'settings/api.js': { type: JS, file: local('settings/api.js') },
  'settings/login.js': { type: JS, file: local('settings/login.js') },
  'settings/apps.js': { type: JS, file: local('settings/apps.js') },
  'settings/words.js': { type: JS, file: local('settings/words.js') },
  'settings/cloud.js': { type: JS, file: local('settings/cloud.js') },
  'settings/transfer.js': { type: JS, file: local('settings/transfer.js') },
  'settings/config.js': { type: JS, file: local('settings/config.js') },
  'settings/fields.js': { type: JS, file: local('settings/fields.js') },
  // Preact 和 htm 合在一起的一个文件，在 pnpm 装的 htm 包里，原样发给浏览器（server/web/README.md）
  'vendor/preact-htm.js': { type: JS, file: new URL(import.meta.resolve('htm/preact/standalone')) },
};

/** 候选条的文件，启动时读好的内容。 */
const BAR_CONTENT = new Map(
  Object.entries(WEB_FILES)
    .filter(([name]) => name.startsWith('bar') || name.startsWith('skins/'))
    .map(([name, { file }]) => [name, readFileSync(file)] as const),
);

/**
 * 候选条页面的版本（内容的哈希），随 hello.ok 下发。macOS 客户端把它写进页面地址，
 * 所以服务端更新、重启以后，一直开着的客户端也会换上新页面。
 */
export const BAR_VERSION = [...BAR_CONTENT]
  .reduce((h, [name, body]) => h.update(`${name} ${body.length}\n`).update(body), createHash('sha256'))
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

/** 处理一个 HTTP 请求；不是 /web/ 下的路径返回 false，交给别的处理。 */
export async function serveWeb(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const path = new URL(req.url ?? '/', 'http://x').pathname;
  if (!path.startsWith(WEB_PREFIX)) return false;
  const name = path.slice(WEB_PREFIX.length);
  const entry = Object.hasOwn(WEB_FILES, name) ? WEB_FILES[name] : undefined;
  if (!entry) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    res.end('没有这个页面\n');
    return true;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { allow: 'GET, HEAD', 'content-type': 'text/plain; charset=utf-8' });
    res.end('只能 GET\n');
    return true;
  }
  let body: Buffer;
  try {
    body = BAR_CONTENT.get(name) ?? (await readFile(entry.file));
  } catch {
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('读不到页面文件\n');
    return true;
  }
  res.writeHead(200, {
    'content-type': entry.type,
    'content-length': body.length,
    'cache-control': 'no-cache',
    'x-content-type-options': 'nosniff',
    ...(path === SETTINGS_PATH ? SETTINGS_HEADERS : {}),
  });
  res.end(req.method === 'HEAD' ? undefined : body);
  return true;
}
