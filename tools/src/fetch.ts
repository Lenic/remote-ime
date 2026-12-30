// 按清单下载文件并校验 SHA-256（docs/architecture.md 第 8 节）。
// 已有且哈希对得上的文件不重下；下载先写 `.part`，校验通过才改名，失败时删掉，不留半截文件。

import type { DataFile } from './wanxiang.ts';

import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export interface FetchOptions {
  /** 换掉全局 fetch，测试用。 */
  fetch?: typeof fetch;
  log?: (msg: string) => void;
}

export interface FetchResult {
  downloaded: string[];
  kept: string[];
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

/** 检查目录里的文件能不能用；返回要重下的文件名（缺失或内容不对）。 */
export async function checkFiles(files: readonly DataFile[], dir: string): Promise<string[]> {
  const bad: string[] = [];
  for (const f of files) if ((await sha256File(join(dir, f.name))) !== f.sha256) bad.push(f.name);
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
  const result: FetchResult = { downloaded: [], kept: [] };

  for (const f of files) {
    const dest = join(dir, f.name);
    const existing = await sha256File(dest);
    if (existing === f.sha256) {
      log(`已有 ${f.name}`);
      result.kept.push(f.name);
      continue;
    }
    if (existing !== null) log(`${f.name} 的内容不对，重新下载`);

    log(`下载 ${f.name}（${formatSize(f.size)}）`);
    const part = dest + '.part';
    try {
      const got = await download(f, part, doFetch, log);
      if (got.bytes !== f.size || got.sha256 !== f.sha256) {
        throw new Error(
          `${f.name} 和固定版本不一致：期望 ${f.size} 字节、SHA-256 ${f.sha256}，下载到 ${got.bytes} 字节、${got.sha256}。\n` +
            '  这个地址的内容不该变，多半是没下全，或者中间的代理换了内容。',
        );
      }
      await rename(part, dest);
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
        // 大文件每过四分之一报一次进度
        if (f.size > 40 << 20 && nextReport <= 1 && bytes >= f.size * nextReport) {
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
