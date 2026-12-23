// 万象数据的固定版本清单（docs/architecture.md 4.1、8 节）。
// 版本和第 0 步原型、公开评测 rime-schema-compare 2026-12-14 那次跑分用的一致。
// 升级万象时只改这里：提交号、各文件的 SHA-256 和大小，再跑一遍 `pnpm data`。
// 语法模型例外：上游会原地换掉它，换了以后不改这里也装得上，见 WANXIANG_FILES 里的说明。

import { join } from 'node:path';

import { checkGram } from './gram-check.ts';

/** 一个要下载的文件：下载地址、期望的 SHA-256 和字节数。 */
export interface DataFile {
  name: string;
  url: string;
  sha256: string;
  size: number;
  /** 以前固定过的版本的 SHA-256：硬盘上已有的是其中之一就接着用，不重下。 */
  olderSha256?: readonly string[];
  /**
   * 上游会在同一个地址换掉的文件才给。下载到的和固定版本不一致时跑这个检查，
   * 不抛错就照用，不给的一律报错。
   */
  acceptChanged?: (path: string) => void;
}

/** amzxyz/rime_wanxiang 的提交号：词库和 LICENSE 都从这个提交取。 */
export const WANXIANG_COMMIT = '0ea19e29e4d6db65727bb934376adb6ca90e7246';

/** 数据目录下放原始文件的子目录，按版本号分开：`wanxiang/<提交号前 12 位>/`。 */
export const WANXIANG_DIR = join('wanxiang', WANXIANG_COMMIT.slice(0, 12));

/** 系统词库用的中文词表，和万象 wanxiang.dict.yaml 默认打开的 import_tables 一致。 */
export const ZH_TABLES = ['zi', 'jichu', 'cuoyin', 'duoyin', 'diming', 'mingren', 'yiren'] as const;

/** 英文词表（架构 4.5 英文候选）。 */
export const EN_TABLE = 'en';

/** 语法模型，引擎原样读取，不经过建库。 */
export const GRAM_FILE = 'wanxiang-lts-zh-hans.gram';

/** emoji 词表（架构 4.3 emoji 候选）。 */
export const EMOJI_FILE = 'emoji.txt';

export const LICENSE_FILE = 'WANXIANG-LICENSE';

const RAW = `https://raw.githubusercontent.com/amzxyz/rime_wanxiang/${WANXIANG_COMMIT}`;

const DICTS: [name: string, sha256: string, size: number][] = [
  ['zi', '72d19be950e11a71688b1991534f35ddc9a56fcbf6692baa7524cdf8be478777', 616595],
  ['jichu', '66ea65073cc04f25b54d330d05e0272a971fe969592ded81e55ae27d02fb73cc', 51191723],
  ['cuoyin', 'cdf3acd5626cf67a0fb255b1017a85064e0c395f08a778a76cc0b3087df7babb', 8189],
  ['duoyin', 'b1a4ecf0ce2d9cb047b186f5bc1c1c48e21cd22537d0104bc0a4390736331222', 129104],
  ['diming', '86052a3f42cabd25b31ff1e114028f29e3867e93a58e1c8b0a96f7200c708f8f', 3308576],
  ['mingren', '57b18decd3247f487c1f4e5ca0b5c3ccee981c0f631b2efe512ddcc895e90880', 671508],
  ['yiren', '188d718f5a8e0a0eda4002666ea4714489b051555b06ba2e5be7ff423ee2248b', 424001],
  ['en', '035f7de99f3341ab3a720c6aa10b4f025eb702ecb2473e3f0310fe0a1f4c957c', 1566639],
];

/** 要下载的全部文件。 */
export const WANXIANG_FILES: DataFile[] = [
  {
    name: GRAM_FILE,
    // 万象在 GitHub 上只有 LTS 这个发布提供语法模型，地址不带版本号，更新时直接换掉文件，旧的就下不到了。
    // 所以这里的 SHA-256 只表示“跑过评测的是这一份”：下载到别的也收，但要像个能用的语法模型（gram-check.ts）
    url: `https://github.com/amzxyz/rime-wanxiang-data/releases/download/LTS/${GRAM_FILE}`,
    // 2026-12-22 换上的，pnpm eval 还是 79.42%
    sha256: 'f524299e34277883f36068ec2cd036bac91d16656c39f66279c91408aa0a742b',
    size: 383997996,
    olderSha256: ['8faf066988a00fdd31e0d80f231e0b8db8ea78f3412b3214c700fd3ebb53af0e'],
    acceptChanged: checkGram,
  },
  ...DICTS.map(([n, sha256, size]) => ({ name: dictFile(n), url: `${RAW}/dicts/${dictFile(n)}`, sha256, size })),
  {
    name: EMOJI_FILE,
    url: `${RAW}/opencc/wanxiang/emoji.txt`,
    sha256: '5acd5e50c9ae18c970bac6313448cca8fd26dbdf288aebdf3101c06c27ec8353',
    size: 136555,
  },
  {
    name: LICENSE_FILE,
    url: `${RAW}/LICENSE`,
    sha256: '9e5f1b3c610b9c2da5c313bf81d577a7d1acec686bdb0384edefa6df0f90cd94',
    size: 18656,
  },
];

export function dictFile(table: string): string {
  return `${table}.dict.yaml`;
}
