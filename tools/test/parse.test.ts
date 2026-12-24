import assert from 'node:assert/strict';
import { test } from 'node:test';

import { headerColumns, parseDictYaml, parseWeight } from '../src/dict-yaml.ts';
import { entryPinyin, isSyllable, stripTone } from '../src/pinyin.ts';
import { WANXIANG_FILES, ZH_TABLES, dictFile } from '../src/wanxiang.ts';

test('去声调、ü 记 v、j/q/x/y 后的 ü 记 u', () => {
  assert.equal(stripTone('zhāng'), 'zhang');
  assert.equal(stripTone('lǜ'), 'lv');
  assert.equal(stripTone('lüè'), 'lve');
  assert.equal(stripTone('jǖ'), 'ju');
  assert.equal(stripTone('xüé'), 'xue');
  assert.equal(stripTone('Ā'), 'a');
});

test('合法音节：有声母看韵母表，零声母只认固定的几个', () => {
  for (const s of ['a', 'ai', 'er', 'o', 'ou', 'zhuang', 'lv', 'lve', 'nve', 'jiong', 'lo', 'you', 'shi', 'ri'])
    assert.ok(isSyllable(s), s);
  for (const s of ['', 'ng', 'n', 'm', 'hm', 'i', 'u', 'v', 'ia', 'k', 'zh', 'xyz', 'OK']) assert.ok(!isSyllable(s), s);
});

test('词条的拼音转成无调音节列表，有不合法音节或和字数对不上返回 null', () => {
  assert.deepEqual(entryPinyin('张三丰', 'zhāng sān  fēng'), ['zhang', 'san', 'feng']);
  assert.equal(entryPinyin('卡拉OK', 'kǎ lā o k'), null);
  assert.equal(entryPinyin('张三丰', 'zhāng sān'), null);
  assert.equal(entryPinyin('张', ''), null);
});

test('汉字读 n、ng 时记成 en，字母和别的叹词照旧跳过', () => {
  for (const code of ['ǹ', 'ń', 'ň', 'n', 'ǹg', 'ńg', 'ňg', 'ng'])
    assert.deepEqual(entryPinyin('嗯', code), ['en'], code);
  assert.deepEqual(entryPinyin('嗯嗯啊啊', 'ń ng ā a'), ['en', 'en', 'a', 'a']);
  assert.equal(entryPinyin('N次', 'n cì'), null);
  assert.equal(entryPinyin('呣', 'ḿ'), null);
  assert.equal(entryPinyin('噷', 'hm'), null);
});

test('读 RIME 词表：跳过头、空行、注释，没写词频是 undefined', () => {
  const rows = [
    ...parseDictYaml('# c\n---\nname: x\n...\n\n# note\n张三\tzhāng sān\t12\n分三\tfēn sān\n人\trén\t3\t备注\r\n'),
  ];
  assert.deepEqual(rows, [
    { text: '张三', code: 'zhāng sān', weight: '12' },
    { text: '分三', code: 'fēn sān', weight: undefined },
    { text: '人', code: 'rén', weight: '3' },
  ]);
});

test('头里写了 columns 就照它的顺序读', () => {
  assert.deepEqual(headerColumns('name: x\ncolumns:\n  - code\n  - text\n'), ['code', 'text']);
  assert.deepEqual(headerColumns('name: x\n'), ['text', 'code', 'weight']);
  const rows = [...parseDictYaml('---\ncolumns:\n  - code\n  - text\n...\nrén\t人\n')];
  assert.deepEqual(rows, [{ text: '人', code: 'rén', weight: undefined }]);
});

test('不是 RIME 词表时报错', () => {
  assert.throws(() => [...parseDictYaml('just text\n')], /找不到 YAML 头结尾/);
});

test('词频照 librime 读：读不出的当 0，只取开头的数字', () => {
  assert.equal(parseWeight(undefined), 0);
  assert.equal(parseWeight('abc'), 0);
  assert.equal(parseWeight('12.5'), 12.5);
  assert.equal(parseWeight('7%'), 7);
});

test('下载清单：每个文件都固定了 SHA-256 和大小，词表都在里面', () => {
  const names = WANXIANG_FILES.map((f) => f.name);
  for (const t of [...ZH_TABLES, 'en']) assert.ok(names.includes(dictFile(t)), t);
  for (const f of WANXIANG_FILES) {
    assert.match(f.sha256, /^[0-9a-f]{64}$/, f.name);
    assert.ok(f.size > 0, f.name);
    assert.match(f.url, /^https:\/\//, f.name);
  }
  assert.equal(new Set(names).size, names.length);
});
