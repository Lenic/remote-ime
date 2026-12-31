// 改版本号。服务端、macOS 客户端、Emacs 客户端、iOS 客户端各有各的，写在各自的文件里，由这里改：
//
//   pnpm set-version server 0.7.1
//   pnpm set-version server macos 0.8.0
//
// 什么时候升、升哪一位见 CONTRIBUTING.md 第 7 节。忘了升时自动检查会失败（version-check.ts）；
// 一个项目里两处写的不一样、CHANGELOG.md 里没有这一版时 tools/test/version.test.ts 会失败。

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * macOS 和 iOS 的构建号（CFBundleVersion），系统靠它比新旧，每版都要变大：0.6.0 是 600，1.2.3 是 10203。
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

export interface Project {
  /** CHANGELOG.md 的标题里怎么写 */
  name: string;
  /** 写着版本号的地方，以第一处为准 */
  spots: readonly [Spot, ...Spot[]];
}

const same = (version: string) => version;
const PLIST = 'clients/macos/Info.plist';
const EMACS = 'clients/emacs/ime.el';
const IOS = 'clients/ios/Config/Base.xcconfig';
export const PROJECTS = {
  /** 服务端运行时读根目录的 package.json；tools/ 里的命令行客户端和建词库的脚本也算服务端的 */
  server: {
    name: '服务端',
    spots: [{ file: 'package.json', pattern: /(^ {2}"version": ")([^"]*)(")/m, value: same }],
  },
  macos: {
    name: 'macOS',
    spots: [
      { file: PLIST, pattern: /(<key>CFBundleShortVersionString<\/key>\s*<string>)([^<]*)(<)/, value: same },
      {
        file: PLIST,
        pattern: /(<key>CFBundleVersion<\/key>\s*<string>)([^<]*)(<)/,
        value: (v) => String(buildNumber(v)),
      },
    ],
  },
  emacs: {
    name: 'Emacs',
    spots: [
      { file: EMACS, pattern: /(^;; Version: )(.*)($)/m, value: same },
      { file: EMACS, pattern: /(^\(defconst ime-version ")([^"]*)(")/m, value: same },
    ],
  },
  /** App 和键盘扩展的 Info.plist 都从这里取 */
  ios: {
    name: 'iOS',
    spots: [
      { file: IOS, pattern: /(^MARKETING_VERSION = )(.*)($)/m, value: same },
      { file: IOS, pattern: /(^CURRENT_PROJECT_VERSION = )(.*)($)/m, value: (v) => String(buildNumber(v)) },
    ],
  },
} as const satisfies Record<string, Project>;

export type ProjectId = keyof typeof PROJECTS;
export const PROJECT_IDS = Object.keys(PROJECTS) as ProjectId[];

/** 读一个文件的内容，路径从仓库根目录算起。 */
export type Read = (file: string) => string;
export const readFrom =
  (root: string): Read =>
  (file) =>
    readFileSync(join(root, file), 'utf8');

function find(read: Read, { file, pattern }: Spot): string {
  const found = [...read(file).matchAll(new RegExp(pattern, `${pattern.flags}g`))];
  if (found.length !== 1) throw new Error(`${file} 里应该正好有一处 ${pattern}，找到 ${found.length} 处`);
  return found[0]![2]!;
}

export const currentVersion = (id: ProjectId, read = readFrom(ROOT)): string => find(read, PROJECTS[id].spots[0]);

/** 一个项目里几处写的不一样的，每处一行；都对得上时是空的。 */
export function mismatches(root = ROOT): string[] {
  const read = readFrom(root);
  return PROJECT_IDS.flatMap((id) => {
    const version = currentVersion(id, read);
    return PROJECTS[id].spots.flatMap((spot) => {
      const [is, want] = [find(read, spot), spot.value(version)];
      return is === want ? [] : [`${spot.file}：写的是 ${is}，应该是 ${want}`];
    });
  });
}

/** 改这几个项目的版本号，别的不动。不能往回退；和现在一样时只是把对不上的地方改过来。 */
export function setVersion(ids: readonly ProjectId[], version: string, root = ROOT): void {
  const read = readFrom(root);
  // 先都查一遍，免得改到一半才发现有一处不行
  for (const id of ids) {
    const now = currentVersion(id, read);
    if (buildNumber(version) < buildNumber(now))
      throw new Error(`${PROJECTS[id].name} 现在是 ${now}，不能退回 ${version}`);
    for (const spot of PROJECTS[id].spots) find(read, spot);
  }
  for (const spot of ids.flatMap((id): readonly Spot[] => PROJECTS[id].spots)) {
    writeFileSync(
      join(root, spot.file),
      read(spot.file).replace(spot.pattern, (_, before, __, after) => `${before}${spot.value(version)}${after}`),
    );
  }
}

if (import.meta.main) {
  const names = process.argv.slice(2);
  const version = names.pop();
  if (!version || !names.length || names.some((n) => !(n in PROJECTS))) {
    console.error('用法：pnpm set-version server 0.7.1，可以一次写几个项目。现在是：');
    for (const id of PROJECT_IDS) console.error(`  ${id.padEnd(8)}${currentVersion(id)}  ${PROJECTS[id].name}`);
    process.exit(1);
  }
  const ids = names as ProjectId[];
  try {
    setVersion(ids, version);
    const title = ids.map((id) => `${PROJECTS[id].name} ${version}`).join('、');
    console.log(`改好了。接着在 CHANGELOG.md 最上面加一节“## ${title}（日期）”（CONTRIBUTING.md 7.3）`);
  } catch (err) {
    console.error((err as Error).message);
    process.exit(1);
  }
}
