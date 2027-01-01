// 手机上按偏的键（docs/architecture.md 4.9）：几种可能的键一起来，由整句挑；改过的看得出、退得回，学的是改好以后的编码。

import type { Decoded } from '../../src/engine/decoder.ts';
import type { AlsoKey } from '../../src/engine/index.ts';
import type { SegmentOptions, SegmentStart } from '../../src/segment/index.ts';

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';

import { openCore } from '../../src/core.ts';
import { Segment } from '../../src/segment/index.ts';
import { Judge } from '../../src/segment/judge.ts';
import { tempDir, writeSysDict } from '../engine/fixtures.ts';

import { show, stateOf } from './fixtures.ts';

// 微软双拼：可 ke、以 yi、跨 kw、哟 yo、行 x;、太 tl、听 t;、我 wo
const WORDS: [string, string, number][] = [
  ['ke', '可', 1000],
  ['ke', '科', 900],
  ['yi', '以', 1000],
  ['yi', '一', 2000],
  ['ke yi', '可以', 90000],
  ['ke yi', '可疑', 500],
  ['kua', '跨', 300],
  ['yo', '哟', 50],
  ['xing', '行', 1000],
  ['tai', '太', 3000],
  ['ting', '听', 2000],
  ['wo', '我', 90000],
  ['wo', '握', 100],
];

const { dir, cleanup } = tempDir();
writeSysDict(join(dir, 'sysdict.db'), { words: WORDS, maxSyllables: 2 });
const open = () => openCore({ dataDir: dir, userDb: ':memory:', persist: false, now: () => 1_766_000_000 });
const core = open();
after(() => {
  core.close();
  cleanup();
});

const near = (key: string, cost = 1): AlsoKey[] => [{ key, cost }];
type Press = [key: string, also?: AlsoKey[]];
/** e 按成了 w；i 按成了 o；分号按成了 l */
const KWYI: Press[] = [['k'], ['w', near('e')], ['y'], ['i']];
const KWYO: Press[] = [['k'], ['w', near('e')], ['y'], ['o', near('i')]];

function typed(presses: Press[], opts: Partial<SegmentOptions> = {}, start: SegmentStart = {}, c = core): Segment {
  const seg = new Segment(c.segmentDeps, start, opts);
  for (const [key, also] of presses) seg.key(key, { also });
  return seg;
}
const changes = (s: Segment) => s.state().changes?.map((c) => c.text);

