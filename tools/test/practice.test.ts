// iOS 的“按一遍”挑的句子（clients/ios/Engine/practice.ts）：拼音对得上字数，每种双拼方案的每个键都按得到。

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { phoneConfig } from '../../clients/ios/Engine/config.ts';
import { practice, SENTENCES } from '../../clients/ios/Engine/practice.ts';
import { BUILTIN_SCHEMES, builtinScheme, parseLayout, SYLLABLES } from '../../server/src/engine/scheme.ts';

const times = (sentences: readonly { keys: string }[]) => {
  const n = new Map<string, number>();
  for (const { keys } of sentences) for (const k of keys) n.set(k, (n.get(k) ?? 0) + 1);
  return n;
};

test('句子：一个字一个音节，音节都认识，没有重复的', () => {
  for (const [text, pinyin] of SENTENCES) {
    const sylls = pinyin.split(' ');
    assert.equal(sylls.length, Array.from(text).length, text);
    for (const s of sylls) assert.ok(SYLLABLES.includes(s), `${text}：${s}`);
  }
  assert.equal(new Set(SENTENCES.map(([t]) => t)).size, SENTENCES.length);
});

test('每种方案挑十几句、不到一百字，每个用得到的键至少按 4 次', () => {
  for (const id of BUILTIN_SCHEMES) {
    const scheme = builtinScheme(id);
    const { sentences, semicolon } = practice(scheme);
    const chars = sentences.reduce((n, s) => n + Array.from(s.text).length, 0);
    assert.ok(sentences.length <= 14 && chars <= 100, `${id}：${sentences.length} 句 ${chars} 字`);
    const n = times(sentences);
    const used = new Set(SYLLABLES.flatMap((s) => [...(scheme.encode(s) ?? '')]));
    assert.equal(used.has(';'), semicolon);
    // 紫光的 v 只打“女、旅”这几个音，平时也很少按
    for (const k of used) assert.ok((n.get(k) ?? 0) >= (id === 'ziguang' && k === 'v' ? 2 : 4), `${id} 的 ${k}`);
  }
});

test('自己写的布局：有打不出来的音节，就不挑带它的句子', () => {
  const { sentences } = practice(parseLayout('[零声母标识]\n=\n[韵母]\nang=h\nan=j\nen=f\n'));
  for (const { text, keys } of sentences) assert.equal(keys.length, Array.from(text).length * 2);
});

test('用哪个方案：手机上选的，没选照电脑的，都没有是微软', () => {
  const pick = (config: object | null, scheme = '') =>
    phoneConfig(config ? JSON.stringify({ config }) : '', scheme).phone.shuangpin;
  assert.equal(pick(null), 'mspy');
  assert.equal(pick({ shuangpin: 'flypy' }), 'flypy');
  assert.equal(pick({ shuangpin: 'flypy' }, 'ziranma'), 'ziranma');
  assert.equal(pick({ shuangpin: 'custom' }), 'mspy', '说是自定义，却没有布局');
  assert.equal(pick({ shuangpin: '以后才有的' }), 'mspy');
});
