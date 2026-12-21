// 在终端里问一行字；问密码时不回显。服务端设密码和命令行模拟客户端登录都用它。

import { stdin, stderr } from 'node:process';
import { createInterface } from 'node:readline/promises';

/** 终端里输入一行，不回显（密码）；不是终端时按普通的一行读。 */
export async function promptHidden(question: string): Promise<string> {
  if (!stdin.isTTY) {
    const rl = createInterface({ input: stdin, terminal: false });
    stderr.write(question);
    const it = rl[Symbol.asyncIterator]();
    const r = await it.next();
    rl.close();
    return r.done ? '' : String(r.value);
  }
  stderr.write(question);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding('utf8');
  return new Promise((ok) => {
    let buf = '';
    const onData = (s: string) => {
      for (const ch of s) {
        if (ch === '\r' || ch === '\n') {
          stdin.off('data', onData);
          stdin.setRawMode(false);
          stdin.pause();
          stderr.write('\n');
          ok(buf);
          return;
        }
        if (ch === '\x03') {
          stdin.setRawMode(false);
          stderr.write('\n');
          process.exit(130);
        }
        if (ch === '\x7f' || ch === '\b') buf = Array.from(buf).slice(0, -1).join('');
        else if (ch >= ' ') buf += ch;
      }
    };
    stdin.on('data', onData);
  });
}
