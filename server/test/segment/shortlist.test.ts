// 挑几种转法去问小模型（docs/architecture.md 4.8）：好的在前，要新看的字有上限，答完还是同样的几种。

import type { Decoded } from '../../src/engine/decoder.ts';

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { Judge, MAX_FRESH, SENTENCES } from '../../src/segment/judge.ts';

const sentence = (text: string, weight = 0): Decoded => ({ text, units: Array.from(text), words: [], weight });
const none = () => 0;
/** 第 i 个互不相同的字。 */
const ch = (i: number) => String.fromCodePoint(0x4e00 + i);

/** 要新看几个字：每句的每个开头，问过的不算。 */
function fresh(list: readonly Decoded[], asked: readonly string[]): number {
  const heads = (text: string) => Array.from(text).map((_, i, all) => all.slice(0, i).join(''));
  const read = new Set(asked.flatMap(heads));
  return new Set(list.flatMap((d) => heads(d.text)).filter((h) => !read.has(h))).size;
}

/** 先问过这几句、也答了。 */
function answered(context: string, texts: readonly string[], scores: readonly number[]): Judge {
  const judge = new Judge(context);
  const list = judge.shortlist(
    context,
    texts.map((t) => sentence(t)),
    none,
  );
  assert.equal(list.length, texts.length);
  judge.add({ context, texts }, scores);
  return judge;
}

describe('挑几种转法去问', () => {
  test('前面问过、模型觉得顺的先问，不照引擎的顺序', () => {
    const judge = answered('上文', ['西环', '喜欢'], [-20, -2]);
    const list = judge.shortlist('上文', [sentence('西环你', 3), sentence('喜欢你'), sentence('喜欢泥', -1)], none);
    assert.deepEqual(
      list.map((d) => d.text),
      ['喜欢你', '喜欢泥', '西环你'],
    );
  });

  test('多打一个字时，要新看的字不超过上限；句子再长也一样', () => {
    for (const length of [3, 30]) {
      // 每一种从头到尾都不一样，只有前三种以前问过
      const all = Array.from({ length: 32 }, (_, k) =>
        sentence(Array.from({ length }, (_, i) => ch(k * 100 + i)).join(''), -k),
      );
      const asked = all.slice(0, 3).map((d) => d.text.slice(0, -1));
      const judge = answered('', asked, [-1, -1, -1]);
      const list = judge.shortlist('', all, none);
      assert.ok(list.length >= 3);
      assert.ok(fresh(list, asked) <= MAX_FRESH, `${length} 个字`);
      assert.deepEqual(list.slice(0, 3), all.slice(0, 3));
    }
  });

  test('一次转一长串、以前什么都没问过：照样问够', () => {
    const all = Array.from({ length: 32 }, (_, k) => sentence(`一二三四五六七${ch(k)}八`, -k));
    assert.equal(new Judge('').shortlist('', all, none).length, SENTENCES);
  });

  test('选了候选、锁了一个词，字数没变：后面的字都没看过，不设上限', () => {
    const judge = answered('', ['甲乙丙丁'], [-1]);
    const all = Array.from({ length: 32 }, (_, k) => sentence(`己${ch(k)}丙${ch(k + 100)}`, -k));
    assert.equal(judge.shortlist('', all, none).length, SENTENCES);
  });

  test('答完再挑，还是同样的几种，不然排不出来', () => {
    const judge = new Judge('');
    const all = Array.from({ length: 32 }, (_, k) => sentence(ch(k) + ch(k + 100), -k));
    const list = judge.shortlist('', all, none);
    judge.add(
      { context: '', texts: list.map((d) => d.text) },
      list.map((_, i) => i),
    );
    assert.deepEqual(judge.shortlist('', all, none), list);
    assert.equal(judge.rank('', list, none)![0]!.sentence, list.at(-1));
  });
});
