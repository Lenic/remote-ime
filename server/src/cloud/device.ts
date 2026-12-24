// 这台电脑的标识（docs/architecture.md 8.2）：第一次用到时生成一个 UUID，存在数据目录的 device.json 里，之后不变；
// 名字另外存，随便改。不放进 user.db，也不进备份和导出：不然把词库拷到另一台电脑，两台就成了同一个。
//
// 整个数据目录被拷到另一台电脑时，文件里记的机器和现在的对不上，就当成一台新的，重新生成 UUID。

import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, renameSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';

import { readPrivate, writePrivate } from './files.ts';

export const DEVICE_FILE = 'device.json';
export const MAX_DEVICE_NAME = 40;

export interface Device {
  readonly id: string;
  readonly name: string;
}

export const isUuid = (v: unknown): v is string =>
  typeof v === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v);

/** 操作系统给这台机器的编号，重装应用、改名、换网络都不变；拿不到是 null。 */
export function machineId(): string | null {
  try {
    if (process.platform === 'darwin') {
      const out = spawnSync('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], {
        encoding: 'utf8',
        timeout: 3000,
      }).stdout;
      return /"IOPlatformUUID" = "([^"]+)"/.exec(out)?.[1] ?? null;
    }
    return readFileSync('/etc/machine-id', 'utf8').trim() || null;
  } catch {
    return null;
  }
}

/** 名字：去掉两头的空白；空的、太长的、有控制字符的不收。 */
export function checkDeviceName(v: unknown): string {
  const name = typeof v === 'string' ? v.trim() : '';
  if (!name || Array.from(name).length > MAX_DEVICE_NAME || /\p{C}/u.test(name))
    throw new RangeError(`名字要 1 到 ${MAX_DEVICE_NAME} 个字`);
  return name;
}

const defaultName = () =>
  Array.from(hostname().replace(/\.(local|lan)$/, ''))
    .slice(0, MAX_DEVICE_NAME)
    .join('') || '这台电脑';

export class DeviceStore {
  private readonly file: string;
  private device: Device;
  /** 数据目录是从别的电脑拷来的：那台是谁 */
  readonly copiedFrom: Device | null = null;
  /** 机器编号的哈希：只用来看是不是同一台，不留原来的编号；这次拿不到时沿用文件里记的 */
  private readonly machine: string | null;

  constructor(dataDir: string, opts: { machine?: () => string | null; log?: (line: string) => void } = {}) {
    this.file = join(dataDir, DEVICE_FILE);
    const raw = (opts.machine ?? machineId)();
    const machine = raw && createHash('sha256').update(`remote-ime ${raw}`).digest('hex');
    let old: Record<string, unknown> | undefined;
    try {
      old = readPrivate(this.file);
      if (old && !isUuid(old.id)) throw new TypeError('没有合法的 id');
    } catch (err) {
      // 坏了不能让服务端起不来：留着坏的，当成新的一台
      opts.log?.(`${DEVICE_FILE} 坏了，这台电脑换一个新标识：${err instanceof Error ? err.message : String(err)}`);
      renameSync(this.file, `${this.file}.bad`);
      old = undefined;
    }
    const recorded = typeof old?.machine === 'string' ? old.machine : null;
    const copied = machine !== null && recorded !== null && machine !== recorded;
    this.machine = machine ?? recorded;
    if (copied) {
      this.copiedFrom = { id: old!.id as string, name: typeof old!.name === 'string' ? old!.name : '' };
      opts.log?.('数据目录是从另一台电脑拷来的，这台电脑换一个新标识');
    }
    if (old && !copied)
      this.device = { id: old.id as string, name: typeof old.name === 'string' && old.name ? old.name : defaultName() };
    else this.device = { id: randomUUID(), name: defaultName() };
    if (!old || copied || recorded !== this.machine) this.save();
  }

  get(): Device {
    return this.device;
  }

  /** 改名，UUID 不变。 */
  rename(name: unknown): Device {
    this.device = { ...this.device, name: checkDeviceName(name) };
    this.save();
    return this.device;
  }

  /** 换一个新的 UUID，名字不变：发现有另一个服务端也在用现在这个。 */
  renew(): void {
    this.device = { ...this.device, id: randomUUID() };
    this.save();
  }

  private save(): void {
    writePrivate(this.file, { ...this.device, ...(this.machine ? { machine: this.machine } : {}) });
  }
}
