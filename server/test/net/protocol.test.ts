// 协议消息的检查、密码、配置（server/src/net/protocol.ts、auth.ts、config.ts）。

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { UserStore } from '../../src/learn/store.ts';
import {
  checkConfig, checkPassword, ConfigStore, DEFAULT_CONFIG, DEFAULT_KEYMAP, DEFAULT_PANEL_APPS, hashPassword, hasPassword, Lockout,
  parseClientMessage, ProtocolError, resumeOf, setPassword, verifyPassword, type Config, type SegResumeMsg,
} from '../../src/net/index.ts';

const parse = (m: unknown) => parseClientMessage(JSON.stringify(m));

function rejects(m: unknown, code: string, re?: RegExp, raw = false) {
  try {
    if (raw) parseClientMessage(m as string);
    else parse(m);
  } catch (err) {
    assert.ok(err instanceof ProtocolError);
    assert.equal(err.code, code);
    if (re) assert.match(err.message, re);
    return err;
  }
  assert.fail(`应该拒绝：${JSON.stringify(m)}`);
}

describe('协议消息', () => {
  test('合法的消息原样返回，不认识的字段留着不管', () => {
    const m = { type: 'seg.key', seq: 3, segId: 'a', key: '喜', extra: 1 };
    assert.deepEqual(parse(m), m);
    assert.equal(parse({ type: 'hello', seq: 0, version: 2, client: { name: 'emacs' }, password: 'x' }).type, 'hello');
    assert.equal(parse({ type: 'seg.op', seq: 1, segId: 'a', op: 'pick', index: 2 }).type, 'seg.op');
    assert.equal(parse({ type: 'seg.start', seq: 1, segId: 'a', lang: 'en', context: '', lastCommit: 3, keys: 'nihk', text: ',Ni ' }).type, 'seg.start');
    assert.equal(parse({ type: 'ping', seq: 9 }).type, 'ping');
    assert.equal(parse({ type: 'app.lang', seq: 9, app: 'x', lang: 'zh' }).type, 'app.lang');
    assert.equal(parse({ type: 'app.focus', seq: 9, app: 'x', site: 'github.com' }).type, 'app.focus');
    assert.equal(parse({ type: 'app.focus', seq: 9, app: 'x', site: '' }).type, 'app.focus');
  });

  test('不合法的消息：带上能认出的 seq 和 segId', () => {
    rejects('{', 'bad_message', /JSON/, true);
    rejects([1], 'bad_message', /对象/);
    rejects({ seq: 1 }, 'bad_message', /type/);
    rejects({ type: 'ping' }, 'bad_message', /seq/);
    rejects({ type: 'ping', seq: -1 }, 'bad_message', /seq/);
    const e = rejects({ type: 'seg.key', seq: 5, segId: 'a', key: 'ab' }, 'bad_message', /一个字符/);
    assert.deepEqual(e.toMessage(), { type: 'error', seq: 5, segId: 'a', code: 'bad_message', message: e.message });
    rejects({ type: 'seg.key', seq: 5, key: 'a' }, 'bad_message', /segId/);
    rejects({ type: 'seg.key', seq: 5, segId: 'x'.repeat(65), key: 'a' }, 'bad_message', /segId/);
    rejects({ type: 'seg.op', seq: 1, segId: 'a', op: 'explode' }, 'bad_message', /不认识的操作/);
    rejects({ type: 'seg.op', seq: 1, segId: 'a', op: 'pick' }, 'bad_message', /index/);
    rejects({ type: 'seg.op', seq: 1, segId: 'a', op: 'pick', index: 0 }, 'bad_message', /index/);
    rejects({ type: 'seg.start', seq: 1, segId: 'a', lang: 'fr' }, 'bad_message', /lang/);
    rejects({ type: 'seg.start', seq: 1, segId: 'a', keys: 'AB' }, 'bad_message', /keys/);
    rejects({ type: 'seg.start', seq: 1, segId: 'a', text: 'a\nb' }, 'bad_message', /text/);
    rejects({ type: 'seg.start', seq: 1, segId: 'a', text: 'a'.repeat(101) }, 'bad_message', /text/);
    rejects({ type: 'seg.start', seq: 1, segId: 'a', lastCommit: 1.5 }, 'bad_message', /lastCommit/);
    rejects({ type: 'seg.resume', seq: 1, segId: 'a', lang: 'zh', cursor: 0, units: [{ kind: 'nope', text: 'x' }] }, 'bad_message', /units/);
    rejects({ type: 'seg.resume', seq: 1, segId: 'a', lang: 'zh', cursor: 0, units: [], typingEn: 1 }, 'bad_message', /typingEn/);
    rejects({ type: 'hello', seq: 1, version: 2, client: {}, password: 'x' }, 'bad_message', /client/);
    rejects({ type: 'commit.undo', seq: 1, segId: 'a' }, 'bad_message', /deleted/);
    rejects({ type: 'app.focus', seq: 1, app: '' }, 'bad_message', /app/);
    rejects({ type: 'app.focus', seq: 1, app: 'x', name: 3 }, 'bad_message', /name/);
    rejects({ type: 'app.lang', seq: 1, app: 'x', site: '', lang: 'zh' }, 'bad_message', /site/);
    rejects({ type: 'app.lang', seq: 1, app: 'x', site: 'https://a.com/b', lang: 'zh' }, 'bad_message', /site/);
    rejects({ type: 'app.lang', seq: 1, app: 'x', site: 'a.com' }, 'bad_message', /lang/);
    rejects({ type: 'query', seq: 1, what: 'drop' }, 'bad_message', /查询/);
    rejects({ type: 'query', seq: 1, what: 'word', arg: 3 }, 'bad_message', /arg/);
    assert.equal(parse({ type: 'query', seq: 1, what: 'word', arg: 'nihk' }).type, 'query');
    rejects({ type: 'seg.key', seq: 1, segId: 'a', key: '1', unseen: 1 }, 'bad_message', /unseen/);
    rejects({ type: 'seg.op', seq: 1, segId: 'a', op: 'undoLock', unseen: 'x' }, 'bad_message', /unseen/);
    const u = rejects({ type: 'fetch', seq: 4 }, 'unknown_type');
    assert.equal(u.seq, 4);
  });

  test('seg.resume 只把段状态机要的字段传下去', () => {
    const m = parse({
      type: 'seg.resume', seq: 1, segId: 'a', lang: 'zh', cursor: 1, context: '前', typingEn: true,
      units: [{ kind: 'hanzi', text: '我', keys: 'wo', lockId: 1, lockStart: true, sep: true, edited: true, junk: 1 }, { kind: 'pending', text: 'x' }],
    }) as SegResumeMsg;
    assert.deepEqual(resumeOf(m), {
      lang: 'zh', cursor: 1, context: '前',
      units: [{ kind: 'hanzi', text: '我', keys: 'wo', lockId: 1, edited: true }, { kind: 'pending', text: 'x' }],
      typingEn: true,
    });
  });
});

