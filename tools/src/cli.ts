// 命令行模拟客户端（pnpm cli）：连上服务端，在终端里打字、选候选、提交，不需要 Emacs 或 macOS 客户端。
//
//   pnpm cli                         连 ws://127.0.0.1:17321，提示输入密码
//   pnpm cli --url ws://主机:端口    换地址
//   pnpm cli --no-context            模拟读不到光标前文字：开段时改发 lastCommit，让服务端用上次提交的那段
//
// 密码也可以用环境变量 REMOTE_IME_PASSWORD 给。按 C-c 退出，退出时把打好的文字打印出来。
// 按键见画面最下面的说明；逻辑在 cli/client.ts，画面在 cli/render.ts。

import { stdin, stdout } from 'node:process';
import { parseArgs } from 'node:util';

import { DEFAULT_HOST, DEFAULT_PORT } from '../../server/src/net/index.ts';
import { promptHidden } from '../../server/src/prompt.ts';
import { ImeClient } from './cli/client.ts';
import { parseKeys } from './cli/keys.ts';
import { renderScreen } from './cli/render.ts';

const USAGE = '用法：pnpm cli [--url ws://127.0.0.1:17321] [--no-context]';

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      url: { type: 'string', default: `ws://${DEFAULT_HOST}:${DEFAULT_PORT}` },
      'no-context': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }
  if (!stdin.isTTY || !stdout.isTTY) throw new Error('命令行模拟客户端要在终端里跑');
  const url = values.url;
  const password = process.env.REMOTE_IME_PASSWORD || (await promptHidden(`${url} 的密码：`));

  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    stdin.setRawMode(false);
    stdout.write('\x1b[?1049l'); // 回到原来的屏幕
  };

  let scheduled = false;
  const draw = () => {
    if (scheduled || restored) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (!restored) stdout.write(renderScreen(client, url, stdout.columns ?? 80, stdout.rows ?? 24));
    });
  };

  const client = new ImeClient({
    url,
    password,
    noContext: values['no-context'],
    onChange: draw,
    onFatal: (message) => {
      restore();
      console.error(`登录失败：${message}`);
      process.exit(1);
    },
  });

  const quit = () => {
    client.stop();
    restore();
    if (client.doc) stdout.write(`${client.doc}\n`);
    process.exit(0);
  };

  stdout.write('\x1b[?1049h'); // 换到备用屏幕，退出时恢复
  stdin.setRawMode(true);
  stdin.setEncoding('utf8');
  stdin.on('data', (s: string) => {
    for (const name of parseKeys(s)) {
      if (name === 'C-c') return quit();
      if (name === 'C-l') {
        draw();
        continue;
      }
      client.key(name);
    }
  });
  stdout.on('resize', draw);
  process.on('SIGTERM', quit);
  client.connect();
  draw();
}

try {
  await main();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
