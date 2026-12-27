// 命令行模拟客户端的画面（tools/src/cli/render.ts）。

/* eslint-disable no-control-regex -- 查的就是终端控制码 */

import type { SegmentState } from '../../../server/src/segment/index.ts';

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { charWidth, textWidth } from '../../../server/src/segment/width.ts';
import { ImeClient } from '../../src/cli/client.ts';
import { candidateLines, clip, logRows, renderScreen, segmentCells, segmentText } from '../../src/cli/render.ts';

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');

const state: SegmentState = {
  units: [
    { kind: 'hanzi', text: '张', keys: 'vh', lockId: 1, lockStart: true },
    { kind: 'hanzi', text: '三', keys: 'sj', lockId: 1 },
    { kind: 'hanzi', text: '丰', keys: 'fg', sep: true },
  ],
  cursor: 2,
  lang: 'zh',
  candidates: {
    items: [
      { text: '丰', kind: 'longest' },
      { text: '风', kind: 'char' },
    ],
    page: 0,
    pages: 2,
    highlight: 1,
  },
  text: '张三丰',
};

test('字宽：汉字和全角标点两列', () => {
  assert.equal(charWidth('我'), 2);
  assert.equal(charWidth('，'), 2);
  assert.equal(charWidth('a'), 1);
  assert.equal(textWidth('a我b'), 4);
  for (const e of ['☕', '❤️', '🙆‍♂️', '🇨🇳', '1️⃣']) assert.equal(textWidth(e), 2, e);
});

test('段：锁定的字粗下划线，分隔符在光标左边', () => {
  assert.equal(segmentText(state), '[张][三]·|丰');
  const { cells, cursorCell } = segmentCells(state, '·');
  assert.deepEqual(
    cells.map((c) => c.ch),
    ['张', '三', '·', '丰'],
  );
  assert.equal(cursorCell, 3);
  assert.notEqual(cells[0]!.sgr, cells[3]!.sgr);
  assert.equal(segmentText({ ...state, cursor: 3 }), '[张][三]·丰|');
});

test('一个 emoji 有几个码点也只占一格，光标不会停在中间', () => {
  const s: SegmentState = {
    units: [
      { kind: 'emoji', text: '🙆‍♂️' },
      { kind: 'hanzi', text: '好', keys: 'hk' },
    ],
    cursor: 1,
    lang: 'zh',
    candidates: null,
    text: '🙆‍♂️好',
  };
  const { cells, cursorCell } = segmentCells(s, '·');
  assert.deepEqual(
    cells.map((c) => c.ch),
    ['🙆‍♂️', '好'],
  );
  assert.equal(cursorCell, 1);
});

test('英文段的引导符：段里还没有内容时画，光标在它后面', () => {
  const empty: SegmentState = { units: [], cursor: 0, lang: 'en', candidates: null, text: '', leader: '`' };
  assert.equal(segmentText(empty), '`|');
  const { cells, cursorCell } = segmentCells(empty, 'ˌ');
  assert.deepEqual(
    cells.map((c) => c.ch),
    ['`'],
  );
  assert.equal(cursorCell, 1);
});

test('候选条：页内序号、高亮反色、页码；竖排一行一个', () => {
  const [line] = candidateLines(state, false);
  assert.equal(strip(line!), '1.丰  2.风  1/2');
  assert.match(line!, /\x1b\[7m2\.风/);
  assert.equal(candidateLines(state, true).length, 3);
  assert.deepEqual(candidateLines({ ...state, candidates: null }, false), []);
});

test('候选条：可能转错的词隔开画在最后，改上去了的画下划线；没有候选时只画它们', () => {
  const lines = (s: SegmentState, vertical = false) => candidateLines(s, vertical).map(strip);
  const both = {
    ...state,
    changes: [
      { digit: 6, text: '时间→事件', applied: true as const },
      { digit: 7, text: '及是→几十' },
    ],
  };
  assert.deepEqual(lines(both), ['1.丰  2.风  1/2  │  6.时间→事件  7.及是→几十']);
  assert.ok(candidateLines(both, false)[0]!.includes('\x1b[4m时间→事件'));
  assert.deepEqual(lines(both, true).slice(-3), ['──', '6.时间→事件', '7.及是→几十']);
  assert.deepEqual(lines({ ...both, candidates: null }), ['6.时间→事件  7.及是→几十']);
});

/** 直接设模拟文档的文字，光标放在 at（默认末尾）。 */
function setDoc(c: ImeClient, text: string, at?: number): void {
  c.app.chars = Array.from(text);
  c.app.cursor = at ?? c.app.chars.length;
}

test('整屏：状态、文档接上段、候选条、说明，光标放在段里的光标处', () => {
  const c = new ImeClient({ url: 'ws://x', password: '' });
  c.link = 'online';
  setDoc(c, '第一行\n前面');
  c.seg = { id: 's1', state };
  const screen = renderScreen(c, 'ws://x', 80, 24);
  const text = strip(screen);
  assert.match(text, /\[中\] 已连接/);
  assert.match(text, /第一行/);
  assert.match(text, /前面张三ˌ丰/);
  assert.match(text, /1\.丰 {2}2\.风/);
  // 文档从第 4 行开始，段在第 5 行；“前面张三ˌ”占 9 列，光标在第 10 列
  assert.match(screen, /\x1b\[5;10H$/);
});

test('整屏：文档光标在中间时段画在光标处，后面的文字接在段后面', () => {
  const c = new ImeClient({ url: 'ws://x', password: '' });
  c.link = 'online';
  setDoc(c, '前面后面', 2);
  c.seg = { id: 's1', state: { ...state, cursor: 3 } };
  const screen = renderScreen(c, 'ws://x', 80, 24);
  assert.match(strip(screen), /前面张三ˌ丰后面/);
  // “前面张三ˌ丰”占 11 列，光标在段尾，第 12 列；文档在第 4 行
  assert.match(screen, /\x1b\[4;12H$/);
  // 没有段时光标在文档光标处
  c.seg = null;
  assert.match(renderScreen(c, 'ws://x', 80, 24), /\x1b\[4;5H$/);
});

test('日志区：最近几条，长了截掉；查询框打开时光标在框里', () => {
  const c = new ImeClient({ url: 'ws://x', password: '' });
  c.link = 'online';
  for (let i = 0; i < 20; i++) c.logs.push(`日志 ${i}`);
  c.logs.push('长'.repeat(100));
  const text = strip(renderScreen(c, 'ws://x', 40, 24));
  assert.match(text, /日志 19/);
  assert.doesNotMatch(text, /日志 10\b/);
  assert.match(text, /长…/);
  const screen = renderScreen(c, 'ws://x', 40, 24, 'word');
  assert.match(strip(screen), /查询> word/);
  // 查询框是日志区最后一行：3 行抬头 + 文档 + 日志区
  const rows = 24;
  const body = rows - 3 - (1 + logRows(rows) + 1 + 1 + 1 + 5);
  assert.ok(screen.endsWith(`\x1b[${3 + body + 1 + logRows(rows)};${textWidth('查询> word') + 1}H`));
});

test('按显示宽度截断', () => {
  assert.equal(clip('abc', 3), 'abc');
  assert.equal(clip('abcd', 3), 'ab…');
  assert.equal(clip('我们他们', 5), '我们…');
});
