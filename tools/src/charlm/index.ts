// 给整句再挑一遍的小模型（docs/architecture.md 4.8）：固定的版本、下载、改成能用的样子。
//
// 来自言泉输入法 https://github.com/shenmin/cassotis-ime ，GPL-3.0。模型不进我们的仓库，由 pnpm data 从那边下载。
// 升级时只改这里的提交号、SHA-256 和大小，再跑一遍评测（pnpm eval --rerank）。

import type { DataFile } from '../wanxiang.ts';

import { createHash } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { CHARLM_DIR, CHARLM_FILES } from '../../../server/src/rerank/files.ts';
import { fetchFiles, sha256File } from '../fetch.ts';

import { REWRITE_VERSION, rewriteModel } from './rewrite.ts';

export const CHARLM_REPO = 'https://github.com/shenmin/cassotis-ime';
export const CHARLM_COMMIT = 'c961046e4ce050bcca56537adcaa53f5a558f957';

const RAW = `https://raw.githubusercontent.com/shenmin/cassotis-ime/${CHARLM_COMMIT}`;

/** 模型文件在那边切成了几块，按顺序接起来才是一个文件。 */
const PARTS: [sha256: string, size: number][] = [
  ['429db61f9b278eec6643303be673edc8157b7899af960e4428e9af9d19213ae0', 52428800],
  ['9fce9c023e2bf0c41be250128139158f19582b387da4618e90469836c3f9514b', 52428800],
  ['665ff660fc54b0b487e4972f81d49bba689c8033fcb2d591a58472d98c928db9', 52428800],
  ['e7c79037111991d812b4632f5ea31091b9e0c6f7ff7593ac83497c843e93b052', 19962472],
];

const partName = (i: number) => `char_lm.onnx.00${i}`;

const VOCAB: DataFile = {
  name: 'char_lm_vocab.bin',
  url: `${RAW}/data/models/char_lm/char_lm_vocab.bin`,
  sha256: '376c19b415024a2350083ca7c229bbe9f1d11191e562ef8ee174fd3afe7ec120',
  size: 48080,
};
const LICENSE: DataFile = {
  name: 'LICENSE',
  url: `${RAW}/LICENSE`,
  sha256: '3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986',
  size: 35149,
};
const PART_FILES: DataFile[] = PARTS.map(([sha256, size], i) => ({
  name: partName(i),
  url: `${RAW}/data/models/char_lm/${partName(i)}`,
  sha256,
  size,
}));

/** 装好以后写在旁边：哪个版本、怎么改的、改完的文件的 SHA-256。 */
interface Installed {
  source: string;
  commit: string;
  license: string;
  rewrite: number;
  sha256: string;
}

async function installed(dir: string): Promise<boolean> {
  try {
    const info = JSON.parse(await readFile(join(dir, CHARLM_FILES.info), 'utf8')) as Installed;
    return (
      info.commit === CHARLM_COMMIT &&
      info.rewrite === REWRITE_VERSION &&
      existsSync(join(dir, CHARLM_FILES.vocab)) &&
      info.sha256 === (await sha256File(join(dir, CHARLM_FILES.model)))
    );
  } catch {
    return false;
  }
}

/** 下载并装好；已经装好、没坏的不动。返回做没做事。出错就抛，数据目录里别的东西不受影响。 */
export async function installCharLm(
  dataDir: string,
  opts: { log?: (msg: string) => void; fetch?: typeof fetch } = {},
): Promise<'kept' | 'installed'> {
  const log = opts.log ?? (() => {});
  const dir = join(dataDir, CHARLM_DIR);
  if (await installed(dir)) return 'kept';
  await mkdir(dir, { recursive: true });
  // 先去掉旧的说明：装到一半停下来时，服务端看到的是“没装好”，不会去读半个文件
  await rm(join(dir, CHARLM_FILES.info), { force: true });
  // 原样下载的几块放在一边，改完就删，不然占两份
  const parts = join(dir, 'download');
  await fetchFiles([...PART_FILES, VOCAB, LICENSE], parts, opts);
  log('把模型改成能用的样子');
  const whole = Buffer.concat(await Promise.all(PART_FILES.map((f) => readFile(join(parts, f.name)))));
  const chunks = rewriteModel(whole);
  const hash = createHash('sha256');
  for (const c of chunks) hash.update(c);
  const dest = join(dir, CHARLM_FILES.model);
  await pipeline(Readable.from(chunks), createWriteStream(`${dest}.part`));
  await rename(`${dest}.part`, dest);
  await copyFile(join(parts, VOCAB.name), join(dir, CHARLM_FILES.vocab));
  await copyFile(join(parts, LICENSE.name), join(dir, CHARLM_FILES.license));
  const info: Installed = {
    source: CHARLM_REPO,
    commit: CHARLM_COMMIT,
    license: 'GPL-3.0；模型文件改过：自带的注意力插件换成了标准算子，权重没有变',
    rewrite: REWRITE_VERSION,
    sha256: hash.digest('hex'),
  };
  await writeFile(join(dir, CHARLM_FILES.info), `${JSON.stringify(info, null, 2)}\n`);
  await rm(parts, { recursive: true, force: true });
  return 'installed';
}
