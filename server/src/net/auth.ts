// 密码（docs/architecture.md 第 7 节）：单用户一个密码，服务端第一次启动时设定，user.db 只存 scrypt 哈希，
// 比较时用定长比较（沿用 v1 的 server.js）。连续输错会暂时拒绝这个来源的连接（设计选择）。

import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

import type { UserStore } from '../learn/store.ts';

const SETTING_KEY = 'password_hash';
const KEY_LEN = 32;

/** 密码最短几个字符。 */
export const MIN_PASSWORD_LENGTH = 4;

/** 生成存进库里的哈希：`盐:哈希`，都是十六进制（和 v1 同一格式）。 */
export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(password, salt, KEY_LEN).toString('hex')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(':');
  if (!password || !salt || !hash) return false;
  const derived = scryptSync(password, salt, KEY_LEN);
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

/** 设定（或改）密码，只把哈希写进 user.db。 */
export function setPassword(store: UserStore, password: string): void {
  if (Array.from(password).length < MIN_PASSWORD_LENGTH) throw new RangeError(`密码至少 ${MIN_PASSWORD_LENGTH} 个字符`);
  store.setSetting(SETTING_KEY, hashPassword(password));
}

/** 和库里的哈希比；还没设密码时一律不通过。 */
export function checkPassword(store: UserStore, password: string): boolean {
  const stored = store.setting(SETTING_KEY);
  return stored !== undefined && verifyPassword(password, stored);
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
