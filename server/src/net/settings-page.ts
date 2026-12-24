// 设置页的构建产物（docs/architecture.md 3.3）：源码是 server/web/ 下的 React + TypeScript，要先由 Vite 打包。
//
// 产物放在 server/web/dist/<源码的哈希>/，不进 git。源码没变就直接用上次的，变了才重新构建，
// 所以 pnpm server 之外不用再记一条命令。读进内存以后就不再碰磁盘：git pull 之后还没重启的服务端
// 照发启动时的那一整套，不会新旧掺着发，变成一片空白。
//
// 构建在另一个进程里跑：打包工具占的内存用完就还，出了错也不影响输入法。

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify, stripVTControlCharacters } from 'node:util';

/** 一个能发给浏览器的文件。 */
export interface PageFile {
  type: string;
  body: Buffer;
}

/** 设置页的全部文件：/web/ 后面的名字 → 内容。服务端只发这里面有的。 */
export type PageFiles = ReadonlyMap<string, PageFile>;

const WEB_DIR = fileURLToPath(new URL('../../web/', import.meta.url));
const DIST_DIR = join(WEB_DIR, 'dist');

/** 会影响结果、但不在 server/web/ 里的文件：依赖的版本和公用的 TypeScript 设置。 */
const SHARED_INPUTS = ['pnpm-lock.yaml', 'tsconfig.base.json'].map((f) => join(WEB_DIR, '../..', f));

/** server/web/ 里和设置页无关的：产物、依赖、说明，和不打包的候选条。编辑器留下的临时文件也不算。 */
const NOT_INPUTS = /^(dist|node_modules|skins|README\.md|bar.*)$|^[.#]|~$/;

const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

/** 构建最多等多久；平时不到一秒。 */
const BUILD_TIMEOUT_MS = 120_000;

/** 上次留下的产物过多久清掉。刚做好的不动：可能是同时启动的另一个服务端正要用。 */
const KEEP_OLD_MS = 3600_000;

/** 一个目录下的全部文件，按名字排好。 */
function filesIn(dir: string, skip?: RegExp): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => !skip?.test(e.name))
    .flatMap((e) => (e.isDirectory() ? filesIn(join(dir, e.name), skip) : e.isFile() ? [join(dir, e.name)] : []))
    .sort();
}

/** 设置页源码的哈希：哪个文件变了、多了、少了，结果都不一样。 */
function sourceHash(): string {
  const hash = createHash('sha256');
  for (const file of [...filesIn(WEB_DIR, NOT_INPUTS), ...SHARED_INPUTS.filter((f) => existsSync(f))]) {
    const body = readFileSync(file);
    hash.update(`${relative(WEB_DIR, file)} ${body.length}\n`).update(body);
  }
  return hash.digest('hex').slice(0, 12);
}

/** 用 Vite 构建到 dir；失败时抛错，说明原因。 */
async function build(dir: string): Promise<void> {
  let vite: string;
  try {
    vite = createRequire(join(WEB_DIR, 'package.json')).resolve('vite/package.json');
  } catch {
    throw new Error('构建要用的依赖还没有装，先在仓库里跑一次 pnpm install');
  }
  // 先放在旁边，全部写好了再改名：dir 在，里面就一定是完整的
  const temp = join(DIST_DIR, `building-${process.pid}`);
  mkdirSync(DIST_DIR, { recursive: true });
  try {
    await promisify(execFile)(
      process.execPath,
      [
        join(dirname(vite), 'bin/vite.js'),
        'build',
        ...['--outDir', temp, '--emptyOutDir', '--logLevel', 'error'],
        // Vite 默认不让同一个项目同时构建两次，怕写到一起。这里各写各的目录，两个服务端同时启动也不冲突
        '--bypass-lock',
      ],
      {
        cwd: WEB_DIR,
        env: { ...process.env, NODE_ENV: 'production', NO_COLOR: '1' },
        timeout: BUILD_TIMEOUT_MS,
      },
    );
    renameSync(temp, dir);
  } catch (err) {
    rmSync(temp, { recursive: true, force: true });
    if (existsSync(dir)) return; // 同时启动的另一个服务端先做好了，用它的
    const { killed, stderr } = err as { killed?: boolean; stderr?: string };
    if (killed) throw new Error(`构建了 ${BUILD_TIMEOUT_MS / 1000} 秒还没有结束`, { cause: err });
    const why = stripVTControlCharacters(stderr ?? '').trim() || (err instanceof Error ? err.message : String(err));
    throw new Error(`${why}\n\n刚更新过代码的话，先在仓库里跑一次 pnpm install`, { cause: err });
  }
  for (const name of readdirSync(DIST_DIR)) {
    const old = join(DIST_DIR, name);
    const made = statSync(old, { throwIfNoEntry: false })?.mtimeMs;
    if (old !== dir && made !== undefined && made < Date.now() - KEEP_OLD_MS)
      rmSync(old, { recursive: true, force: true });
  }
}

function read(dir: string): PageFiles {
  return new Map(
    filesIn(dir).map((file) => {
      const name = relative(dir, file).replaceAll(sep, '/');
      const type = TYPES[extname(file)];
      if (!type) throw new Error(`不知道 ${name} 该按什么类型发：在 server/src/net/settings-page.ts 的 TYPES 里加上`);
      return [name, { type, body: readFileSync(file) }];
    }),
  );
}

/** 取设置页的文件：源码变了先构建，没变就用上次的；只有真的要构建时才往 log 里写。 */
export async function buildSettingsPage(log: (line: string) => void): Promise<PageFiles> {
  const dir = join(DIST_DIR, sourceHash());
  if (!existsSync(dir)) {
    const t = performance.now();
    log('正在构建设置页……（输入法已经能用）');
    await build(dir);
    log(`设置页构建好了，用了 ${((performance.now() - t) / 1000).toFixed(1)} 秒`);
  }
  return read(dir);
}
