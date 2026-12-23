// 每日备份传到 Cloudflare R2（docs/architecture.md 8.2，开通步骤见 docs/r2-setup.md）。
//
// 桶里的样子，<id> 是每台电脑的 UUID：
//
//   remote-ime/v1/<id>/info               这台电脑的名字
//   remote-ime/v1/<id>/backup/2026-12-23  那天的备份：导出文件（学习结果、应用设置、配置），压缩后加密
//
// 内容、名字都加密，桶里只看得出有几台电脑、哪天备份过、文件多大。没有密码，也没有记下的网站。
//
// 每台电脑只写自己的目录：传成功了，再删自己多出来的旧备份。全在后台做，和打字无关；没有网就过一会儿再试。
// 定时用 RxJS；这里的操作一个接一个做，不会同时传两份。

import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';

import { exhaustMap, Subscription, timer } from 'rxjs';

import { exportUserData, localDate, parseExport, type ImportData } from '../learn/backup.ts';
import { CONFIG_SETTING, type UserStore } from '../learn/store.ts';
import { Sealer, SealError } from './crypt.ts';
import { checkDeviceName, DeviceStore, isUuid, type Device } from './device.ts';
import { readPrivate, writePrivate } from './files.ts';
import { S3, S3Error, type S3Object, type S3Options } from './s3.ts';
import { checkKeep, deleteSettings, mergeSettings, readSettings, writeSettings, type CloudInput, type CloudSettings } from './settings.ts';

export const CLOUD_STATE_FILE = 'cloud-state.json';
const PREFIX = 'remote-ime/v1/';

/** 启动后等多久才第一次看，和之后多久看一次：今天还没传就传。失败了也是等下一次。 */
const FIRST_CHECK_MS = 10_000;
const CHECK_EVERY_MS = 10 * 60_000;

/** 最近一次传成功在几天以内，才算 R2 上有靠得住的备份（本机据此只留 3 份）。 */
export const HEALTHY_DAYS = 3;

/** 解压后的上限，和导入文件一样。 */
const MAX_BACKUP_BYTES = 64 * 1024 * 1024;
/** info 里只有一个名字，用不了多少。 */
const MAX_INFO_BYTES = 16 * 1024;

const zip = promisify(gzip);
const unzip = promisify(gunzip);

