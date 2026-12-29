// 一条命令从零准备数据：下载固定版本的万象数据、校验 SHA-256，建系统词库，再装给整句再挑一遍的小模型。
//
//   pnpm data                      下载 + 建库 + 装小模型（数据目录默认 ~/.config/remote-ime/）
//   pnpm data fetch                只下载万象数据
//   pnpm data build                只建库（先校验已下载的文件）
//   pnpm data model                只装小模型
//   pnpm data --data-dir <目录>    换数据目录
//
// 数据目录里的样子：
//   wanxiang/<版本>/   万象原始文件：词表、emoji 词表、语法模型、LICENSE
//   sysdict.db         系统词库（中文词、音节、英文词、emoji、meta）
//   charlm/            小模型（tools/src/charlm/）；装不上时别的照常能用

import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { buildSysDict } from './build.ts';
import { installCharLm } from './charlm/index.ts';
import { defaultDataDir } from './data-dir.ts';
import { checkFiles, fetchFiles } from './fetch.ts';
import {
  EMOJI_FILE,
  EN_TABLE,
  GRAM_FILE,
  LICENSE_FILE,
  WANXIANG_COMMIT,
  WANXIANG_DIR,
  WANXIANG_FILES,
  ZH_TABLES,
} from './wanxiang.ts';

export const SYSDICT_FILE = 'sysdict.db';

const USAGE = `用法：pnpm data [fetch|build|model] [--data-dir <目录>]
  不带子命令：全都做；fetch：只下载万象数据；build：只建库；model：只装给整句再挑一遍的小模型
  --data-dir  数据目录，默认 ${defaultDataDir()}`;

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      'data-dir': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }
  const command = positionals[0] ?? 'all';
  if (!['all', 'fetch', 'build', 'model'].includes(command) || positionals.length > 1) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }

  const dataDir = resolve(values['data-dir'] ?? defaultDataDir());
  const sourceDir = join(dataDir, WANXIANG_DIR);
  const log = (msg: string) => console.log(msg);
  console.log(`数据目录：${dataDir}`);

  if (command === 'model') return installModel(dataDir, log);

  if (command !== 'build') {
    const t0 = performance.now();
    try {
      const r = await fetchFiles(WANXIANG_FILES, sourceDir, { log });
      console.log(`下载完成：新下载 ${r.downloaded.length} 个，已有 ${r.kept.length} 个，${seconds(t0)}`);
      for (const c of r.changed) {
        console.log(
          `注意：上游换过 ${c.name}，和测过准确率的那份不一样。检查过能用，已经收下（SHA-256 ${c.sha256}）。\n` +
            '  想知道准不准，建完库跑一次 pnpm eval --skip-edit，基准是整句 79.42%。',
        );
      }
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      console.error('已经下好的文件留着，再跑一次 pnpm data 只下剩下的。');
      proxyHint();
      process.exitCode = 1;
      return;
    }
  } else {
    const bad = await checkFiles(WANXIANG_FILES, sourceDir);
    if (bad.length > 0) {
      console.error(`这些文件缺失或内容不对：${bad.join('、')}。先跑 pnpm data fetch。`);
      process.exitCode = 1;
      return;
    }
  }

  if (command !== 'fetch') {
    const t0 = performance.now();
    const outFile = join(dataDir, SYSDICT_FILE);
    const stats = buildSysDict({
      sourceDir,
      zhTables: ZH_TABLES,
      enTable: EN_TABLE,
      emojiFile: EMOJI_FILE,
      outFile,
      meta: {
        source: 'https://github.com/amzxyz/rime_wanxiang',
        license: 'CC BY 4.0',
        wanxiang_commit: WANXIANG_COMMIT,
        // 相对数据目录的路径，服务端据此找语法模型和授权文本
        gram_file: relative(dataDir, join(sourceDir, GRAM_FILE)),
        license_file: relative(dataDir, join(sourceDir, LICENSE_FILE)),
        built_at: new Date().toISOString(),
      },
    });
    console.log(
      `建库完成：${outFile}，${seconds(t0)}\n` +
        `  中文：读入 ${stats.zhLines} 行，跳过 ${stats.zhSkipped} 行，去重后 ${stats.words} 条，音节 ${stats.syllables} 个\n` +
        `  英文：读入 ${stats.englishLines} 行，去重后 ${stats.english} 个\n` +
        `  emoji：${stats.emoji} 个词有 emoji`,
    );
    if (stats.lostChars.length > 0) {
      console.log(`注意：这些字在词表里，但读音都不是正常的拼音，打不出来：${stats.lostChars.join('')}`);
    }
  }

  if (command === 'all') await installModel(dataDir, log);
}

/** 装小模型。装不上只说一声，不算失败：词库已经好了，服务端没有它也照常能用。 */
async function installModel(dataDir: string, log: (msg: string) => void): Promise<void> {
  const t0 = performance.now();
  try {
    const did = await installCharLm(dataDir, { log });
    console.log(did === 'kept' ? '小模型已经装好' : `小模型装好了，${seconds(t0)}`);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    console.error('小模型没装上，别的都好了：服务端照常能用，只是不给整句再挑一遍。以后跑 pnpm data model 再装。');
    proxyHint();
  }
}

function proxyHint(): void {
  if ((process.env.HTTPS_PROXY || process.env.https_proxy) && !process.env.NODE_USE_ENV_PROXY) {
    console.error('提示：设置了 HTTPS_PROXY，但 Node 自带的 fetch 默认不走代理；加上 NODE_USE_ENV_PROXY=1 再跑一次。');
  }
}

function seconds(t0: number): string {
  return `${((performance.now() - t0) / 1000).toFixed(1)} 秒`;
}

await main();
