// 每日备份、导出和导入（docs/requirements.md 第 10 节，docs/architecture.md 第 8 节）。
//
//   备份  数据目录下 backups/user-YYYY-MM-DD.db，用 SQLite 的 VACUUM INTO 生成完整拷贝；
//         一天一份，默认保留 30 天（设计选择）；R2 上有最近的备份时（server/src/cloud/）只留最近 3 份
//   导出  整份用户数据转成 JSON，设置页一键下载：用户词、搭配、隐藏词、每个应用的设置、配置；
//         记下的网站要另外勾上才带；密码的哈希不带
//   导入  先备份当前数据，再用导入的内容整份替换（已定）；文件里没有的那几类不动
//
// 什么时候备份由 persist.ts 安排；这里全是普通的同步函数。

import type { AppMode, AppRow, HiddenWord, UserData, UserPair, UserSettings, UserStore, UserWord } from './store.ts';

import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { EN_PINYIN } from './english.ts';
import { APP_MODES } from './store.ts';

/** 备份默认保留几天（architecture 第 9 节）。 */
export const DEFAULT_BACKUP_KEEP_DAYS = 30;

/** R2 上有最近的备份时，本机留最近几份每日备份（2026-12-23 Lenic 定）。 */
export const LOCAL_KEEP_WITH_CLOUD = 3;

/** 本机的备份留多少：按天数，或者按每日备份的份数。 */
export type Retention = { days: number } | { count: number };

/** 导出文件的格式版本。1 只有 words、pairs、hidden；2 加上 apps、config 和可选的 sites。 */
export const EXPORT_FORMAT = 'remote-ime-user';
export const EXPORT_VERSION = 2;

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

/**
 * 删掉不留的备份，返回删掉的文件。日期看文件名。按份数留时只数每日备份；导入前自动做的不占份数，
 * 和同一天的每日备份一起留、一起清：一天里恢复了几次，也不会把第一次恢复前的那份挤掉。
 */
export function pruneBackups(dir: string, now: Date, keep: Retention = { days: DEFAULT_BACKUP_KEEP_DAYS }): string[] {
  if (!existsSync(dir)) return [];
  const all = readdirSync(dir).flatMap((name) => {
    const m = BACKUP_NAME.exec(name);
    return m ? [{ name, date: m[1]!, daily: !m[2] }] : [];
  });
  /** 比这天早的不留 */
  const limit =
    'days' in keep
      ? localDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - keep.days))
      : (all
          .filter((f) => f.daily)
          .map((f) => f.date)
          .sort()
          .reverse()[keep.count - 1] ?? '');
  const old = all
    .filter((f) => f.date < limit)
    .map((f) => f.name)
    .sort();
  for (const name of old) rmSync(join(dir, name), { force: true });
  return old;
}

/** 每日备份一次：今天还没备份就做一份，再清掉不留的。返回新备份的文件，没做时是 null。 */
export function dailyBackup(store: UserStore, dir: string, now: Date, keep?: Retention): string | null {
  const file = backupNow(store, dir, now, true);
  pruneBackups(dir, now, keep);
  return file;
}

// ---------- 导出、导入 ----------

export interface ExportFile extends UserData, UserSettings {
  format: typeof EXPORT_FORMAT;
  version: number;
  exportedAt: string;
}

/** 从导出文件里读出来的数据；apps、sites、config 在文件里没有时就没有。 */
export type ImportData = UserData & UserSettings;

/**
 * 整份用户数据转成 JSON 对象。config 是存着的配置（只有改过的项）；
 * sites 为真才带上记下的网站：那份名单算半份浏览记录。密码的哈希从来不带。
 */
export function exportUserData(
  store: UserStore,
  now: Date,
  opts: { config?: Record<string, unknown>; sites?: boolean } = {},
): ExportFile {
  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: now.toISOString(),
    ...store.snapshot(),
    apps: store.apps(),
    config: opts.config ?? {},
    ...(opts.sites ? { sites: store.sites() } : {}),
  };
}

const wrong = (what: string, should: string) => new TypeError(`导入文件里的${what}应是${should}`);

