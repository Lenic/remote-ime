import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';

import { FULL_SCORE_CHARS, SentenceDecoder } from '../../src/engine/decoder.ts';
import { paginate } from '../../src/engine/pages.ts';
import { splitKeys } from '../../src/engine/shuangpin.ts';
import { SysDict } from '../../src/engine/sysdict.ts';

import { TableGrammar, tempDir, writeSysDict } from './fixtures.ts';

const { dir, cleanup } = tempDir();
const dbPath = join(dir, 'sysdict.db');
writeSysDict(dbPath, { maxSyllables: 3 });
const dict = new SysDict(dbPath);
after(() => {
  dict.close();
  cleanup();
});

function decoder(keys: string, table: Record<string, number> = {}, opts = {}): SentenceDecoder {
  const d = new SentenceDecoder(dict, new TableGrammar(table), opts);
  for (const p of splitKeys(keys).pairs) d.push(p);
  return d;
}

describe('整句解码', () => {
  test('词库分数加语法分数，取最好的一句', () => {
    const r = decoder('woxihr').decode();
    assert.equal(r.text, '我喜欢');
    assert.deepEqual(r.units, ['我', '喜', '欢']);
    assert.deepEqual(r.words, [
      { text: '我', start: 0, end: 1 },
      { text: '喜欢', start: 1, end: 3 },
    ]);
  });

  test('语法模型的搭配能改变结果', () => {
    assert.equal(decoder('woxihr', { '我|西环': 20 }).decode().text, '我西环');
  });

  test('整段正好是词库里的一个词时直接用它；打得长一点、短一点照旧', () => {
    const words = (keys: string, table = {}) =>
      decoder(keys, table)
        .decode()
        .words.map((w) => w.text);
    assert.deepEqual(words('xihr'), ['喜欢']);
    assert.deepEqual(words('xi'), ['喜']);
    assert.deepEqual(words('xihrni'), ['喜欢', '你']);
  });

  test('整段是一个词也只是多一条路：拆开的分数更高时照样拆开', () => {
    assert.deepEqual(
      decoder('xihr', { '喜|换': 30 })
        .decode()
        .words.map((w) => w.text),
      ['喜', '换'],
    );
  });

  test('整段是一个词时也看左边：同音词里选搭得上的', () => {
    const d = decoder('xihr', { '去|西环': 20 });
    assert.equal(d.decode().text, '喜欢');
    d.setContext('去');
    assert.deepEqual(
      d.decode().words.map((w) => w.text),
      ['西环'],
    );
  });

  test('整段是一个词时锁定照旧管用：锁一半就拆开，整个锁住就是锁的那个，解锁后变回来', () => {
    const d = decoder('xihr');
    d.lock({ start: 1, end: 2, text: '换' });
    assert.deepEqual(
      d.decode().words.map((w) => w.text),
      ['喜', '换'],
    );
    d.lock({ start: 0, end: 2, text: '西环' });
    assert.deepEqual(
      d.decode().words.map((w) => w.text),
      ['西环'],
    );
    d.unlock(0);
    assert.deepEqual(
      d.decode().words.map((w) => w.text),
      ['喜欢'],
    );
  });

  test('整段是一个词时，光标移到最前面，第一个候选就是它，别的词还在', () => {
    const list = decoder('xihr').candidates(0);
    assert.equal(list[0]!.text, '喜欢');
    assert.ok(list.some((c) => c.text === '西环'));
    assert.ok(list.some((c) => c.text === '喜'));
  });

  test('空段', () => {
    assert.deepEqual(decoder('').decode(), { text: '', units: [], words: [], weight: 0 });
  });

  test('左侧上下文只用汉字，影响第一个词', () => {
    assert.equal(decoder('qi').decode().text, '气');
    const d = decoder('qi', { '天|起': 20 });
    d.setContext('今天, OK');
    assert.equal(d.context, '今天');
    assert.equal(d.decode().text, '起');
  });

  test('不合法的两键原样显示字母，不当上下文', () => {
    const g = new TableGrammar();
    const d = new SentenceDecoder(dict, g);
    for (const p of ['wo', 'zz', 'xi', 'hr']) d.push(p);
    const r = d.decode();
    assert.deepEqual(r.units, ['我', 'zz', '喜', '欢']);
    assert.deepEqual(r.words[1], { text: 'zz', start: 1, end: 2, raw: true });
    assert.ok(g.calls.some(([ctx, w]) => ctx === '我' && w === '喜欢'));
    assert.ok(!g.calls.some(([ctx]) => ctx.includes('zz')));
  });
});

