// 挡住浏览器里别的网页（docs/architecture.md 第 7 节）。
//
// 平时服务端只监听本机，但你浏览器里打开的任何网页都能往 http://127.0.0.1:17321 发请求。两道检查：
//
//   checkHost        请求里的 Host 必须是本机地址。防 DNS 重绑定：恶意网站把自己的域名指到 127.0.0.1，
//                    浏览器就当它和服务端同源，但 Host 里仍是它的域名。局域网的加密入口上，Host 是 IP 就行
//                    （别人的域名变不成 IP），或者是 .local 的名字、证书上写着的名字
//   checkSameOrigin  Origin 必须就是服务端自己（主机和端口都一样）。只靠 cookie 的 SameSite 不够：
//                    浏览器算“同站”时不看端口，本机别的端口上的网页（比如某个开发服务器）也算同站
//
// 命令行工具、客户端不是浏览器，不带 Origin；挡它们的是密码。

import type { X509Certificate } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

import { isIP } from 'node:net';

/** 只在本机的地址。别的地址要加密，走另一个入口（server.ts 的 remote）。 */
export function isLoopback(host: string): boolean {
  return host === 'localhost' || host === '::1' || /^127\.\d+\.\d+\.\d+$/.test(host);
}

/** 请求是不是从加密的入口来的。 */
export const isEncrypted = (req: IncomingMessage): boolean => 'encrypted' in req.socket;

/** 对方的地址。同时收 IPv4 和 IPv6 时，IPv4 的写成 ::ffff:192.168.1.5，去掉前面那截。 */
export const sourceOf = (req: IncomingMessage): string =>
  (req.socket.remoteAddress ?? '?').replace(/^::ffff:(?=\d+\.)/, '');

/** Host 是允许的地址就返回 null，不是就返回原因。cert 只在加密的入口上给。 */
export function checkHost(req: IncomingMessage, cert?: X509Certificate): string | null {
  const m = /^(\[[^\]]*\]|[^:]*)(:\d+)?$/.exec(req.headers.host ?? '');
  const name = m?.[1]?.replace(/^\[|\]$/g, '').toLowerCase() ?? '';
  if (isLoopback(name)) return null;
  if (!cert) return '只能用本机地址访问（127.0.0.1 或 localhost）';
  const ok = isIP(name) !== 0 || name.endsWith('.local') || (name !== '' && cert.checkHost(name) !== undefined);
  return ok ? null : '只能用这台电脑的 IP 地址访问';
}

/**
 * 请求是服务端自己的网页发来的就返回 null，不是就返回原因。
 * 会改东西的请求（不是 GET、HEAD）浏览器一定带 Origin，没带也拒绝；GET 同源时不带 Origin，再看 Sec-Fetch-Site。
 */
export function checkSameOrigin(req: IncomingMessage): string | null {
  const { origin, host } = req.headers;
  const site = req.headers['sec-fetch-site'];
  const reads = req.method === 'GET' || req.method === 'HEAD';
  const ok =
    origin !== undefined
      ? origin === `${isEncrypted(req) ? 'https' : 'http'}://${host}`
      : reads && (site === undefined || site === 'same-origin' || site === 'none');
  return ok ? null : '只接受设置页自己发来的请求';
}
