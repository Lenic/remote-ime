// 给小模型看的上文（server/src/rerank/recent.ts）：按应用分开记，接得上才接，不留粘贴的和没有汉字的。

import type { Unit } from '../../src/segment/index.ts';

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { RECENT_CHARS, RecentText } from '../../src/rerank/recent.ts';

const HAN = /\p{Script=Han}/u;
const units = (text: string): Unit[] =>
  Array.from(text, (ch) => ({ kind: HAN.test(ch) ? 'hanzi' : /[a-z ]/i.test(ch) ? 'en' : 'punct', text: ch }) as Unit);

/** 打一段：开始时光标前面读到的是 context，上屏的是 text。返回这一段看到的上文。 */
function type(r: RecentText, app: string, text: string, at: Parameters<RecentText['before']>[1] = {}): string {
  const before = r.before(app, at);
  r.add(app, before, units(text), false);
  return before;
}

describe('最近的文字', () => {
  test('读得到、正好接在刚打的后面：用更长的；挪到别处了：只用读到的', () => {
    const r = new RecentText();
    type(r, 'a', '今天天气很好，', { context: '' });
    type(r, 'a', '我们出去走走。', { context: '很好，' });
    assert.equal(r.before('a', { context: '走走。' }), '今天天气很好，我们出去走走。');
    assert.equal(r.before('a', { context: '走走。\n  ' }), '今天天气很好，我们出去走走。\n  ');
    assert.equal(r.before('a', { context: '别的地方' }), '别的地方');
    type(r, 'a', '的字', { context: '别的地方' });
    assert.equal(r.before('a', { context: '地方的字' }), '别的地方的字');
  });

  test('前面是空的（刚发出去一条），或者不知道光标在哪：当作另起一行', () => {
    const r = new RecentText();
    type(r, 'a', '在吗');
    assert.equal(r.before('a', { context: '' }), '在吗\n');
    assert.equal(type(r, 'a', '我到了'), '在吗\n');
    assert.equal(r.before('a', {}), '在吗\n我到了\n');
  });

  test('读不到，但知道上一段还剩几个字在光标前：接着它，删掉的去掉', () => {
    const r = new RecentText();
    type(r, 'a', '在吗。');
    type(r, 'a', '我到了');
    assert.equal(r.before('a', { kept: 3 }), '在吗。\n我到了');
    assert.equal(r.before('a', { kept: 1 }), '在吗。\n我');
  });

  test('每个应用各记各的，切走再切回来还在', () => {
    const r = new RecentText();
    type(r, 'a', '甲说的');
    type(r, 'b', '乙说的');
    assert.equal(r.before('a', {}), '甲说的\n');
    assert.equal(r.before('b', {}), '乙说的\n');
    assert.equal(r.before('c', {}), '');
    r.clear();
    assert.equal(r.before('a', {}), '');
  });

  test('粘贴的内容不留；一个汉字都没有的段不留', () => {
    const r = new RecentText();
    r.add('a', '', [...units('看这个'), { kind: 'paste', text: '机密内容', shown: '[…]' }, ...units('对吗')], false);
    assert.equal(r.before('a', {}), '看这个对吗\n');
    assert.equal(r.before('a', { kept: 8 }), '看这个对', '“对吗”删掉了一个字；粘贴的四个字也算在字数里');
    assert.equal(r.before('a', { kept: 4 }), '看这个');
    type(r, 'a', 'hunter');
    assert.equal(r.before('a', {}), '看这个对吗\n');
  });

  test('最多留 180 个字；满了一次丢掉一截，之后好几段开头都不变', () => {
    const r = new RecentText();
    const heads = new Set<string>();
    for (let i = 0; i < 60; i++) {
      const before = type(r, 'a', '一二三四五六七八九十', { context: i ? '八九十' : '' });
      assert.ok(Array.from(before).length <= RECENT_CHARS);
      heads.add(`${Array.from(before).length < 120 && i > 20}`);
    }
    assert.deepEqual([...heads], ['false']);
    assert.ok(Array.from(r.before('b', { context: '长'.repeat(200) })).length <= RECENT_CHARS);
  });
});
