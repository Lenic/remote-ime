// 管小模型那个进程的一头（server/src/rerank/reranker.ts）：开关、没装、崩了、只算最新的、数花了多久。

import type { ChildProcess } from 'node:child_process';

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';

import { CHARLM_DIR, CHARLM_FILES, MAX_SAMPLES, Reranker } from '../../src/rerank/index.ts';
import { tempDir } from '../engine/fixtures.ts';

import { FakeChild, fakeModelDir } from './fixtures.ts';

const { dir: dataDir, cleanup } = fakeModelDir();
after(cleanup);

function make(dir = dataDir) {
  const children: FakeChild[] = [];
  const logs: string[] = [];
  const r = new Reranker({
    dataDir: dir,
    log: (l) => logs.push(l),
    spawn: () => {
      const c = new FakeChild();
      children.push(c);
      return c as unknown as ChildProcess;
    },
  });
  return { r, children, logs };
}

/** 开好了的。 */
function opened() {
  const m = make();
  m.r.setEnabled(true);
  m.children[0]!.say({ type: 'ready', ms: 300 });
  return { ...m, child: m.children[0]! };
}

describe('小模型的开关', () => {
  test('没装模型：说一声怎么装，不启动进程，问了就是没有', async () => {
    const t = tempDir();
    const { r, children, logs } = make(t.dir);
    r.setEnabled(true);
    assert.equal((await r.status()).state, 'missing');
    assert.equal(children.length, 0);
    assert.match(logs.join(), /pnpm data model/);
    assert.equal(await r.score('', ['我']), null);
    t.cleanup();
  });

  test('读完才能用；关掉就结束进程，再开重新来', async () => {
    const { r, children } = make();
    assert.equal((await r.status()).state, 'off');
    r.setEnabled(true);
    assert.equal((await r.status()).state, 'starting');
    assert.equal(await r.score('', ['我']), null, '还没读完，不等它');
    children[0]!.say({ type: 'ready', ms: 300 });
    assert.equal(r.ready, true);
    const asked = r.score('', ['我', '窝']);
    r.setEnabled(false);
    assert.equal(await asked, null);
    assert.equal(children[0]!.killed, true);
    assert.equal((await r.status()).state, 'off');
    r.setEnabled(true);
    assert.equal(children.length, 2);
  });

  test('打不开：记下原因，不反复试；用着用着崩了：过几秒再开', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { r, children, logs } = make();
    r.setEnabled(true);
    children[0]!.say({ type: 'failed', message: '没有适合这台电脑的文件' });
    assert.deepEqual([(await r.status()).state, (await r.status()).reason], ['failed', '没有适合这台电脑的文件']);
    t.mock.timers.tick(60_000);
    assert.equal(children.length, 1);
    assert.match(logs.join(), /没有适合这台电脑的文件/);

    r.setEnabled(false);
    r.setEnabled(true);
    children[1]!.say({ type: 'ready', ms: 1 });
    const asked = r.score('', ['我']);
    children[1]!.emit('exit', null, 'SIGSEGV');
    assert.equal(await asked, null);
    assert.equal(r.ready, false);
    t.mock.timers.tick(5000);
    assert.equal(children.length, 3);
    children[2]!.say({ type: 'ready', ms: 1 });
    assert.equal(r.ready, true);
  });

  test('很久不答：当它卡死了，结束掉再开', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { r, children, child } = opened();
    const asked = r.score('', ['我']);
    t.mock.timers.tick(10_000);
    assert.equal(await asked, null);
    assert.equal(child.killed, true);
    t.mock.timers.tick(5000);
    assert.equal(children.length, 2);
  });

  test('真的进程：文件是坏的，说得出原因，不影响这边', { timeout: 30_000 }, async () => {
    const t = tempDir();
    mkdirSync(join(t.dir, CHARLM_DIR));
    for (const f of Object.values(CHARLM_FILES)) writeFileSync(join(t.dir, CHARLM_DIR, f), '坏的');
    const r = new Reranker({ dataDir: t.dir });
    r.setEnabled(true);
    while ((await r.status()).state === 'starting') await new Promise((ok) => setTimeout(ok, 20));
    assert.deepEqual([(await r.status()).state, (await r.status()).reason], ['failed', '小模型的字表不完整']);
    r.close();
    t.cleanup();
  });
});

describe('打分', () => {
  test('一次算一个；排着的只留最新的，旧的不算了', async () => {
    const { r, child } = opened();
    const a = r.score('上文', ['一']);
    const b = r.score('上文', ['二']);
    const c = r.score('上文', ['三']);
    assert.equal(await b, null);
    const [first] = child.got as { id: number }[];
    assert.equal(child.got.length, 1);
    child.say({ type: 'scores', id: first!.id, scores: [-1] });
    assert.deepEqual(await a, [-1]);
    assert.deepEqual(child.got[1], { type: 'score', id: first!.id + 2, context: '上文', texts: ['三'] });
    child.say({ type: 'scores', id: first!.id + 2, scores: [-3] });
    assert.deepEqual(await c, [-3]);
  });

  test('数花了多久：只留最近的，能从头数；内存问那个进程', async () => {
    const { r, child } = opened();
    for (let i = 1; i <= 100; i++) r.record(i, i > 97);
    const asked = r.status();
    child.say({ type: 'memory', bytes: 5e8 });
    const s = await asked;
    assert.deepEqual(s.timing, { count: 100, p50: 50, p95: 95, max: 100, late: 3 });
    assert.deepEqual([s.memory, s.loadMs], [5e8, 300]);
    for (let i = 0; i < MAX_SAMPLES; i++) r.record(1, false);
    r.resetTiming();
    const again = r.status();
    child.say({ type: 'memory', bytes: 5e8 });
    assert.equal((await again).timing.count, 0);
    r.close();
  });
});
