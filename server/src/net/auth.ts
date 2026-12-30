// 密码（docs/architecture.md 第 7 节）：单用户一个密码，服务端第一次启动时设定，user.db 只存 scrypt 哈希，
// 比较时用定长比较。连续输错会暂时拒绝这个来源的连接（设计选择）。
// 核对一次要算几十毫秒，放在别的线程里算，一次只算一个：有人在试密码时，打字不会跟着卡。

import type { UserStore } from '../learn/store.ts';

import { randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const SETTING_KEY = 'password_hash';
/** 够长的密码，把它的哈希在这里再存一次：库里只有哈希，看不出密码多长。 */
const LONG_KEY = 'password_long';
const KEY_LEN = 32;

const deriveKey = promisify<string, string, number, Buffer>(scrypt);

/** 密码最短几个字符。 */
export const MIN_PASSWORD_LENGTH = 4;

/** 开了局域网连接，密码最短几个字符：别的设备也碰得到登录口，短的试得出来。 */
export const MIN_REMOTE_PASSWORD_LENGTH = 12;

/** 生成存进库里的哈希：`盐:哈希`，都是十六进制。 */
export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(password, salt, KEY_LEN).toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt, hash] = stored.split(':');
  if (!password || !salt || !hash) return false;
  const derived = await deriveKey(password, salt, KEY_LEN);
  const expected = Buffer.from(hash, 'hex');
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

export function hasPassword(store: UserStore): boolean {
  return passwordHash(store) !== undefined;
}

/** 库里现在的哈希：改了密码它就变（设置页的登录据此作废）。 */
export function passwordHash(store: UserStore): string | undefined {
  return store.setting(SETTING_KEY);
}

/** 现在的密码够不够长，能不能用在局域网连接上。以前的版本设的不知道多长，当成不够。 */
export function hasLongPassword(store: UserStore): boolean {
  const hash = passwordHash(store);
  return hash !== undefined && store.setting(LONG_KEY) === hash;
}

/** 设定（或改）密码，只把哈希写进 user.db。 */
export function setPassword(store: UserStore, password: string): void {
  const length = Array.from(password).length;
  if (length < MIN_PASSWORD_LENGTH) throw new RangeError(`密码至少 ${MIN_PASSWORD_LENGTH} 个字符`);
  const hash = hashPassword(password);
  store.setSetting(SETTING_KEY, hash);
  store.setSetting(LONG_KEY, length >= MIN_REMOTE_PASSWORD_LENGTH ? hash : undefined);
}

export interface LockoutOptions {
  /** 在 windowMs 里错几次就锁，默认 5 */
  maxFailures?: number;
  /** 统计错几次的时间窗，默认 1 分钟 */
  windowMs?: number;
  /** 锁多久，默认 1 分钟 */
  lockMs?: number;
  now?: () => number;
}

/**
 * 按来源（IP）记密码错了几次：1 分钟内错 5 次，这个来源 1 分钟内的连接一律拒绝（设计选择）。
 * 输对一次就清零。
 */
export class Lockout {
  private readonly max: number;
  private readonly windowMs: number;
  private readonly lockMs: number;
  private readonly now: () => number;
  private readonly failures = new Map<string, number[]>();
  private readonly lockedUntil = new Map<string, number>();

  constructor(opts: LockoutOptions = {}) {
    this.max = opts.maxFailures ?? 5;
    this.windowMs = opts.windowMs ?? 60_000;
    this.lockMs = opts.lockMs ?? 60_000;
    this.now = opts.now ?? Date.now;
  }

  isLocked(source: string): boolean {
    const until = this.lockedUntil.get(source);
    if (until === undefined) return false;
    if (this.now() < until) return true;
    this.lockedUntil.delete(source);
    return false;
  }

  /** 记一次输错；这次错完被锁了就返回 true。 */
  fail(source: string): boolean {
    const t = this.now();
    const recent = (this.failures.get(source) ?? []).filter((x) => t - x < this.windowMs);
    recent.push(t);
    if (recent.length >= this.max) {
      this.failures.delete(source);
      this.lockedUntil.set(source, t + this.lockMs);
      return true;
    }
    this.failures.set(source, recent);
    return false;
  }

  succeed(source: string): void {
    this.failures.delete(source);
  }
}

/** 核对的结果：对，错，错到这个来源被锁了，本来就锁着（这次没有核对）。 */
export type PasswordResult = 'ok' | 'wrong' | 'now-locked' | 'locked';

/** 同一个来源最多排几个等着核对的，再多就不收。 */
const MAX_WAITING = 20;

/**
 * 核对密码的地方，WebSocket 登录和设置页共用一个。一个一个来，轮到了再看一次锁没锁：
 * 同一个来源一下子发来很多个，也只试得了 Lockout 允许的那几次。
 */
export class PasswordGate {
  private readonly lockout: Lockout;
  private readonly waiting = new Map<string, number>();
  private last: Promise<unknown> = Promise.resolve();

  constructor(lockout: Lockout) {
    this.lockout = lockout;
  }

  isLocked(source: string): boolean {
    return this.lockout.isLocked(source);
  }

  /** stored 是库里的哈希；还没设密码时一律不通过。 */
  check(source: string, password: string, stored: string | undefined): Promise<PasswordResult> {
    const waiting = this.waiting.get(source) ?? 0;
    if (waiting >= MAX_WAITING) return Promise.resolve('locked');
    this.waiting.set(source, waiting + 1);
    const result = this.last.then(() => this.run(source, password, stored));
    this.last = result.catch(() => {});
    return result;
  }

  private async run(source: string, password: string, stored: string | undefined): Promise<PasswordResult> {
    try {
      if (this.lockout.isLocked(source)) return 'locked';
      if (stored === undefined || !(await verifyPassword(password, stored)))
        return this.lockout.fail(source) ? 'now-locked' : 'wrong';
      this.lockout.succeed(source);
      return 'ok';
    } finally {
      const left = this.waiting.get(source)! - 1;
      if (left) this.waiting.set(source, left);
      else this.waiting.delete(source);
    }
  }
}
