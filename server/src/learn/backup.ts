// 每日备份、导出和导入（docs/requirements.md 第 10 节，docs/architecture.md 第 8 节）。
//
//   备份  数据目录下 backups/user-YYYY-MM-DD.db，用 SQLite 的 VACUUM INTO 生成完整拷贝；
//         一天一份，默认保留 30 天（设计选择）
//   导出  整份用户数据转成 JSON（设置页一键下载在第 4 步做，这里先把格式和函数定下来）
//   导入  先备份当前数据，再用导入的内容整份替换（已定）
//
// 什么时候备份由 persist.ts 安排；这里全是普通的同步函数。

import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import type { HiddenWord, UserData, UserPair, UserStore, UserWord } from './store.ts';

/** 备份默认保留几天（architecture 第 9 节）。 */
export const DEFAULT_BACKUP_KEEP_DAYS = 30;

/** 导出文件的格式版本。 */
export const EXPORT_FORMAT = 'remote-ime-user';
export const EXPORT_VERSION = 1;

const BACKUP_NAME = /^user-(\d{4}-\d{2}-\d{2})(?:-(\d+))?\.db$/;

/** 本地时区的日期 YYYY-MM-DD。 */
export function localDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function backupFile(dir: string, date: string, n = 0): string {
  return join(dir, n ? `user-${date}-${n}.db` : `user-${date}.db`);
}

/** 今天的每日备份做过没有。 */
export function hasBackup(dir: string, date: string): boolean {
  return existsSync(backupFile(dir, date));
}

/**
 * 做一份备份。daily 为真时是每日备份：今天已经有了就不再做，返回 null。
 * 不是每日备份时（比如导入前），文件名后面加序号，不覆盖已有的。
 */
export function backupNow(store: UserStore, dir: string, now: Date, daily = true): string | null {
  const date = localDate(now);
  if (daily) {
    if (hasBackup(dir, date)) return null;
    const file = backupFile(dir, date);
    store.backupTo(file);
    return file;
  }
  let n = 1;
  while (existsSync(backupFile(dir, date, n))) n++;
  const file = backupFile(dir, date, n);
  store.backupTo(file);
  return file;
}

/** 删掉超过 keepDays 天的备份（按文件名里的日期算），返回删掉的文件。 */
export function pruneBackups(dir: string, now: Date, keepDays = DEFAULT_BACKUP_KEEP_DAYS): string[] {
  if (!existsSync(dir)) return [];
  const cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate() - keepDays);
  const limit = localDate(cutoff);
  const removed: string[] = [];
  for (const name of readdirSync(dir)) {
    const m = BACKUP_NAME.exec(name);
    if (!m || m[1]! >= limit) continue;
    rmSync(join(dir, name), { force: true });
    removed.push(name);
  }
  return removed.sort();
}

/** 每日备份一次：今天还没备份就做一份，再清掉过期的。返回新备份的文件，没做时是 null。 */
export function dailyBackup(store: UserStore, dir: string, now: Date, keepDays = DEFAULT_BACKUP_KEEP_DAYS): string | null {
  const file = backupNow(store, dir, now, true);
  pruneBackups(dir, now, keepDays);
  return file;
}

// ---------- 导出、导入 ----------

export interface ExportFile extends UserData {
  format: typeof EXPORT_FORMAT;
  version: number;
  exportedAt: string;
}

/** 整份用户数据转成 JSON 对象（以后加上每个应用的设置和配置；不含密码哈希）。 */
export function exportUserData(store: UserStore, now: Date): ExportFile {
  return { format: EXPORT_FORMAT, version: EXPORT_VERSION, exportedAt: now.toISOString(), ...store.snapshot() };
}

function str(v: unknown, what: string): string {
  if (typeof v !== 'string' || v === '') throw new TypeError(`导入文件里的${what}应是非空字符串`);
  return v;
}

function int(v: unknown, what: string): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new TypeError(`导入文件里的${what}应是非负整数`);
  return v;
}

/** 检查导入文件的格式，返回整理好的数据；格式不对时抛错，不动现有数据。 */
export function parseExport(json: unknown): UserData {
  const f = json as Partial<ExportFile> | null;
  if (!f || typeof f !== 'object' || f.format !== EXPORT_FORMAT) throw new TypeError('不是 remote-ime 的用户数据导出文件');
  if (f.version !== EXPORT_VERSION) throw new TypeError(`导出文件的版本是 ${String(f.version)}，这个版本只认 ${EXPORT_VERSION}`);
  if (!Array.isArray(f.words) || !Array.isArray(f.pairs) || !Array.isArray(f.hidden)) throw new TypeError('导入文件缺少 words、pairs 或 hidden');
  const words: UserWord[] = f.words.map((w) => ({
    pinyin: str(w.pinyin, '读音'), text: str(w.text, '词'), count: int(w.count, '次数'), last: int(w.last, '时间'), made: w.made === true,
  }));
  const pairs: UserPair[] = f.pairs.map((p) => ({
    prev: str(p.prev, '前词'), next: str(p.next, '后词'), count: int(p.count, '次数'), last: int(p.last, '时间'),
  }));
  const hidden: HiddenWord[] = f.hidden.map((h) => ({ pinyin: str(h.pinyin, '读音'), text: str(h.text, '词') }));
  return { words, pairs, hidden };
}

/** 导入：先检查格式，再备份当前数据，最后整份替换。返回导入前的备份文件。 */
export function importUserData(store: UserStore, json: unknown, backupDir: string, now: Date): string {
  const data = parseExport(json);
  const file = backupNow(store, backupDir, now, false)!;
  store.replaceAll(data);
  return file;
}
