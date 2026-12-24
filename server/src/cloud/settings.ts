// R2 的连接设置（docs/architecture.md 8.2）：存在数据目录的 cloud.json 里，只给自己读写。
// 里面有 R2 的密钥和加密口令，所以不放进 user.db，不进备份和导出，设置页的接口也不发回去。

import type { S3Target } from './s3.ts';

import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';

import { SALT_BYTES } from './crypt.ts';
import { readPrivate, writePrivate } from './files.ts';

export const CLOUD_FILE = 'cloud.json';

/** R2 上每台电脑默认留几份每日备份，和能填的范围。 */
export const DEFAULT_CLOUD_KEEP = 30;
export const CLOUD_KEEP_LIMITS = [3, 365] as const;

/** 口令最短几个字符：桶里的文件万一流出去，别人可以不停地猜。 */
export const MIN_PASSPHRASE_LENGTH = 12;

export interface CloudSettings extends S3Target {
  passphrase: string;
  /** 这台电脑加密用的盐，base64 */
  salt: string;
  keep: number;
  /** 和别的电脑合并词库 */
  merge: boolean;
}

/** 设置页填的；密钥和口令空着就沿用已经存着的。 */
export type CloudInput = Partial<
  Record<'endpoint' | 'bucket' | 'accessKeyId' | 'secretAccessKey' | 'passphrase', unknown>
>;

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/**
 * 地址可以填账户 ID，也可以整个贴 Cloudflare 页面上的 S3 地址（后面带不带存储桶都行）。
 * 只收 https；http 只许本机（测试用的假服务器）。
 */
export function parseEndpoint(input: string, bucket: string): { endpoint: string; bucket: string } {
  if (/^[0-9a-f]{32}$/i.test(input))
    return { endpoint: `https://${input.toLowerCase()}.r2.cloudflarestorage.com`, bucket };
  let url: URL;
  try {
    url = new URL(input.includes('://') ? input : `https://${input}`);
  } catch {
    throw new RangeError('S3 地址不对：填账户 ID，或者 https://<账户 ID>.r2.cloudflarestorage.com');
  }
  const local = url.protocol === 'http:' && /^(127\.0\.0\.1|localhost|\[::1\])$/.test(url.hostname);
  if ((url.protocol !== 'https:' && !local) || url.username || url.password || url.search || url.hash) {
    throw new RangeError('S3 地址应是 https:// 开头，后面不带别的参数');
  }
  const path = url.pathname.replace(/^\/|\/$/g, '');
  if (path && bucket && path !== bucket) throw new RangeError(`地址里的存储桶是 ${path}，和下面填的 ${bucket} 不一样`);
  return { endpoint: url.origin, bucket: bucket || path };
}

export function checkKeep(v: unknown): number {
  const [min, max] = CLOUD_KEEP_LIMITS;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max)
    throw new RangeError(`份数应是 ${min} 到 ${max} 的整数`);
  return v;
}

/** 填的内容叠在原来的设置上，检查一遍；不对的抛 RangeError。 */
export function mergeSettings(input: CloudInput, old: CloudSettings | null): CloudSettings {
  const { endpoint, bucket: given } = parseEndpoint(text(input.endpoint) || old?.endpoint || '', text(input.bucket));
  const bucket = given || old?.bucket || '';
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket))
    throw new RangeError('存储桶的名字是 3 到 63 个小写字母、数字和 -');
  const accessKeyId = text(input.accessKeyId) || old?.accessKeyId || '';
  const secretAccessKey = text(input.secretAccessKey) || old?.secretAccessKey || '';
  for (const [name, v] of [
    ['Access Key ID', accessKeyId],
    ['Secret Access Key', secretAccessKey],
  ] as const) {
    if (!/^[!-~]{1,256}$/.test(v))
      throw new RangeError(v ? `${name} 里有不该有的字符，重新复制一次` : `还没有填 ${name}`);
  }
  // 同一个口令在两台电脑上可能用不同的方式打出来（比如 é），统一成一种写法，不然解不开
  const passphrase = text(input.passphrase).normalize('NFC') || old?.passphrase || '';
  if (Array.from(passphrase).length < MIN_PASSPHRASE_LENGTH)
    throw new RangeError(`加密口令至少 ${MIN_PASSPHRASE_LENGTH} 个字符`);
  return {
    endpoint,
    bucket,
    accessKeyId,
    secretAccessKey,
    passphrase,
    salt: old?.salt ?? randomBytes(SALT_BYTES).toString('base64'),
    keep: old?.keep ?? DEFAULT_CLOUD_KEEP,
    merge: old?.merge ?? true,
  };
}

/** 读存着的设置；没有是 null，坏了抛错。 */
export function readSettings(dataDir: string): CloudSettings | null {
  const v = readPrivate(join(dataDir, CLOUD_FILE));
  if (!v) return null;
  for (const k of ['endpoint', 'bucket', 'accessKeyId', 'secretAccessKey', 'passphrase', 'salt']) {
    if (typeof v[k] !== 'string' || !v[k]) throw new TypeError(`${CLOUD_FILE} 里没有 ${k}`);
  }
  if (Buffer.from(v.salt as string, 'base64').length !== SALT_BYTES)
    throw new TypeError(`${CLOUD_FILE} 里的 salt 不对`);
  return { ...(v as unknown as CloudSettings), keep: checkKeep(v.keep), merge: v.merge !== false };
}

export const writeSettings = (dataDir: string, s: CloudSettings): void => writePrivate(join(dataDir, CLOUD_FILE), s);

export const deleteSettings = (dataDir: string): void => rmSync(join(dataDir, CLOUD_FILE), { force: true });
