// 命令行模拟客户端的画面（tools/src/cli/render.ts）。

import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { SegmentState } from '../../../server/src/segment/index.ts';
import { ImeClient } from '../../src/cli/client.ts';
import { candidateLines, charWidth, renderScreen, segmentCells, segmentText, textWidth } from '../../src/cli/render.ts';

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');

const state: SegmentState = {
  units: [
    { kind: 'hanzi', text: '张', keys: 'vh', lockId: 1, lockStart: true },
    { kind: 'hanzi', text: '三', keys: 'sj', lockId: 1 },
    { kind: 'hanzi', text: '丰', keys: 'fg', sep: true },
  ],
  cursor: 2,
  lang: 'zh',
  candidates: { items: [{ text: '丰', kind: 'longest' }, { text: '风', kind: 'char' }], page: 0, pages: 2, highlight: 1 },
  text: '张三丰',
};

test('字宽：汉字和全角标点两列', () => {
  assert.equal(charWidth('我'), 2);
  assert.equal(charWidth('，'), 2);
  assert.equal(charWidth('a'), 1);
  assert.equal(textWidth('a我b'), 4);
});

test('段：锁定的字粗下划线，分隔符在光标左边', () => {
  assert.equal(segmentText(state), '[张][三]·|丰');
  const { cells, cursorCell } = segmentCells(state, '·');
  assert.deepEqual(cells.map((c) => c.ch), ['张', '三', '·', '丰']);
  assert.equal(cursorCell, 3);
  assert.notEqual(cells[0]!.sgr, cells[3]!.sgr);
  assert.equal(segmentText({ ...state, cursor: 3 }), '[张][三]·丰|');
});

test('候选条：页内序号、高亮反色、页码；竖排一行一个', () => {
  const [line] = candidateLines(state, false);
  assert.equal(strip(line!), '1.丰  2.风  1/2');
  assert.match(line!, /\x1b\[7m2\.风/);
  assert.equal(candidateLines(state, true).length, 3);
  assert.deepEqual(candidateLines({ ...state, candidates: null }, false), []);
});

test('整屏：状态、文档接上段、候选条、说明，光标放在段里的光标处', () => {
  const c = new ImeClient({ url: 'ws://x', password: '' });
  c.link = 'online';
  c.doc = '第一行\n前面';
  c.seg = { id: 's1', state };
  const screen = renderScreen(c, 'ws://x', 80, 24);
  const text = strip(screen);
  assert.match(text, /\[中\] 已连接/);
  assert.match(text, /第一行/);
  assert.match(text, /前面张三·丰/);
  assert.match(text, /1\.丰  2\.风/);
  // 文档从第 4 行开始，段在第 5 行；“前面张三·”占 9 列，光标在第 10 列
  assert.match(screen, /\x1b\[5;10H$/);
});