describe('锁定', () => {
  test('锁定的词在重新解码时不变', () => {
    const d = decoder('woxihr');
    d.lock({ start: 1, end: 3, text: '西环' });
    assert.equal(d.decode().text, '我西环');
    d.push('ni');
    assert.equal(d.decode().text, '我西环你');
  });

  test('锁定词库里没有的字串（改过一个字的词）', () => {
    const d = decoder('vhsjfg');
    assert.equal(d.decode().text, '张三丰');
    d.lock({ start: 0, end: 3, text: '张三分' });
    assert.equal(d.decode().text, '张三分');
  });

  test('锁定单个字：只有这个位置固定', () => {
    const d = decoder('woxihr');
    d.lock({ start: 2, end: 3, text: '换' });
    assert.equal(d.decode().units[2], '换');
    assert.equal(d.decode().units[0], '我');
  });

  test('新锁定盖掉重叠的旧锁定，解锁后恢复', () => {
    const d = decoder('woxihr');
    d.lock({ start: 1, end: 3, text: '西环' });
    d.lock({ start: 2, end: 3, text: '换' });
    assert.deepEqual(d.locks, [{ start: 2, end: 3, text: '换' }]);
    d.unlock(2);
    assert.deepEqual(d.locks, []);
    assert.equal(d.decode().text, '我喜欢');
  });

  test('插键和删字时锁定段跟着移动，被改动的锁定段解除', () => {
    const d = decoder('woxihr');
    d.lock({ start: 1, end: 3, text: '西环' });
    d.insert(0, 'ni');
    assert.deepEqual(d.locks, [{ start: 2, end: 4, text: '西环' }]);
    assert.equal(d.decode().text, '你我西环');
    d.remove(0);
    assert.deepEqual(d.locks, [{ start: 1, end: 3, text: '西环' }]);
    d.insert(2, 'wo');
    assert.deepEqual(d.locks, []);
    d.remove(2);
    d.lock({ start: 1, end: 3, text: '西环' });
    d.remove(2);
    assert.deepEqual(d.locks, []);
    assert.deepEqual(d.pairs, ['wo', 'xi']);
  });

  test('锁定段因为删字、插键解除后，从它的开头重算，不留下锁着时的结果', () => {
    const d = decoder('nihkwo');
    d.lock({ start: 0, end: 2, text: '你好' });
    d.decode();
    d.remove(1); // 只剩 ni wo，词库里没有“你我”这个词：从中间断开的路要走得通
    assert.equal(d.decode().text, '你我');

    const e = decoder('nihk');
    e.lock({ start: 0, end: 2, text: '你好' });
    e.decode();
    e.insert(1, 'wo');
    assert.equal(e.decode().text, '你我好');
  });

  test('锁定的字数和范围对不上就报错', () => {
    const d = decoder('woxihr');
    assert.throws(() => d.lock({ start: 1, end: 3, text: '西' }), RangeError);
    assert.throws(() => d.lock({ start: 2, end: 4, text: '欢你' }), RangeError);
    assert.throws(() => d.lock({ start: 1, end: 1, text: '' }), RangeError);
  });
});

describe('增量重算', () => {
  // 一串随机编辑之后，增量算出来的结果要和从头重建的一样
  test('随机编辑后和从头解码一致', () => {
    const pool = ['wo', 'xi', 'hr', 'ni', 'hk', 'lo', 'vh', 'uj', 'fg', 'tm', 'qi', 'zz'];
    const table = { '我|喜欢': 3, '你|好': 2, '天|气': 4, '张|三': 1 };
    let seed = 12345;
    const rand = (n: number) => {
      // mulberry32：每一位都够随机。原来的线性同余取余数时只有低位在转，几种编辑总是按同样的顺序来，漏过了锁定段的错
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) % n;
    };
    const d = new SentenceDecoder(dict, new TableGrammar(table));
    for (let step = 0; step < 2000; step++) {
      const n = d.pairs.length;
      const op = rand(7);
      if (op <= 1 || n === 0) d.push(pool[rand(pool.length)]!);
      else if (op === 2) d.insert(rand(n + 1), pool[rand(pool.length)]!);
      else if (op === 3) d.remove(rand(n));
      else if (op === 4) {
        const cur = d.decode();
        const w = cur.words[rand(cur.words.length)]!;
        if (!w.raw) d.lock({ start: w.start, end: w.end, text: w.text });
      } else if (op === 5 && d.locks.length) d.unlock(d.locks[rand(d.locks.length)]!.start);
      else if (op === 6) d.setContext(['', '今天', '我'][rand(3)]!);
      if (d.pairs.length > 12) d.pop();
      const fresh = new SentenceDecoder(dict, new TableGrammar(table));
      fresh.setContext(d.context);
      for (const p of d.pairs) fresh.push(p);
      for (const l of d.locks) fresh.lock(l);
      assert.deepEqual(d.decode(), fresh.decode(), `第 ${step} 步`);
    }
  });

  test('段尾加键只算新的位置', () => {
    const g = new TableGrammar();
    const d = new SentenceDecoder(dict, g);
    for (const p of ['wo', 'xi', 'hr']) d.push(p);
    d.decode();
    const before = g.calls.length;
    d.decode();
    assert.equal(g.calls.length, before, '没改动时不重算');
    d.push('ni');
    d.decode();
    // 新位置只有以 ni 结尾的边要查语法分数；前面的位置不重查
    assert.ok(g.calls.slice(before).every(([, w]) => w === '你'));
  });
});

