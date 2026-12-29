// 需求第 10 节（学习与词库）、架构第 5 节和 4.3 里学习的规则，逐条一个测试：
// 词频、搭配、新词、M-S-d 删词和学回来、上屏后退格撤回学习。

import type { Entry, Lexicon } from '../../src/engine/sysdict.ts';

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { SentenceDecoder } from '../../src/engine/decoder.ts';
import { splitKeys } from '../../src/engine/shuangpin.ts';
import { entryWeight } from '../../src/engine/sysdict.ts';
import { analyze } from '../../src/learn/learner.ts';
import {
  BONUS_HALF_LIFE_DAYS,
  learnedBonus,
  MADE_WORD_FREQ,
  OWN_USE_LOG_PROB,
  OWN_USE_MAX_COUNT,
  OWN_USE_MIN_LOG_PROB,
  USER_WORD_BONUS,
} from '../../src/learn/lexicon.ts';
import { TableGrammar } from '../engine/fixtures.ts';
import { cands, stateOf, type, view } from '../segment/fixtures.ts';

import { dict, make, moveTo, pairs, pickText, rows } from './fixtures.ts';

describe('需求第 10 节 词频', () => {
  test('提交整段时，按最终显示的分词，每个词次数加一', () => {
    const h = make();
    const { text } = h.commit('woxihrtmqi');
    assert.equal(text, '我喜欢天气');
    assert.deepEqual(rows(h.store), [
      ['tian qi', '天气', 1, false],
      ['wo', '我', 1, false],
      ['xi huan', '喜欢', 1, false],
    ]);
    h.commit('woxihr');
    assert.deepEqual(
      rows(h.store).find((r) => r[1] === '喜欢'),
      ['xi huan', '喜欢', 2, false],
    );
  });

  test('学过的词排得更靠前：选过一次“西”，下次单打 xi 就出“西”', () => {
    const h = make();
    assert.equal(h.decode('xi'), '喜');
    h.commit('xi', (s) => pickText(s, 0, '西'));
    assert.equal(h.decode('xi'), '西');
    // 候选里也排到前面
    const seg = h.seg();
    type(seg, 'xi');
    seg.op({ op: 'start' });
    assert.deepEqual(cands(seg)!.slice(0, 2), ['西', '喜']);
  });

  test('中文只学认得的词：不合法的两键和标点不学，英文词单独记（读音是 @en）', () => {
    const h = make();
    h.commit('wofq', (s) => {
      s.op({ op: 'toggleLang' });
      type(s, 'abc');
    });
    assert.deepEqual(rows(h.store), [
      ['@en', 'abc', 1, true],
      ['wo', '我', 1, false],
    ]);
    assert.deepEqual(pairs(h.store), []);
  });

  test('加分随时间衰减：半衰期过后减半', () => {
    const now = 1_800_000_000;
    const b0 = learnedBonus(USER_WORD_BONUS, 3, now, now);
    assert.ok(Math.abs(b0 - USER_WORD_BONUS * Math.log(4)) < 1e-9);
    assert.ok(Math.abs(learnedBonus(USER_WORD_BONUS, 3, now, now + BONUS_HALF_LIFE_DAYS * 86400) - b0 / 2) < 1e-9);
    assert.equal(learnedBonus(USER_WORD_BONUS, 0, now, now), 0);

    const h = make();
    h.commit('xi', (s) => pickText(s, 0, '西'));
    const at = (t: string) => h.lexicon.lookup(['xi'], 8).find((e) => e.text === t)!.weight;
    const fresh = at('西');
    h.clock.days(BONUS_HALF_LIFE_DAYS);
    const later = at('西');
    const base = dict.lookup(['xi'], 8).find((e) => e.text === '西')!.weight;
    assert.ok(Math.abs(later - base - (fresh - base) / 2) < 1e-9);
  });
});

