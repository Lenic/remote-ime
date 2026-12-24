// 设置页的用户词库（需求第 10 节）：分类、搜索、排序、分页，删学到的词，恢复删掉的系统词。

import type { WordQuery } from '../../src/learn/words.ts';

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { EN_PINYIN } from '../../src/learn/english.ts';
import { UserStore } from '../../src/learn/store.ts';
import { forgetWords, listWords, restoreWords } from '../../src/learn/words.ts';

import { make, pairs, pickText } from './fixtures.ts';

function filled(): UserStore {
  const store = new UserStore(':memory:');
  const put = (pinyin: string, text: string, count: number, last: number, made = false) =>
    store.putWord({ pinyin, text, count, last, made });
  put('zhang san feng', '张三丰', 2, 300, true);
  put('chen xiao feng', '陈小丰', 5, 100, true);
  put('lv xing', '旅行', 9, 200);
  put('xi huan', '喜欢', 3, 400);
  put(EN_PINYIN, 'GitHub', 4, 500);
  put(EN_PINYIN, 'remote-ime', 1, 600, true);
  store.hide('xi huan', '西环');
  store.hide(EN_PINYIN, 'window');
  return store;
}

describe('需求第 10 节 用户词库列表', () => {
  const texts = (store: UserStore, q: Partial<WordQuery>) =>
    listWords(store, { kind: 'made', limit: 20, ...q }).words.map((w) => w.text);

  test('分四类，各有多少；最近的在前，或者次数多的在前', () => {
    const store = filled();
    const page = listWords(store, { kind: 'made', limit: 20 });
    assert.deepEqual(page.counts, { made: 2, sys: 2, en: 2, hidden: 2 });
    assert.deepEqual(page.words[0], { pinyin: 'zhang san feng', text: '张三丰', count: 2, last: 300 });
    assert.deepEqual(texts(store, { sort: 'count' }), ['陈小丰', '张三丰']);
    assert.deepEqual(texts(store, { kind: 'sys' }), ['喜欢', '旅行']);
    assert.deepEqual(texts(store, { kind: 'en' }), ['remote-ime', 'GitHub']);
    assert.deepEqual(listWords(store, { kind: 'hidden', limit: 20 }).words, [
      { pinyin: EN_PINYIN, text: 'window' },
      { pinyin: 'xi huan', text: '西环' },
    ]);
  });

  test('搜索：汉字、全拼、声母、英文不分大小写；每一类的个数跟着变', () => {
    const store = filled();
    assert.deepEqual(texts(store, { q: '丰' }), ['张三丰', '陈小丰']);
    for (const q of ['zhangsan', 'zhang san', "zhang'san", 'ZSF', ' zs '])
      assert.deepEqual(texts(store, { q }), ['张三丰'], q);
    for (const q of ['lüxing', 'lvx']) assert.deepEqual(texts(store, { kind: 'sys', q }), ['旅行'], q);
    assert.deepEqual(texts(store, { kind: 'en', q: 'github' }), ['GitHub']);
    assert.deepEqual(texts(store, { kind: 'en', q: 'en' }), [], '英文词的“读音”不拿来搜');
    assert.deepEqual(listWords(store, { kind: 'made', q: 'xihuan', limit: 20 }), {
      counts: { made: 0, sys: 1, en: 0, hidden: 1 },
      words: [],
    });
  });

  test('分页', () => {
    const store = new UserStore(':memory:');
    for (let i = 0; i < 45; i++) store.putWord({ pinyin: EN_PINYIN, text: `w${i}`, count: 1, last: i, made: true });
    const page = listWords(store, { kind: 'en', offset: 40, limit: 20 });
    assert.equal(page.counts.en, 45);
    assert.deepEqual(
      page.words.map((w) => w.text),
      ['w4', 'w3', 'w2', 'w1', 'w0'],
    );
    assert.deepEqual(listWords(store, { kind: 'en', offset: 60, limit: 20 }).words, []);
  });

  test('删自造词：连带搭配，整句马上不再用它；系统词只是忘掉次数，照样打得出来', () => {
    const h = make();
    h.commit('wovhsjfg', (s) => pickText(s, 3, '丰'));
    h.commit('woxihr');
    assert.equal(h.decode('wovhsjfg'), '我张三丰');
    assert.equal(
      forgetWords(h.store, [
        { pinyin: 'zhang san feng', text: '张三丰' },
        { pinyin: 'xi huan', text: '喜欢' },
        { pinyin: 'mei you', text: '没有' },
      ]),
      2,
    );
    assert.equal(h.decode('wovhsjfg'), '我张三风');
    assert.equal(h.decode('woxihr'), '我喜欢');
    assert.deepEqual(pairs(h.store), []);
    assert.ok(!h.store.isHidden('xi huan', '喜欢'));
    assert.deepEqual(
      h.store.snapshot().words.map((w) => w.text),
      ['我'],
      '别的词不动',
    );
  });

  test('恢复用 M-S-d 删掉的系统词', () => {
    const h = make();
    h.learner.deleteWord({ text: '喜欢', pairs: ['xi', 'hr'] });
    const shown = () => h.lexicon.lookup(['xi', 'hr'], 8).some((e) => e.text === '喜欢');
    assert.ok(!shown());
    assert.equal(
      restoreWords(h.store, [
        { pinyin: 'xi huan', text: '喜欢' },
        { pinyin: 'xi huan', text: '没删过' },
      ]),
      1,
    );
    assert.ok(shown());
    assert.deepEqual(h.store.snapshot().hidden, []);
  });
});