describe('候选', () => {
  test('最长的词排第一，其余词和单字各按分数排', () => {
    const c = decoder('woxihr').candidates(1);
    assert.deepEqual(
      c.map((x) => [x.text, x.kind]),
      [
        ['喜欢', 'longest'],
        ['西环', 'word'],
        ['喜', 'char'],
        ['西', 'char'],
      ],
    );
    assert.deepEqual([c[0]!.start, c[0]!.end], [1, 3]);
    for (let i = 2; i < c.length - 1; i++) assert.ok(c[i]!.score >= c[i + 1]!.score);
  });

  test('候选只看左侧：左边的字作为上下文参与打分', () => {
    const c = decoder('woxihr', { '我|西': 30 }).candidates(1);
    assert.equal(c.find((x) => x.kind === 'char')!.text, '西');
  });

  test('光标在段首时用段左侧的上下文打分', () => {
    const d = decoder('qi', { '天|起': 20 });
    assert.equal(d.candidates(0)[0]!.text, '气');
    d.setContext('今天');
    assert.equal(d.candidates(0)[0]!.text, '起');
  });

  test('候选范围不越过下一个锁定词', () => {
    const d = decoder('xihrwoni');
    d.lock({ start: 2, end: 3, text: '我' });
    assert.equal(d.candidateEnd(0), 2);
    const c = d.candidates(0);
    assert.ok(c.every((x) => x.end <= 2));
    assert.equal(c[0]!.text, '喜欢');
  });

  test('光标停在锁定词开头时，这个词本身也在范围里，打分时不受它约束', () => {
    const d = decoder('woxihr');
    d.lock({ start: 1, end: 3, text: '西环' });
    assert.equal(d.candidateEnd(1), 3);
    const c = d.candidates(1);
    assert.equal(c[0]!.text, '喜欢');
    assert.ok(c.find((x) => x.text === '西环'));
  });

  test('光标在锁定词中间时，它右边的部分也在范围里', () => {
    const d = decoder('vhsjfgwo');
    d.lock({ start: 0, end: 2, text: '张三' });
    d.lock({ start: 3, end: 4, text: '我' });
    assert.equal(d.candidateEnd(1), 3);
    assert.deepEqual(
      d.candidates(1).map((x) => x.text),
      ['三'],
    );
  });

  test('光标在范围末尾或段尾没有候选', () => {
    const d = decoder('woxihr');
    assert.deepEqual(d.candidates(3), []);
  });
});

describe('打字时光标左边的候选', () => {
  const typed = (d: SentenceDecoder, slots = 3, at = d.pairs.length) => d.typedCandidates(at, slots);
  const texts = (...args: Parameters<typeof typed>) => typed(...args).map((c) => c.text);

  test('以光标结尾的词按整句分数排，去掉和显示一样的，单字在后', () => {
    const d = decoder('woxihr');
    assert.equal(d.decode().text, '我喜欢');
    const c = typed(d);
    assert.deepEqual(
      c.map((x) => [x.text, x.kind, x.start, x.end]),
      [
        ['西环', 'word', 1, 3],
        ['换', 'char', 2, 3],
      ],
    );
    // 分数是接上这个词的整句分数，和锁定它以后重算的整句一样
    d.lock({ start: 1, end: 3, text: '西环' });
    assert.ok(Math.abs(d.decode().weight - c[0]!.score) < 1e-9);
  });

  test('左边的文字影响排序', () => {
    const d = decoder('qi', { '天|起': 20 });
    d.setContext('今天');
    assert.equal(d.decode().text, '起');
    assert.deepEqual(texts(d), ['气']);
  });

  test('词不够时往后猜，够了就不猜；猜的词带着没打的音节', () => {
    const c = typed(decoder('ni'));
    assert.deepEqual(c, [{ text: '你好', start: 0, end: 2, rest: ['hk'], kind: 'guess', score: c[0]!.score }]);
    assert.deepEqual(texts(decoder('xi')), ['喜欢', '西环', '西']);
    assert.deepEqual(texts(decoder('xi'), 1), ['喜欢', '西']);
    assert.deepEqual(texts(decoder('woxihr'), 1), ['西环', '换']);
    assert.deepEqual(texts(decoder('vhsj')), ['张三丰', '三分']);
  });

  test('光标在中间：只看左边的音节，右边的不算；锁定的词从光标那里切开', () => {
    const d = decoder('woxihrni');
    assert.deepEqual(texts(d, 3, 3), ['西环', '换']);
    assert.ok(typed(d, 3, 3).every((c) => c.end === 3));
    assert.deepEqual(texts(d, 3, 1), texts(decoder('wo')));
    assert.deepEqual(texts(d, 3, 0), []);
    d.lock({ start: 1, end: 3, text: '西环' });
    assert.deepEqual(texts(d, 3, 2), []);
    assert.deepEqual(texts(d, 3, 1), texts(decoder('wo')));
  });

  test('不越过锁定段，刚锁定的后面什么都没有；不合法的两键后面也没有', () => {
    const d = decoder('nihkxi');
    d.lock({ start: 1, end: 2, text: '好' });
    assert.ok(typed(d).every((c) => c.start === 2));
    d.lock({ start: 2, end: 3, text: '西' });
    assert.deepEqual(texts(d), []);
    assert.deepEqual(texts(decoder('nizz')), []);
    assert.deepEqual(texts(decoder('')), []);
  });
});