describe('密码', () => {
  test('scrypt 哈希和 v1 同一格式，定长比较', () => {
    const h = hashPassword('hunter22');
    assert.match(h, /^[0-9a-f]{32}:[0-9a-f]{64}$/);
    assert.notEqual(hashPassword('hunter22'), h); // 每次的盐不一样
    assert.ok(verifyPassword('hunter22', h));
    assert.ok(!verifyPassword('hunter23', h));
    assert.ok(!verifyPassword('', h));
    assert.ok(!verifyPassword('x', 'garbage'));
  });

  test('user.db 里只存哈希；没设密码时谁都进不来', () => {
    const store = new UserStore(':memory:');
    assert.ok(!hasPassword(store));
    assert.ok(!checkPassword(store, ''));
    assert.throws(() => setPassword(store, 'abc'), /至少 4 个字符/);
    setPassword(store, '密码一二');
    assert.ok(hasPassword(store));
    assert.ok(!store.setting('password_hash')!.includes('密码'));
    assert.ok(checkPassword(store, '密码一二'));
    assert.ok(!checkPassword(store, '密码一三'));
    store.close();
  });

  test('一分钟内错 5 次，这个来源锁一分钟；输对清零', () => {
    let t = 0;
    const lock = new Lockout({ now: () => t });
    for (let i = 0; i < 4; i++) assert.equal(lock.fail('a'), false);
    lock.succeed('a');
    for (let i = 0; i < 4; i++) assert.equal(lock.fail('a'), false);
    assert.equal(lock.fail('a'), true);
    assert.ok(lock.isLocked('a'));
    assert.ok(!lock.isLocked('b'));
    t = 60_001;
    assert.ok(!lock.isLocked('a'));
    // 隔得太久的失败不算
    for (let i = 0; i < 4; i++) lock.fail('c');
    t += 60_001;
    assert.equal(lock.fail('c'), false);
  });
});

