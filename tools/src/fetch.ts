// 按清单下载文件并校验 SHA-256（docs/architecture.md 第 8 节）。
// 已有且哈希对得上的文件不重下；下载先写 `.part`，校验通过才改名，失败时删掉，不留半截文件。

import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import type { DataFile } from './wanxiang.ts';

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

/** 检查目录里的文件是否和清单一致；返回对不上的文件名（缺失或哈希不同）。 */
export async function checkFiles(files: readonly DataFile[], dir: string): Promise<string[]> {
  const bad: string[] = [];
  for (const f of files) {
    if ((await sha256File(join(dir, f.name))) !== f.sha256) bad.push(f.name);
  }
  return bad;
}

export async function fetchFiles(files: readonly DataFile[], dir: string, opts: FetchOptions = {}): Promise<FetchResult> {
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
    if (existing !== null) log(`${f.name} 和固定版本不一致，重新下载`);

    log(`下载 ${f.name}（${formatSize(f.size)}）`);
    const part = dest + '.part';
    try {
      const res = await doFetch(f.url);
      if (!res.ok || !res.body) throw new Error(`${f.url}：HTTP ${res.status}`);
      const hash = createHash('sha256');
      let bytes = 0;
      let nextReport = 0.25;
      const tap = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          hash.update(chunk);
          bytes += chunk.length;
          // 大文件每过四分之一报一次进度
          if (f.size > 50 << 20 && bytes >= f.size * nextReport) {
            log(`  ${f.name} ${Math.round(nextReport * 100)}%`);
            nextReport += 0.25;
          }
          cb(null, chunk);
        },
      });
      await pipeline(Readable.fromWeb(res.body), tap, createWriteStream(part));
      const got = hash.digest('hex');
      if (bytes !== f.size || got !== f.sha256) {
        throw new Error(
          `${f.name} 和固定版本不一致：期望 ${f.size} 字节、SHA-256 ${f.sha256}，下载到 ${bytes} 字节、${got}。` +
            '上游可能换了文件，需要在 tools/src/wanxiang.ts 里确认后更新版本。',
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

export function formatSize(bytes: number): string {
  if (bytes >= 1 << 20) return `${(bytes / (1 << 20)).toFixed(1)} MB`;
  if (bytes >= 1 << 10) return `${(bytes / (1 << 10)).toFixed(1)} KB`;
  return `${bytes} B`;
}
