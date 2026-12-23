// 几台电脑的词库经过 R2 合并（server/src/cloud/sync.ts，docs/architecture.md 8.3）。合并的规则在 learn/merge.test.ts。

import assert from 'node:assert/strict';
import { copyFileSync, cpSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';

import { Cloud } from '../../src/cloud/index.ts';
import { UserStore } from '../../src/learn/store.ts';
import { tempDir } from '../engine/fixtures.ts';
import { FakeR2, FAST, PASSPHRASE } from './fake-r2.ts';

const DAY = 86_400_000;
const T0 = new Date(2026, 11, 23, 9, 30).getTime();

let r2: FakeR2;
before(async () => { r2 = await FakeR2.start(); });
after(() => r2.stop());
beforeEach(() => {
  r2.objects.clear();
  r2.requests.length = 0;
  r2.fail = null;
});

class Computer {
  readonly dir: string;
  readonly machine: string | null;
  readonly clock: { now: number };
  readonly logs: string[] = [];
  store!: UserStore;
  cloud!: Cloud;
  private readonly cleanup: () => void;

  constructor(machine: string | null, clock = { now: T0 }) {
    const t = tempDir();
    this.dir = t.dir;
    this.cleanup = t.cleanup;
    this.machine = machine;
    this.clock = clock;
  }

  /** 启动服务端。 */
  start(): this {
    this.store = new UserStore(join(this.dir, 'user.db'), { now: () => Math.floor(this.clock.now / 1000) });
    this.cloud = new Cloud({ ...FAST, dataDir: this.dir, store: this.store, machine: () => this.machine, now: () => this.clock.now, log: (l) => this.logs.push(l) });
    return this;
  }

  stop(): this {
    this.store.close();
    return this;
  }

  learn(...texts: string[]): void {
    for (const text of texts) {
      this.store.putWord({ pinyin: 'a b', text, count: this.count(text) + 1, last: Math.floor(this.clock.now / 1000), made: true });
    }
  }

  count(text: string): number {
    return this.store.word('a b', text)?.count ?? 0;
  }

  remove(): void {
    this.store.close();
    this.cleanup();
  }
}

const input = () => ({ ...r2.target, passphrase: PASSPHRASE });
const learnFiles = () => r2.keys.filter((k) => k.endsWith('/learn'));

/** 两台连好了的电脑。 */
async function two(): Promise<{ a: Computer; b: Computer; clock: { now: number }; sync: () => Promise<void>; done: () => void }> {
  const clock = { now: T0 };
  const a = new Computer('m1', clock).start();
  const b = new Computer('m2', clock).start();
  await a.cloud.rename('公司 Mac');
  await b.cloud.rename('家里 Mac');
  for (const c of [a, b]) await c.cloud.configure(input());
  return {
    a, b, clock,
    async sync() {
      for (const c of [a, b, a]) await c.cloud.sync();
    },
    done() {
      a.remove();
      b.remove();
    },
  };
}

describe('8.3 经过 R2 合并', () => {
  test('两台学到的加起来；桶里看不到内容；没变就不传、不取', async () => {
    const { a, b, sync, done } = await two();
    a.learn('张三', '张三', '王五');
    b.learn('张三');
    a.store.setSiteLang('zhihu.com', 'zh');
    await sync();
    assert.equal(a.count('张三'), 3);
    assert.deepEqual(b.store.snapshot(), a.store.snapshot());
    assert.deepEqual(a.cloud.view.merge, { on: true, at: T0, error: null, peers: ['家里 Mac'] });
    assert.equal(b.store.site('zhihu.com'), undefined);
    for (const { body } of r2.objects.values()) assert.ok(!body.includes(Buffer.from('张三')) && !body.includes(Buffer.from('Mac')));
    assert.ok(!/张三|Mac/.test(a.logs.join() + b.logs.join()));

    r2.requests.length = 0;
    await sync();
    assert.deepEqual(r2.requests, Array(3).fill('GET remote-ime/v1/'));
    // 重启以后也一样
    a.stop().start();
    await a.cloud.sync();
    r2.requests.length = 0;
    await a.cloud.sync();
    assert.equal(r2.requests.length, 1);
    assert.equal(a.count('张三'), 3);
    assert.ok((await a.cloud.list()).length === 0, '备份列表里不混进这个');
    done();
  });

  test('断网时照常学，连上再补；一台删的，另一台也删', async () => {
    const { a, b, clock, sync, done } = await two();
    a.learn('张三');
    b.learn('李四');
    await sync();
    r2.fail = () => 'drop';
    clock.now += 60_000;
    a.learn('张三');
    a.store.deleteWord('a b', '李四');
    await assert.rejects(a.cloud.sync(), /连不上 R2/);
    assert.match(a.cloud.view.merge.error!.message, /连不上 R2/);
    await a.cloud.syncSoon(); // 后台做的不抛错
    assert.equal(a.logs.filter((l) => l.includes('合并词库没成功')).length, 1);
    r2.fail = null;
    await sync();
    assert.equal(a.cloud.view.merge.error, null);
    assert.equal(b.count('张三'), 2);
    assert.equal(b.count('李四'), 0);
    done();
  });

  test('传上去了却没收到回复：下次认得出是自己写的，不多算、不换标识', async () => {
    const { a, b, sync, done } = await two();
    a.learn('张三');
    await sync();
    const { id } = a.cloud.device;
    a.learn('张三');
    r2.fail = (method, key) => (method === 'PUT' && key.endsWith('/learn') ? 'lost' : null);
    await assert.rejects(a.cloud.sync());
    a.stop().start(); // 正好又重启了
    a.learn('张三');
    r2.fail = null;
    await sync();
    assert.equal(a.cloud.device.id, id);
    assert.equal(b.count('张三'), 3);
    // 第一次传就断在这里也一样
    const c = new Computer('m3').start();
    await c.cloud.configure(input());
    c.learn('张三');
    r2.fail = (method, key) => (method === 'PUT' && key.endsWith('/learn') ? 'lost' : null);
    await assert.rejects(c.cloud.sync());
    r2.fail = null;
    await c.cloud.sync();
    await a.cloud.sync();
    assert.equal(a.count('张三'), 4);
    assert.equal(learnFiles().length, 3);
    c.remove();
    done();
  });

  test('整个目录拷到另一台：换新的标识，原来的不会算两遍', async () => {
    const { a, b, sync, done } = await two();
    a.learn('张三', '张三');
    b.learn('李四');
    await sync();
    const c = new Computer('m3', a.clock);
    a.stop();
    cpSync(a.dir, c.dir, { recursive: true });
    a.start();
    c.start();
    assert.notEqual(c.cloud.device.id, a.cloud.device.id);
    assert.equal(c.count('张三'), 2);
    c.learn('张三');
    a.learn('张三');
    await c.cloud.sync();
    await sync();
    await c.cloud.sync();
    for (const x of [a, b, c]) assert.deepEqual([x.count('张三'), x.count('李四')], [4, 1]);
    assert.deepEqual(c.cloud.view.merge.peers.sort(), ['公司 Mac', '家里 Mac']);
    c.remove();
    done();
  });

  test('认不出机器、两个服务端用了同一个标识：后写的那台发现了就换', async () => {
    const a = new Computer(null).start();
    await a.cloud.configure(input());
    a.learn('张三');
    await a.cloud.sync();
    const c = new Computer(null, a.clock);
    a.stop();
    cpSync(a.dir, c.dir, { recursive: true });
    a.start();
    c.start();
    assert.equal(c.cloud.device.id, a.cloud.device.id);
    a.learn('张三');
    await a.cloud.sync();
    await c.cloud.sync();
    assert.notEqual(c.cloud.device.id, a.cloud.device.id);
    assert.ok(c.logs.some((l) => l.includes('换一个新的')));
    c.learn('张三');
    await c.cloud.sync();
    await a.cloud.sync();
    assert.equal(a.count('张三'), 3);
    assert.equal(c.count('张三'), 3);
    c.remove();
    a.remove();
  });

  test('用以前的备份盖掉 user.db：当成导入，两台都回到那时候，后来学的、删的不会从云上回来', async () => {
    const { a, b, clock, sync, done } = await two();
    a.learn('张三');
    b.learn('张三', '李四');
    await sync();
    const old = join(a.dir, 'old.db');
    a.store.backupTo(old);
    const then = a.store.snapshot();
    clock.now += DAY;
    a.learn('学错了');
    b.store.deleteWord('a b', '李四');
    await sync();
    assert.equal(b.count('学错了'), 1);
    clock.now += DAY;
    a.stop();
    for (const f of ['user.db-wal', 'user.db-shm']) rmSync(join(a.dir, f), { force: true });
    copyFileSync(old, join(a.dir, 'user.db'));
    a.start();
    await sync();
    assert.deepEqual(a.store.snapshot(), then);
    assert.deepEqual(b.store.snapshot(), then);
    assert.ok(a.logs.some((l) => l.includes('以前的一份')));
    b.learn('张三');
    await sync();
    assert.equal(a.count('张三'), 3);
    done();
  });

  test('从 R2 的备份恢复：两台一起换', async () => {
    const { a, b, clock, sync, done } = await two();
    a.learn('张三');
    b.learn('李四');
    await sync();
    await a.cloud.backup();
    clock.now += DAY;
    a.learn('学错了');
    b.learn('张三');
    await sync();
    clock.now += DAY;
    const { data } = await b.cloud.download(a.cloud.device.id, '2026-12-23');
    b.store.replaceAll(data);
    await sync();
    for (const c of [a, b]) assert.deepEqual([c.count('张三'), c.count('李四'), c.count('学错了')], [1, 1, 0]);
    done();
  });

  test('口令不同的那台读不了：说清楚是哪台，别的照常；换成同一个口令就好了', async () => {
    const { a, b, sync, done } = await two();
    a.learn('张三');
    b.learn('李四');
    await sync();
    await b.cloud.configure({ passphrase: 'another passphrase' }, true);
    b.learn('李四');
    await b.cloud.sync(); // “公司 Mac”的没变过，不用重新取
    a.learn('张三');
    await assert.rejects(a.cloud.sync(), /“家里 Mac”学到的词读不了（口令和这台不同）/);
    assert.equal(a.count('李四'), 1, '以前拿来的留着');
    assert.match(a.cloud.view.merge.error!.message, /家里 Mac/);
    await b.cloud.configure({ passphrase: PASSPHRASE }, true);
    await b.cloud.sync();
    await sync();
    assert.deepEqual([b.count('张三'), b.count('李四')], [2, 2]);
    assert.deepEqual([a.count('张三'), a.count('李四')], [2, 2]);
    done();
  });

  test('关掉合并：不传也不取，已经拿来的留着；断开再连上同一个桶，不会算两遍', async () => {
    const { a, b, sync, done } = await two();
    a.learn('张三');
    b.learn('张三');
    await sync();
    await a.cloud.setMerge(false);
    assert.deepEqual(a.cloud.view.merge, { on: false, at: T0, error: null, peers: [] });
    r2.requests.length = 0;
    a.learn('张三');
    await a.cloud.syncSoon();
    assert.deepEqual(r2.requests, []);
    assert.equal(a.count('张三'), 3);
    a.stop().start();
    assert.equal(a.cloud.view.merge.on, false);
    assert.throws(() => a.cloud.setMerge('yes'), RangeError);

    await a.cloud.disconnect();
    assert.equal(a.count('张三'), 3);
    const { id } = a.cloud.device;
    await a.cloud.configure(input());
    assert.equal(a.cloud.view.merge.on, true);
    await sync();
    assert.equal(a.cloud.device.id, id);
    assert.deepEqual([a.count('张三'), b.count('张三')], [3, 3]);

    // 换一个空的桶：两台都重新传一份
    r2.objects.clear();
    await sync();
    assert.deepEqual([a.count('张三'), b.count('张三')], [3, 3]);
    assert.equal(learnFiles().length, 2);
    done();
  });
});