describe('架构 4.8 告诉小模型哪些少见的词你自己常用', () => {
  const own = (h: ReturnType<typeof make>, keys: string, text: string) => h.lexicon.ownUse(splitKeys(keys).pairs, text);
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);

  test('学过的少见词才有：越少见越多，学到三次封顶；没学过的、常见的、单字都是 0', () => {
    const h = make();
    assert.equal(own(h, 'xihr', '西环'), 0);
    h.commit('xihr', (s) => pickText(s, 0, '西环'));
    const usual = entryWeight(10);
    near(own(h, 'xihr', '西环'), OWN_USE_LOG_PROB - Math.max(usual, OWN_USE_MIN_LOG_PROB));
    for (let i = 0; i < 5; i++) h.commit('xihr', (s) => pickText(s, 0, '西环'));
    near(own(h, 'xihr', '西环'), Math.log(OWN_USE_MAX_COUNT) + OWN_USE_LOG_PROB - OWN_USE_MIN_LOG_PROB);
    assert.equal(own(h, 'xihr', '喜欢'), 0, '没学过');
    h.commit('xi', (s) => pickText(s, 0, '西'));
    assert.equal(own(h, 'xi', '西'), 0, '单字');
  });

  test('自造词最多当成很少见；很久没用就慢慢没有了', () => {
    const h = make();
    h.commit('vhsjfg', (s) => pickText(s, 2, '丰'));
    near(own(h, 'vhsjfg', '张三丰'), OWN_USE_LOG_PROB - OWN_USE_MIN_LOG_PROB);
    h.clock.days(BONUS_HALF_LIFE_DAYS);
    near(own(h, 'vhsjfg', '张三丰'), Math.log(0.5) + OWN_USE_LOG_PROB - OWN_USE_MIN_LOG_PROB);
    h.clock.days(BONUS_HALF_LIFE_DAYS * 20);
    assert.equal(own(h, 'vhsjfg', '张三丰'), 0);
  });

  test('模型更喜欢常见的同音词时：学过的少见词照样留得住，差得太多才换', () => {
    // 模型给“喜欢”多打 gap 分（自然对数）
    const after = (h: ReturnType<typeof make>, gap: number) => {
      const seg = h.seg({ longContext: '前面' });
      type(seg, 'xihr');
      for (let q = seg.ask(); q; q = seg.ask())
        seg.answer(
          q,
          q.texts.map((t) => (t === '喜欢' ? 0 : -gap)),
        );
      return stateOf(seg.op({ op: 'end' })).text;
    };
    const h = make();
    assert.equal(after(h, 3), '喜欢');
    for (let i = 0; i < 3; i++) h.commit('xihr', (s) => pickText(s, 0, '西环'));
    assert.equal(after(h, 3), '西环');
    assert.equal(after(h, 12), '喜欢');
  });
});

describe('需求第 10 节 词间搭配', () => {
  test('整段里相邻的两个词学成搭配，次数累加', () => {
    const h = make();
    h.commit('woxihrtmqi');
    assert.deepEqual(pairs(h.store), [
      ['喜欢', '天气', 1],
      ['我', '喜欢', 1],
    ]);
    h.commit('woxihr');
    assert.deepEqual(pairs(h.store), [
      ['喜欢', '天气', 1],
      ['我', '喜欢', 2],
    ]);
  });

  test('标点、英文把段切开，跨过它们的两个词不算搭配', () => {
    const h = make();
    h.commit('ni,woxihr', (s) => {
      s.op({ op: 'toggleLang' });
      type(s, 'ok '); // 英文后面先打空格再切回中文，英文不会被转换
      s.op({ op: 'toggleLang' });
      type(s, 'tmqi');
    });
    // 只有同一串里的才算：“你”和“我”之间隔着逗号，“喜欢”和“天气”之间隔着英文
    assert.deepEqual(pairs(h.store), [['我', '喜欢', 1]]);
  });

  test('解码时把搭配加分叠在语法分数上：整句和候选都会变', () => {
    // 用一个只加搭配分的词库外壳，单独看搭配加分的作用
    class PairLexicon implements Lexicon {
      readonly pairs = dict.pairs;
      readonly maxSyllables = dict.maxSyllables;
      lookup(p: readonly string[], limit: number): readonly Entry[] {
        return dict.lookup(p, limit);
      }
      pairBonus(prev: string, word: string): number {
        return prev === '我' && word === '西' ? 5 : 0;
      }
    }
    const dec = new SentenceDecoder(new PairLexicon(), new TableGrammar());
    for (const p of splitKeys('woxi').pairs) dec.push(p);
    assert.equal(dec.decode().text, '我西');
    assert.equal(dec.candidates(1)[0]!.text, '西');
    // 段开头没有前一个词，不加分
    const dec2 = new SentenceDecoder(new PairLexicon(), new TableGrammar());
    dec2.setContext('我');
    dec2.push('xi');
    assert.equal(dec2.decode().text, '喜');
  });

  test('学到的搭配让整句改变：“我”后面常跟“西”', () => {
    const h = make();
    assert.equal(h.decode('woxi'), '我喜');
    h.commit('xi', (s) => pickText(s, 0, '喜')); // 先让“喜”也学一次，排除只是词频的作用
    h.commit('woxi', (s) => pickText(s, 1, '西'));
    h.commit('xi', (s) => pickText(s, 0, '喜'));
    assert.equal(h.decode('xi'), '喜');
    assert.equal(h.decode('woxi'), '我西');
  });
});