describe('配置', () => {
  test('默认值和架构第 9 节的清单一致', () => {
    const c = DEFAULT_CONFIG;
    assert.equal(c.autoSpace, true);
    assert.equal(c.barOrientation, 'horizontal');
    assert.equal(c.barSkin, 'macos');
    assert.equal(c.englishKey, '`');
    assert.deepEqual(c.endPunct, ['。', '？', '！', '……']);
    assert.equal(c.doubleCancelMs, 500);
    assert.equal(c.candidateDelayMs, 500);
    assert.equal(c.contextChars, 50);
    assert.equal(c.macosMeta, 'command');
    assert.equal(c.perPage, 5);
    assert.equal(c.separator, 'ˌ');
    assert.deepEqual(c.lockMarks, ['‹', '›']);
    assert.equal(c.heartbeatMs, 5000);
    assert.equal(c.heartbeatMisses, 2);
    assert.equal(c.keyTimeoutMs, 1000);
    assert.equal(c.undoWindowMs, 2000);
    assert.equal(c.lastCommitTtlMs, 60_000);
    assert.ok(c.panelApps.includes('com.mitchellh.ghostty'));
    assert.ok(c.panelApps.includes('com.apple.Terminal'));
    assert.deepEqual(c.keymap.deleteWord, ['M-S-d']);
    assert.deepEqual(c.keymap.wordLeft, ['M-b']); // 按词左移；一个字一个字左移用 ←
    assert.deepEqual(c.keymap.left, ['<left>']);
    assert.deepEqual(c.keymap.undoLock, ['C-g', '<escape>']);
    assert.deepEqual(c.keymap.toggleLang, ['M-j']); // 段里切换中英；macOS 另外认单按 Shift
  });

  test('终端名单只存增减：以后自带的名单加了新的，改过名单的人也有', () => {
    const store = new UserStore(':memory:');
    const stored = () => JSON.parse(store.setting('config') ?? '{}').panelApps;
    const cs = new ConfigStore(store);
    const without = DEFAULT_PANEL_APPS.filter((a) => a !== 'com.apple.Terminal');
    cs.set({ panelApps: ['com.example.term', ...without, 'com.example.term'] });
    assert.deepEqual(stored(), { added: ['com.example.term'], removed: ['com.apple.Terminal'] });
    assert.deepEqual(cs.get().panelApps, [...without, 'com.example.term'], '自带的在前，不重复');
    cs.set({ perPage: 6 }); // 改别的项不影响
    assert.deepEqual(new ConfigStore(store).get().panelApps, [...without, 'com.example.term'], '重开后一样');
    // 名单里少存了一个自带的（相当于我们后来加进去的）：照样有
    store.setSetting('config', JSON.stringify({ panelApps: { added: ['com.example.term'], removed: [] } }));
    assert.deepEqual(new ConfigStore(store).get().panelApps, [...DEFAULT_PANEL_APPS, 'com.example.term']);
    // 加回来、移走以后和默认一样，就不存了
    cs.set({ perPage: 5, panelApps: [...without, 'com.apple.Terminal'] });
    assert.equal(store.setting('config'), undefined);

    // 旧版存的整份名单：打开时换成增减
    store.setSetting('config', JSON.stringify({ perPage: 7, panelApps: [...without, 'com.example.term'] }));
    assert.deepEqual(new ConfigStore(store).get().panelApps, [...without, 'com.example.term']);
    assert.deepEqual(stored(), { added: ['com.example.term'], removed: ['com.apple.Terminal'] });
    assert.equal(JSON.parse(store.setting('config')!).perPage, 7);
    // 存坏了就用默认的
    store.setSetting('config', JSON.stringify({ panelApps: { added: [3], removed: [] } }));
    assert.deepEqual(new ConfigStore(store).get().panelApps, DEFAULT_PANEL_APPS);
    store.close();
  });

  test('改配置：检查、只存和默认不同的项、推给订阅者；重开后还在', () => {
    const store = new UserStore(':memory:');
    const cs = new ConfigStore(store);
    const seen: Config[] = [];
    const sub = cs.changes.subscribe((c) => seen.push(c));
    assert.equal(seen.length, 1);
    cs.set({ perPage: 7, keymap: { commit: ['RET', 'C-j'] } });
    assert.equal(seen.length, 2);
    assert.equal(cs.get().perPage, 7);
    assert.deepEqual(cs.get().keymap.commit, ['RET', 'C-j']);
    assert.deepEqual(cs.get().keymap.left, DEFAULT_KEYMAP.left); // 键位表按操作叠
    assert.deepEqual(JSON.parse(store.setting('config')!), { perPage: 7, keymap: { commit: ['RET', 'C-j'] } });
    cs.set({ perPage: 5 }); // 改回默认值就不存
    assert.deepEqual(JSON.parse(store.setting('config')!), { keymap: { commit: ['RET', 'C-j'] } });
    assert.equal(new ConfigStore(store).get().keymap.commit[1], 'C-j');
    assert.throws(() => cs.set({ perPage: 4 }), /perPage/);
    assert.throws(() => cs.set({ nope: 1 } as never), /不认识的配置项/);
    assert.throws(() => cs.set({ constructor: 1 } as never), /不认识的配置项/); // 对象上本来就有的名字
    assert.throws(() => checkConfig({ keymap: { fly: ['x'] } as never }), /keymap/);
    assert.throws(() => checkConfig({ separator: '··' }), /separator/);
    checkConfig({ lockMarks: ['[', ']'] });
    for (const bad of [['‹'], ['‹', ''], ['<<', '>>'], '‹›']) assert.throws(() => checkConfig({ lockMarks: bad as never }), /lockMarks/);
    assert.throws(() => checkConfig({ panelApps: ['ok', ''] }), /panelApps/);
    cs.set({ panelApps: ['com.example.term'] }); // 设置页（第 4 步）改应用名单
    assert.deepEqual(cs.get().panelApps, ['com.example.term']);
    cs.reset();
    assert.equal(store.setting('config'), undefined);
    assert.equal(seen.length, 5);
    sub.unsubscribe();
    store.close();
  });

  test('存着的配置里不合法的项只丢掉那一项', () => {
    const store = new UserStore(':memory:');
    store.setSetting('config', JSON.stringify({ perPage: 99, autoSpace: false, gone: 1 }));
    const errors: unknown[] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => errors.push(a);
    try {
      const c = new ConfigStore(store).get();
      assert.equal(c.perPage, 5);
      assert.equal(c.autoSpace, false);
    } finally {
      console.error = orig;
    }
    assert.equal(errors.length, 2);
    store.setSetting('config', '{');
    console.error = () => {};
    try {
      assert.equal(new ConfigStore(store).get().perPage, 5);
    } finally {
      console.error = orig;
    }
    store.close();
  });
});
