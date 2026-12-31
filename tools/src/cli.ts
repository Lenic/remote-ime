// 命令行模拟客户端（pnpm cli）：连上服务端，在终端里打字、选候选、提交，不需要 Emacs 或 macOS 客户端；
// 也是调试服务端的工具：每个操作在日志区写一行，C-q 查询段、候选、词库等。
//
//   pnpm cli                         连 ws://127.0.0.1:17321，提示输入密码
//   pnpm cli --url ws://主机:端口    换地址
//   pnpm cli --url wss://IP:17323 --fingerprint <指纹>
//                                    连开了局域网连接的服务端；指纹看它的启动日志，对不上就不连
//   pnpm cli --no-context            模拟读不到光标前文字：开段时改发 lastCommit，让服务端用上次提交的那段
//   pnpm cli --app A --app B         模拟 macOS 的几个应用：每个应用一份文档，C-o 切换，发 app.focus / app.lang
//   pnpm cli --receive 测试手机      当远程打字的接收方：在网页上选“测试手机”，那边按的键打到这里
//   pnpm cli --keys "vhsjfg M-b 1 RET" [--query "word vhsjfg"]
//                                    不进画面：按这串键（按键名用空格分开，连着的小写字母逐个按），
//                                    日志打到标准输出，最后执行查询、打印文档后退出（复现问题用）
//   pnpm cli --log-file <文件>       日志另写到这个文件；默认 ~/.config/remote-ime/logs/cli.log，满 5 MB 轮换，留 3 个旧的
//   pnpm cli --no-log-file           不写日志文件
//
// 密码也可以用环境变量 REMOTE_IME_PASSWORD 给。按 C-c 退出，退出时把打好的文字打印出来。
// 日志在画面里显示，同时写进日志文件（logfile.ts）。按键见画面最下面的说明；逻辑在 cli/client.ts，画面在 cli/render.ts。

import { execFileSync } from 'node:child_process';
import { hostname } from 'node:os';
import { resolve } from 'node:path';
import { stdin, stdout } from 'node:process';
import { parseArgs } from 'node:util';

import { DEFAULT_HOST, DEFAULT_PORT } from '../../server/src/net/index.ts';
import { promptHidden } from '../../server/src/prompt.ts';

import { ImeClient, QUERY_HELP } from './cli/client.ts';
import { expandKeys, InputSplitter, PASTE_OFF, PASTE_ON, printable } from './cli/keys.ts';
import { defaultLogFile, LogFile } from './cli/logfile.ts';
import { HELP, renderScreen } from './cli/render.ts';

const USAGE = `用法：pnpm cli [--url ws://127.0.0.1:17321] [--fingerprint <指纹>] [--no-context] [--app <bundle id>]...
              [--receive <名字>]
              [--log-file <文件> | --no-log-file] [--keys "<按键>" [--query "<查询>"]...]`;

/** pnpm cli --help 的全文：参数、按键、查询、日志。 */
export function helpText(): string {
  return [
    'remote-ime 命令行模拟客户端：在终端里打字、选候选、提交，也是调试服务端的工具。',
    '先在另一个终端里 pnpm server。密码在提示时输入，或者用环境变量 REMOTE_IME_PASSWORD 给。',
    '',
    USAGE,
    '',
    '参数：',
    `  --url <地址>         服务端地址，默认 ws://${DEFAULT_HOST}:${DEFAULT_PORT}`,
    '  --fingerprint <指纹> 服务端用自己生成的证书时（--url 是 wss:// 开头的）给它的指纹，对不上就不连',
    '  --no-context         模拟读不到光标前文字：开段时不发光标前的文字，改发 lastCommit',
    '  --app <bundle id>    模拟 macOS 的一个应用，可以给几次；每个应用一份文档，C-o 切换，按应用记中英',
    '                       浏览器里的网站写成 <bundle id>@<域名>，按域名记',
    '  --receive <名字>     当远程打字的接收方：在网页 /web/typing.html 上选这个名字，那边按的键打到这里',
    '  --log-file <文件>    日志另写到这个文件（默认 ~/.config/remote-ime/logs/cli.log，满 5 MB 轮换，留 3 个旧的）',
    '  --no-log-file        不写日志文件',
    '  --keys "<按键>"      不进画面：按这串键，日志打到标准输出，执行 --query、打印文档后退出',
    '  --query "<查询>"     和 --keys 一起用，按完键后执行，可以给几次',
    '  -h, --help           显示这段说明',
    '',
    '--keys 的写法：按键名用空格分开，连着的字符逐个按（vhsjfg 是 6 个键）。',
    '  SPC RET DEL TAB  C-a C-\\  M-f M-S-d  <left> <right> <up> <down> <prior> <next> <delete> <escape> S-<delete>',
    '  <sleep:600> 停 600 毫秒（隔开两次 C-g）  <app> 切换到下一个模拟的应用',
    '  紧接着上一个键的数字就是数字：用数字选边打边出的候选、换可能转错的词，先停 <sleep:400>；TAB 不用等',
    '  例：pnpm cli --keys "vhsjfg M-b 2 RET" --query "word vhsjfg" --query learned',
    '',
    '按键（画面里最下面也有）：',
    ...HELP.map((h) => `  ${h}`),
    '  C-q 打开查询框，回车执行，C-g 或 Esc 关掉，↑ 取上一次的查询；C-l 重画',
    '',
    ...QUERY_HELP,
  ].join('\n');
}

