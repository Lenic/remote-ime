// 按指纹认服务端的 WebSocket 客户端（docs/architecture.md 第 7 节）：不看证书是谁签发的、写着什么名字，
// 只看它的 SHA-256 指纹是不是给的那个。指纹对上了才算连上，所以密码不会发给冒充的。
// 命令行客户端和测试用它；手机上的客户端照同一个规则来。

import type { IncomingMessage } from 'node:http';
import type { TLSSocket } from 'node:tls';

import { WebSocket as Socket } from 'ws';

/** 只留十六进制：大小写、中间用冒号还是空格都行。 */
const digits = (fingerprint: string) => fingerprint.replace(/[^0-9a-f]/gi, '').toUpperCase();

/** 连 wss:// 的地址；指纹对不上就断开，告诉 onMismatch 实际是多少。用法和自带的 WebSocket 一样。 */
export function connectPinned(url: string, fingerprint: string, onMismatch: (actual: string) => void): WebSocket {
  if (!url.startsWith('wss://')) throw new Error('要核对指纹，地址得是 wss:// 开头的');
  if (digits(fingerprint).length !== 64) throw new Error('指纹不对：应是 64 个十六进制数字，服务端启动时会显示');
  const ws = new Socket(url, { rejectUnauthorized: false });
  // 服务端答应升级以后、触发 open 以前；这时断开就不会有 open
  ws.on('upgrade', (res: IncomingMessage) => {
    const actual = (res.socket as TLSSocket).getPeerCertificate().fingerprint256 ?? '';
    if (digits(actual) === digits(fingerprint)) return;
    onMismatch(actual);
    ws.terminate();
  });
  return ws as unknown as WebSocket;
}
