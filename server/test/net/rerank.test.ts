// 会话怎么等小模型（server/src/net/session.ts 的 refine）：等多久、等不到怎么办、给它看哪些上文、开关。

import type { ClientMessage, ServerMessage } from '../../src/net/index.ts';
import type { Scorer } from '../../src/rerank/index.ts';

import assert from 'node:assert/strict';
import { after, beforeEach, describe, test } from 'node:test';

import { Session } from '../../src/net/index.ts';
import { Reranker } from '../../src/rerank/index.ts';

import { openTestCore, startTestServer, TestSocket, until } from './fixtures.ts';

// 每个测试一份新的词库：提交过的词会被学进去
let tc = openTestCore();
after(() => tc.close());
beforeEach(() => {
  tc.close();
  tc = openTestCore();
});

/** 假的模型：最喜欢 best 这句，delay 毫秒以后答；null 是一直不答。 */
class FakeScorer implements Scorer {
  ready = true;
  best = '';
  delay: number | null = 0;
  asked: string[] = [];
  warmed: string[] = [];
  records: { ms: number; late: boolean }[] = [];

  score(context: string, texts: readonly string[]): Promise<readonly number[] | null> {
    this.asked.push(context);
    const scores = texts.map((t) => (t === this.best ? 0 : -50));
    if (this.delay === null) return new Promise(() => {});
    return new Promise((ok) => setTimeout(ok, this.delay!, scores));
  }
  warm(context: string): void {
    this.warmed.push(context);
  }
  record(ms: number, late: boolean): void {
    this.records.push({ ms, late });
  }
}

/** 照 server.ts 那样：先 handle，要等模型的再 refine。 */
function driver(reranker: Scorer) {
  const s = new Session({ core: tc.core, config: () => tc.config.get(), reranker });
  let seq = 0;
  const send = async (m: Record<string, unknown>): Promise<ServerMessage> => {
    const started = performance.now();
    const r = s.handle({ seq: ++seq, ...m } as unknown as ClientMessage);
    return s.needsModel(r) ? s.refine(r, started) : r;
  };
  const type = async (segId: string, keys: string) => {
    let text = '';
    for (const key of keys) {
      const r = await send({ type: 'seg.key', segId, key });
      text = r.type === 'seg.state' ? r.state.text : '';
    }
    return text;
  };
  return { send, type, s };
}

/** xi hr 的一种不是第一名的转法。 */
const OTHER = '西欢';

