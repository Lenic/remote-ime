import assert from 'node:assert/strict';
import { test } from 'node:test';

import { hanziContext } from '../../src/engine/context.ts';

test('上下文只留汉字，标点和英文跳过', () => {
  assert.equal(hanziContext('我用 GitHub，写代码。'), '我用写代码');
  assert.equal(hanziContext('abc, 123'), '');
});

test('上下文只留最后几个字', () => {
  assert.equal(hanziContext('一二三四五六', 3), '四五六');
});
