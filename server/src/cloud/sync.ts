// 几台电脑的词库经过 R2 合并（docs/architecture.md 8.3）。合在一起的规则在 learn/merge.ts，这里只管传。
//
// 每台电脑只写一个对象 learn：自己学到的那份，加密。做一次同步：
//
//   1. 列一次桶，看每台电脑的 learn 变了没有（ETag）
//   2. 别的电脑变了的取下来，合进 user.db
//   3. 自己变了就传上去
//
// 传之前先看云上那份还是不是自己上次写的：每次写都带一个随机数 stamp，在 user.db 和 cloud-state.json 里各记一份。
//
//   云上的不是自己写的    有另一个服务端在用同一个 UUID：这台换一个新的
//   user.db 里的对不上    user.db 被手动换成了以前的备份：当成导入，以它为准

import { createHash, randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';

import { parseFile, toFile } from '../learn/merge.ts';
import type { UserStore } from '../learn/store.ts';
import { SealError, type Sealer } from './crypt.ts';
import type { DeviceStore } from './device.ts';
import { learnKey, parseKey, PREFIX } from './keys.ts';
import type { S3 } from './s3.ts';

const zip = promisify(gzip);
const unzip = promisify(gunzip);

/** 上次传上去的那份，存在 cloud-state.json 里。 */
export interface LearnState {
  /** 云上那份的 ETag 和随机数；一次都没传成过时没有 */
  etag?: string;
  stamp?: string;
  /** 内容的哈希：没变就不用再传 */
  hash?: string;
  /** 正在传的那份的随机数：断在半路时，云上可能已经是它了 */
  pending?: string;
}

export interface SyncDeps {
  store: UserStore;
  devices: DeviceStore;
  s3: S3;
  sealer: Sealer;
  state: LearnState;
  save: (state: LearnState) => void;
  log: (line: string) => void;
}

/** 做一次同步。有哪台电脑的那份读不了时，别的照做，最后抛错说明。 */
export async function syncOnce({ store, devices, s3, sealer, save, log, ...deps }: SyncDeps): Promise<void> {
  let state = { ...deps.state };
  const keep = (next: LearnState) => save((state = next));

  if (state.stamp !== undefined && store.stamp !== state.stamp && store.stamp !== state.pending) {
    log('user.db 换成了以前的一份：和导入一样，几台电脑都以它为准');
    store.replaceAll(store.snapshot(), true);
  }

  const found = (await s3.list(PREFIX)).flatMap((o) => {
    const k = parseKey(o.key);
    return k?.kind === 'learn' ? [{ id: k.id, key: o.key, etag: o.etag }] : [];
  });

  let mine = found.find((o) => o.id === devices.get().id);
  if (mine && mine.etag !== state.etag) {
    const file = await s3.get(mine.key);
    const stamp = file && await sealer.open(mine.key, file.body).then(
      async (data) => parseFile(JSON.parse((await unzip(data)).toString('utf8'))).stamp,
      // 换过口令：以前用旧口令写的，盖掉就是
      (err: unknown) => { if (err instanceof SealError) return undefined; throw err; },
    );
    if (stamp && ![state.stamp, state.pending, store.stamp].includes(stamp)) {
      log('有另一个服务端在用这台电脑的标识，这台换一个新的');
      const { name } = devices.get();
      devices.renew();
      store.belongTo(devices.get().id, name);
      keep({});
      mine = undefined;
    } else keep({ ...(file ? { etag: file.etag } : {}), ...(stamp ? { stamp } : {}), ...(state.pending ? { pending: state.pending } : {}) });
  }

  const { id, name } = devices.get();
  const have = new Map(store.peers.map((p) => [p.id, p]));
  const problems: string[] = [];
  if (!store.joined) store.putPeers([]);
  for (const o of found) {
    if (o.id === id || have.get(o.id)?.etag === o.etag) continue;
    const file = await s3.get(o.key);
    if (!file) continue;
    try {
      store.putPeers([{ id: o.id, etag: file.etag, data: await sealer.open(o.key, file.body) }]);
    } catch (err) {
      if (!(err instanceof SealError || err instanceof TypeError)) throw err;
      problems.push(`“${have.get(o.id)?.name || '另一台电脑'}”学到的词读不了（${err instanceof TypeError ? err.message : '口令和这台不同'}）`);
    }
  }

  const content = JSON.stringify(toFile(store.record(), name, ''));
  const hash = createHash('sha256').update(content).digest('hex');
  if (hash !== state.hash || !mine) {
    const stamp = state.pending ?? randomUUID();
    keep({ ...state, pending: stamp });
    store.stamp = stamp;
    const key = learnKey(id);
    const body = await sealer.seal(key, await zip(content.replace('"stamp":""', `"stamp":"${stamp}"`)));
    const etag = await s3.put(key, body, mine ? state.etag : null);
    keep({ etag, stamp, hash });
  }
  if (problems.length) throw new TypeError(problems.join('；'));
}
