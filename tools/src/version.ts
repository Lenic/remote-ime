// 改版本号。服务端、工具、Emacs 和 macOS 客户端共用一个版本号，以根目录 package.json 的为准：
// 服务端和命令行客户端运行时读它；Info.plist 和 ime.el 自己要写一份，由这里一起改。
//
//   pnpm set-version 0.7.0
//
// 什么时候升、升哪一位、发版的步骤见 CONTRIBUTING.md 第 7 节。几处对不上时 tools/test/version.test.ts 会失败。

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * macOS 的构建号（CFBundleVersion），系统靠它比新旧，每版都要变大：0.6.0 是 600，1.2.3 是 10203。
 * 所以后两位都不能到 100。
 */
export function buildNumber(version: string): number {
  const m = /^(0|[1-9]\d*)\.(0|[1-9]\d?)\.(0|[1-9]\d?)$/.exec(version);
  if (!m) throw new Error(`版本号要写成 0.7.0 这样，后两位小于 100：${version}`);
  return Number(m[1]) * 10000 + Number(m[2]) * 100 + Number(m[3]);
}

interface Spot {
  file: string;
  /** 三段：前面、版本号、后面；整个文件里只能有一处 */
  pattern: RegExp;
  value: (version: string) => string;
}

const same = (version: string) => version;
const SOURCE: Spot = { file: 'package.json', pattern: /(^ {2}"version": ")([^"]*)(")/m, value: same };
const PLIST = 'clients/macos/Info.plist';
const EMACS = 'clients/emacs/ime.el';
export const SPOTS: readonly Spot[] = [
  SOURCE,
  { file: PLIST, pattern: /(<key>CFBundleShortVersionString<\/key>\s*<string>)([^<]*)(<)/, value: same },
  { file: PLIST, pattern: /(<key>CFBundleVersion<\/key>\s*<string>)([^<]*)(<)/, value: (v) => String(buildNumber(v)) },
  { file: EMACS, pattern: /(^;; Version: )(.*)($)/m, value: same },
  { file: EMACS, pattern: /(^\(defconst ime-version ")([^"]*)(")/m, value: same },
];

function find(root: string, { file, pattern }: Spot): string {
  const found = [...readFileSync(join(root, file), 'utf8').matchAll(new RegExp(pattern, `${pattern.flags}g`))];
  if (found.length !== 1) throw new Error(`${file} 里应该正好有一处 ${pattern}，找到 ${found.length} 处`);
  return found[0]![2]!;
}

export const currentVersion = (root = ROOT): string => find(root, SOURCE);

/** 和 package.json 对不上的地方，每处一行；都对得上时是空的。 */
export function mismatches(root = ROOT): string[] {
  const version = currentVersion(root);
  return SPOTS.flatMap((spot) => {
    const [is, want] = [find(root, spot), spot.value(version)];
    return is === want ? [] : [`${spot.file}：写的是 ${is}，应该是 ${want}`];
  });
}

/** 几处一起改。不能往回退；和现在一样时只是把对不上的地方改过来。 */
export function setVersion(version: string, root = ROOT): void {
  const now = currentVersion(root);
  if (buildNumber(version) < buildNumber(now)) throw new Error(`现在是 ${now}，不能退回 ${version}`);
  for (const spot of SPOTS) find(root, spot); // 先都找一遍，免得改到一半才发现有一处找不到
  for (const spot of SPOTS) {
    const path = join(root, spot.file);
    writeFileSync(
      path,
      readFileSync(path, 'utf8').replace(
        spot.pattern,
        (_, before, __, after) => `${before}${spot.value(version)}${after}`,
      ),
    );
  }
}

if (import.meta.main) {
  const [version, ...rest] = process.argv.slice(2);
  if (!version || rest.length) {
    console.error(`现在是 ${currentVersion()}。用法：pnpm set-version 0.7.0`);
    process.exit(1);
  }
  try {
    setVersion(version);
    console.log(`版本号改成了 ${version}。接着在 CHANGELOG.md 里把“未发布”的内容移到新的一节（CONTRIBUTING.md 7.4）`);
  } catch (err) {
    console.error((err as Error).message);
    process.exit(1);
  }
}
