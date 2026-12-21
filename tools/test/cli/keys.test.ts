// 命令行模拟客户端：终端字节解析成按键名（tools/src/cli/keys.ts）。

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseKeys, printable } from '../../src/cli/keys.ts';

test('字母、汉字、空格、回车、退格、Tab、Ctrl 组合', () => {
  assert.deepEqual(parseKeys('ab喜 '), ['a', 'b', '喜', 'SPC']);
  assert.deepEqual(parseKeys('\r\n\x7f\b\t'), ['RET', 'RET', 'DEL', 'DEL', 'TAB']);
  assert.deepEqual(parseKeys('\x01\x05\x06\x02\x07\x04\x03\x1c'), ['C-a', 'C-e', 'C-f', 'C-b', 'C-g', 'C-d', 'C-c', 'C-\\']);
});

test('Meta 是 ESC 前缀，大写字母记成 M-S-；单独一个 ESC 是 <escape>', () => {
  assert.deepEqual(parseKeys('\x1bf\x1bb\x1bn\x1bp\x1bj'), ['M-f', 'M-b', 'M-n', 'M-p', 'M-j']);
  assert.deepEqual(parseKeys('\x1bD'), ['M-S-d']);
  assert.deepEqual(parseKeys('\x1b'), ['<escape>']);
  assert.deepEqual(parseKeys('\x1b\x1b'), ['<escape>', '<escape>']);
  assert.deepEqual(parseKeys('\x1b\x7f'), ['M-DEL']);
});

test('方向键、PageUp/PageDown、Home/End、Delete；带修饰键的方向键也认', () => {
  assert.deepEqual(parseKeys('\x1b[A\x1b[B\x1b[C\x1b[D'), ['<up>', '<down>', '<right>', '<left>']);
  assert.deepEqual(parseKeys('\x1b[5~\x1b[6~\x1b[H\x1b[F\x1b[3~\x1bOD'), ['<prior>', '<next>', '<home>', '<end>', '<delete>', '<left>']);
  assert.deepEqual(parseKeys('\x1b[1;5C'), ['<right>']);
  assert.deepEqual(parseKeys('\x1b[99Z'), []);
});

test('可打印的按键', () => {
  assert.equal(printable('a'), 'a');
  assert.equal(printable('SPC'), ' ');
  assert.equal(printable('，'), '，');
  assert.equal(printable('C-a'), null);
  assert.equal(printable('<left>'), null);
});
