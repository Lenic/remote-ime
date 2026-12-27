// 命令行模拟客户端的日志排版（tools/src/cli/log.ts）。

import type { SegmentState } from '../../../server/src/segment/index.ts';

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  candLine,
  compact,
  contextNote,
  formatResult,
  lockGroups,
  segLine,
  stateLine,
  unitDetail,
} from '../../src/cli/log.ts';

const state: SegmentState = {
  units: [
    { kind: 'hanzi', text: '张', keys: 'vh', lockId: 2, lockStart: true },
    { kind: 'hanzi', text: '三', keys: 'sj', lockId: 2 },
    { kind: 'hanzi', text: '丰', keys: 'fg', sep: true, lockId: 1, lockStart: true, edited: true },
    { kind: 'hanzi', text: '天', keys: 'tm', sep: true },
    { kind: 'pending', text: 'q' },
  ],
  cursor: 3,
  lang: 'zh',
  candidates: {
    items: [
      { text: '天', kind: 'longest' },
      { text: '田', kind: 'char' },
    ],
    page: 0,
    pages: 3,
    highlight: 1,
  },
  text: '张三丰天q',
};

test('段一行：同一次锁定的字括在一起，光标在分隔符右边', () => {
  assert.equal(segLine(state), '[张三]·[丰]·|天q');
  assert.equal(segLine({ ...state, cursor: 5, lang: 'en' }), '[张三]·[丰]·天q|  (英)');
  // 两个锁定词挨着、中间没有分隔符时也分开括
  const two: SegmentState = {
    ...state,
    units: [
      { kind: 'hanzi', text: '我', lockId: 1, lockStart: true },
      { kind: 'hanzi', text: '们', lockId: 2, lockStart: true },
    ],
    cursor: 2,
  };
  assert.equal(segLine(two), '[我][们]|');
});

test('候选一行：页码，高亮的加 *', () => {
  assert.equal(candLine(state.candidates), '候选 1/3: 1.天 *2.田');
  assert.equal(candLine(null), '');
  assert.equal(
    candLine(state.candidates, [
      { digit: 6, text: '甲→乙', applied: true },
      { digit: 7, text: '丙→丁' },
    ]),
    '候选 1/3: 1.天 *2.田 │ *6.甲→乙 7.丙→丁',
  );
  assert.equal(candLine(null, [{ digit: 6, text: '甲→乙' }]), '6.甲→乙');
  assert.equal(stateLine(state), '[张三]·[丰]·|天q   候选 1/3: 1.天 *2.田');
  assert.equal(stateLine({ ...state, candidates: null }), '[张三]·[丰]·|天q');
});

test('上下文：只显示最后 10 个字，读不到时写 lastCommit', () => {
  assert.equal(contextNote('', undefined), '光标前没有字');
  assert.equal(contextNote('今天\n天气', undefined), '上下文 5 字「今天⏎天气」');
  assert.equal(contextNote('一二三四五六七八九十甲乙', undefined), '上下文 12 字「…三四五六七八九十甲乙」');
  assert.equal(contextNote(undefined, 3), 'lastCommit=3');
  assert.equal(contextNote(undefined, undefined), '没有上下文');
});

test('单元详情、锁定词按先后', () => {
  assert.deepEqual(state.units.map(unitDetail), [
    '张(vh,锁2首)',
    '三(sj,锁2)',
    '·丰(fg,锁1首,改过)',
    '·天(tm)',
    'q(pending)',
  ]);
  assert.deepEqual(lockGroups(state), [
    { id: 1, text: '丰', edited: true },
    { id: 2, text: '张三', edited: false },
  ]);
});

test('查询结果：对象一项一行，值压成一行', () => {
  assert.equal(compact({ a: 1, b: [2, { c: 'x' }], d: null }), '{a=1 b=[2, {c=x}] d=无}');
  assert.deepEqual(formatResult('stats', { words: 3, list: [] }), ['  words: 3', '  list: （无）']);
  assert.deepEqual(formatResult('learned', null), ['learned：没有']);
  assert.deepEqual(formatResult('segs', []), ['segs：没有']);
  assert.deepEqual(formatResult('segs', [{ segId: 'a' }]), ['  {segId=a}']);
});
