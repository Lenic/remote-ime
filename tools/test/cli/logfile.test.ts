// 命令行模拟客户端的日志文件（tools/src/cli/logfile.ts）：加时间、满了轮换、只给自己读写。

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { defaultLogFile, LogFile, timestamp } from '../../src/cli/logfile.ts';

const dir = mkdtempSync(join(tmpdir(), 'cli-log-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const at = new Date(2026, 11, 21, 19, 5, 3, 7);

test('默认在数据目录的 logs/cli.log；时间是本地时间到毫秒', () => {
  assert.equal(defaultLogFile('/home/u'), join('/home/u', '.config', 'remote-ime', 'logs', 'cli.log'));
  assert.equal(timestamp(at), '2026-12-21 19:05:03.007');
});

test('每行加时间，换行写成 ⏎；没有的目录自己建，文件只给自己读写', () => {
  const path = join(dir, 'a', 'b', 'cli.log');
  const f = new LogFile(path, { now: () => at });
  f.write('RET → 上屏「你好」');
  f.write('第一行\n第二行');
  assert.equal(
    readFileSync(path, 'utf8'),
    '2026-12-21 19:05:03.007 RET → 上屏「你好」\n2026-12-21 19:05:03.007 第一行⏎第二行\n',
  );
  if (process.platform !== 'win32') {
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.equal(statSync(join(dir, 'a', 'b')).mode & 0o777, 0o700);
  }
});

test('满了就轮换：cli.log → cli.log.1 → cli.log.2，最多留 keep 个', () => {
  const path = join(dir, 'rot.log');
  writeFileSync(path, ''); // 接着已有的文件写
  const f = new LogFile(path, { now: () => at, maxBytes: 60, keep: 2 });
  for (let i = 1; i <= 7; i++) f.write(`第 ${i} 行`); // 每行 34 字节，一个文件只放得下一行
  assert.match(readFileSync(path, 'utf8'), /第 7 行\n$/);
  assert.match(readFileSync(`${path}.1`, 'utf8'), /第 6 行\n$/);
  assert.match(readFileSync(`${path}.2`, 'utf8'), /第 5 行\n$/);
  assert.throws(() => statSync(`${path}.3`));
  // 重新打开时接着算已有的大小
  const g = new LogFile(path, { now: () => at, maxBytes: 60, keep: 2 });
  g.write('第 8 行');
  assert.match(readFileSync(`${path}.1`, 'utf8'), /第 7 行\n$/);
});

test('写不进去时只报一次，之后不再写', () => {
  const path = join(dir, 'gone', 'cli.log');
  const errors: string[] = [];
  const f = new LogFile(path, { onError: (m) => errors.push(m) });
  rmSync(join(dir, 'gone'), { recursive: true });
  f.write('一');
  f.write('二');
  assert.equal(errors.length, 1);
  assert.match(errors[0]!, /写不进去/);
});
