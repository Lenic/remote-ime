// 学习结果批量写库和每日备份的安排（docs/architecture.md 第 1 节：RxJS 只用在连接层和外围）。
//
//   写库  学习只改内存（UserStore），改动之后最多等 flushDelayMs 写一次库，一次写一批
//   备份  启动时马上、之后每隔 checkEveryMs 看一次：今天还没备份就备份一份，再清掉过期的
//         （按“今天有没有”判断，电脑睡眠跨了天，醒来后的第一次检查就会补上）
//
// 关闭时先取消订阅，再 store.close()，close 会把最后一批改动写进库。

import type { Retention } from './backup.ts';
import type { UserStore } from './store.ts';

import { auditTime, Observable, Subscription, timer } from 'rxjs';

import { dailyBackup } from './backup.ts';

export interface PersistOptions {
  /** 备份目录，默认在数据目录下的 backups/ */
  backupDir: string;
  /** 改动后多久写库，默认 1 秒 */
  flushDelayMs?: number;
  /** 多久检查一次今天备份过没有，默认 1 小时 */
  checkEveryMs?: number;
  /** 每次清旧备份时问一次留多少，默认留 30 天 */
  keep?: () => Retention | undefined;
  now?: () => Date;
  /** 写库或备份出错时调用（默认打到 stderr）；出错不会停掉后面的写库和备份 */
  onError?: (err: unknown, what: 'flush' | 'backup') => void;
}

export const DEFAULT_FLUSH_DELAY_MS = 1000;
export const DEFAULT_BACKUP_CHECK_MS = 60 * 60 * 1000;

/** store 的改动变成一个流。 */
export function storeChanges(store: UserStore): Observable<void> {
  return new Observable<void>((sub) => store.onChange(() => sub.next()));
}

/** 开始自动写库和每日备份；返回的 Subscription 取消订阅即停止。 */
export function startPersistence(store: UserStore, opts: PersistOptions): Subscription {
  const now = opts.now ?? (() => new Date());
  const onError =
    opts.onError ??
    ((err, what) => console.error(`[remote-ime] ${what === 'flush' ? '写用户数据' : '备份用户数据'}出错：`, err));
  const run = (what: 'flush' | 'backup', fn: () => void) => {
    try {
      fn();
    } catch (err) {
      onError(err, what);
    }
  };
  const sub = new Subscription();
  sub.add(
    storeChanges(store)
      .pipe(auditTime(opts.flushDelayMs ?? DEFAULT_FLUSH_DELAY_MS))
      .subscribe(() => run('flush', () => store.flush())),
  );
  const backup = () => run('backup', () => dailyBackup(store, opts.backupDir, now(), opts.keep?.()));
  backup(); // 启动时马上看一次
  const every = opts.checkEveryMs ?? DEFAULT_BACKUP_CHECK_MS;
  sub.add(timer(every, every).subscribe(backup));
  return sub;
}
