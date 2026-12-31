// 远程打字的网页怎么收键（server/web/settings/typing-keys.ts）；页面上的样子在 typing-page.test.ts 里试。

import type { KeyEvent } from '../../web/settings/typing-keys.ts';

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { canonicalKey, DEFAULT_KEYMAP } from '../../src/net/index.ts';
import { keyAction, LoneTap } from '../../web/settings/typing-keys.ts';

const { paste, ...ops } = DEFAULT_KEYMAP;
const keys = { ops: Object.values(ops).flat(), paste };

/** 写成 'ctrl+alt+KeyN ˜' 这样：修饰键、位置，空格后面是字符；没写字符就和位置一样。 */
function ev(spec: string): KeyEvent {
  const [combo = '', key] = spec.split(' ');
  const parts = combo.split('+');
  const code = parts.pop()!;
  return {
    code,
    key: key ?? code,
    ctrlKey: parts.includes('ctrl'),
    metaKey: parts.includes('cmd'),
    altKey: parts.includes('alt'),
    shiftKey: parts.includes('shift'),
    repeat: false,
    isComposing: false,
  };
}
const act = (spec: string) => {
  const a = keyAction(ev(spec), keys);
  return typeof a === 'string' ? a : a.send;
};

test('打字的键照字符送，功能键写成键位表的写法', () => {
  const table: Record<string, string> = {
    'KeyA a': 'a',
    'shift+KeyA A': 'A',
    'shift+Digit1 !': '!',
    'Comma ,': ',',
    'Comma ，': '，',
    Enter: 'RET',
    Backspace: 'DEL',
    Tab: 'TAB',
    Escape: '<escape>',
    PageDown: '<next>',
    PageUp: '<prior>',
    'shift+ArrowLeft': '<left>',
  };
  for (const [spec, want] of Object.entries(table)) assert.equal(act(spec), want, spec);
  assert.deepEqual(keyAction({ ...ev('Space'), key: ' ' }, keys), { send: 'SPC' });
});

test('带修饰键的按位置认，⌘ 和 ⌥ 都是 M-；键位表里没有的留给浏览器', () => {
  const table: Record<string, string> = {
    'ctrl+KeyG g': 'C-g',
    'ctrl+Backslash': 'C-\\',
    'cmd+KeyF f': 'M-f',
    'alt+KeyN Dead': 'M-n',
    'cmd+shift+KeyD d': 'M-S-d',
    'cmd+KeyR r': 'leave',
    'cmd+KeyC c': 'leave',
    'ctrl+KeyZ z': 'leave',
    'ctrl+cmd+KeyF f': 'leave',
    'cmd+KeyV v': 'paste',
    'ctrl+KeyY y': 'paste',
    'cmd+ArrowLeft': 'swallow',
    'alt+Backspace': 'swallow',
    'shift+Tab': 'leave',
    'cmd+Tab': 'leave',
    F5: 'leave',
    'KeyE Dead': 'leave',
    ShiftLeft: 'leave',
  };
  for (const [spec, want] of Object.entries(table)) assert.equal(act(spec), want, spec);
  assert.equal(keyAction({ ...ev('KeyA a'), isComposing: true }, keys), 'leave');
});

test('默认键位表里的每个键都送得过去', () => {
  for (const name of keys.ops) {
    const m = /^((?:[CMS]-)*)(.+)$/.exec(name)!;
    const mods = { C: 'ctrl', M: 'cmd', S: 'shift' };
    const held = m[1]!
      .split('-')
      .filter(Boolean)
      .map((x) => mods[x as 'C'])
      .join('+');
    if (!held) continue; // 上面试过了
    assert.equal(act(`${held}+Key${m[2]!.toUpperCase()}`), canonicalKey(name), name);
  }
});

test('单按一下切换键：中间按了别的键、点了鼠标、两个一起按都不算', () => {
  const t = new LoneTap();
  const down = (code: string, toggle: Parameters<LoneTap['down']>[1] = 'shift') =>
    t.down({ code, repeat: false }, toggle);
  const up = (code: string) => t.up({ code });
  down('ShiftLeft');
  assert.ok(up('ShiftLeft'));
  assert.ok(!up('ShiftLeft'));

  down('ShiftLeft');
  down('KeyA');
  assert.ok(!up('KeyA') && !up('ShiftLeft'));

  down('ShiftLeft');
  down('ShiftRight');
  assert.ok(!up('ShiftRight') && !up('ShiftLeft'));

  down('ControlLeft');
  down('ShiftLeft');
  assert.ok(!up('ShiftLeft') && !up('ControlLeft'));

  down('ShiftLeft');
  t.cancel();
  assert.ok(!up('ShiftLeft'));

  // 按着 Shift 离开了，回来以后不受影响
  down('ShiftLeft');
  t.reset();
  assert.ok(!up('ShiftLeft'));
  down('ShiftRight');
  assert.ok(up('ShiftRight'));

  down('ShiftLeft', 'right-shift');
  assert.ok(!up('ShiftLeft'));
  down('MetaRight', 'right-command');
  assert.ok(up('MetaRight'));
});
