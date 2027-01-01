import assert from 'node:assert/strict';
import { test } from 'node:test';

import { addSyllable, NO_SYLLABLES, PrefixFilter, prefixStates } from '../../src/engine/prefixes.ts';
import { PairTable } from '../../src/engine/shuangpin.ts';
import { spellingsOf } from '../../src/engine/spelling.ts';

const stateOf = (pinyin: string) => pinyin.split(' ').reduce(addSyllable, NO_SYLLABLES);

test('开头的编号：两个音节以上的每种开头，音节从哪切开不一样就不一样', () => {
  assert.deepEqual(prefixStates('ke yi'), [stateOf('ke yi')]);
  assert.deepEqual(prefixStates('zhang san feng'), [stateOf('zhang san'), stateOf('zhang san feng')]);
  assert.deepEqual(prefixStates('ke'), []);
  assert.notEqual(stateOf('xi an'), stateOf('xian'));
  assert.notEqual(stateOf('fan gan'), stateOf('fang an'));
});

test('过滤器：收了的一定说有，没收的绝大多数说没有', () => {
  const names = Array.from({ length: 20000 }, (_, i) => `a${i} b${i * 7}`);
  const f = PrefixFilter.from(new Set(names.slice(0, 10000).map(stateOf)));
  assert.ok(names.slice(0, 10000).every((n) => f.has(stateOf(n))));
  const wrong = names.slice(10000).filter((n) => f.has(stateOf(n))).length;
  assert.ok(wrong < 500, `说错了 ${wrong} 个`);
  // 存进词库再读出来一样
  assert.ok(new PrefixFilter(Uint8Array.from(f.bytes)).has(stateOf(names[0]!)));
});

test('一个音节的几种编码：照按的在最前，只要合法的，越像越前，同一种留最像的', () => {
  const table = new PairTable(['ke', 'kua', 'le', 'xing', 'yi']);
  const also = [
    [{ key: 'l', cost: 2 }],
    [
      { key: 'e', cost: 1 },
      { key: 'q', cost: 0.5 },
    ],
  ] as const;
  assert.deepEqual(spellingsOf('kw', also, table), [
    { pair: 'kw', cost: 0 },
    { pair: 'ke', cost: 1 },
    { pair: 'le', cost: 3 },
  ]);
  assert.deepEqual(spellingsOf('xl', [undefined, [{ key: ';', cost: 3 }]], table), [{ pair: 'x;', cost: 3 }]);
  assert.deepEqual(spellingsOf('xl', undefined, table), []);
});
