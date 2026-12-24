import assert from 'node:assert/strict';
import { test } from 'node:test';

import { evalSentences, splitLine } from '../src/eval/corpus.ts';
import { annotate, bestReadings, levenshtein, normalize, pct, stats } from '../src/eval/score.ts';

test('切句：逗号、句号、英文句点处断开，小数点不断', () => {
  assert.deepEqual(splitLine('今天天气好，我们出去玩。版本 1.5 发布了.好'), [
    '今天天气好',
    '我们出去玩',
    '版本 1.5 发布了',
    '好',
  ]);
});

test('切句：引号里的话单独成句，冒号加引号也断开', () => {
  assert.deepEqual(splitLine('他说：“明天再来”然后走了'), ['他说', '明天再来', '然后走了']);
  assert.deepEqual(splitLine('所谓“开源软件”就是这样'), ['所谓', '开源软件', '就是这样']);
});

test('过滤：只留 5 个字以上的纯汉字句，去掉含顿号和书名号的', () => {
  const text =
    '这是一个很长的句子，短句，含有English的句子也不要，苹果、香蕉都很好吃，读了《三体》这本书\n第二行还有一句话';
  assert.deepEqual(evalSentences(text), ['这是一个很长的句子', '第二行还有一句话']);
});

test('判定：他她它、的地得、其它其他视为相同', () => {
  assert.equal(normalize('她慢慢地走了'), normalize('他慢慢的走了'));
  assert.equal(normalize('其它'), normalize('其他'));
  assert.notEqual(normalize('你'), normalize('他'));
});

test('按字算编辑距离', () => {
  assert.equal(levenshtein('我喜欢', '我喜欢'), 0);
  assert.equal(levenshtein('我喜欢', '我西环'), 2);
  assert.equal(levenshtein('', '天气'), 2);
});

test('注音：每个词取词频最高的读音，偏向长词', () => {
  const readings = bestReadings([
    { text: '长', pinyin: 'chang', freq: 100 },
    { text: '长', pinyin: 'zhang', freq: 300 },
    { text: '长城', pinyin: 'chang cheng', freq: 50 },
    { text: '城', pinyin: 'cheng', freq: 100 },
    { text: '大', pinyin: 'da', freq: 100 },
  ]);
  assert.deepEqual(annotate('长城', readings), ['chang', 'cheng']);
  assert.deepEqual(annotate('大长', readings), ['da', 'zhang']);
  assert.equal(annotate('大海', readings), null);
});

test('延迟统计：中位、95% 分位、最大', () => {
  const xs = Array.from({ length: 100 }, (_, i) => i + 1);
  assert.equal(pct(xs, 50), 51);
  assert.equal(pct(xs, 95), 96);
  assert.deepEqual(stats(xs), { n: 100, median: 51, p95: 96, max: 100 });
  assert.deepEqual(stats([]), { n: 0, median: 0, p95: 0, max: 0 });
});
