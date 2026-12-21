import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import { defaultDataDir } from '../src/data-dir.ts';

test('默认数据目录在 ~/.config/remote-ime', () => {
  assert.equal(defaultDataDir('/home/lenic'), join('/home/lenic', '.config', 'remote-ime'));
});
