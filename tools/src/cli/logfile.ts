// 命令行模拟客户端的日志文件（2026-12-21 Lenic 定：调试日志写文件）：每行前面加本地时间，
// 默认写在数据目录的 logs/cli.log，满了就轮换（cli.log → cli.log.1 → … 最多留 keep 个旧文件）。
//
// 日志里有打的字和上屏的文字，所以目录只给自己读写（0700），文件 0600。
// 写失败（磁盘满、没权限）时不影响打字，只停止写文件、报一次原因。

import { appendFileSync, chmodSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { defaultDataDir } from '../../../server/src/data-dir.ts';

/** 单个日志文件写到多大就轮换（字节）。 */
export const DEFAULT_LOG_MAX_BYTES = 5 * 1024 * 1024;
/** 轮换后最多留几个旧文件。 */
export const DEFAULT_LOG_KEEP = 3;

/** 默认日志文件：数据目录下的 logs/cli.log。 */
export function defaultLogFile(home?: string): string {
  return join(defaultDataDir(home), 'logs', 'cli.log');
}

/** 本地时间，精确到毫秒：2026-12-21 19:30:01.123 */
export function timestamp(d: Date): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

export interface LogFileOptions {
  maxBytes?: number;
  keep?: number;
  /** 测试用 */
  now?: () => Date;
  /** 写失败时报一次原因 */
  onError?: (message: string) => void;
}

export class LogFile {
  readonly path: string;
  private readonly maxBytes: number;
  private readonly keep: number;
  private readonly now: () => Date;
  private readonly onError: (message: string) => void;
  private size: number;
  private broken = false;

  constructor(path: string, opts: LogFileOptions = {}) {
    this.path = path;
    this.maxBytes = opts.maxBytes ?? DEFAULT_LOG_MAX_BYTES;
    this.keep = opts.keep ?? DEFAULT_LOG_KEEP;
    this.now = opts.now ?? (() => new Date());
    this.onError = opts.onError ?? (() => {});
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.size = existsSync(path) ? statSync(path).size : 0;
  }

  /** 写一行：前面加时间，换行符写成 ⏎，免得一条日志拆成几行。 */
  write(line: string): void {
    if (this.broken) return;
    const text = `${timestamp(this.now())} ${line.replace(/\r?\n/g, '⏎')}\n`;
    const bytes = Buffer.byteLength(text);
    try {
      if (this.size > 0 && this.size + bytes > this.maxBytes) this.rotate();
      const fresh = this.size === 0;
      appendFileSync(this.path, text, { mode: 0o600 });
      if (fresh) chmodSync(this.path, 0o600);
      this.size += bytes;
    } catch (err) {
      this.broken = true;
      this.onError(`日志文件 ${this.path} 写不进去，不再写：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** cli.log.(keep-1) → cli.log.keep（最旧的删掉）… cli.log → cli.log.1。 */
  private rotate(): void {
    rmSync(`${this.path}.${this.keep}`, { force: true });
    for (let i = this.keep - 1; i >= 1; i--) {
      if (existsSync(`${this.path}.${i}`)) renameSync(`${this.path}.${i}`, `${this.path}.${i + 1}`);
    }
    if (this.keep >= 1) renameSync(this.path, `${this.path}.1`);
    else rmSync(this.path, { force: true });
    this.size = 0;
  }
}