describe('需求第 10 节 造新词', () => {
  test('只改词里一个字：“张三风”改成“张三丰”，学到自造词“张三丰”，下次整句直接出', () => {
    const h = make();
    assert.equal(h.decode('wovhsjfg'), '我张三风');
    h.commit('wovhsjfg', (s) => {
      pickText(s, 3, '丰');
      assert.equal(view(s), '我·[张三丰]|');
    });
    assert.deepEqual(
      rows(h.store).find((r) => r[1] === '张三丰'),
      ['zhang san feng', '张三丰', 1, true],
    );
    assert.equal(h.decode('wovhsjfg'), '我张三丰');
  });

  test('整段正好就是一个自造词时直接出它（只打一个人名），同音的系统词再常用也不换', () => {
    const h = make();
    // 常用得多的同音词：系统词库里的“张三风”学到很多次
    h.store.putWord({ pinyin: 'zhang san feng', text: '张三风', count: 1000, last: h.clock.now(), made: false });
    h.commit('wovhsjfg', (s) => pickText(s, 3, '丰'));
    const words = (keys: string) => {
      const d = new SentenceDecoder(h.lexicon, h.grammar);
      for (const p of splitKeys(keys).pairs) d.push(p);
      return d.decode().words.map((w) => w.text);
    };
    assert.deepEqual(words('vhsjfg'), ['张三丰']);
    assert.equal(h.lexicon.lookup(splitKeys('vhsjfg').pairs, 8)[0]!.text, '张三风', '只比分数是比不过的');
    // 没有自造词的编码，直接用系统词
    assert.deepEqual(words('xihr'), ['喜欢']);
  });

  test('整段正好是一个词时，选过的同音词压得过系统里更常用的', () => {
    const h = make();
    assert.equal(h.decode('xihr'), '喜欢');
    let n = 0;
    while (h.decode('xihr') !== '西环' && n < 100) {
      h.commit('xihr', (s) => pickText(s, 0, '西环'));
      n++;
    }
    // “喜欢”的词频是“西环”的 500 倍：1.5 × ln(1 + 次数) 要超过 ln 500，约 62 次
    assert.ok(n > 1 && n < 100, `选了 ${n} 次`);
  });

  test('连续几次只锁一个字的选择拼成新词：逐字选出“章”“三”“丰”', () => {
    const h = make();
    h.commit('wovhsjfg', (s) => {
      pickText(s, 1, '章');
      pickText(s, 2, '三');
      pickText(s, 3, '丰');
      assert.equal(view(s), '我·[章]·[三]·[丰]|');
    });
    assert.deepEqual(
      rows(h.store).filter((r) => r[3]),
      [['zhang san feng', '章三丰', 1, true]],
    );
    assert.equal(h.decode('wovhsjfg'), '我章三丰');
  });

  test('一路确认、一个字也没改，不造词', () => {
    const h = make();
    h.commit('wovhsjfg', (s) => {
      pickText(s, 1, '张');
      pickText(s, 2, '三');
      pickText(s, 3, '风');
    });
    assert.deepEqual(
      rows(h.store).filter((r) => r[3]),
      [],
    );
  });

  test('输入法自己猜出来的组合不记成新词', () => {
    const h = make();
    h.commit('wovhsjfg');
    assert.deepEqual(
      rows(h.store).filter((r) => r[3]),
      [],
    );
  });

  test('改出来的是系统词库里已有的词：不是新词，只学词频', () => {
    const h = make();
    h.commit('woxihr', (s) => {
      pickText(s, 2, '换');
      assert.equal(view(s), '我·[喜换]|');
    });
    assert.deepEqual(
      rows(h.store).find((r) => r[1] === '喜换'),
      ['xi huan', '喜换', 1, false],
    );
  });

  test('只锁了一个字、或者锁出来超过 6 个字，不造词', () => {
    const h = make();
    h.commit('woxi', (s) => pickText(s, 1, '系'));
    assert.deepEqual(
      rows(h.store).filter((r) => r[3]),
      [],
    );
    // 7 个连续单字锁定，其中有改过的字：超过 6 个字不学
    const units = Array.from('章三丰章三丰章').map((ch, i) => ({
      kind: 'hanzi' as const,
      text: ch,
      keys: ['vh', 'sj', 'fg'][i % 3]!,
      lockId: i + 1,
      lockStart: true as const,
      ...(ch === '章' || ch === '丰' ? { edited: true as const } : {}),
      ...(i ? { sep: true as const } : {}),
    }));
    assert.deepEqual(analyze(units).newWords, []);
    assert.deepEqual(
      analyze(units.slice(0, 6)).newWords.map((w) => w.text),
      ['章三丰章三丰'],
    );
  });

  test('改过的锁定词被拆开后，剩下两个字以上的部分仍按新词学', () => {
    // 锁定词“章三风”（章是改过的）在“风”前面重新选词后，留下“章三”这个锁定词，右边是另一个锁定词
    const units = [
      { kind: 'hanzi' as const, text: '我', keys: 'wo' },
      {
        kind: 'hanzi' as const,
        text: '章',
        keys: 'vh',
        lockId: 1,
        lockStart: true as const,
        edited: true as const,
        sep: true as const,
      },
      { kind: 'hanzi' as const, text: '三', keys: 'sj', lockId: 1 },
      {
        kind: 'hanzi' as const,
        text: '丰',
        keys: 'fg',
        lockId: 2,
        lockStart: true as const,
        edited: true as const,
        sep: true as const,
      },
    ];
    assert.deepEqual(
      analyze(units).newWords.map((w) => w.text),
      ['章三'],
    );
    const h = make();
    h.learner.learn(units);
    assert.deepEqual(
      rows(h.store).filter((r) => r[3]),
      [['zhang san', '章三', 1, true]],
    );
  });

  test('自造词的读音：lo 既是 luo 也是 lo 时，每个字取系统词库里收了它的那个音节', () => {
    const h = make();
    h.commit('wolo', (s) => {
      pickText(s, 1, '咯');
    });
    h.commit('vhlo', (s) => {
      pickText(s, 0, '章');
      pickText(s, 1, '咯');
    });
    assert.deepEqual(
      rows(h.store).filter((r) => r[3]),
      [['zhang lo', '章咯', 1, true]],
    );
  });

  test('自造词按新词规则再学一次，次数累加，不重复建', () => {
    const h = make();
    const edit = (s: ReturnType<typeof h.seg>) => pickText(s, 3, '丰');
    h.commit('wovhsjfg', edit);
    h.commit('wovhsjfg', (s) => {
      moveTo(s, 1);
      assert.equal(cands(s)![0], '张三丰');
    });
    assert.deepEqual(
      rows(h.store).find((r) => r[1] === '张三丰'),
      ['zhang san feng', '张三丰', 2, true],
    );
    assert.ok(entryWeight(MADE_WORD_FREQ) > entryWeight(5000));
  });
});

