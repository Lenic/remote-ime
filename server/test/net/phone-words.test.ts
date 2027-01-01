// 手机的词库（server/src/net/phone-words.ts，docs/architecture.md 8.4）：交上来、取回去、经 R2 到别的电脑。

import type { LearnRecord } from '../../src/learn/merge.ts';
import type { ServerMessage } from '../../src/net/index.ts';

import type { TestServer } from './fixtures.ts';

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';

import { parseFile, phoneStamp, toFile } from '../../src/learn/merge.ts';
import { FakeR2, PASSPHRASE } from '../cloud/fake-r2.ts';

import { PASSWORD, startTestServer, TestSocket } from './fixtures.ts';

const ID = '0F0E0D0C-0000-4000-8000-00000000000A';
const NOW = Math.floor(Date.now() / 1000);
const EMPTY: LearnRecord = { epoch: 0, words: [], pairs: [], hidden: [], deleted: [], unpaired: [] };
const words = (texts: Record<string, number>, last = NOW): LearnRecord => ({
  ...EMPTY,
  words: Object.entries(texts).map(([text, count]) => ({ pinyin: 'a b', text, count, last, made: true })),
});

class Phone {
  readonly socket: TestSocket;
  private constructor(socket: TestSocket) {
    this.socket = socket;
  }

  static async connect(ts: TestServer, id: string | undefined = ID): Promise<Phone> {
    const s = await TestSocket.open(ts.url);
    const client = { name: 'ios', device: '测试手机', ...(id ? { id } : {}) };
    const r = await s.request({ type: 'hello', version: 2, client, password: PASSWORD });
    assert.equal(r.type, 'hello.ok');
    return new Phone(s);
  }

  async put(record: LearnRecord, revision: number, size = 50): Promise<ServerMessage> {
    const text = JSON.stringify(toFile(record, '', phoneStamp(revision)));
    const parts = Math.ceil(text.length / size);
    let r!: ServerMessage;
    for (let part = 0; part < parts; part++) {
      const data = text.slice(part * size, (part + 1) * size);
      r = await this.socket.request({ type: 'learn.put', part, parts, data });
      if (r.type !== 'ack') return r;
    }
    return r;
  }

  async get(have?: string) {
    let text = '';
    for (let part = 0; ; part++) {
      const r = await this.socket.request({ type: 'learn.get', part, ...(have ? { have } : {}) });
      assert.ok(r.type === 'learn.part', JSON.stringify(r));
      text += r.data;
      if (part + 1 >= r.parts) return { ...r, record: text ? parseFile(JSON.parse(text)).record : null };
    }
  }
}

const count = (ts: TestServer, text: string) => ts.core.store.word('a b', text)?.count ?? 0;
const learn = (ts: TestServer, text: string) =>
  ts.core.store.putWord({ pinyin: 'a b', text, count: count(ts, text) + 1, last: NOW, made: true });
const counts = (r: LearnRecord | null) => Object.fromEntries(r!.words.map((w) => [w.text, w.count]));