/** 非空、不太长、没有控制字符的字符串：制表符混进来会弄乱内存里的键。 */
function str(v: unknown, what: string): string {
  if (typeof v !== 'string' || v === '' || v.length > 256) throw wrong(what, '非空字符串，最多 256 个字符');
  if (/\p{Cc}/u.test(v)) throw wrong(what, '看得见的字符，不能有换行、制表符');
  return v;
}

function int(v: unknown, what: string): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw wrong(what, '非负整数');
  return v;
}

function list(v: unknown, what: string): Record<string, unknown>[] {
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'object' || x === null)) throw wrong(` ${what} `, '对象的列表');
  return v;
}

/** 读音和词：中文词一个字一个音节，对不上的放进词库会让解码出错；英文词的读音是 EN_PINYIN。 */
function reading(row: Record<string, unknown>): { pinyin: string; text: string } {
  const pinyin = str(row.pinyin, '读音');
  const text = str(row.text, '词');
  if (pinyin !== EN_PINYIN) {
    if (!/^[a-z]+(?: [a-z]+)*$/.test(pinyin)) throw wrong('读音', '空格分开的全拼');
    if (pinyin.split(' ').length !== Array.from(text).length) throw wrong('读音', '一个字一个音节');
  }
  return { pinyin, text };
}

function modeRow(row: Record<string, unknown>, what: string): AppRow {
  const { mode, last, name } = row;
  if (!(APP_MODES as readonly unknown[]).includes(mode)) throw wrong(`${what}的 mode `, APP_MODES.join('、') + ' 之一');
  if (last !== 'zh' && last !== 'en' && last !== null) throw wrong(`${what}的 last `, 'zh、en 或 null');
  return {
    id: str(row.id, `${what}的 id `),
    mode: mode as AppMode,
    last,
    ...(name === undefined ? {} : { name: str(name, `${what}的名字`) }),
  };
}

/** 检查导入文件的格式，返回整理好的数据；格式不对时抛 TypeError，不动现有数据。 */
export function parseExport(json: unknown): ImportData {
  const f = json as Partial<Record<keyof ExportFile, unknown>> | null;
  if (!f || typeof f !== 'object' || f.format !== EXPORT_FORMAT)
    throw new TypeError('不是 remote-ime 的用户数据导出文件');
  if (f.version !== 1 && f.version !== EXPORT_VERSION) {
    throw new TypeError(`导出文件的版本是 ${String(f.version)}，这个服务端只认到 ${EXPORT_VERSION}：先更新服务端`);
  }
  const words: UserWord[] = list(f.words, 'words').map((w) => ({
    ...reading(w),
    count: int(w.count, '次数'),
    last: int(w.last, '时间'),
    made: w.made === true,
  }));
  const pairs: UserPair[] = list(f.pairs, 'pairs').map((p) => ({
    prev: str(p.prev, '前词'),
    next: str(p.next, '后词'),
    count: int(p.count, '次数'),
    last: int(p.last, '时间'),
  }));
  const hidden: HiddenWord[] = list(f.hidden, 'hidden').map(reading);
  const out: ImportData = { words, pairs, hidden };
  if (f.apps !== undefined) out.apps = list(f.apps, 'apps').map((a) => modeRow(a, '应用'));
  if (f.sites !== undefined) out.sites = list(f.sites, 'sites').map((a) => modeRow(a, '网站'));
  if (f.config !== undefined) {
    if (typeof f.config !== 'object' || f.config === null || Array.isArray(f.config))
      throw wrong(' config ', '一个对象');
    out.config = f.config as Record<string, unknown>;
  }
  return out;
}

/**
 * 导入：先备份当前数据，再整份替换。返回导入前的备份文件；备份没做成就抛错，什么都不改。
 * data 来自 parseExport。配置写进了 user.db，调用方要让 ConfigStore 重读。
 */
export function importUserData(store: UserStore, data: ImportData, backupDir: string, now: Date): string {
  const file = backupNow(store, backupDir, now, false)!;
  store.replaceAll(data);
  return file;
}
