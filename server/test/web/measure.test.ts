// 量网络来回的算法（server/web/settings/measure.ts）；页面上的样子在 settings-page.test.ts 里试。

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { measure, summarize, verdict } from '../../web/settings/measure.ts';

const times = (n: number, ms: number) => Array.from({ length: n }, () => ms);

test('一次一次地问：第一次不算，前一次回来才问下一次', async () => {
  let asked = 0;
  let waiting = 0;
  const samples: number[] = [];
  await measure(
    async () => {
      asked++;
      assert.equal(++waiting, 1);
      await new Promise((ok) => setTimeout(ok, asked === 1 ? 60 : 5));
      waiting--;
    },
    { signal: new AbortController().signal, onSample: (ms) => samples.push(ms), times: 5, gapMs: 1 },
  );
  assert.equal(asked, 6);
  assert.equal(samples.length, 5);
  assert.ok(Math.min(...samples) >= 4, String(samples));
});

test('中途停：不再问，留着量到的；出错就停，错误往外抛', async () => {
  const stop = new AbortController();
  let asked = 0;
  const samples: number[] = [];
  const onSample = (ms: number) => {
    samples.push(ms);
    if (samples.length === 3) stop.abort();
  };
  const started = performance.now();
  await measure(async () => void asked++, { signal: stop.signal, onSample, times: 100, gapMs: 20 });
  assert.deepEqual([asked, samples.length], [4, 3]);
  assert.ok(performance.now() - started < 1000);

  const broken = measure(
    async () => {
      if (++asked === 7) throw new Error('断了');
    },
    { signal: new AbortController().signal, onSample, times: 100, gapMs: 1 },
  );
  await assert.rejects(broken, /断了/);
  assert.equal(asked, 7);
});

test('中位数、最慢的 5%、超过 0.1 秒的有几次', () => {
  assert.deepEqual(summarize([]), { count: 0, p50: 0, p95: 0, slow: 0 });
  const mixed = [...times(4, 300), 100, 100.1, ...times(94, 10)];
  assert.deepEqual(summarize(mixed), { count: 100, p50: 10, p95: 100, slow: 5 });
});

test('一句话说清对打字意味着什么', () => {
  const say = (xs: number[]) => verdict(summarize(xs));
  assert.match(say(times(19, 5)), /再量一次/);
  assert.match(say(times(100, 5)), /不会让人觉得慢/);
  assert.match(say(times(100, 40)), /不会让人觉得慢/);
  assert.match(say(times(100, 60)), /偶尔会觉得慢/);
  assert.match(say([...times(90, 10), ...times(10, 120)]), /偶尔会觉得慢/);
  assert.match(say([...times(90, 10), ...times(10, 400)]), /常常会卡/);
  assert.match(say(times(100, 81)), /慢半拍/);
});