describe('需求 5.2、第 10 节 M-S-d 删词和学回来', () => {
  test('系统词记进隐藏表，从整句和候选里消失', () => {
    const h = make();
    const seg = h.seg();
    type(seg, 'woxihr');
    moveTo(seg, 1);
    assert.equal(view(seg), '我·|喜欢');
    const r = stateOf(seg.op({ op: 'deleteWord' }));
    assert.equal(r.text, '我西环');
    assert.deepEqual(h.store.snapshot().hidden, [{ pinyin: 'xi huan', text: '喜欢' }]);
    assert.notEqual(h.decode('woxihr'), '我喜欢');
    const s2 = h.seg();
    type(s2, 'woxihr');
    moveTo(s2, 1);
    assert.ok(!cands(s2)!.includes('喜欢'));
  });

  test('删系统词时连带删掉学到的次数和含它的搭配', () => {
    const h = make();
    h.commit('woxihrtmqi');
    h.learner.deleteWord({ text: '喜欢', pairs: ['xi', 'hr'] });
    assert.ok(!rows(h.store).some((r) => r[1] === '喜欢'));
    assert.deepEqual(pairs(h.store), []);
  });

  test('用户自造词真正删掉，不进隐藏表，连带删掉含它的搭配', () => {
    const h = make();
    h.commit('wovhsjfg', (s) => pickText(s, 3, '丰'));
    assert.deepEqual(pairs(h.store), [['我', '张三丰', 1]]);
    const seg = h.seg();
    type(seg, 'wovhsjfg');
    moveTo(seg, 2);
    seg.op({ op: 'deleteWord' });
    assert.ok(!rows(h.store).some((r) => r[1] === '张三丰'));
    assert.deepEqual(h.store.snapshot().hidden, []);
    assert.deepEqual(pairs(h.store), []);
    assert.equal(h.decode('wovhsjfg'), '我张三风');
  });

  test('单字不从词库删', () => {
    const h = make();
    h.learner.deleteWord({ text: '喜', pairs: ['xi'] });
    assert.deepEqual(h.store.snapshot().hidden, []);
    assert.equal(h.decode('xi'), '喜');
  });

  test('隐藏的系统词：再次逐字锁出来、满足新词规则时学回来，从隐藏表移除', () => {
    const h = make();
    h.learner.deleteWord({ text: '喜欢', pairs: ['xi', 'hr'] });
    assert.equal(h.decode('woxihr'), '我西环');
    h.commit('woxihr', (s) => {
      pickText(s, 1, '喜'); // 改过的字
      pickText(s, 2, '欢');
      assert.equal(view(s), '我·[喜]·[欢]|');
    });
    assert.deepEqual(h.store.snapshot().hidden, []);
    assert.equal(h.decode('woxihr'), '我喜欢');
  });

  test('删掉的自造词也能按新词规则学回来', () => {
    const h = make();
    h.commit('wovhsjfg', (s) => pickText(s, 3, '丰'));
    h.learner.deleteWord({ text: '张三丰', pairs: ['vh', 'sj', 'fg'] });
    assert.equal(h.decode('wovhsjfg'), '我张三风');
    h.commit('wovhsjfg', (s) => pickText(s, 3, '丰'));
    assert.equal(h.decode('wovhsjfg'), '我张三丰');
  });
});