describe('按偏的键', () => {
  test('手一直往一边偏，旁边的键比按下的还像（差多少是负的）：照按的也通时改成像的那个，点一下还能换回照按的', () => {
    assert.equal(typed([['k'], ['w', near('e', 1)]]).state().text, '跨', '不如按下的像，就照按的');
    const s = typed([['k'], ['w', near('e', -2)]]);
    assert.equal(s.state().text, '可');
    assert.equal(changes(s)?.[0], '可→跨');
    assert.equal(stateOf(s.op({ op: 'toggleChange', index: 1 })).text, '跨');
  });

  test('可以按成 kwyi、kwyo 都转得对；单元里是改好以后的编码；差多少不发给客户端', () => {
    for (const presses of [KWYI, KWYO]) {
      const s = typed(presses).state();
      assert.equal(s.text, '可以');
      assert.deepEqual(
        s.units.map((u) => u.keys),
        ['ke', 'yi'],
      );
      assert.ok(!JSON.stringify(s).includes('also'));
      const keys = presses.map(([key]) => key).join('');
      const typedOf = (pair: string, now: string) => (pair === now ? undefined : pair);
      assert.deepEqual(
        s.units.map((u) => u.typed),
        [typedOf(keys.slice(0, 2), 'ke'), typedOf(keys.slice(2), 'yi')],
        '照按的也带着，客户端靠它认点的词',
      );
    }
  });

  test('不带的就照按的，和没有这回事一样', () => {
    assert.equal(typed([['k'], ['w'], ['y'], ['o']]).state().text, '跨哟');
    assert.equal(changes(typed([['k'], ['w'], ['y'], ['o']])), undefined);
  });

  test('不是音节的（xl）当场改好；都合法的差得多就照按的', () => {
    assert.equal(typed([['x'], ['l', near(';', 3.5)]]).state().text, '行');
    assert.equal(typed([['t'], ['l', near(';', 3.5)]]).state().text, '太');
    assert.equal(typed([['t'], ['l', near(';', 0)]]).state().text, '太'); // 一样像时看词频
  });

  test('正好落在两个键中间，一样像的：改了也记下是哪两个键', () => {
    const s = typed([['k'], ['w', near('e', 0)], ['y'], ['i']]).state();
    assert.equal(s.text, '可以');
    assert.deepEqual(
      s.units.map((u) => [u.keys, u.typed]),
      [
        ['ke', 'kw'],
        ['yi', undefined],
      ],
    );
  });

  test('一样通顺时照按的优先：没改键的每一句都多几分，同音的照旧由小模型挑', () => {
    const d = (text: string, weight: number, pairs?: string[]): Decoded => ({
      text,
      units: Array.from(text),
      words: [{ text, start: 0, end: text.length, ...(pairs ? { pairs } : {}) }],
      weight,
    });
    const all = [d('改的', 2, ['kd', 'de']), d('照按', 0), d('同音', -1)];
    const judge = new Judge('');
    judge.add({ context: '', texts: all.map((x) => x.text) }, [0, 0, 0.5]);
    const first = (typed: Decoded | null) => judge.rank('', all, () => 0, typed)![0]!.sentence.text;
    assert.equal(first(all[1]!), '同音');
    assert.equal(first(null), '改的', '没带落点时不加分');
  });

  test('开段的第一个键也能改', () => {
    const s = typed([['e'], ['y'], ['i']], {}, { keys: 'l', also: near('k') });
    assert.equal(s.state().text, '可以');
  });

  test('改过时第一个改法是换回照按的；点了就锁住，接着打也不变；C-g 退回来', () => {
    const s = typed(KWYO);
    assert.equal(changes(s)![0], '可以→跨哟');
    let st = stateOf(s.op({ op: 'toggleChange', index: 1 }));
    assert.equal(st.text, '跨哟');
    assert.equal(st.changes![0]!.applied, true);
    assert.deepEqual(
      st.units.map((u) => u.keys),
      ['kw', 'yo'],
    );
    s.key('w');
    st = stateOf(s.key('o'));
    assert.equal(show(st), '[跨]·[哟]·我|');
    assert.ok(!st.changes?.some((c) => c.text.startsWith('可以')));
    s.op({ op: 'undoLock' }); // 收起候选
    assert.equal(stateOf(s.op({ op: 'undoLock' })).text, '可以我');
  });

  test('再点一下就又改回来，什么也没锁', () => {
    const s = typed(KWYO);
    s.op({ op: 'toggleChange', index: 1 });
    assert.equal(show(stateOf(s.op({ op: 'toggleChange', index: 1 }))), '可以|');
  });

  test('照按的不是音节时也换得回去：原样显示字母，以后不再猜它；C-g 退回来', () => {
    const s = typed([['x'], ['l', near(';')]]);
    assert.deepEqual(changes(s), ['行→xl']);
    const raw = stateOf(s.op({ op: 'toggleChange', index: 1 }));
    assert.deepEqual(raw.units, [{ kind: 'raw', text: 'xl', keys: 'xl' }]);
    s.key('w');
    assert.equal(stateOf(s.key('o')).text, 'xl我');
    s.op({ op: 'undoLock' });
    assert.equal(stateOf(s.op({ op: 'undoLock' })).text, '行我');
  });

  test('关掉了可能转错的词、数字键用完了，换回照按的也还在', () => {
    assert.deepEqual(changes(typed(KWYO, { fixGap: 0 })), ['可以→跨哟']);
    assert.deepEqual(changes(typed(KWYO, { perPage: 9 })), ['可以→跨哟']);
  });

  test('选过的字不动：照改好以后的编码出候选、锁住', () => {
    const s = typed(KWYI);
    s.op({ op: 'start' });
    const bar = s.state().candidates!.items.map((c) => c.text);
    assert.ok(bar.includes('可疑') && !bar.includes('跨'));
    const st = stateOf(s.op({ op: 'pick', index: bar.indexOf('可疑') + 1 }));
    assert.deepEqual(
      st.units.map((u) => [u.text, u.keys, u.lockId !== undefined]),
      [
        ['可', 'ke', true],
        ['疑', 'yi', true],
      ],
    );
    assert.equal(st.changes, undefined);
  });

  test('断线重连：照显示的接着打，编码是改好以后的', () => {
    const { units, cursor, lang } = typed(KWYO).state();
    const s = Segment.resume(core.segmentDeps, { units, cursor, lang });
    assert.equal(s.state().text, '可以');
  });
});

describe('按偏以后的学习', () => {
  const learn = (presses: Press[], back = false) => {
    const c = open();
    try {
      const s = typed(presses, {}, {}, c);
      if (back) s.op({ op: 'toggleChange', index: 1 });
      const r = s.op({ op: 'commit' });
      assert.equal(r.type, 'committed');
      if (r.type === 'committed') c.learn(r.units);
      return c.store.snapshot().words.map((w) => `${w.text} ${w.pinyin}${w.made ? ' 自造' : ''}`);
    } finally {
      c.close();
    }
  };
  test('学的是改好以后的编码', () => assert.deepEqual(learn(KWYO), ['可以 ke yi']));
  test('换回照按的：照按的学，不当成新词', () =>
    assert.deepEqual(learn(KWYO, true).sort(), ['跨 kua', '哟 yo'].sort()));

  test('自造词按偏了也找得到', () => {
    const c = open();
    try {
      c.store.putWord({ pinyin: 'ke xing', text: '柯行', count: 3, last: 1_766_000_000, made: true });
      assert.equal(typed([['k'], ['w', near('e')], ['x'], ['l', near(';')]], {}, {}, c).state().text, '柯行');
    } finally {
      c.close();
    }
  });
});
