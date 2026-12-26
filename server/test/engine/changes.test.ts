// 备选整句，和第一候选差在哪（docs/architecture.md 4.7）。

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';

import { alternativesOf, changesBetween } from '../../src/engine/changes.ts';
import { SentenceDecoder } from '../../src/engine/decoder.ts';
import { splitKeys } from '../../src/engine/shuangpin.ts';
import { SysDict } from '../../src/engine/sysdict.ts';

import { TableGrammar, tempDir, writeSysDict } from './fixtures.ts';

const { dir, cleanup } = tempDir();
const dbPath = join(dir, 'sysdict.db');
writeSysDict(dbPath, {
  maxSyllables: 3,
  words: [
    ['wo', '我', 1000],
    ['xi', '喜', 500],
    ['xi', '西', 400],
    ['huan', '欢', 300],
    ['huan', '换', 200],
    ['xi huan', '喜欢', 5000],
    ['xi huan', '西环', 10],
    ['tian', '天', 100],
    ['qi', '气', 100],
    ['qi', '起', 90],
    ['tian qi', '天气', 2000],
    ['ta', '他', 1000],
    ['ta', '她', 990],
    ['ta', '它', 980],
    ['ta', '塔', 900],
  ],
});
const dict = new SysDict(dbPath);
after(() => {
  dict.close();
  cleanup();
});

function decoder(keys: string, table: Record<string, number> = {}): SentenceDecoder {
  const d = new SentenceDecoder(dict, new TableGrammar(table));
  for (const p of splitKeys(keys).pairs) d.push(p);
  return d;
}
const texts = (d: SentenceDecoder, gap = 1000) => d.alternatives(gap).map((a) => a.text);

describe('备选整句', () => {
  test('好的在前，不重复，不含现在这一句，和它一样长', () => {
    const d = decoder('woxihrtmqi');
    const all = texts(d);
    assert.equal(d.decode().text, '我喜欢天气');
    assert.equal(all[0], '我西环天气');
    assert.equal(new Set(all).size, all.length);
    assert.ok(!all.includes('我喜欢天气'));
    const weights = d.alternatives(1000).map((a) => a.weight);
    assert.deepEqual(
      weights,
      [...weights].sort((a, b) => b - a),
    );
  });

  test('只出分数接近的', () => {
    const d = decoder('woxihr');
    const gap = d.decode().weight - d.alternatives(1000)[0]!.weight;
    assert.deepEqual(texts(d, gap + 0.01), ['我西环']);
    assert.deepEqual(texts(d, gap - 0.01), []);
  });

  test('锁定的字在每一句里都一样', () => {
    const d = decoder('woxihrtmqi');
    d.lock({ start: 1, end: 3, text: '西环' });
    const all = texts(d);
    assert.ok(all.length > 0);
    for (const t of all) assert.match(t, /^我西环/);
  });

  test('一边打一边改，和从头算的一样', () => {
    const d = decoder('woxihr');
    d.alternatives(1000);
    d.push('tm');
    d.push('qi');
    d.alternatives(1000);
    d.remove(0);
    d.setContext('你');
    d.lock({ start: 0, end: 2, text: '西环' });
    d.alternatives(1000);
    d.unlock(0);
    d.insert(2, 'wo');
    const fresh = decoder('xihrwotmqi');
    fresh.setContext('你');
    assert.deepEqual(texts(d), texts(fresh));
  });

  test('空的、只有不合法的两键时没有', () => {
    assert.deepEqual(texts(decoder('')), []);
    assert.deepEqual(texts(decoder('fqfq')), []);
  });
});

describe('拆成一处一处的改法', () => {
  test('每处是一个整词；挨着的两个词都不同时合成一处', () => {
    const words = (s: string) => {
      let at = 0;
      return s.split('|').map((text) => ({ text, start: at, end: (at += text.length) }));
    };
    const sentence = (s: string) => ({
      text: s.replaceAll('|', ''),
      units: [...s.replaceAll('|', '')],
      words: words(s),
      weight: 0,
    });
    const show = (a: string, b: string) =>
      changesBetween(sentence(a), sentence(b)).map((c) => `${c.start}:${c.from}→${c.text}`);
    assert.deepEqual(show('本次|时间|很大', '本次|事件|很大'), ['2:时间→事件']);
    assert.deepEqual(show('下降|及|是个|数量级', '下降|几|十个|数量级'), ['2:及是个→几十个']);
    assert.deepEqual(show('时间|的|起|因', '事件|的|起因'), ['0:时间→事件'], '只是分词不同的不算');
    assert.deepEqual(show('做|为|时间', '作为|事件'), ['0:做为时间→作为事件']);
  });

  test('每个备选整句给出换哪几处、差多少分，好的在前', () => {
    const d = decoder('woxihrtmqi');
    const list = alternativesOf(d, 100);
    assert.deepEqual(
      list[0]!.changes.map((c) => c.text),
      ['西环'],
    );
    const gaps = list.map((a) => a.gap);
    assert.ok(gaps.length > 1 && gaps.every((g, i) => g <= 100 && (i === 0 || g >= gaps[i - 1]!)), gaps.join());
  });

  test('他、她、它互换不算：只差这个的整句不出', () => {
    const texts = (keys: string) => alternativesOf(decoder(keys), 8).map((a) => a.changes.map((c) => c.text).join());
    assert.deepEqual([...new Set(texts('ta'))], ['塔']);
    assert.ok(texts('taxihr').every((t) => !/[她它]/.test(t)));
  });
});
