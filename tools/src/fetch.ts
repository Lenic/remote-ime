// 按清单下载文件并校验 SHA-256（docs/architecture.md 第 8 节）。
// 已有且哈希对得上的文件不重下；下载先写 `.part`，校验通过才改名，失败时删掉，不留半截文件。
// 上游会在同一个地址换掉的文件（语法模型）和固定版本不一致时，检查过能用就收下。

import type { DataFile } from './wanxiang.ts';

import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export interface FetchOptions {
  /** 换掉全局 fetch，测试用。 */
  fetch?: typeof fetch;
  log?: (msg: string) => void;
}

/** 和固定版本不一致、但检查过能用的文件。 */
export interface ChangedFile {
  name: string;
  sha256: string;
}

export interface FetchResult {
  downloaded: string[];
  kept: string[];
  /** 上游换过的文件：这次下载的和以前收下的都算，也同时在 downloaded 或 kept 里 */
  changed: ChangedFile[];
}

/** 文件的 SHA-256（十六进制）；文件不存在返回 null。 */
export async function sha256File(path: string): Promise<string | null> {
  try {
    await stat(path);
  } catch {
    return null;
  }
  const h = createHash('sha256');
  await pipeline(createReadStream(path), h);
  return h.digest('hex');
}

/** 收下和固定版本不一致的文件时，把它的 SHA-256 记在旁边（`sha256sum` 的格式），以后才分得清是没动过还是坏了。 */
const recordPath = (dest: string): string => `${dest}.sha256`;

async function recordedSha256(dest: string): Promise<string | null> {
  try {
    return (await readFile(recordPath(dest), 'utf8')).trim().split(/\s+/)[0] ?? null;
  } catch {
    return null;
  }
}

type FileState = 'ok' | 'changed' | 'missing' | 'bad';

/** 硬盘上的文件能不能接着用。ok：是固定版本，或以前固定过的；changed：以前检查过、收下的，没再变过。 */
async function inspect(f: DataFile, dir: string): Promise<{ state: FileState; sha256: string | null }> {
  const dest = join(dir, f.name);
  const sha256 = await sha256File(dest);
  if (sha256 === null) return { state: 'missing', sha256 };
  if (sha256 === f.sha256 || f.olderSha256?.includes(sha256)) return { state: 'ok', sha256 };
  if (f.acceptChanged && sha256 === (await recordedSha256(dest))) return { state: 'changed', sha256 };
  return { state: 'bad', sha256 };
}

/** 检查目录里的文件能不能用；返回要重下的文件名（缺失或内容不对）。 */
export async function checkFiles(files: readonly DataFile[], dir: string): Promise<string[]> {
  const bad: string[] = [];
  for (const f of files) {
    const { state } = await inspect(f, dir);
    if (state === 'missing' || state === 'bad') bad.push(f.name);
  }
  return bad;
}

export async function fetchFiles(
  files: readonly DataFile[],
  dir: string,
  opts: FetchOptions = {},
): Promise<FetchResult> {
  const doFetch = opts.fetch ?? fetch;
  const log = opts.log ?? (() => {});
  await mkdir(dir, { recursive: true });
  const result: FetchResult = { downloaded: [], kept: [], changed: [] };

  for (const f of files) {
    const dest = join(dir, f.name);
    const existing = await inspect(f, dir);
    if (existing.state === 'ok' || existing.state === 'changed') {
      log(`已有 ${f.name}`);
      result.kept.push(f.name);
      if (existing.state === 'changed') result.changed.push({ name: f.name, sha256: existing.sha256! });
      continue;
    }
    if (existing.state === 'bad') log(`${f.name} 的内容不对，重新下载`);

    log(`下载 ${f.name}（${formatSize(f.size)}）`);
    const part = dest + '.part';
    try {
      const got = await download(f, part, doFetch, log);
      const pinned = got.bytes === f.size && got.sha256 === f.sha256;
      if (!pinned) acceptOrThrow(f, part, got);
      await rename(part, dest);
      if (pinned) {
        await rm(recordPath(dest), { force: true });
      } else {
        await writeFile(recordPath(dest), `${got.sha256}  ${f.name}\n`);
        result.changed.push({ name: f.name, sha256: got.sha256 });
      }
    } catch (err) {
      await rm(part, { force: true });
      throw err;
    }
    result.downloaded.push(f.name);
  }
  return result;
}

interface Downloaded {
  bytes: number;
  sha256: string;
}

/** 下载到 part，边写边算哈希。连不上、HTTP 出错、下到一半断了都抛错，说明是哪个文件。 */
async function download(
  f: DataFile,
  part: string,
  doFetch: typeof fetch,
  log: (msg: string) => void,
): Promise<Downloaded> {
  const hash = createHash('sha256');
  let bytes = 0;
  try {
    const res = await doFetch(f.url);
    if (!res.ok || !res.body) {
      const gone = res.status === 404 ? '，上游可能删了或挪了这个文件' : '';
      throw new Error(`HTTP ${res.status}${gone}`);
    }
    let nextReport = 0.25;
    const tap = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        hash.update(chunk);
        bytes += chunk.length;
        // 大文件每过四分之一报一次进度；上游换过的文件可能比固定的大，最多报到 100%
        if (f.size > 50 << 20 && nextReport <= 1 && bytes >= f.size * nextReport) {
          log(`  ${f.name} ${Math.round(nextReport * 100)}%`);
          nextReport += 0.25;
        }
        cb(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(res.body), tap, createWriteStream(part));
  } catch (err) {
    throw new Error(`下载 ${f.name} 没成功：${reason(err)}。\n  地址：${f.url}`, { cause: err });
  }
  return { bytes, sha256: hash.digest('hex') };
}

/** 和固定版本不一致：上游会原地换掉的文件，检查过能用就收下，别的一律报错。 */
function acceptOrThrow(f: DataFile, part: string, got: Downloaded): void {
  const diff = `期望 ${f.size} 字节、SHA-256 ${f.sha256}，下载到 ${got.bytes} 字节、${got.sha256}`;
  if (!f.acceptChanged) {
    throw new Error(
      `${f.name} 和固定版本不一致：${diff}。\n  这个地址的内容不该变，多半是没下全，或者中间的代理换了内容。`,
    );
  }
  try {
    f.acceptChanged(part);
  } catch (err) {
    throw new Error(
      `${f.name} 和固定版本不一致，而且不能用：${reason(err)}。\n  ${diff}。\n` +
        '  可能是没下全或中间的代理换了内容，也可能是上游改了格式。再跑一次还这样，就要改 tools/src/wanxiang.ts 和读取它的代码。',
      { cause: err },
    );
  }
}

/** 错误的原因；Node 的 fetch 把真正的原因放在 cause 里（“fetch failed”本身什么也没说）。 */
function reason(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  return err.cause ? `${err.message}（${reason(err.cause)}）` : err.message;
}

export function formatSize(bytes: number): string {
  if (bytes >= 1 << 20) return `${(bytes / (1 << 20)).toFixed(1)} MB`;
  if (bytes >= 1 << 10) return `${(bytes / (1 << 10)).toFixed(1)} KB`;
  return `${bytes} B`;
}
