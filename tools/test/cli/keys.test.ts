// 命令行模拟客户端：终端字节解析成按键名（tools/src/cli/keys.ts）。

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { expandKeys, InputSplitter, parseKeys, printable } from '../../src/cli/keys.ts';

test('字母、汉字、空格、回车、退格、Tab、Ctrl 组合', () => {
  assert.deepEqual(parseKeys('ab喜 '), ['a', 'b', '喜', 'SPC']);
  assert.deepEqual(parseKeys('\r\n\x7f\b\t'), ['RET', 'RET', 'DEL', 'DEL', 'TAB']);
  assert.deepEqual(parseKeys('\x01\x05\x06\x02\x07\x04\x03\x1c'), [
    'C-a',
    'C-e',
    'C-f',
    'C-b',
    'C-g',
    'C-d',
    'C-c',
    'C-\\',
  ]);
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
  assert.deepEqual(parseKeys('\x1b[5~\x1b[6~\x1b[H\x1b[F\x1b[3~\x1bOD'), [
    '<prior>',
    '<next>',
    '<home>',
    '<end>',
    '<delete>',
    '<left>',
  ]);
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

test('Shift+Delete 记成 S-<delete>（删词的备用键），别的修饰键不管', () => {
  assert.deepEqual(parseKeys('\x1b[3;2~\x1b[3;5~\x1b[5;2~'), ['S-<delete>', '<delete>', '<prior>']);
});

test('--keys 的写法：按键名一个一个，连着的字符逐个按', () => {
  assert.deepEqual(expandKeys('vhsjfg M-b 1 RET'), ['v', 'h', 's', 'j', 'f', 'g', 'M-b', '1', 'RET']);
  assert.deepEqual(expandKeys('  C-\\ hi SPC <left> M-S-d S-<delete> <sleep:600> '), [
    'C-\\',
    'h',
    'i',
    'SPC',
    '<left>',
    'M-S-d',
    'S-<delete>',
    '<sleep:600>',
  ]);
  assert.deepEqual(expandKeys(''), []);
});

test('终端里的粘贴：带标记的内容是一整块，不拆成按键；分几次送来也接得上', () => {
  const one = new InputSplitter();
  assert.deepEqual(one.feed('ab\x1b[200~x\r\n\x1b[Ay。\x1b[201~\r'), [
    { keys: ['a', 'b'] },
    { paste: 'x\r\n\x1b[Ay。' },
    { keys: ['RET'] },
  ]);
  const two = new InputSplitter();
  assert.deepEqual(two.feed('\x1b[200~foo'), []);
  assert.deepEqual(two.feed('bar\x1b[2'), []);
  assert.deepEqual(two.feed('01~c'), [{ paste: 'foobar' }, { keys: ['c'] }]);
  assert.deepEqual(two.feed('\x1b[A'), [{ keys: ['<up>'] }]);
});
