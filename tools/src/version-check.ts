// 自动检查：改了哪个项目，它的版本号就要跟着升（CONTRIBUTING.md 7.1，Lenic 定）。
//
//   pnpm check-version             和 origin/main 比
//   pnpm check-version HEAD^1      和指定的提交比
//
// 从分叉的地方比起，没提交的改动也算（新文件要先 git add）。只看版本号有没有升，不看升得对不对。

import type { ProjectId, Read } from './version.ts';

import { execFileSync } from 'node:child_process';

import { buildNumber, currentVersion, PROJECT_IDS, PROJECTS, readFrom, ROOT } from './version.ts';

/** 文档、测试、只管类型检查和生成代码的配置：改了用的人看不出，不用升。 */
const IGNORED =
  /\.md$|^server\/test\/|^clients\/emacs\/test\/|^clients\/(macos|core|ios\/Kit)\/Tests\/|^clients\/core\/Sources\/RemoteImeTesting\/|\/(tsconfig|components)\.json$/;

/** tools/ 里只有开发时用的：量准确率和速度、画图标、管版本号。别的（建词库、命令行客户端）算服务端的。 */
const DEV_TOOLS = /^tools\/(?!src\/)|^tools\/src\/(eval|bench|macos-icon|version|version-check)(\.ts$|\/)/;

/** 一个文件算哪些项目的；一个都不算的，改它不用升版本号。 */
export function projectsOf(file: string): ProjectId[] {
  if (IGNORED.test(file) || DEV_TOOLS.test(file)) return [];
  if (file.startsWith('clients/core/')) return ['macos', 'ios']; // 两个客户端共用的
  if (file.startsWith('clients/macos/')) return ['macos'];
  if (file.startsWith('clients/ios/')) return ['ios'];
  if (file.startsWith('clients/emacs/')) return ['emacs'];
  if (file.startsWith('server/') || file.startsWith('tools/')) return ['server'];
  return [];
}

/** 改了却没升版本号的项目，每个一段说明；没有问题时是空的。isNew：这次才加进来的项目，没有原来的号可比。 */
export function checkVersions(
  files: readonly string[],
  before: Read,
  after: Read,
  isNew: (id: ProjectId) => boolean = () => false,
): string[] {
  return PROJECT_IDS.flatMap((id) => {
    const changed = files.filter((f) => projectsOf(f).includes(id));
    if (!changed.length || isNew(id)) return [];
    const [was, now] = [currentVersion(id, before), currentVersion(id, after)];
    if (buildNumber(now) > buildNumber(was)) return [];
    const { name } = PROJECTS[id];
    const more = changed.length > 3 ? `等 ${changed.length} 个文件` : '';
    const [major, minor, patch] = was.split('.').map(Number) as [number, number, number];
    return [
      [
        `${name}：代码改了，版本号没有升。原来是 ${was}，现在是 ${now}`,
        `  改了 ${changed.slice(0, 3).join('、')}${more}`,
        `  只修了问题：pnpm set-version ${id} ${major}.${minor}.${patch + 1}`,
        `  有新功能，或者手感、默认值变了：pnpm set-version ${id} ${major}.${minor + 1}.0`,
        `  再在 CHANGELOG.md 最上面写这一版有什么变化。规则见 CONTRIBUTING.md 第 7 节。`,
      ].join('\n'),
    ];
  });
}

/** 和 base 分叉以后改了哪些文件、有哪些没升版本号的。 */
export function checkRepo(base: string, root = ROOT): string[] {
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });
  const from = git('merge-base', base, 'HEAD').trim();
  // 改名当成删一个加一个，免得从一个项目挪到另一个时只看到新的那边
  const files = git('diff', '--name-only', '--no-renames', '-z', from).split('\0').filter(Boolean);
  // 写版本号的文件那时还没有：是新项目
  const isNew = (id: ProjectId) => !git('ls-tree', '--name-only', from, '--', PROJECTS[id].spots[0].file).trim();
  return checkVersions(files, (file) => git('show', `${from}:${file}`), readFrom(root), isNew);
}

if (import.meta.main) {
  const base = process.argv[2] ?? 'origin/main';
  try {
    const problems = checkRepo(base);
    if (problems.length) {
      console.error(problems.join('\n\n'));
      process.exit(1);
    }
    console.log('版本号没有问题：改了的项目都升了');
  } catch (err) {
    console.error(`没法和 ${base} 比：${(err as Error).message}`);
    console.error('先 git fetch origin；换一个提交比就写在后面：pnpm check-version <提交>');
    process.exit(1);
  }
}
