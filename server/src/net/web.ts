// 网页（docs/architecture.md 第 1、3 节）：和 WebSocket 共用一个端口，文件在 server/web/ 下。
// 现在只有 macOS 客户端的候选条（bar.html 和它用的 bar-render.js）；设置页在第 4 步加。
//
// 只提供白名单里的文件，不按路径去读磁盘，免得 ../ 这类路径读到别的文件。
// 每次请求都重读文件（很小），改了页面刷新就生效；Cache-Control: no-cache 让 WebKit 每次加载都问一次。

import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';

/** 网页的 URL 前缀：http://127.0.0.1:17321/web/bar.html */
export const WEB_PREFIX = '/web/';

/** 能提供的文件和类型。 */
export const WEB_FILES: Readonly<Record<string, string>> = {
  'bar.html': 'text/html; charset=utf-8',
  'bar-render.js': 'text/javascript; charset=utf-8',
};

const WEB_DIR = new URL('../../web/', import.meta.url);

/** 处理一个 HTTP 请求；不是 /web/ 下的路径返回 false，交给别的处理。 */
export async function serveWeb(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const path = new URL(req.url ?? '/', 'http://x').pathname;
  if (!path.startsWith(WEB_PREFIX)) return false;
  const name = path.slice(WEB_PREFIX.length);
  const type = Object.hasOwn(WEB_FILES, name) ? WEB_FILES[name] : undefined;
  if (!type) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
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
    body = await readFile(new URL(name, WEB_DIR));
  } catch {
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('读不到页面文件\n');
    return true;
  }
  res.writeHead(200, {
    'content-type': type,
    'content-length': body.length,
    'cache-control': 'no-cache',
    'x-content-type-options': 'nosniff',
  });
  res.end(req.method === 'HEAD' ? undefined : body);
  return true;
}
