// 版本号：几处写的一致、升的时候一起变，CHANGELOG.md 里有这一版（CONTRIBUTING.md 第 7 节）。

import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { SERVER_VERSION } from '../../server/src/net/index.ts';
import { buildNumber, currentVersion, mismatches, ROOT, setVersion, SPOTS } from '../src/version.ts';

/** 把写着版本号的几个文件拷到临时目录里试。 */
function copy(t: { after: (f: () => void) => void }): string {
  const dir = mkdtempSync(join(tmpdir(), 'remote-ime-version-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const { file } of SPOTS) cpSync(join(ROOT, file), join(dir, file));
  return dir;
}

test('仓库里几处版本号一致', () => {
  assert.deepEqual(mismatches(), [], '用 pnpm set-version 改版本号，不要手改');
  assert.equal(SERVER_VERSION, currentVersion());
  for (const pkg of ['server', 'tools']) {
    const json = JSON.parse(readFileSync(join(ROOT, pkg, 'package.json'), 'utf8')) as object;
    assert.ok(!('version' in json), `${pkg}/package.json 不写版本号，以根目录的为准`);
  }
});

test('CHANGELOG.md：最上面是“未发布”，接着是现在这一版，每版都写了更新时要做什么', () => {
  const [, ...sections] = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8').split(/^## /m);
  const releases = sections.slice(sections.findIndex((s) => s.startsWith('未发布')));
  assert.match(releases[0] ?? '', /^未发布\n/);
  assert.equal(/^(\S+)（\d{4}-\d{2}-\d{2}）\n/.exec(releases[1] ?? '')?.[1], currentVersion());
  const numbers = releases.slice(1).map((s) => {
    assert.match(s, /^\*\*更新时要做：\*\*/m, s.split('\n')[0]);
    return buildNumber(s.split('（')[0]!);
  });
  assert.deepEqual(
    numbers,
    numbers.toSorted((a, b) => b - a),
    '新的在上面',
  );
});

test('升版本：几处一起变，构建号变大', (t) => {
  const dir = copy(t);
  setVersion('98.7.12', dir);
  assert.equal(currentVersion(dir), '98.7.12');
  assert.deepEqual(mismatches(dir), []);
  assert.match(
    readFileSync(join(dir, 'clients/macos/Info.plist'), 'utf8'),
    /<string>98\.7\.12<\/string>\s*<key>CFBundleVersion<\/key>\s*<string>980712<\/string>/,
  );
  const el = readFileSync(join(dir, 'clients/emacs/ime.el'), 'utf8');
  assert.match(el, /^;; Version: 98\.7\.12$/m);
  assert.match(el, /^\(defconst ime-version "98\.7\.12"\)$/m);
  assert.match(el, /^\(defconst ime-protocol-version \d+\)$/m); // 协议版本不跟着变
});

test('有一处对不上时说得出是哪里，再跑一次同一个版本就改好', (t) => {
  const dir = copy(t);
  const el = join(dir, 'clients/emacs/ime.el');
  writeFileSync(el, readFileSync(el, 'utf8').replace(/^;; Version: .*$/m, ';; Version: 0.0.1'));
  assert.deepEqual(mismatches(dir), [`clients/emacs/ime.el：写的是 0.0.1，应该是 ${currentVersion()}`]);
  setVersion(currentVersion(), dir);
  assert.deepEqual(mismatches(dir), []);
});

test('写错的版本号、往回退、找不到要改的地方：报错，一个文件也不改', (t) => {
  const dir = copy(t);
  const all = () => SPOTS.map(({ file }) => readFileSync(join(dir, file), 'utf8'));
  const before = all();
  for (const bad of ['v99.0.0', '99.0', '99.0.100', '99.01.0', '99.0.0-beta', ''])
    assert.throws(() => setVersion(bad, dir), /版本号要写成/, bad);
  assert.throws(() => setVersion('0.0.1', dir), /不能退回/);
  assert.deepEqual(all(), before);
  const el = join(dir, 'clients/emacs/ime.el');
  writeFileSync(el, 'x');
  assert.throws(() => setVersion('99.0.0', dir), /ime\.el 里应该正好有一处/);
  assert.equal(currentVersion(dir), currentVersion());
});

test('构建号按版本先后变大', () => {
  const list = ['0.2.0', '0.6.0', '0.6.1', '0.7.0', '0.10.0', '1.0.0', '1.2.3'].map(buildNumber);
  assert.deepEqual(list, [200, 600, 601, 700, 1000, 10000, 10203]);
});
