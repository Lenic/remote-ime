// 几台电脑的词库经过 R2 合并（docs/architecture.md 8.3）。合在一起的规则在 learn/merge.ts，这里只管传。
//
// 每台电脑只写一个对象 learn：自己学到的那份，加密。做一次同步：
//
//   1. 列一次桶，看每台电脑的 learn 变了没有（ETag）
//   2. 别的电脑变了的取下来，一次合进 user.db
//   3. 自己变了就传上去
//   4. 手机学到的（8.4）它自己传不了，连着哪台就由哪台替它传；云上已经有更新的就不传
//
// 传之前先看云上那份还是不是自己上次写的：每次写都带一个随机数 stamp，在 user.db 和 cloud-state.json 里各记一份。
// 都对不上，就是有另一个服务端在用同一个 UUID，这台换一个新的。
//
// 这里只搬各台自己的那份。让别的电脑也换掉的只有你自己点的导入和恢复，不靠猜。

import type { PeerFile } from '../learn/merge.ts';
import type { Peer, UserStore } from '../learn/store.ts';

import type { Sealer } from './crypt.ts';
import type { DeviceStore } from './device.ts';
import type { S3 } from './s3.ts';

import { createHash, randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';

import { parseFile, phoneRevision, toFile } from '../learn/merge.ts';
import { UNSENT } from '../learn/store.ts';

import { SealError } from './crypt.ts';
import { learnKey, parseKey, PREFIX } from './keys.ts';
import { S3Error } from './s3.ts';

const zip = promisify(gzip);
const unzip = promisify(gunzip);

/** 一份最多多大：2 万个词、5 万条搭配压缩后约 1 MB。桶里有写坏、写大的时，不能每次都把内存吃光。 */
const MAX_BYTES = 16 * 1024 * 1024;
const MAX_JSON_BYTES = 64 * 1024 * 1024;

/** 解密对了，内容却不对：写坏了，或者大得不像话。 */
class BrokenError extends Error {}

const tooLarge = () => new BrokenError('那份大得不对，多半写坏了');

async function fetchLearn(
  s3: S3,
  sealer: Sealer,
  { key, size }: { key: string; size: number },
): Promise<{ etag: string; data: Buffer; json: unknown } | null> {
  if (size > MAX_BYTES) throw tooLarge();
  const file = await s3.get(key, MAX_BYTES).catch((err: unknown) => {
    throw err instanceof S3Error && err.code === 'TooLarge' ? tooLarge() : err;
  });
  if (!file) return null;
  const data = await sealer.open(key, file.body);
  try {
    const json = await unzip(data, { maxOutputLength: MAX_JSON_BYTES });
    return { etag: file.etag, data, json: JSON.parse(json.toString('utf8')) };
  } catch (err) {
    throw new BrokenError('那份写坏了', { cause: err });
  }
}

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
  /** 别的电脑整份换掉过，这台要跟着换：先备份；抛错就这次不合 */
  beforeReplace: (name: string) => void;
}

/** 手机交给这台、还没传的那份，比云上的新。 */
function isNewer(mine: Peer | undefined, stamp: string): boolean {
  if (mine?.etag !== UNSENT) return false;
  return phoneRevision(mine.stamp)! > (phoneRevision(stamp) ?? -1);
}

/** 做一次同步。有哪台电脑的那份读不了时，别的照做，最后抛错说明。 */
export async function syncOnce({
  store,
  devices,
  s3,
  sealer,
  save,
  log,
  beforeReplace,
  ...deps
}: SyncDeps): Promise<void> {
  let state = { ...deps.state };
  const keep = (next: LearnState) => save((state = next));

  const found = (await s3.list(PREFIX)).flatMap((o) => {
    const k = parseKey(o.key);
    return k?.kind === 'learn' ? [{ id: k.id, key: o.key, etag: o.etag, size: o.size }] : [];
  });

  let mine = found.find((o) => o.id === devices.get().id);
  if (mine && mine.etag !== state.etag) {
    const stamp = await fetchLearn(s3, sealer, mine).then(
      (file) => (file ? parseFile(file.json).stamp : undefined),
      // 换过口令、写坏了：盖掉就是，内容都在这台上
      (err: unknown) => {
        if (err instanceof SealError || err instanceof BrokenError) return undefined;
        throw err;
      },
    );
    if (stamp && ![state.stamp, state.pending, store.stamp].includes(stamp)) {
      log('有另一个服务端在用这台电脑的标识，这台换一个新的'); // 各学各的那些词，下面取那份时留在这台
      const { name } = devices.get();
      devices.renew();
      store.belongTo(devices.get().id, name);
      keep({});
      mine = undefined;
    } else keep({ etag: mine.etag, ...(stamp ? { stamp } : {}), ...(state.pending ? { pending: state.pending } : {}) });
  }

  const { id, name } = devices.get();
  const have = new Map(store.peers.map((p) => [p.id, p]));
  const problems: string[] = [];
  const files: PeerFile[] = [];
  for (const o of found) {
    if (o.id === id || have.get(o.id)?.etag === o.etag) continue;
    try {
      const file = await fetchLearn(s3, sealer, o);
      if (!file) continue;
      const { name, record, stamp } = parseFile(file.json);
      if (isNewer(have.get(o.id), stamp)) continue; // 手机刚交给这台的更新，下面传上去
      files.push({ id: o.id, etag: file.etag, data: file.data, name, stamp, record });
    } catch (err) {
      if (!(err instanceof SealError || err instanceof TypeError || err instanceof BrokenError)) throw err;
      if (have.get(o.id)?.etag === UNSENT) continue; // 读不了的那份，下面盖掉
      problems.push(
        `“${have.get(o.id)?.name || '另一台电脑'}”学到的词读不了（${err instanceof SealError ? '口令和这台不同' : (err as Error).message}）`,
      );
    }
  }
  // 一次给齐：第一次加入时要看到全部，才知道哪些导入是在加入以前的
  if (files.length || !store.joined) store.putPeers(files, beforeReplace);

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
  for (const p of store.peers) {
    const there = found.find((o) => o.id === p.id);
    if (phoneRevision(p.stamp) === null || (there && p.etag !== UNSENT)) continue;
    const key = learnKey(p.id);
    const body = await sealer.seal(key, Buffer.from(store.peerData(p.id)));
    const etag = await s3.put(key, body, there?.etag ?? null);
    // 传的工夫里手机又交来一份的话，那份下次再传
    if (store.peers.find((q) => q.id === p.id)?.stamp === p.stamp) store.peerSent(p.id, etag);
  }
  if (problems.length) throw new TypeError(problems.join('；'));
}
