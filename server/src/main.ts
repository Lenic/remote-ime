// 启动服务端（pnpm server）：打开数据目录里的系统词库、语法模型和 user.db，在一个端口上提供 WebSocket。
//
//   pnpm server                        默认数据目录 ~/.config/remote-ime/，监听 127.0.0.1:17321
//   pnpm server --data-dir <目录>      换数据目录（先跑过 pnpm data）
//   pnpm server --port <端口>          换端口
//   pnpm server --set-password         改密码（第一次启动时会自动问）
//
// 密码第一次启动时设定，只把 scrypt 哈希存进 user.db；不在终端里时用环境变量 REMOTE_IME_PASSWORD 给。
// 日志只记启动、连接、登录、断开，不记按键和上屏文字。Ctrl-C 停止：先写回学习结果再退出。

import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { openCore } from './core.ts';
import { defaultDataDir } from './data-dir.ts';
import { SYSDICT_FILE } from './engine/index.ts';
import {
  ConfigStore,
  DEFAULT_HOST,
  DEFAULT_PORT,
  hasPassword,
  MIN_PASSWORD_LENGTH,
  setPassword,
  SETTINGS_PATH,
  settingsPage,
  startServer,
} from './net/index.ts';
import { promptHidden } from './prompt.ts';
import { Reranker } from './rerank/index.ts';

const USAGE = `用法：pnpm server [--data-dir <目录>] [--host <地址>] [--port <端口>] [--set-password]`;

async function askNewPassword(): Promise<string> {
  const env = process.env.REMOTE_IME_PASSWORD;
  if (env) return env;
  if (!process.stdin.isTTY) {
    throw new Error('还没有设密码：在终端里启动会提示输入，或者用环境变量 REMOTE_IME_PASSWORD 给');
  }
  for (;;) {
    const a = await promptHidden(`设定密码（至少 ${MIN_PASSWORD_LENGTH} 个字符，客户端连接时要用）：`);
    if (Array.from(a).length < MIN_PASSWORD_LENGTH) {
      console.error(`密码至少 ${MIN_PASSWORD_LENGTH} 个字符`);
      continue;
    }
    const b = await promptHidden('再输一次：');
    if (a === b) return a;
    console.error('两次不一样，重来');
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      'data-dir': { type: 'string' },
      host: { type: 'string', default: DEFAULT_HOST },
      port: { type: 'string', default: String(DEFAULT_PORT) },
      'set-password': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }
  const dataDir = resolve(values['data-dir'] ?? defaultDataDir());
  if (!existsSync(join(dataDir, SYSDICT_FILE))) {
    throw new Error(
      `数据目录 ${dataDir} 里没有 ${SYSDICT_FILE}：先跑一次 pnpm data${values['data-dir'] ? ` --data-dir ${values['data-dir']}` : ''}`,
    );
  }
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`端口不对：${values.port}`);

  const t = performance.now();
  const core = openCore({ dataDir });
  try {
    if (values['set-password'] || !hasPassword(core.store)) {
      setPassword(core.store, await askNewPassword());
      console.error('密码已设定（user.db 里只存哈希）');
    }
    const config = new ConfigStore(core.store);
    // 在旁边慢慢开，不耽误启动；没装、开不起来都只记一行
    const reranker = new Reranker({ dataDir, log: (line) => console.error(`[remote-ime] ${line}`) });
    const server = await startServer({ core, config, reranker, host: values.host, port });
    const at = `${server.host.includes(':') ? `[${server.host}]` : server.host}:${server.port}`;
    console.error(
      `[remote-ime] 已启动：ws://${at}，数据目录 ${dataDir}，加载 ${Math.round(performance.now() - t)} 毫秒`,
    );
    console.error(`[remote-ime] 设置页：http://${at}${SETTINGS_PATH}`);
    if (!core.engine.dict.hasEmoji)
      console.error('[remote-ime] 词库是旧的，没有 emoji 候选：重跑一次 pnpm data，再重启服务端');

    // 已经在监听了才准备设置页：要构建时不耽误打字，构建不成也照样能打字（原因记在日志里，打开设置页也看得到）
    settingsPage((line) => console.error(`[remote-ime] ${line}`)).catch(() => {});

    let stopping = false;
    const stop = async () => {
      if (stopping) return;
      stopping = true;
      console.error('[remote-ime] 正在停止：写回学习结果……');
      await server.close();
      config.close();
      core.close();
      process.exit(0);
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  } catch (err) {
    core.close();
    throw err;
  }
}

try {
  await main();
} catch (err) {
  console.error(`[remote-ime] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
