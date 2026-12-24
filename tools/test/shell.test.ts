// 仓库里的 shell 脚本在 macOS 自带的 bash 3.2 里也要能跑。

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

test('脚本里变量名后面紧跟中文时写成 ${…}', () => {
  // bash 3.2 会把中文的头几个字节当成变量名的一部分，set -u 时报 unbound variable 退出
  const files = execFileSync('git', ['ls-files', '-z', '*.sh', '*.yml'], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);
  assert.ok(files.includes('clients/macos/build.sh'));
  for (const f of files) {
    readFileSync(join(root, f), 'utf8')
      .split('\n')
      .forEach((line, i) => {
        assert.doesNotMatch(line, /\$[A-Za-z_][A-Za-z0-9_]*\P{ASCII}/u, `${f}:${i + 1}`);
      });
  }
});