describe('等小模型', () => {
  test('答得快：回的就是它挑的；没有要挑的键不等', async () => {
    const m = new FakeScorer();
    m.best = OTHER;
    const { send, type } = driver(m);
    await send({ type: 'seg.start', segId: 'a', context: '前面。' });
    assert.equal(await type('a', 'xihr'), OTHER);
    assert.deepEqual([...new Set(m.asked)], ['前面。']);
    assert.deepEqual(m.warmed, ['前面。'], '开段时先算上文');
    const n = m.records.length;
    await type('a', 'w');
    assert.equal(m.records.length, n);
    assert.ok(m.records.every((r) => !r.late));
    assert.deepEqual(await send({ type: 'seg.op', segId: 'a', op: 'commit' }), {
      type: 'seg.committed',
      seq: 7,
      segId: 'a',
      text: `${OTHER}w`,
    });
  });

  test('答得慢：到了时间上限先出没挑过的，不会卡着；晚到的下一个字用上', async () => {
    const m = new FakeScorer();
    m.best = OTHER;
    m.delay = 500;
    tc.config.set({ rerankWaitMs: 20 });
    const { send, type } = driver(m);
    await send({ type: 'seg.start', segId: 'b', context: '前面' });
    const t = performance.now();
    assert.equal(await type('b', 'xihr'), '喜欢');
    assert.ok(performance.now() - t < 400, '每个键只等 20 毫秒，不等它答完');
    assert.equal(m.records.at(-1)!.late, true);
    await new Promise((ok) => setTimeout(ok, 600));
    assert.equal(await type('b', 'w'), `${OTHER}w`);
    // 从来不答也一样
    m.delay = null;
    await send({ type: 'seg.start', segId: 'c', context: '前面' });
    assert.equal(await type('c', 'xihr'), '喜欢');
  });

  test('等的上限设得比客户端判断断线的时间还长：也只等到它的一半', async () => {
    const m = new FakeScorer();
    m.delay = null;
    tc.config.set({ rerankWaitMs: 500, keyTimeoutMs: 200 });
    const { send, type } = driver(m);
    await send({ type: 'seg.start', segId: 'g', context: '前面' });
    await type('g', 'xihr');
    assert.ok(m.records.length && m.records.every((r) => r.late && r.ms >= 95 && r.ms < 190));
  });

  test('上文：接上这个应用刚打的；关掉参考光标前的字，就都不给', async () => {
    const m = new FakeScorer();
    const { send, type } = driver(m);
    const say = async (segId: string, at: Record<string, unknown>) => {
      m.warmed = [];
      await send({ type: 'seg.start', segId, ...at });
      await type(segId, 'nihk');
      await send({ type: 'seg.op', segId, op: 'commit' });
      return m.warmed[0];
    };
    await send({ type: 'app.focus', app: 'chat' });
    assert.equal(await say('1', { context: '' }), '');
    assert.equal(await say('2', { context: '' }), '你好\n');
    assert.equal(await say('3', { context: '你好' }), '你好\n你好');
    await send({ type: 'app.focus', app: 'edit' });
    assert.equal(await say('4', { context: '' }), '');
    await send({ type: 'app.focus', app: 'chat' });
    assert.equal(await say('5', {}), '你好\n你好你好\n', '切回来还在；光标在哪不知道，当作另起一行');
    assert.equal(await say('6', { lastCommit: 1 }), '你好\n你好你好\n你');
    tc.config.set({ contextChars: 0 });
    assert.equal(await say('7', { context: '你好' }), '');
  });

  test('没开、还没读完：不问，和以前一样；中途关掉，正在打的那段也不再问', async () => {
    const m = new FakeScorer();
    m.best = OTHER;
    m.ready = false;
    const { send, type } = driver(m);
    await send({ type: 'seg.start', segId: 'd', context: '前面' });
    assert.equal(await type('d', 'xihr'), '喜欢');
    m.ready = true;
    await send({ type: 'seg.start', segId: 'e', context: '前面' });
    assert.equal(await type('e', 'xihr'), OTHER);
    tc.config.set({ rerank: false });
    m.asked = [];
    await type('e', 'w');
    assert.equal(await type('e', 'o'), '喜欢我');
    assert.deepEqual(m.asked, []);
  });

  test('模型那边出错：照没挑过的回，段还在', async (t) => {
    t.mock.method(console, 'error', () => {});
    const m = new FakeScorer();
    m.score = () => Promise.reject(new Error('坏了'));
    const { send, type } = driver(m);
    await send({ type: 'seg.start', segId: 'f', context: '前面' });
    assert.equal(await type('f', 'xihr'), '喜欢');
  });
});

test('服务端：没装模型也照常启动、照常打字，设置页看得到原因', async () => {
  const logs: string[] = [];
  const reranker = new Reranker({ dataDir: '/没有这个目录', log: (l) => logs.push(l) });
  const ts = await startTestServer({ reranker });
  try {
    await until(() => logs.length > 0);
    assert.match(logs[0]!, /还没装/);
    const c = await TestSocket.login(ts.url);
    await c.request({ type: 'seg.start', segId: 'a', context: '' });
    for (const key of 'xih') await c.request({ type: 'seg.key', segId: 'a', key });
    const r = await c.request({ type: 'seg.key', segId: 'a', key: 'r' });
    assert.equal(r.type === 'seg.state' && r.state.text, '喜欢');
    assert.equal((await reranker.status()).state, 'missing');
    ts.config.set({ rerank: false });
    assert.equal((await reranker.status()).state, 'off');
    c.close();
  } finally {
    await ts.stop();
  }
});