describe('同音字、同音词很多时', () => {
  // shi 有 60 个字，shi shi 有 20 个词，词频从高到低
  const han = (from: number, n: number) => Array.from({ length: n }, (_, i) => String.fromCodePoint(from + i));
  const chars = han(0x4e00, 60);
  const words = han(0x5000, 20).map((c) => c + '事');
  const path = join(dir, 'many.db');
  writeSysDict(path, {
    maxSyllables: 2,
    words: [
      ...chars.map((c, i): [string, string, number] => ['shi', c, 10000 - i * 100]),
      ...words.map((w, i): [string, string, number] => ['shi shi', w, 5e6 - i * 1e5]),
      ['kao', '考', 1000],
    ],
  });
  const many = new SysDict(path);
  after(() => many.close());
  const typed = (keys: string, table: Record<string, number> = {}) => {
    const d = new SentenceDecoder(many, new TableGrammar(table));
    for (const p of splitKeys(keys).pairs) d.push(p);
    return d;
  };
  const of = (list: { kind: string; text: string }[], ...kinds: string[]) =>
    list.filter((c) => kinds.includes(c.kind)).map((c) => c.text);

  test('光标左移后：每个字、每个词都翻得到，各出一次，按词频排', () => {
    const list = typed('uiuikk').candidates(0);
    assert.deepEqual(of(list, 'longest', 'word'), words);
    assert.deepEqual(of(list, 'char'), chars);
    assert.deepEqual(
      paginate(list)
        .flat()
        .map((c) => c.text)
        .sort(),
      [...words, ...chars].sort(),
    );
  });

  test('打字时：除了显示着的那个，都翻得到', () => {
    const d = typed('ui');
    const list = d.typedCandidates(d.pairs.length, 3);
    assert.equal(d.decode().text, chars[0]);
    assert.deepEqual(of(list, 'char'), chars.slice(1));
    const two = typed('uiui');
    assert.equal(two.decode().text, words[0]);
    assert.deepEqual(of(two.typedCandidates(two.pairs.length, 3), 'word'), words.slice(1));
    assert.equal(of(two.typedCandidates(two.pairs.length, 3), 'char').length, chars.length); // 显示着的“事”不在这些字里
  });

  test('词频靠后的字，和左边搭得上就排到前面', () => {
    const rare = chars[50]!;
    const d = typed('kkuikk', { [`考|${rare}`]: 20 });
    assert.equal(of(d.candidates(1), 'longest', 'char')[0], rare);
    const tail = typed('kkui', { [`考|${rare}`]: 20 });
    assert.equal(tail.decode().text, `考${chars[0]}`, '整句每条边仍只看 8 个同音字');
    assert.equal(of(tail.typedCandidates(tail.pairs.length, 3), 'char')[0], rare);
  });

  test('排在前面的才算右边的编码：其余的字不增加整段解码的次数', () => {
    const g = new TableGrammar();
    const d = new SentenceDecoder(many, g);
    for (const p of ['ui', 'kk']) d.push(p);
    d.candidates(0);
    const right = new Set(g.calls.filter(([, w]) => w === '考').map(([ctx]) => ctx));
    assert.equal(right.size, FULL_SCORE_CHARS);
  });
});