/** 切换模拟应用的键、打开查询框的键：在输入法之前处理（不是输入法的按键）。 */
const SWITCH_APP_KEY = 'C-o';
const QUERY_KEY = 'C-q';

interface Values {
  url: string;
  fingerprint?: string;
  'no-context': boolean;
  app: string[];
  receive?: string;
  keys?: string;
  query: string[];
  'log-file'?: string;
  'no-log-file': boolean;
  help: boolean;
}

/** 读系统剪贴板。只有 macOS 上有自带的命令；最多等 2 秒，免得系统弹窗问的时候整个客户端停住。 */
function readClipboard(): string {
  if (process.platform !== 'darwin') throw new Error('只有 macOS 上能按键读剪贴板，在终端里直接粘贴');
  try {
    return execFileSync('/usr/bin/pbpaste', {
      encoding: 'utf8',
      timeout: 2000,
      env: { ...process.env, LC_CTYPE: 'UTF-8' },
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    throw new Error('没读到剪贴板，在终端里直接粘贴试试');
  }
}

/** 按参数开日志文件，并写一行这次从哪里开始；--no-log-file 时没有。 */
function openLogFile(values: Values, url: string, onError: (m: string) => void): LogFile | null {
  if (values['no-log-file']) return null;
  let file: LogFile;
  try {
    file = new LogFile(resolve(values['log-file'] ?? defaultLogFile()), { onError });
  } catch (err) {
    onError(`日志文件开不了，不写：${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
  file.write(
    `==== pnpm cli 开始（进程 ${process.pid}）${url}${values.keys !== undefined ? ` --keys ${JSON.stringify(values.keys)}` : ''}`,
  );
  return file;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      url: { type: 'string', default: `ws://${DEFAULT_HOST}:${DEFAULT_PORT}` },
      fingerprint: { type: 'string' },
      'no-context': { type: 'boolean', default: false },
      app: { type: 'string', multiple: true, default: [] },
      receive: { type: 'string' },
      keys: { type: 'string' },
      query: { type: 'string', multiple: true, default: [] },
      'log-file': { type: 'string' },
      'no-log-file': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  }) as { values: Values };
  if (values.help) {
    console.log(helpText());
    process.exit(0);
  }
  const url = values.url;
  const batch = values.keys !== undefined;
  if (!batch && (!stdin.isTTY || !stdout.isTTY)) throw new Error('命令行模拟客户端要在终端里跑；不在终端里用 --keys');
  const password = process.env.REMOTE_IME_PASSWORD || (await promptHidden(`${url} 的密码：`));
  if (batch) {
    await runBatch(url, password, values);
    process.exit(0);
  }
  interactive(url, password, values);
}

/** 参数里给客户端的那几样，两种模式一样。 */
const clientOptions = (url: string, password: string, values: Values) => ({
  url,
  password,
  ...(values.fingerprint ? { fingerprint: values.fingerprint } : {}),
  noContext: values['no-context'],
  apps: values.app,
  // 编号由电脑名和名字拼成：再开一次还是同一台，换个名字就是另一台
  ...(values.receive ? { receive: { id: `cli:${hostname()}:${values.receive}`, name: values.receive } } : {}),
  readClipboard,
});

/** 画面模式：备用屏幕，原始按键。 */
function interactive(url: string, password: string, values: Values): void {
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    stdin.setRawMode(false);
    stdout.write(`${PASTE_OFF}\x1b[?1049l`); // 回到原来的屏幕
  };

  /** 查询框：null 是没打开；打开时是已经输入的文字 */
  let prompt: string | null = null;
  let lastQuery = '';

  let scheduled = false;
  const draw = () => {
    if (scheduled || restored) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (!restored) stdout.write(renderScreen(client, url, stdout.columns ?? 80, stdout.rows ?? 24, prompt));
    });
  };

  // 日志文件写不进去时在日志区报一次（client 建好之后才有日志区，先记下来）
  let fileError = '';
  let ready = false;
  const file = openLogFile(values, url, (m) => {
    if (ready) client.log(m);
    else fileError = m;
  });
  const client: ImeClient = new ImeClient({
    ...clientOptions(url, password, values),
    onLog: (line) => file?.write(line),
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

  /** 查询框里的按键：打字、退格、回车执行、C-g / Esc 关掉、↑ 取上一次的查询。 */
  const promptKey = (name: string) => {
    if (name === 'RET') {
      const q = prompt!;
      prompt = null;
      if (q.trim()) {
        lastQuery = q;
        client.query(q);
      }
    } else if (name === 'C-g' || name === '<escape>') prompt = null;
    else if (name === 'DEL') prompt = Array.from(prompt!).slice(0, -1).join('');
    else if (name === '<up>') prompt = lastQuery;
    else {
      const ch = printable(name);
      if (ch) prompt += ch;
    }
    draw();
  };

  ready = true;
  client.log(file ? `日志另写到 ${file.path}` : '不写日志文件');
  if (fileError) client.log(fileError);
  stdout.write(`\x1b[?1049h${PASTE_ON}`); // 换到备用屏幕，退出时恢复
  stdin.setRawMode(true);
  stdin.setEncoding('utf8');
  stdin.resume(); // 手动输密码的，输完时停了；不接着读，什么键都收不到，C-c 也退不出
  const onKeys = (names: string[]) => {
    for (const name of names) {
      if (name === 'C-c') return quit();
      if (prompt !== null) {
        promptKey(name);
        continue;
      }
      if (name === 'C-l') {
        draw();
        continue;
      }
      if (name === QUERY_KEY) {
        prompt = '';
        draw();
        continue;
      }
      if (name === SWITCH_APP_KEY) {
        client.switchApp();
        continue;
      }
      client.key(name);
    }
  };
  const splitter = new InputSplitter();
  stdin.on('data', (s: string) => {
    for (const part of splitter.feed(s)) {
      if ('keys' in part) onKeys(part.keys);
      else if (prompt === null) client.paste(part.paste);
      else {
        prompt += part.paste.split(/[\r\n]/)[0]!; // 查询框只有一行
        draw();
      }
    }
  });
  stdout.on('resize', draw);
  process.on('SIGTERM', quit);
  client.connect();
  draw();
}

/** --keys：不进画面，按完键、查完、打印文档就退出。<sleep:毫秒> 停一下，<app> 切换应用。 */
async function runBatch(url: string, password: string, values: Values): Promise<void> {
  let fatal = '';
  const file = openLogFile(values, url, (m) => console.error(m));
  if (file) console.error(`日志另写到 ${file.path}`);
  const client = new ImeClient({
    ...clientOptions(url, password, values),
    onLog: (line) => {
      console.log(line);
      file?.write(line);
    },
    onFatal: (m) => (fatal = m),
  });
  const wait = async (cond: () => boolean, what: string, ms = 5000) => {
    const end = Date.now() + ms;
    while (!cond()) {
      if (fatal) throw new Error(`登录失败：${fatal}`);
      if (Date.now() > end) throw new Error(`等了 ${ms / 1000} 秒还没${what}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  client.connect();
  try {
    await wait(() => client.link === 'online', '连上服务端');
    await wait(() => client.idle, '处理完');
    for (const key of expandKeys(values.keys ?? '')) {
      const sleep = /^<sleep:(\d+)>$/.exec(key);
      if (sleep) await new Promise((r) => setTimeout(r, Number(sleep[1])));
      else if (key === '<app>') client.switchApp();
      else client.key(key);
      await wait(() => client.idle, `处理完 ${key}`);
    }
    for (const q of values.query) {
      client.query(q);
      await wait(() => client.idle, `查完 ${q}`);
    }
    console.log(`文档：${JSON.stringify(client.doc)}`);
    file?.write(client.app.pasted ? '文档：里面有粘贴的内容，不写出来' : `文档：${JSON.stringify(client.doc)}`);
  } finally {
    client.stop();
  }
}

try {
  await main();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
