// 版本号：四个项目各有各的，一个项目里几处写的一致，CHANGELOG.md 里有现在这一版；
// 改了项目没升版本号时自动检查会失败（CONTRIBUTING.md 第 7 节）。

import type { ProjectId } from '../src/version.ts';

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import { SERVER_VERSION } from '../../server/src/net/index.ts';
import { checkRepo, checkVersions, projectsOf } from '../src/version-check.ts';
import {
  buildNumber,
  currentVersion,
  mismatches,
  PROJECT_IDS,
  PROJECTS,
  readFrom,
  ROOT,
  setVersion,
} from '../src/version.ts';

type Test = { after: (f: () => void) => void };
const FILES = [...new Set(PROJECT_IDS.flatMap((id) => PROJECTS[id].spots.map((s) => s.file)))];

/** 把写着版本号的几个文件拷到临时目录里试。 */
function copy(t: Test): string {
  const dir = mkdtempSync(join(tmpdir(), 'remote-ime-version-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of FILES) cpSync(join(ROOT, file), join(dir, file));
  return dir;
}

const versions = (dir: string) => PROJECT_IDS.map((id) => currentVersion(id, readFrom(dir)));

test('仓库里一个项目的几处版本号一致', () => {
  assert.deepEqual(mismatches(), [], '用 pnpm set-version 改版本号，不要手改');
  assert.equal(SERVER_VERSION, currentVersion('server'));
  for (const pkg of ['server', 'server/web', 'tools']) {
    const json = JSON.parse(readFileSync(join(ROOT, pkg, 'package.json'), 'utf8')) as object;
    assert.ok(!('version' in json), `${pkg}/package.json 不写版本号，以根目录的为准`);
  }
});

test('CHANGELOG.md：标题写明是哪个项目的哪一版，每个项目现在的版本都有，新的在上面，每版都写了更新时要做什么', () => {
  const [, ...sections] = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8').split(/^## /m);
  const seen = new Map<string, string[]>(PROJECT_IDS.map((id) => [PROJECTS[id].name, []]));
  for (const section of sections) {
    const title = section.split('\n')[0]!;
    const list = /^(.+)（\d{4}-\d{2}-\d{2}）$/.exec(title)?.[1];
    assert.ok(list, `标题要写成“服务端 0.7.1、Emacs 0.7.1（2026-12-31）”这样：${title}`);
    assert.match(section, /^\n\*\*更新时要做：\*\*/m, `${title}：开头写更新时要做什么`);
    if (list === '0.6.0') continue; // 所有项目共用一个版本号的时候
    for (const one of list.split('、')) {
      const [, name, version] = /^(\S+) (\S+)$/.exec(one) ?? [];
      assert.ok(name && version && seen.has(name), `不认识：${one}`);
      seen.get(name)!.push(version);
    }
  }
  for (const id of PROJECT_IDS) {
    const list = seen.get(PROJECTS[id].name)!;
    assert.equal(list[0], currentVersion(id), `CHANGELOG.md 最上面要有${PROJECTS[id].name}现在这一版`);
    const numbers = list.map(buildNumber);
    assert.deepEqual(
      numbers,
      [...new Set(numbers)].toSorted((a, b) => b - a),
      `${PROJECTS[id].name}：新的在上面，一版只写一次`,
    );
  }
});

test('升版本：只动说到的项目，它的几处一起变，构建号变大', (t) => {
  const dir = copy(t);
  const [server, , emacs, ios] = versions(dir);
  setVersion(['macos'], '98.7.12', dir);
  assert.deepEqual(versions(dir), [server, '98.7.12', emacs, ios]);
  assert.match(
    readFileSync(join(dir, 'clients/macos/Info.plist'), 'utf8'),
    /<string>98\.7\.12<\/string>\s*<key>CFBundleVersion<\/key>\s*<string>980712<\/string>/,
  );
  setVersion(['server', 'emacs'], '97.0.1', dir);
  assert.deepEqual(versions(dir), ['97.0.1', '98.7.12', '97.0.1', ios]);
  setVersion(['ios'], '96.0.2', dir);
  assert.match(
    readFileSync(join(dir, 'clients/ios/Config/Base.xcconfig'), 'utf8'),
    /^MARKETING_VERSION = 96\.0\.2\nCURRENT_PROJECT_VERSION = 960002$/m,
  );
  assert.deepEqual(mismatches(dir), []);
  const el = readFileSync(join(dir, 'clients/emacs/ime.el'), 'utf8');
  assert.match(el, /^;; Version: 97\.0\.1$/m);
  assert.match(el, /^\(defconst ime-version "97\.0\.1"\)$/m);
  assert.match(el, /^\(defconst ime-protocol-version \d+\)$/m); // 协议版本不跟着变
});

test('有一处对不上时说得出是哪里，再跑一次同一个版本就改好', (t) => {
  const dir = copy(t);
  const el = join(dir, 'clients/emacs/ime.el');
  const now = currentVersion('emacs');
  writeFileSync(el, readFileSync(el, 'utf8').replace(/^\(defconst ime-version .*$/m, '(defconst ime-version "0.0.1")'));
  assert.deepEqual(mismatches(dir), [`clients/emacs/ime.el：写的是 0.0.1，应该是 ${now}`]);
  setVersion(['emacs'], now, dir);
  assert.deepEqual(mismatches(dir), []);
});

test('写错的版本号、往回退、找不到要改的地方：报错，一个文件也不改', (t) => {
  const dir = copy(t);
  const all = () => FILES.map((file) => readFileSync(join(dir, file), 'utf8'));
  const before = all();
  for (const bad of ['v99.0.0', '99.0', '99.0.100', '99.01.0', '99.0.0-beta', ''])
    assert.throws(() => setVersion(PROJECT_IDS, bad, dir), /版本号要写成/, bad);
  assert.throws(() => setVersion(['server', 'emacs'], '0.0.1', dir), /服务端 现在是 .*不能退回/);
  assert.deepEqual(all(), before);
  writeFileSync(join(dir, 'clients/emacs/ime.el'), 'x');
  assert.throws(() => setVersion(['server', 'emacs'], '99.0.0', dir), /ime\.el 里应该正好有一处/);
  assert.equal(currentVersion('server', readFrom(dir)), currentVersion('server'));
});

test('命令行：项目写错时列出每个项目现在的版本', () => {
  for (const args of [[], ['0.7.0'], ['server'], ['android', '0.7.0']]) {
    const r = spawnSync(process.execPath, [join(ROOT, 'tools/src/version.ts'), ...args], { encoding: 'utf8' });
    assert.equal(r.status, 1, args.join(' '));
    for (const id of PROJECT_IDS) assert.match(r.stderr, new RegExp(`${id} +${currentVersion(id)}`));
  }
});

test('构建号按版本先后变大', () => {
  const list = ['0.2.0', '0.6.0', '0.6.1', '0.7.0', '0.10.0', '1.0.0', '1.2.3'].map(buildNumber);
  assert.deepEqual(list, [200, 600, 601, 700, 1000, 10000, 10203]);
});

test('哪个文件算哪个项目的', () => {
  const list: Record<string, ProjectId | ProjectId[] | undefined> = {
    'server/src/main.ts': 'server',
    'server/package.json': 'server',
    'server/web/bar.html': 'server',
    'server/web/settings/config.tsx': 'server',
    'tools/src/build.ts': 'server', // 建出来的词库是服务端在用
    'tools/src/cli/client.ts': 'server',
    'clients/macos/Sources/RemoteIme/main.swift': 'macos',
    'clients/macos/build.sh': 'macos',
    'clients/core/Sources/RemoteImeCore/ImeClient.swift': ['macos', 'ios'], // 两个客户端共用
    'clients/ios/Keyboard/KeyboardSession.swift': 'ios',
    'clients/ios/Kit/Sources/RemoteImeMobile/RemoteEngine.swift': 'ios',
    'clients/ios/install.sh': 'ios',
    'clients/emacs/ime.el': 'emacs',
    'server/test/net/session.test.ts': undefined,
    'server/web/README.md': undefined,
    'server/web/tsconfig.json': undefined,
    'tools/src/eval.ts': undefined,
    'tools/src/eval/tab.ts': undefined,
    'tools/src/bench.ts': undefined,
    'tools/src/version-check.ts': undefined,
    'tools/test/build.test.ts': undefined,
    'tools/package.json': undefined,
    'clients/macos/Tests/RemoteImeUITests/CandidatePanelTests.swift': undefined,
    'clients/macos/README.md': undefined,
    'clients/core/Tests/RemoteImeCoreTests/ImeClientTests.swift': undefined,
    'clients/core/Sources/RemoteImeTesting/Fakes.swift': undefined,
    'clients/ios/Kit/Tests/RemoteImeMobileTests/PiecesTests.swift': undefined,
    'clients/ios/README.md': undefined,
    'clients/emacs/test/ime-test.el': undefined,
    'docs/faq.md': undefined,
    'package.json': undefined,
    'pnpm-lock.yaml': undefined,
    '.github/workflows/ci.yml': undefined,
  };
  for (const [file, id] of Object.entries(list)) assert.deepEqual(projectsOf(file), [id ?? []].flat(), file);
});

test('改了却没升、升了一个漏了另一个、往回退：说出是哪个项目，给出要跑的命令', (t) => {
  const [old, dir] = [copy(t), copy(t)];
  for (const d of [old, dir]) setVersion(PROJECT_IDS, '99.1.2', d);
  const check = (...files: string[]) => checkVersions(files, readFrom(old), readFrom(dir));
  assert.deepEqual(check('docs/faq.md', 'server/test/a.test.ts'), []);
  const [problem, ...rest] = check('server/src/a.ts');
  assert.deepEqual(rest, []);
  assert.match(problem!, /服务端：代码改了，版本号没有升。原来是 99\.1\.2，现在是 99\.1\.2/);
  assert.match(problem!, /server\/src\/a\.ts/);
  assert.match(problem!, /pnpm set-version server 99\.1\.3$/m);
  assert.match(problem!, /pnpm set-version server 99\.2\.0$/m);

  setVersion(['server'], '99.1.3', dir);
  assert.deepEqual(check('server/src/a.ts'), []);
  const both = check('server/src/a.ts', 'clients/emacs/ime.el');
  assert.equal(both.length, 1);
  assert.match(both[0]!, /^Emacs：代码改了/);
  assert.equal(checkVersions(['server/src/a.ts'], readFrom(dir), readFrom(old)).length, 1, '往回退也不行');

  // 两个客户端共用的代码：两个都要升
  const shared = check('clients/core/Sources/RemoteImeCore/Protocol.swift');
  assert.deepEqual(
    shared.map((p) => p.split('：')[0]),
    ['macOS', 'iOS'],
  );
});

test('真的仓库里：从分叉的地方比起，main 上后来的改动不算；没升时命令以失败结束', (t) => {
  const dir = copy(t);
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args],
      { cwd: dir, stdio: 'pipe' },
    );
  const write = (file: string, text: string) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
    git('add', '-A');
    git('commit', '-qm', file);
  };
  for (const f of ['version.ts', 'version-check.ts']) cpSync(join(ROOT, 'tools/src', f), join(dir, 'tools/src', f));
  git('init', '-qb', 'main');
  write('server/src/旧.ts', '1');
  git('checkout', '-qb', 'feat');
  write('docs/a.md', '1');
  git('checkout', '-q', 'main');
  write('clients/macos/a.swift', '1'); // 别人合进 main 的
  git('checkout', '-q', 'feat');
  assert.deepEqual(checkRepo('main', dir), []);

  write('server/src/旧.ts', '2');
  const run = () =>
    spawnSync(process.execPath, [join(dir, 'tools/src/version-check.ts'), 'main'], { cwd: dir, encoding: 'utf8' });
  let r = run();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /服务端：代码改了，版本号没有升[^]*server\/src\/旧\.ts[^]*pnpm set-version server/);

  setVersion(['server'], '99.0.0', dir);
  r = run();
  assert.equal(r.status, 0, r.stderr);

  // main 上还没有的项目：第一次加进来不用比，合进去以后才比
  git('checkout', '-q', 'main');
  git('rm', '-rq', 'clients/ios');
  git('commit', '-qm', '还没有 iOS');
  git('checkout', '-qb', 'ios');
  cpSync(join(ROOT, 'clients/ios/Config/Base.xcconfig'), join(dir, 'clients/ios/Config/Base.xcconfig'));
  write('clients/ios/App/a.swift', '1');
  assert.deepEqual(checkRepo('main', dir), []);
  git('branch', '-f', 'main', 'ios');
  write('clients/ios/App/a.swift', '2');
  assert.match(checkRepo('main', dir).join(), /^iOS：代码改了/);

  r = spawnSync(process.execPath, [join(dir, 'tools/src/version-check.ts'), '没有'], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /没法和 没有 比[^]*git fetch origin/);
});
