// 几台电脑的学习结果合在一起（server/src/learn/merge.ts、store.ts，docs/architecture.md 8.3）。
//
// 这里不经过网络：“云”是一个 Map，每台电脑把自己那份放上去、把别人的取下来。

import type { LearnFile, LearnRecord } from '../../src/learn/merge.ts';
import type { UserData } from '../../src/learn/store.ts';

import assert from 'node:assert/strict';
import { cpSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';

import { beyond, MAX_ROWS, parseFile, toFile } from '../../src/learn/merge.ts';
import { UserStore } from '../../src/learn/store.ts';
import { tempDir } from '../engine/fixtures.ts';

type Cloud = Map<string, Buffer>;

/** 取下来的一份：解开、检查好（真的在 cloud/sync.ts 里做）。 */
function peerFile(id: string, data: Buffer, etag = 'x') {
  const { name, record } = parseFile(JSON.parse(gunzipSync(data).toString('utf8')));
  return { id, etag, data, name, record };
}

class Computer {
  readonly id: string;
  store: UserStore;
  readonly clock: { now: number };
  constructor(id: string, clock: { now: number }, path = ':memory:') {
    this.id = id;
    this.clock = clock;
    this.store = new UserStore(path, { now: () => clock.now });
    this.store.merging = true;
    this.store.belongTo(id);
  }

  /** 和 learner 一样：次数加一，时间是现在。 */
  learn(text: string, pinyin = 'a b', made = true): void {
    this.store.putWord({
      pinyin,
      text,
      count: (this.store.word(pinyin, text)?.count ?? 0) + 1,
      last: this.clock.now,
      made: this.store.word(pinyin, text)?.made ?? made,
    });
  }

  pair(prev: string, next: string): void {
    this.store.putPair({ prev, next, count: (this.store.pair(prev, next)?.count ?? 0) + 1, last: this.clock.now });
  }

  /** 撤回刚学的一次。 */
  undo(text: string, pinyin = 'a b'): void {
    const w = this.store.word(pinyin, text)!;
    this.store.putWord({ ...w, count: w.count - 1 });
  }

  forget(text: string, pinyin = 'a b'): void {
    this.store.deleteWord(pinyin, text);
    this.store.deletePairsWith(text);
  }

  pull(cloud: Cloud): void {
    this.store.putPeers([...cloud].filter(([id]) => id !== this.id).map(([id, data]) => peerFile(id, data)));
  }

  push(cloud: Cloud): void {
    cloud.set(this.id, gzipSync(JSON.stringify(toFile(this.store.record(), this.id, 's'))));
  }

  sync(cloud: Cloud): void {
    this.pull(cloud);
    this.push(cloud);
  }

  count(text: string, pinyin = 'a b'): number {
    return this.store.word(pinyin, text)?.count ?? 0;
  }
}

function pairOf(): { a: Computer; b: Computer; cloud: Cloud; clock: { now: number }; sync: () => void } {
  const clock = { now: 1000 };
  const cloud: Cloud = new Map();
  const a = new Computer('A', clock);
  const b = new Computer('B', clock);
  /** 两台都同步到底。 */
  const sync = () => {
    for (let i = 0; i < 3; i++) for (const c of [a, b]) c.sync(cloud);
    assert.deepEqual(a.store.snapshot(), b.store.snapshot());
  };
  return { a, b, cloud, clock, sync };
}

describe('8.3 两台电脑合并', () => {
  test('次数加起来，时间取晚的；同步多少次都不会多算', () => {
    const { a, b, clock, sync } = pairOf();
    a.learn('张三');
    a.learn('张三');
    a.pair('我', '张三');
    clock.now = 2000;
    b.learn('张三');
    b.pair('我', '张三');
    sync();
    sync();
    assert.deepEqual(a.store.word('a b', '张三'), { pinyin: 'a b', text: '张三', count: 3, last: 2000, made: true });
    assert.equal(a.store.pair('我', '张三')!.count, 2);
    a.learn('张三');
    sync();
    assert.equal(b.count('张三'), 4);
    assert.equal(a.store.record().words[0]!.count, 3, '自己的那份只有自己的次数');
  });

  test('撤回学习：只减自己的，减没了也不会把别的电脑的删掉', () => {
    const { a, b, sync } = pairOf();
    b.learn('张三');
    a.learn('李四');
    a.undo('李四');
    sync();
    assert.equal(a.count('李四'), 0);
    assert.deepEqual(a.store.record().deleted, [], '撤回不是删词');
    a.learn('张三');
    assert.equal(a.count('张三'), 2);
    a.undo('张三');
    sync();
    assert.equal(b.count('张三'), 1);
  });

  test('在一台删掉，另一台也没了；之后又打出来，从头算起，两台都有', () => {
    const { a, b, clock, sync } = pairOf();
    for (let i = 0; i < 5; i++) b.learn('张三');
    b.pair('我', '张三');
    sync();
    clock.now = 2000;
    a.forget('张三');
    assert.equal(a.count('张三'), 0);
    sync();
    assert.equal(b.count('张三'), 0);
    assert.equal(b.store.pairCount, 0);
    // 同一秒里又打出来
    b.learn('张三');
    b.pair('我', '张三');
    sync();
    assert.equal(a.count('张三'), 1);
    assert.equal(a.store.pair('我', '张三')!.count, 1);
  });

  test('离线时一台删、另一台后来还在用：后来的为准', () => {
    const { a, b, clock, sync } = pairOf();
    a.learn('张三');
    b.learn('李四');
    sync();
    clock.now = 2000;
    a.forget('张三');
    a.forget('李四');
    clock.now = 3000;
    b.learn('李四');
    sync();
    assert.equal(a.count('张三'), 0);
    assert.ok(a.count('李四') > 0);
  });

  test('隐藏的系统词：在一台隐藏，另一台也隐藏；在另一台恢复，这台也恢复', () => {
    const { a, b, clock, sync } = pairOf();
    a.store.hide('xi huan', '西环');
    sync();
    assert.ok(b.store.isHidden('xi huan', '西环'));
    b.store.unhide('xi huan', '西环'); // 和隐藏在同一秒
    sync();
    assert.ok(!a.store.isHidden('xi huan', '西环'));
    clock.now = 500; // 时钟走慢了的那台，自己后做的照样算后来的
    a.store.hide('xi huan', '西环');
    sync();
    assert.ok(b.store.isHidden('xi huan', '西环'));
  });

  test('第一次加入：两台以前学的都留着，加在一起；以前在一台删掉的，另一台也删', () => {
    const { a, b, clock, sync } = pairOf();
    a.learn('张三');
    a.learn('王五');
    sync();
    clock.now = 2000;
    a.store.replaceAll({
      words: [{ pinyin: 'a b', text: '赵六', count: 1, last: 5, made: true }],
      pairs: [],
      hidden: [],
    });
    sync();
    const c = new Computer('C', clock);
    c.store.merging = false;
    clock.now = 1500;
    c.learn('孙七');
    c.store.merging = true;
    const cloud: Cloud = new Map();
    for (let i = 0; i < 3; i++) for (const x of [a, b, c]) x.sync(cloud);
    assert.deepEqual(b.store.snapshot(), c.store.snapshot());
    assert.deepEqual(
      c.store
        .snapshot()
        .words.map((w) => w.text)
        .sort(),
      ['孙七', '赵六'].sort(),
      '比那次导入早学的也留着',
    );
  });

  test('加入以前的导入，加入以后才看到：以前学的也留着；加入以后的导入照样跟着换', () => {
    const { a, b, clock, cloud } = pairOf();
    a.sync(cloud);
    const old = new Map(cloud);
    clock.now = 2000;
    a.store.replaceAll({
      words: [{ pinyin: 'a b', text: '赵六', count: 1, last: 5, made: true }],
      pairs: [],
      hidden: [],
    });
    clock.now = 1500;
    b.learn('孙七');
    clock.now = 2500;
    b.sync(old); // a 导入过，只是还没传上去
    b.push(cloud);
    for (let i = 0; i < 3; i++) for (const x of [a, b]) x.sync(cloud);
    assert.deepEqual(a.store.snapshot(), b.store.snapshot());
    assert.deepEqual([a.count('孙七'), a.count('赵六')], [1, 1]);
    clock.now = 3000;
    a.store.replaceAll({ words: [], pairs: [], hidden: [] });
    for (let i = 0; i < 3; i++) for (const x of [a, b]) x.sync(cloud);
    assert.deepEqual(b.store.snapshot().words, []);
  });

  test('还没看到另一台恢复了一个词，又把它隐藏一次：后来的为准', () => {
    const { a, b, clock, sync } = pairOf();
    a.store.hide('xi huan', '西环');
    sync();
    clock.now = 2000;
    a.store.unhide('xi huan', '西环');
    clock.now = 3000;
    b.store.hide('xi huan', '西环');
    sync();
    assert.ok(a.store.isHidden('xi huan', '西环'));
  });

  test('开着合并时导入：两台都换成文件里的，旧的词不会从另一台回来，也不会算两遍；之后学的照加', () => {
    const { a, b, clock, sync } = pairOf();
    a.learn('张三');
    a.learn('张三');
    b.learn('张三');
    a.store.hide('xi huan', '西环');
    sync();
    const file: UserData = a.store.snapshot(); // 张三 3 次
    clock.now = 2000;
    b.learn('李四');
    a.forget('张三');
    a.store.unhide('xi huan', '西环');
    sync();
    clock.now = 3000;
    const generation = b.store.generation;
    a.store.replaceAll(file);
    sync();
    for (const x of [a, b]) {
      assert.equal(x.count('张三'), 3);
      assert.equal(x.count('李四'), 0);
      assert.ok(x.store.isHidden('xi huan', '西环'));
    }
    assert.ok(b.store.generation > generation, '以前的学习回执作废');
    clock.now = 4000;
    b.learn('张三');
    sync();
    assert.equal(a.count('张三'), 4);
  });

  test('一台导入时另一台没联网：它在导入以后学的留着，以前的不算', () => {
    const { a, b, clock, cloud } = pairOf();
    b.learn('旧词');
    b.sync(cloud);
    a.pull(cloud);
    clock.now = 2000;
    a.store.replaceAll({ words: [], pairs: [], hidden: [] });
    a.push(cloud);
    clock.now = 3000;
    b.learn('新词');
    b.push(cloud); // 还没看到 a 导入过
    a.pull(cloud);
    assert.deepEqual([a.count('旧词'), a.count('新词')], [0, 1]);
    b.sync(cloud);
    assert.deepEqual(b.store.snapshot(), a.store.snapshot());
    assert.deepEqual(
      b.store.record().words.map((w) => w.text),
      ['新词'],
    );
  });

  test('没开合并时导入只管本机：别的电脑拿来的也换掉，以后再开算第一次加入', () => {
    const { a, b, clock, sync } = pairOf();
    b.learn('张三');
    sync();
    a.store.merging = false;
    assert.equal(a.count('张三'), 1, '关掉以后，已经拿来的还在');
    clock.now = 2000;
    a.store.replaceAll({
      words: [{ pinyin: 'a b', text: '李四', count: 1, last: 5, made: true }],
      pairs: [],
      hidden: [],
    });
    assert.deepEqual([a.count('张三'), a.count('李四')], [0, 1]);
    assert.deepEqual(a.store.peers, []);
    a.store.merging = true;
    sync();
    assert.deepEqual([b.count('张三'), b.count('李四')], [1, 1]);
  });

  test('三台随便操作、随便同步几百步：最后都一样；没有删过的词，次数正好是学过的次数', () => {
    let seed = 20261223;
    const random = (n: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return (seed >> 8) % n;
    };
    for (let round = 0; round < 40; round++) {
      const cloud: Cloud = new Map();
      const all = ['A', 'B', 'C'].map((id) => new Computer(id, { now: 1000 + random(50) })); // 时钟差几十秒
      const words = ['甲乙', '丙丁', '戊己', '庚辛'];
      let safe = 0;
      const plain = round % 2 === 0; // 一半的轮次不整份导入
      for (let step = 0; step < 150; step++) {
        const c = all[random(3)]!;
        c.clock.now += random(30);
        const w = words[random(4)]!;
        switch (random(12)) {
          case 0:
            c.sync(cloud);
            break;
          case 1:
            c.pull(cloud);
            break;
          case 2:
            c.push(cloud);
            break;
          case 3:
            c.forget(w);
            break;
          case 4:
            c.store.hide('h h', w);
            break;
          case 5:
            c.store.unhide('h h', w);
            break;
          case 6:
            if (!plain && random(8) === 0) c.store.replaceAll(c.store.snapshot());
            break;
          case 7:
            c.pair(w, words[random(4)]!);
            break;
          case 8:
            if (c.count(w)) c.undo(w);
            break;
          case 9:
            c.learn('不删');
            safe++;
            break;
          default:
            c.learn(w);
        }
      }
      for (let i = 0; i < 4; i++) for (const c of all) c.sync(cloud);
      for (const c of all.slice(1)) assert.deepEqual(c.store.snapshot(), all[0]!.store.snapshot(), `第 ${round} 轮`);
      if (plain) assert.equal(all[0]!.count('不删'), safe, `第 ${round} 轮`);
    }
  });
});

describe('8.3 存盘和换电脑', () => {
  test('关掉再打开，自己的、别的电脑的、删词和隐藏的时间都还在', () => {
    const t = tempDir();
    const clock = { now: 1000 };
    const cloud: Cloud = new Map();
    const path = join(t.dir, 'user.db');
    const a = new Computer('A', clock, path);
    const b = new Computer('B', clock);
    b.learn('张三');
    b.learn('李四');
    b.push(cloud);
    a.learn('张三');
    a.learn('王五');
    a.pair('我', '王五');
    a.sync(cloud);
    a.forget('李四');
    a.forget('王五');
    a.store.hide('xi huan', '西环');
    a.store.hide('h h', '甲乙');
    a.store.unhide('h h', '甲乙');
    const record = a.store.record();
    const snapshot = a.store.snapshot();
    a.store.close();
    const again = new UserStore(path, { now: () => clock.now });
    assert.deepEqual(again.snapshot(), snapshot);
    const sorted = (r: object) =>
      JSON.stringify(
        Object.fromEntries(
          Object.entries(r).map(([k, v]) => [k, Array.isArray(v) ? v.map((x) => JSON.stringify(x)).sort() : v]),
        ),
      );
    assert.equal(sorted(again.record()), sorted(record));
    assert.deepEqual(again.peers, [{ id: 'B', name: 'B', etag: 'x', stamp: 's' }]);
    again.close();
    t.cleanup();
  });

  test('别的电脑导入过，自己那份去掉的部分马上写进库', () => {
    const t = tempDir();
    const clock = { now: 1000 };
    const cloud: Cloud = new Map();
    const path = join(t.dir, 'user.db');
    const a = new Computer('A', clock, path);
    const b = new Computer('B', clock);
    a.learn('旧词');
    a.sync(cloud);
    b.sync(cloud);
    clock.now = 2000;
    b.store.replaceAll({ words: [], pairs: [], hidden: [] });
    b.push(cloud);
    a.pull(cloud);
    // 没关就断电：直接拷出来看
    const copy = tempDir();
    cpSync(t.dir, copy.dir, { recursive: true });
    const again = new UserStore(join(copy.dir, 'user.db'));
    assert.deepEqual(again.record().words, []);
    again.close();
    copy.cleanup();
    a.store.close();
    t.cleanup();
  });

  test('user.db 拷到另一台电脑：结果不变，两台再合起来也不会算两遍', () => {
    const { a, b, cloud, clock, sync } = pairOf();
    a.learn('张三');
    a.learn('张三');
    b.learn('李四');
    sync();
    // C 拿到的是 A 的库；这里直接把 A 的 store 当成拷贝：换主人
    const t = tempDir();
    const c1 = new Computer('A', clock, join(t.dir, 'user.db'));
    c1.learn('张三');
    c1.learn('张三');
    c1.pull(new Map([['B', cloud.get('B')!]]));
    const before = c1.store.snapshot();
    c1.store.close();
    const c = new Computer('C', clock, join(t.dir, 'user.db'));
    assert.deepEqual(c.store.snapshot(), before);
    assert.deepEqual(c.store.record().words, [], '自己从零开始');
    c.sync(cloud);
    c.learn('张三');
    for (let i = 0; i < 3; i++) for (const x of [a, b, c]) x.sync(cloud);
    assert.equal(a.count('张三'), 3);
    assert.deepEqual(c.store.snapshot(), a.store.snapshot());
    // 又把 C 的库拿回 A：A 接着用库里存着的自己那份
    c.store.belongTo('A');
    assert.equal(c.store.record().words.find((w) => w.text === '张三')!.count, 2);
    assert.equal(c.count('张三'), 3);
    c.store.close();
    t.cleanup();
  });

  test('拷来的比它自己传的多出哪些：只在这边有的、多学的都留着，不丢词', () => {
    const word = (text: string, count: number, last: number) => ({ pinyin: 'a b', text, count, last, made: true });
    const record = (epoch: number, ...words: ReturnType<typeof word>[]): LearnRecord => ({
      epoch,
      words,
      pairs: [],
      hidden: [],
      deleted: [],
      unpaired: [],
    });
    const left = (copy: LearnRecord, theirs: LearnRecord) => beyond(copy, theirs).words.map((w) => [w.text, w.count]);
    const theirs = record(0, word('同', 3, 5), word('多', 3, 5), word('晚', 3, 5));
    assert.deepEqual(left(record(0, word('同', 3, 5), word('多', 5, 9), word('晚', 2, 9), word('新', 1, 9)), theirs), [
      ['多', 2],
      ['晚', 1],
      ['新', 1],
    ]);
    assert.deepEqual(
      left(record(7, word('同', 3, 5)), theirs),
      [['同', 3]],
      '拷来以后导入过：它那份里以前的不算了，不能抵掉',
    );
    assert.deepEqual(left(record(7, word('同', 3, 5)), { ...theirs, epoch: 7 }), []);
  });

  test('读别的电脑的那份：版本新的、内容不对的不收', () => {
    const { a, b, cloud } = pairOf();
    b.learn('张三');
    b.push(cloud);
    a.pull(cloud);
    const good = toFile(b.store.record(), 'B', 's');
    assert.deepEqual(parseFile(JSON.parse(JSON.stringify(good))).record, b.store.record());
    const bad: [unknown, RegExp][] = [
      [null, /不是学习记录/],
      [{ ...good, format: 'x' }, /不是学习记录/],
      [{ ...good, version: 2 }, /先更新服务端/],
      [{ ...good, epoch: -1 }, /不对/],
      [{ ...good, words: [['a b', '张三', 1.5, 1, 1]] }, /不对/],
      [{ ...good, words: [['a b', '张\t三', 1, 1, 1]] }, /不对/],
      [{ ...good, name: 'x'.repeat(300) }, /不对/],
      [{ ...good, deleted: Array(MAX_ROWS + 1).fill(['a b', '张三', 1]) }, /太多/],
      [{ ...good, pairs: undefined }, /不对/],
      [{ ...good, unpaired: [['x']] } as unknown as LearnFile, /不对/],
    ];
    for (const [json, re] of bad) assert.throws(() => parseFile(json), re);
  });
});
