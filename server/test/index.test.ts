import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEFAULT_HOST, DEFAULT_PORT, PROTOCOL_VERSION } from '../src/index.ts';

test('协议主版本是 2，和 v1 不兼容', () => {
  assert.equal(PROTOCOL_VERSION, 2);
});

test('默认只监听本机 17321 端口', () => {
  assert.equal(DEFAULT_HOST, '127.0.0.1');
  assert.equal(DEFAULT_PORT, 17321);
});