describe('8.4 手机的词库', () => {
  let a: TestServer;
  let phone: Phone;
  beforeEach(async () => {
    a = await startTestServer();
    phone = await Phone.connect(a);
  });

  test('交上来的加进合计；取回去的不含它自己的；没变就不传', async () => {
    learn(a, '张三');
    assert.equal((await phone.put(words({ 张三: 2, 李四: 1 }), 5)).type, 'ack');
    assert.deepEqual([count(a, '张三'), count(a, '李四')], [3, 1]);
    const got = await phone.get();
    assert.deepEqual(counts(got.record), { 张三: 1 });
    assert.equal(got.computer, a.core.cloud.device.id);
    assert.equal((await phone.get(got.etag)).parts, 0);
    learn(a, '张三');
    assert.deepEqual(counts((await phone.get(got.etag)).record), { 张三: 2 });

    // 再交一次整份换掉，不累加；旧的、一样的不收
    await phone.put(words({ 张三: 3 }), 6);
    assert.deepEqual([count(a, '张三'), count(a, '李四')], [5, 0]);
    await phone.put(words({ 张三: 100 }), 6);
    await phone.put(words({ 张三: 100 }), 4);
    assert.equal(count(a, '张三'), 5);
    await a.stop();
  });

  test('电脑上删的词，手机取回去也删；手机上删的，电脑也删', async () => {
    learn(a, '张三');
    await phone.put(words({ 张三: 1 }, NOW - 10), 1);
    a.core.store.deleteWord('a b', '张三');
    assert.equal(count(a, '张三'), 0);
    const got = (await phone.get()).record!;
    assert.deepEqual(
      got.deleted.map((d) => d.text),
      ['张三'],
    );
    learn(a, '李四');
    await phone.put({ ...EMPTY, deleted: [{ pinyin: 'a b', text: '李四', at: NOW + 5 }] }, 2);
    assert.equal(count(a, '李四'), 0);
    await a.stop();
  });

  test('在电脑上导入：手机以前学的不再算，以后学的照算；手机不能让电脑整份换掉', async () => {
    await phone.put(words({ 张三: 3 }, NOW - 100), 1);
    a.core.store.replaceAll({
      words: [{ pinyin: 'a b', text: '王五', count: 1, last: 5, made: true }],
      pairs: [],
      hidden: [],
    });
    assert.deepEqual([count(a, '张三'), count(a, '王五')], [0, 1]);
    const { epoch } = (await phone.get()).record!;
    assert.ok(epoch >= NOW);
    await phone.put(words({ 张三: 3 }, NOW - 100), 2);
    assert.equal(count(a, '张三'), 0, '再交一次也不回来');
    await phone.put(words({ 李四: 2 }, epoch + 10), 3);
    assert.equal(count(a, '李四'), 2);
    await phone.put({ ...words({ 李四: 2 }, epoch + 10), epoch: epoch + 1000 }, 4);
    assert.equal(count(a, '王五'), 1);
    await a.stop();
  });

  test('大的分很多块；交错着打字；乱的、没有编号的报错，不断开', async () => {
    const many = words(Object.fromEntries(Array.from({ length: 9000 }, (_, i) => [`词${i}😀`, 1])));
    learn(a, '张三');
    await phone.put(many, 1, 12_000);
    assert.equal(count(a, '词8999😀'), 1);
    const other = await Phone.connect(a, ID.replace('A', 'B'));
    const got = await other.get();
    assert.ok(got.parts > 1);
    assert.equal(got.record!.words.length, 9001);

    const s = phone.socket;
    await s.request({ type: 'learn.put', part: 0, parts: 2, data: '{' });
    assert.equal((await s.request({ type: 'seg.start', segId: 'a', keys: 'n' })).type, 'seg.state');
    for (const m of [
      { type: 'learn.put', part: 1, parts: 2, data: 'x' },
      { type: 'learn.put', part: 1, parts: 2, data: 'x' },
      { type: 'learn.put', part: 2, parts: 2, data: '' },
      { type: 'learn.get', part: 1 },
      { type: 'learn.get', part: -1 },
    ]) {
      const r = await s.request(m);
      assert.equal(r.type === 'error' && r.code, 'bad_message', JSON.stringify(m));
    }
    const r = await phone.put({ ...EMPTY }, -1);
    assert.equal(r.type, 'error', '不是手机的 stamp');
    const nobody = await Phone.connect(a, '');
    assert.equal((await nobody.socket.request({ type: 'learn.get', part: 0 })).type, 'error');
    await a.stop();
  });
});

describe('8.4 手机的词库经过 R2', () => {
  let r2: FakeR2;
  before(async () => {
    r2 = await FakeR2.start();
  });
  after(() => r2.stop());

  test('连着哪台就由哪台传，别的电脑都学到；旧的盖不掉新的', async () => {
    const [a, b] = [await startTestServer(), await startTestServer()];
    try {
      for (const c of [a, b]) await c.core.cloud.configure({ ...r2.target, passphrase: PASSPHRASE });
      const sync = async () => {
        for (const c of [a, b, a]) await c.core.cloud.sync();
      };
      const key = `remote-ime/v1/${ID.toLowerCase()}/learn`;
      const [pa, pb] = [await Phone.connect(a), await Phone.connect(b)];
      await pa.put(words({ 张三: 2 }), 1);
      await sync();
      assert.ok(r2.keys.includes(key));
      assert.equal(count(b, '张三'), 2);
      assert.deepEqual(b.core.store.peers.map((p) => p.name).includes('测试手机'), true);
      // 没变就不再传、不再取
      r2.requests.length = 0;
      await sync();
      assert.deepEqual(r2.requests, Array(3).fill('GET remote-ime/v1/'));

      // 先连 a 交了一份，a 还没来得及传，又连 b 交了更新的
      await pa.put(words({ 张三: 3 }), 2);
      await pb.put(words({ 张三: 4 }), 3);
      await b.core.cloud.sync();
      await sync();
      assert.deepEqual([count(a, '张三'), count(b, '张三')], [4, 4]);
      // 反过来：云上的比手里的旧
      await pb.put(words({ 张三: 5 }), 4);
      await sync();
      assert.deepEqual([count(a, '张三'), count(b, '张三')], [5, 5]);
      // 手机取回去的，两台是一样的，都不含它自己的
      learn(a, '李四');
      await sync();
      await b.core.cloud.sync();
      for (const p of [pa, pb]) assert.deepEqual(counts((await p.get()).record), { 李四: 1 });
      // 云上那份写坏了：手里有没传的就盖掉
      r2.objects.get(key)!.body = Buffer.from('坏的');
      await pa.put(words({ 张三: 6 }), 5);
      await sync();
      assert.equal(count(b, '张三'), 6);
    } finally {
      await a.stop();
      await b.stop();
    }
  });
});