/** 能直接给人看的错误。code 是 passphrase 时，换个口令，或者确认要用新口令。 */
export class CloudError extends Error {
  readonly code: string | undefined;
  constructor(message: string, code?: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

export interface CloudStatus {
  /** 上次传成功的那份是哪天的、什么时候传的（毫秒） */
  last: { date: string; at: number } | null;
  /** 最近一次没成功的原因；成功了就清掉 */
  error: { message: string; at: number } | null;
  /** 正在传 */
  running: boolean;
}

export interface CloudView {
  device: Device;
  /** 没有连接时是 null。密钥和口令从来不给，只给 Access Key ID 的最后四位，看得出是哪一把 */
  settings: { endpoint: string; bucket: string; key: string; keep: number } | null;
  status: CloudStatus;
}

export interface DeviceBackups {
  /** 名字解不开（口令不同）时是 null */
  device: { id: string; name: string | null; mine: boolean };
  /** 新的在前 */
  backups: { date: string; size: number; at: number }[];
}

export interface CloudOptions extends S3Options {
  dataDir: string;
  store: UserStore;
  machine?: () => string | null;
  /** 日志；不会收到词、名字、密钥 */
  log?: (line: string) => void;
}

const infoKey = (id: string) => `${PREFIX}${id}/info`;
const backupKey = (id: string, date: string) => `${PREFIX}${id}/backup/${date}`;

/** 对象名 → 哪台电脑、什么；不是我们写的返回 null。 */
function parseKey(key: string): { id: string; date: string | null } | null {
  const m = /^([^/]+)\/(?:info|backup\/(\d{4}-\d{2}-\d{2}))$/.exec(key.startsWith(PREFIX) ? key.slice(PREFIX.length) : '');
  return m && isUuid(m[1]) ? { id: m[1], date: m[2] ?? null } : null;
}

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

export class Cloud {
  private readonly opts: CloudOptions;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private readonly devices: DeviceStore;
  private settings: CloudSettings | null = null;
  private s3!: S3;
  private sealer!: Sealer;
  private last: CloudStatus['last'] = null;
  private error: CloudStatus['error'] = null;
  private uploading = false;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(opts: CloudOptions) {
    this.opts = opts;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? ((line) => console.error(`[remote-ime] ${line}`));
    this.devices = new DeviceStore(opts.dataDir, { log: this.log, ...(opts.machine ? { machine: opts.machine } : {}) });
    try {
      this.use(readSettings(opts.dataDir));
      const state = readPrivate(this.stateFile);
      const last = state?.last as CloudStatus['last'] | undefined;
      // 目录是从别的电脑拷来的：那台传过的不算这台的
      if (last && state!.device === this.device.id) this.last = last;
    } catch (err) {
      // 坏了就当没有连接，不能让服务端起不来
      this.fail(new CloudError(`R2 的设置读不出来，要重新填一次：${messageOf(err)}`));
    }
  }

  private get stateFile(): string {
    return join(this.opts.dataDir, CLOUD_STATE_FILE);
  }

  get device(): Device {
    return this.devices.get();
  }

  get view(): CloudView {
    const s = this.settings;
    return {
      device: this.device,
      settings: s && { endpoint: s.endpoint, bucket: s.bucket, key: `…${s.accessKeyId.slice(-4)}`, keep: s.keep },
      status: { last: this.last, error: this.error, running: this.uploading },
    };
  }

  /** R2 上有没有最近几天的备份。 */
  get healthy(): boolean {
    return !!this.settings && !!this.last && this.now() - this.last.at < HEALTHY_DAYS * 86_400_000;
  }

  /** 开始定时备份；返回的 Subscription 取消订阅即停止。 */
  start(firstMs = FIRST_CHECK_MS, everyMs = CHECK_EVERY_MS): Subscription {
    return timer(firstMs, everyMs).pipe(exhaustMap(() => this.check())).subscribe();
  }

  /** 今天还没传就传一份；出错只记下来。 */
  private async check(): Promise<void> {
    if (!this.settings || this.last?.date === localDate(new Date(this.now()))) return;
    await this.backup().catch(() => {}); // 原因 backup() 已经记下了
  }

  // ---------- 设置 ----------

  private use(settings: CloudSettings | null): void {
    this.settings = settings;
    if (!settings) return;
    this.s3 = this.client(settings);
    this.sealer = new Sealer(settings.passphrase, Buffer.from(settings.salt, 'base64'));
  }

  private client(s: CloudSettings): S3 {
    const { fetch, timeoutMs } = this.opts;
    return new S3(s, { now: this.now, ...(fetch ? { fetch } : {}), ...(timeoutMs ? { timeoutMs } : {}) });
  }

  /**
   * 连接 R2，或者改连接：先真的试一遍（能不能列、能不能写、口令和桶里已有的对不对得上），都行才存下来。
   * 桶里已有的名字一个都打不开，就是口令对不上，抛 code 是 passphrase 的错；force 为真就不管，用新口令。
   */
  configure(input: CloudInput, force = false): Promise<void> {
    return this.run(async () => {
      const old = this.settings;
      const next = mergeSettings(input, old);
      const s3 = this.client(next);
      const sealer = new Sealer(next.passphrase, Buffer.from(next.salt, 'base64'));
      const found = await s3.list(PREFIX);
      if (!force && !(await this.knows(s3, sealer, found))) {
        throw new CloudError('这个口令打不开桶里已有的备份：几台电脑要填同一个口令', 'passphrase');
      }
      await this.putInfo(s3, sealer);
      writeSettings(this.opts.dataDir, next);
      this.use(next);
      // 换了地方或口令：今天的要重新传一份
      if (old && (old.endpoint !== next.endpoint || old.bucket !== next.bucket || old.passphrase !== next.passphrase)) this.setLast(null);
      this.error = null;
      this.log('连上了 R2');
    });
  }

  /**
   * 口令和桶里已有的对得上吗：打得开随便哪一台的名字就算，桶是空的也算。
   * 不要求每一台都打得开：换过口令以后，还没跟着换的、早就不用的电脑留着旧的，不能因此说新口令错了。
   */
  private async knows(s3: S3, sealer: Sealer, found: readonly S3Object[]): Promise<boolean> {
    const own = infoKey(this.device.id);
    const infos = found.filter((o) => o.key.endsWith('/info') && parseKey(o.key) && o.size <= MAX_INFO_BYTES)
      .sort((a, b) => Number(b.key === own) - Number(a.key === own) || b.at - a.at); // 自己的、新的先试：每台都要算一次密钥
    let tried = 0;
    for (const { key } of infos) {
      const file = await s3.get(key, MAX_INFO_BYTES);
      if (!file) continue;
      tried++;
      try {
        await sealer.open(key, file.body);
        return true;
      } catch (err) {
        if (!(err instanceof SealError)) throw err;
      }
    }
    return !tried;
  }

  /** 不再备份到 R2：删掉这台电脑上存的密钥和口令，桶里的不动。 */
  disconnect(): Promise<void> {
    return this.run(async () => {
      deleteSettings(this.opts.dataDir);
      this.use(null);
      this.setLast(null);
      this.error = null;
      this.log('断开了 R2，本机存的密钥和口令已经删掉');
    });
  }

  setKeep(keep: unknown): Promise<void> {
    return this.run(async () => {
      const next = { ...this.connected(), keep: checkKeep(keep) };
      writeSettings(this.opts.dataDir, next);
      this.settings = next;
    });
  }

  /** 改这台电脑的名字；R2 上的跟着改，改不成就等下次备份时再写，不算备份没成功。 */
  rename(name: unknown): Promise<void> {
    checkDeviceName(name);
    return this.run(async () => {
      this.devices.rename(name);
      if (this.settings) await this.putInfo(this.s3, this.sealer).catch((err: unknown) => this.log(`R2 上的名字还没改，下次备份时再写：${messageOf(err)}`));
    });
  }

  private connected(): CloudSettings {
    if (!this.settings) throw new CloudError('还没有连接 R2');
    return this.settings;
  }

  // ---------- 备份 ----------

  /** 现在就传一份；今天传过的就换掉。 */
  backup(): Promise<void> {
    return this.run(async () => {
      const { keep } = this.connected();
      this.uploading = true;
      try {
        const { store } = this.opts;
        const now = new Date(this.now());
        const { id } = this.device;
        const date = localDate(now);
        // 用导出的格式，里面有什么由那边一项一项列出来：密码、网站不在里面
        const data = exportUserData(store, now, { config: JSON.parse(store.setting(CONFIG_SETTING) ?? '{}') as Record<string, unknown> });
        const key = backupKey(id, date);
        await this.putInfo(this.s3, this.sealer);
        await this.s3.put(key, await this.sealer.seal(key, await zip(JSON.stringify(data))));
        this.setLast({ date, at: now.getTime() });
        this.error = null;
        this.log(`备份到了 R2（${date}）`);
        // 新的已经在了，旧的这次没删成也不算备份失败，明天再删
        await this.prune(id, keep).catch((err: unknown) => this.fail(err));
      } catch (err) {
        this.fail(err);
        throw err;
      } finally {
        this.uploading = false;
      }
    });
  }

  private async putInfo(s3: S3, sealer: Sealer): Promise<void> {
    const key = infoKey(this.device.id);
    await s3.put(key, await sealer.seal(key, Buffer.from(JSON.stringify({ name: this.device.name }))));
  }

  /** 只删自己的、最旧的那几份。 */
  private async prune(id: string, keep: number): Promise<void> {
    const mine = (await this.s3.list(`${PREFIX}${id}/backup/`)).filter((o) => parseKey(o.key)?.date).sort((a, b) => (a.key < b.key ? 1 : -1));
    for (const { key } of mine.slice(keep)) await this.s3.delete(key);
  }

  // ---------- 取回 ----------

  /** 桶里每台电脑各有哪几天的备份；自己的排最前面。 */
  list(): Promise<DeviceBackups[]> {
    return this.run(async () => {
      this.connected();
      const found = new Map<string, { info: S3Object | null; backups: DeviceBackups['backups'] }>();
      for (const o of await this.s3.list(PREFIX)) {
        const k = parseKey(o.key);
        if (!k) continue;
        let d = found.get(k.id);
        if (!d) found.set(k.id, (d = { info: null, backups: [] }));
        if (k.date) d.backups.push({ date: k.date, size: o.size, at: o.at });
        else d.info = o;
      }
      const out: DeviceBackups[] = [];
      for (const [id, { info, backups }] of found) {
        const mine = id === this.device.id;
        if (!backups.length) continue;
        const name = mine ? this.device.name : info && info.size <= MAX_INFO_BYTES ? await this.readName(info.key) : null;
        out.push({ device: { id, name, mine }, backups: backups.sort((a, b) => (a.date < b.date ? 1 : -1)) });
      }
      return out.sort((a, b) => Number(b.device.mine) - Number(a.device.mine) || (a.device.name ?? '').localeCompare(b.device.name ?? '', 'zh'));
    });
  }

  private async readName(key: string): Promise<string | null> {
    try {
      const file = await this.s3.get(key, MAX_INFO_BYTES);
      return file && String((JSON.parse((await this.sealer.open(key, file.body)).toString('utf8')) as { name: unknown }).name);
    } catch (err) {
      if (err instanceof S3Error) throw err;
      return null;
    }
  }

  /** 取一份备份下来，解密、检查好，交给导入。 */
  download(id: unknown, date: unknown): Promise<{ data: ImportData; exportedAt: string }> {
    return this.run(async () => {
      this.connected();
      if (!isUuid(id) || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new RangeError('要给 device 和 date');
      const key = backupKey(id, date);
      const file = await this.s3.get(key);
      if (!file) throw new CloudError('R2 上没有这份备份，可能刚被清掉了');
      const json = JSON.parse((await unzip(await this.sealer.open(key, file.body), { maxOutputLength: MAX_BACKUP_BYTES })).toString('utf8')) as { exportedAt: string };
      return { data: parseExport(json), exportedAt: json.exportedAt };
    });
  }

  // ---------- 内部 ----------

  /** 一个接一个做。 */
  private run<T>(work: () => Promise<T>): Promise<T> {
    const done = this.queue.then(work);
    this.queue = done.catch(() => {});
    return done;
  }

  /** 记下没成功的原因；和上次一样就不再写日志，免得断网时每十分钟一行。 */
  private fail(err: unknown): void {
    const message = messageOf(err);
    if (this.error?.message !== message) this.log(`备份到 R2 没成功：${message}`);
    this.error = { message, at: this.now() };
  }

  private setLast(last: CloudStatus['last']): void {
    this.last = last;
    if (last) writePrivate(this.stateFile, { device: this.device.id, last });
    else rmSync(this.stateFile, { force: true });
  }
}