describe('架构第 3 节 上屏后按退格撤回学习', () => {
  test('退格删掉整段：这次学的全部撤回', () => {
    const h = make();
    const { receipt } = h.commit('woxihrtmqi');
    h.learner.undo(receipt, 5);
    assert.deepEqual(rows(h.store), []);
    assert.deepEqual(pairs(h.store), []);
  });

  test('删掉末尾几个字：按剩下的字重学', () => {
    const h = make();
    const { receipt } = h.commit('woxihrtmqi');
    h.learner.undo(receipt, 2);
    assert.deepEqual(rows(h.store), [
      ['wo', '我', 1, false],
      ['xi huan', '喜欢', 1, false],
    ]);
    assert.deepEqual(pairs(h.store), [['我', '喜欢', 1]]);
  });

  test('删到一个词的中间：这个词剩下的部分不学', () => {
    const h = make();
    const { receipt } = h.commit('woxihrtmqi');
    h.learner.undo(receipt, 1);
    assert.deepEqual(
      rows(h.store).map((r) => r[1]),
      ['我', '喜欢'],
    );
  });

  test('可以多次调用，按从上屏算起一共删了几个字；删 0 个恢复原样', () => {
    const h = make();
    const { receipt } = h.commit('woxihrtmqi');
    const full = h.store.snapshot();
    h.learner.undo(receipt, 1);
    h.learner.undo(receipt, 3);
    assert.deepEqual(
      rows(h.store).map((r) => r[1]),
      ['我'],
    );
    h.learner.undo(receipt, 0);
    assert.deepEqual(h.store.snapshot(), full);
    assert.throws(() => h.learner.undo(receipt, -1), RangeError);
  });

  test('撤回只撤这一次：之前学到的次数和时间保持不变', () => {
    const h = make();
    h.commit('woxihr');
    const before = h.store.snapshot();
    h.clock.days(1);
    const { receipt } = h.commit('woxihr');
    assert.equal(rows(h.store).find((r) => r[1] === '喜欢')![2], 2);
    h.learner.undo(receipt, 3);
    assert.deepEqual(h.store.snapshot(), before);
  });

  test('撤回新词和学回来的隐藏词', () => {
    const h = make();
    const { receipt } = h.commit('wovhsjfg', (s) => pickText(s, 3, '丰'));
    h.learner.undo(receipt, 4);
    assert.deepEqual(rows(h.store), []);

    h.learner.deleteWord({ text: '喜欢', pairs: ['xi', 'hr'] });
    const r2 = h.commit('woxihr', (s) => {
      pickText(s, 1, '喜');
      pickText(s, 2, '欢');
    }).receipt;
    assert.deepEqual(h.store.snapshot().hidden, []);
    h.learner.undo(r2, 2);
    assert.deepEqual(h.store.snapshot().hidden, [{ pinyin: 'xi huan', text: '喜欢' }]);
  });

  test('上屏文字里自动加的中英间空格和标点各算一个字', () => {
    const h = make();
    const { text, receipt } = h.commit('wo', (s) => {
      s.op({ op: 'toggleLang' });
      type(s, 'OK'); // 有大写字母，切回中文时不转换
      s.op({ op: 'toggleLang' });
      type(s, 'xihrtmqi,');
    });
    assert.equal(text, '我 OK 喜欢天气，');
    h.learner.undo(receipt, 1); // 删掉“，”
    assert.deepEqual(
      rows(h.store).map((r) => r[1]),
      ['OK', '天气', '我', '喜欢'],
    );
    h.learner.undo(receipt, 3); // 再删“天气”
    assert.deepEqual(
      rows(h.store).map((r) => r[1]),
      ['OK', '我', '喜欢'],
    );
    h.learner.undo(receipt, 6); // 再删“喜欢”和它前面自动加的空格
    assert.deepEqual(
      rows(h.store).map((r) => r[1]),
      ['OK', '我'],
    );
  });

  test('数字和符号的一串两边都加了空格，退格数到哪里照样对得上', () => {
    const h = make();
    const { text, receipt } = h.commit('wo', (s) => type(s, '5%xihrtmqi'));
    assert.equal(text, '我 5% 喜欢天气');
    h.learner.undo(receipt, 2); // 删掉“天气”
    assert.deepEqual(
      rows(h.store).map((r) => r[1]),
      ['我', '喜欢'],
    );
    h.learner.undo(receipt, 8); // 一直删到“我”后面的空格
    assert.deepEqual(
      rows(h.store).map((r) => r[1]),
      ['我'],
    );
    h.learner.undo(receipt, 9);
    assert.deepEqual(rows(h.store), []);
  });
});

