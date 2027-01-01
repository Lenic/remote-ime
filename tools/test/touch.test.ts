import assert from 'node:assert/strict';
import { test } from 'node:test';

import { alsoAt, habitOf, pressedAt, random, tapsOf } from '../src/eval/touch.ts';

// 和 iOS 的 PiecesTests.testAlso 是同一组落点、同一组数：评测里的键盘和真的键盘要一样
const CASES: [x: number, y: number, pressed: string, also: [string, number][]][] = [
  [
    99.33,
    27.5,
    'e',
    [
      ['w', 3.5],
      ['r', 3.5],
    ],
  ],
  [
    76,
    27.5,
    'w',
    [
      ['e', 1.12],
      ['q', 3.5],
    ],
  ],
  [
    76,
    48,
    'w',
    [
      ['e', 1.12],
      ['s', 2.44],
      ['q', 3.5],
      ['d', 3.55],
    ],
  ],
  [350, 81.5, ';', [['l', 0.51]]],
  [
    200,
    160,
    'v',
    [
      ['c', 3.5],
      ['b', 3.5],
    ],
  ],
];

test('落点算出按下的键和还像哪几个', () => {
  for (const [x, y, pressed, also] of CASES) {
    assert.equal(pressedAt({ x, y }), pressed);
    assert.deepEqual(
      alsoAt({ x, y }, pressed).map((k) => [k.key, k.cost]),
      also,
      `${x}, ${y}`,
    );
  }
});

// 和 iOS 的 HabitsTests.testShifts 是同一组数
test('手往哪边偏：按得少的往同一只手的平均靠，旁边的键可能比按下的还像', () => {
  const at = (x: number, y: number) => ({ x, y });
  const habit = habitOf(
    new Map([
      ['w', [at(-14, 4), at(-10, 2)]],
      ['e', [at(-9, 0)]],
      ['o', [at(12, -3), at(16, 3), at(14, 0)]],
    ]),
  );
  const shifts = { w: [-6.323, 1.477], e: [-4.154, 0.346], a: [-2.538, 0.462], o: [8.615, 0], l: [3.231, 0] };
  for (const [key, [x, y]] of Object.entries(shifts)) {
    assert.ok(Math.abs(habit(key).x - x!) < 0.001 && Math.abs(habit(key).y - y!) < 0.001, key);
  }
  const also = (x: number, y: number) => alsoAt({ x, y }, pressedAt({ x, y }), habit).map((k) => [k.key, k.cost]);
  assert.deepEqual(also(78, 27.5), [
    ['e', -0.86],
    ['q', 3.5],
  ]);
  assert.deepEqual(also(345, 60), [
    [';', 1.67],
    ['o', 1.68],
    ['k', 3.5],
    ['p', 3.74],
  ]);
});

test('造落点：种子一样就一样；要求没按错时一个都不错', () => {
  const keys = 'keyix;'.repeat(20);
  const tap = (seed: number, clean: boolean) =>
    tapsOf(keys, { mm: 2, clean }, random(seed))
      .map((t) => t.key)
      .join('');
  assert.equal(tap(1, false), tap(1, false));
  assert.notEqual(tap(1, false), keys);
  assert.equal(tap(1, true), keys);
});