describe('打字时往后猜的词（需求第 6 节）也看用户词库', () => {
  const texts = (h: ReturnType<typeof make>, pairs: string[]) => h.lexicon.complete(pairs, 8).map((c) => c.text);

  test('学过的词加分，自造词也猜得到，M-S-d 删掉的不再猜', () => {
    const h = make();
    assert.deepEqual(texts(h, ['xi']), ['喜欢', '西环', '喜换']);
    for (let i = 0; i < 30; i++) {
      h.store.putWord({ pinyin: 'xi huan', text: '喜换', count: i + 1, last: h.clock.t, made: false });
    }
    assert.deepEqual(texts(h, ['xi']), ['喜欢', '喜换', '西环']);
    h.store.putWord({ pinyin: 'zhang san feng', text: '张三丰', count: 1, last: h.clock.t, made: true });
    assert.ok(texts(h, ['vh']).includes('张三丰'));
    assert.deepEqual(h.lexicon.complete(['vh', 'sj'], 8).find((c) => c.text === '张三丰')!.rest, ['fg']);
    h.learner.deleteWord({ text: '喜欢', pairs: ['xi', 'hr'] });
    assert.deepEqual(texts(h, ['xi']), ['喜换', '西环']);
  });

  test('选了猜的词再上屏：只学词频，不造新词', () => {
    const h = make();
    const { text } = h.commit('ni', (s) => {
      s.key('1');
    });
    assert.equal(text, '你好');
    assert.equal(h.store.word('ni hao', '你好')?.count, 1);
    assert.equal(h.store.word('ni hao', '你好')?.made, false);
  });

  test('在段尾把最后一个字改掉：和光标左移后改一样造新词', () => {
    const h = make();
    h.commit('wovhsjfg', (s) => {
      const k = s.state().candidates!.items.findIndex((c) => c.text === '丰');
      s.key(String(k + 1));
    });
    assert.equal(h.store.word('zhang san feng', '张三丰')?.made, true);
  });
});
