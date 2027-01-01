// 协议消息的检查、密码、配置（server/src/net/protocol.ts、auth.ts、config.ts）。

import type { Config, SegResumeMsg } from '../../src/net/index.ts';

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { UserStore } from '../../src/learn/store.ts';
import {
  checkConfig,
  ConfigStore,
  DEFAULT_CONFIG,
  DEFAULT_KEYMAP,
  DEFAULT_PANEL_APPS,
  hashPassword,
  hasLongPassword,
  hasPassword,
  KeyConflictError,
  Lockout,
  MACOS_TOGGLE_KEYS,
  MAX_CONTEXT_CHARS,
  MAX_MESSAGE_BYTES,
  parseClientMessage,
  passwordHash,
  PasswordGate,
  ProtocolError,
  resumeOf,
  setPassword,
  verifyPassword,
} from '../../src/net/index.ts';
import { MAX_PASTE_CHARS } from '../../src/segment/index.ts';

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
    assert.equal(
      parse({
        type: 'seg.start',
        seq: 1,
        segId: 'a',
        lang: 'en',
        context: '',
        lastCommit: 3,
        keys: 'nihk',
        text: ',Ni ',
      }).type,
      'seg.start',
    );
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
    rejects(
      { type: 'seg.resume', seq: 1, segId: 'a', lang: 'zh', cursor: 0, units: [{ kind: 'nope', text: 'x' }] },
      'bad_message',
      /units/,
    );
    rejects(
      { type: 'seg.resume', seq: 1, segId: 'a', lang: 'zh', cursor: 0, units: [], picking: 1 },
      'bad_message',
      /picking/,
    );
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
    rejects({ type: 'seg.op', seq: 1, segId: 'a', op: 'toggleChange' }, 'bad_message', /toggleChange 的 index/);
    rejects({ type: 'seg.op', seq: 1, segId: 'a', op: 'toWord' }, 'bad_message', /toWord 的 index/);
    // 手机键盘的：全角标点（两个字符的也算一个）、literal、落点
    const also = [
      { key: 'l', cost: -0.5 },
      { key: ';', cost: 1.25 },
    ];
    for (const key of ['，', '——', '……'])
      assert.equal(parse({ type: 'seg.key', seq: 1, segId: 'a', key, literal: true, also }).type, 'seg.key');
    assert.equal(parse({ type: 'seg.start', seq: 1, segId: 'a', keys: 'n', also }).type, 'seg.start');
    rejects({ type: 'seg.key', seq: 1, segId: 'a', key: '1', literal: 1 }, 'bad_message', /literal/);
    for (const wrong of [1, {}, [{ key: 'ab', cost: 0 }], [{ key: 'a', cost: '1' }], [{ key: 'a' }], [null]]) {
      rejects({ type: 'seg.key', seq: 1, segId: 'a', key: 'a', also: wrong }, 'bad_message', /also/);
      rejects({ type: 'seg.start', seq: 1, segId: 'a', also: wrong }, 'bad_message', /also/);
    }
    // 0.14 以前的 iOS 带的是 near，现在不认识了，当没有
    assert.equal(
      parse({ type: 'seg.key', seq: 1, segId: 'a', key: 'a', near: { key: 's', gap: 0.1 } }).type,
      'seg.key',
    );
    assert.equal(parse({ type: 'seg.paste', seq: 1, segId: 'a', text: '一\n二' }).type, 'seg.paste');
    rejects({ type: 'seg.paste', seq: 1, segId: 'a' }, 'bad_message', /text/);
    rejects({ type: 'seg.paste', seq: 1, text: 'x' }, 'bad_message', /segId/);
    const u = rejects({ type: 'fetch', seq: 4 }, 'unknown_type');
    assert.equal(u.seq, 4);
  });

  test('seg.resume 只把段状态机要的字段传下去', () => {
    const m = parse({
      type: 'seg.resume',
      seq: 1,
      segId: 'a',
      lang: 'zh',
      cursor: 1,
      context: '前',
      picking: true,
      units: [
        { kind: 'hanzi', text: '我', keys: 'wo', lockId: 1, lockStart: true, sep: true, edited: true, junk: 1 },
        { kind: 'pending', text: 'x' },
      ],
    }) as SegResumeMsg;
    assert.deepEqual(resumeOf(m), {
      lang: 'zh',
      cursor: 1,
      context: '前',
      units: [
        { kind: 'hanzi', text: '我', keys: 'wo', lockId: 1, edited: true },
        { kind: 'pending', text: 'x' },
      ],
      picking: true,
    });
  });
});

test('粘满了的段，重连时一条消息放得下', () => {
  for (const ch of ['😀', '好', '"', '\n']) {
    const units = [
      { kind: 'paste', text: ch.repeat(MAX_PASTE_CHARS) },
      ...Array.from({ length: 200 }, () => ({ kind: 'hanzi', text: '我', keys: 'wo', lockId: 100, edited: true })),
    ];
    const m = JSON.stringify({
      type: 'seg.resume',
      seq: 1e6,
      segId: 's1000',
      lang: 'zh',
      cursor: 0,
      context: '好'.repeat(MAX_CONTEXT_CHARS),
      units,
    });
    assert.ok(Buffer.byteLength(m) < MAX_MESSAGE_BYTES, `${ch}：${Buffer.byteLength(m)} 字节`);
    assert.equal(parseClientMessage(m).type, 'seg.resume');
  }
});

describe('密码', () => {
  test('scrypt 哈希和 v1 同一格式，定长比较', async () => {
    const h = hashPassword('hunter22');
    assert.match(h, /^[0-9a-f]{32}:[0-9a-f]{64}$/);
    assert.notEqual(hashPassword('hunter22'), h); // 每次的盐不一样
    assert.ok(await verifyPassword('hunter22', h));
    assert.ok(!(await verifyPassword('hunter23', h)));
    assert.ok(!(await verifyPassword('', h)));
    assert.ok(!(await verifyPassword('x', 'garbage')));
  });

  test('user.db 里只存哈希；没设密码时谁都进不来', async () => {
    const store = new UserStore(':memory:');
    assert.ok(!hasPassword(store));
    const gate = new PasswordGate(new Lockout());
    const check = (password: string) => gate.check('a', password, passwordHash(store));
    assert.equal(await check(''), 'wrong');
    assert.throws(() => setPassword(store, 'abc'), /至少 4 个字符/);
    setPassword(store, '密码一二');
    assert.ok(hasPassword(store));
    assert.ok(!store.setting('password_hash')!.includes('密码'));
    assert.equal(await check('密码一二'), 'ok');
    assert.equal(await check('密码一三'), 'wrong');
    store.close();
  });

  test('记得住密码够不够 12 个字符；以前的版本设的、改短了的都算不够', () => {
    const store = new UserStore(':memory:');
    setPassword(store, '一二三四五六七八九十一二');
    assert.ok(hasLongPassword(store));
    // 旧版本不认识这个记号，只换掉哈希
    store.setSetting('password_hash', hashPassword('abcd'));
    assert.ok(!hasLongPassword(store));
    setPassword(store, 'x'.repeat(12));
    assert.ok(hasLongPassword(store));
    setPassword(store, 'x'.repeat(11));
    assert.ok(!hasLongPassword(store));
    store.close();
  });

  test('一起发来很多个：一个一个核对，锁了以后排着的不再核对；别的来源不受影响', async () => {
    const stored = hashPassword('right-one');
    const gate = new PasswordGate(new Lockout());
    const many = await Promise.all(Array.from({ length: 30 }, () => gate.check('a', 'wrong', stored)));
    assert.equal(many.filter((r) => r === 'wrong').length, 4);
    assert.equal(many.filter((r) => r === 'now-locked').length, 1);
    assert.equal(many.filter((r) => r === 'locked').length, 25);
    assert.equal(await gate.check('b', 'right-one', stored), 'ok');
    assert.equal(await gate.check('a', 'right-one', stored), 'locked');
  });

  test('核对密码时别的事照做，不会卡住打字', async () => {
    const stored = hashPassword('right-one');
    const gate = new PasswordGate(new Lockout({ maxFailures: 100 }));
    let ticks = 0;
    const timer = setInterval(() => ticks++, 1);
    await Promise.all(Array.from({ length: 10 }, () => gate.check('a', 'wrong', stored)));
    clearInterval(timer);
    assert.ok(ticks >= 10, `${ticks}`); // 在主线程上算的话是 0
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
    assert.equal(c.barMaxWidth, 40); // 汉字
    assert.equal(c.segmentDisplay, 'inline'); // 内嵌；终端在 panelApps 里，始终用普通模式
    assert.deepEqual(c.notTerminals, []);
    assert.equal(c.englishKey, '`');
    assert.deepEqual(c.endPunct, ['。', '？', '！', '……']);
    assert.equal(c.doubleCancelMs, 500);
    assert.equal(c.contextChars, 50);
    assert.equal(c.macosMeta, 'command');
    assert.equal(c.perPage, 5);
    assert.equal(c.separator, 'ˌ');
    assert.deepEqual(c.lockMarks, ['‹', '›']);
    assert.deepEqual(c.pasteMarks, ['[', ']']);
    assert.equal(c.heartbeatMs, 5000);
    assert.equal(c.heartbeatMisses, 2);
    assert.equal(c.keyTimeoutMs, 1000);
    assert.equal(c.undoWindowMs, 2000);
    assert.equal(c.lastCommitTtlMs, 60_000);
    assert.ok(c.panelApps.includes('com.mitchellh.ghostty'));
    assert.ok(c.panelApps.includes('com.apple.Terminal'));
    assert.deepEqual(c.keymap.deleteWord, ['M-S-d']);
    // C- 按字，M- 按词；C-n C-p 管候选
    assert.deepEqual([c.keymap.right, c.keymap.wordRight], [['C-f', '<right>'], ['M-f']]);
    assert.deepEqual([c.keymap.left, c.keymap.wordLeft], [['C-b', '<left>'], ['M-b']]);
    assert.deepEqual(
      [c.keymap.candNext, c.keymap.candPrev],
      [
        ['C-n', '<down>'],
        ['C-p', '<up>'],
      ],
    );
    assert.deepEqual([c.keymap.deleteWordRight, c.keymap.deleteToEnd], [['M-d'], ['C-k']]);
    assert.deepEqual(c.keymap.undoLock, ['C-g', '<escape>']);
    assert.deepEqual(c.keymap.toggleLang, ['M-j']); // 段里切换中英
    assert.deepEqual(c.keymap.accept, ['TAB']); // 接受建议
    assert.equal(c.fixGap, 2);
    assert.deepEqual(c.keymap.paste, ['C-v', 'C-y', 'M-v']); // 粘贴进段里
    // 没有段时的切换键，两个客户端各一个
    assert.equal(c.macosToggleKey, 'shift');
    assert.equal(c.emacsToggleKey, 'M-j');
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
    for (const bad of [['‹'], ['‹', ''], ['<<', '>>'], '‹›']) {
      assert.throws(() => checkConfig({ lockMarks: bad as never }), /lockMarks/);
      assert.throws(() => checkConfig({ pasteMarks: bad as never }), /pasteMarks/);
    }
    assert.throws(() => checkConfig({ panelApps: ['ok', ''] }), /panelApps/);
    assert.throws(() => checkConfig({ notTerminals: 'ok' as never }), /notTerminals/);
    assert.throws(() => checkConfig({ segmentDisplay: 'float' as never }), /segmentDisplay/);
    checkConfig({ segmentDisplay: 'panel', barMaxWidth: 20 });
    for (const bad of [19, 101, 40.5]) assert.throws(() => checkConfig({ barMaxWidth: bad }), /barMaxWidth/);
    cs.set({ panelApps: ['com.example.term'] }); // 设置页改应用名单
    assert.deepEqual(cs.get().panelApps, ['com.example.term']);
    cs.reset();
    assert.equal(store.setting('config'), undefined);
    assert.equal(seen.length, 5);
    sub.unsubscribe();
    store.close();
  });

  test('去掉了的配置项：以前存着的不报错、不算没用上，下次保存时丢掉', () => {
    const store = new UserStore(':memory:');
    store.setSetting('config', JSON.stringify({ perPage: 7, candidateDelayMs: 300, rerank: false }));
    const cs = new ConfigStore(store);
    assert.deepEqual(cs.reload(), []);
    assert.equal(cs.get().perPage, 7);
    assert.ok(!('candidateDelayMs' in cs.get()) && !('rerank' in cs.get()));
    assert.throws(() => cs.set({ candidateDelayMs: 0 } as never), /不认识的配置项/);
    cs.set({ perPage: 8 });
    assert.deepEqual(JSON.parse(store.setting('config')!), { perPage: 8 });
    store.close();
  });

  test('Emacs 的切换键：哪些键不行、和段里的按键撞了怎么办；macOS 的只能从几个里选', () => {
    const store = new UserStore(':memory:');
    const cs = new ConfigStore(store);
    const emacs = (key: string) => cs.set({ emacsToggleKey: key }).emacsToggleKey;
    for (const ok of ['C-t', 'M-J', 'M-S-k', 'C-;', 'C-\\', 'C-SPC', 's-j', 'C-M-j', 'M--'])
      assert.equal(emacs(ok), ok);
    for (const [bad, why] of [
      ['', /不认识/],
      ['Shift', /不认识/],
      ['C-t M-j', /只能填一个键/],
      ['j', /要用 C- 或 M-/],
      ['J', /要用 C- 或 M-/],
      ['S-SPC', /要用 C- 或 M-/],
      ['RET', /要用 C- 或 M-/],
      ['C-RET', /要用 C- 或 M-/],
      ['M-<left>', /要用 C- 或 M-/],
      ['C-S-;', /按不出来/],
      ['C-x', /别的用处/],
      ['C-c', /别的用处/],
      ['C-g', /别的用处/],
      ['M-x', /别的用处/],
      ['C-m', /别的用处/],
      ['M-[', /别的用处/],
      ['M-O', /别的用处/],
    ] as const)
      assert.throws(() => emacs(bad), why, bad);
    // 段里已经有别的用处的键
    assert.throws(
      () => emacs('M-D'),
      (e: unknown) => e instanceof KeyConflictError && e.conflict === 'deleteWord',
    );
    // 反过来：键位表也不能用切换键，除非是段里的切换
    emacs('C-t');
    assert.throws(() => cs.set({ keymap: { right: ['C-t'] } }), /C-t 已经用作 Emacs 切换中英文的键了/);
    assert.deepEqual(cs.set({ keymap: { toggleLang: ['C-t'] } }).keymap.toggleLang, ['C-t']);
    assert.deepEqual(JSON.parse(store.setting('config')!), { emacsToggleKey: 'C-t', keymap: { toggleLang: ['C-t'] } });
    // 默认的 M-j 不查：以前就能把段里的 M-j 给别的操作
    cs.reset();
    cs.set({ keymap: { toggleLang: [] } });
    assert.deepEqual(cs.set({ keymap: { right: ['M-j'] } }).keymap.right, ['M-j']);
    emacs('C-t');
    assert.equal(emacs('M-j'), 'M-j', '能恢复默认');
    // 存着的两项对不上（手改了数据库）：只丢掉切换键
    store.setSetting(
      'config',
      JSON.stringify({ emacsToggleKey: 'C-t', keymap: { right: ['C-t'] }, macosToggleKey: 'caps' }),
    );
    const orig = console.error;
    console.error = () => {};
    try {
      const c = new ConfigStore(store).get();
      assert.equal(c.emacsToggleKey, 'M-j');
      assert.deepEqual(c.keymap.right, ['C-t']);
      assert.equal(c.macosToggleKey, 'shift');
    } finally {
      console.error = orig;
    }
    for (const key of MACOS_TOGGLE_KEYS) assert.equal(cs.set({ macosToggleKey: key }).macosToggleKey, key);
    assert.throws(() => cs.set({ macosToggleKey: 'control' as never }), /macosToggleKey/);
    store.close();
  });

  test('后来加的操作不抢你用着的键：键位表照旧，新操作先没有键', () => {
    const store = new UserStore(':memory:');
    // Tab 还没有用处的时候，把它给了“下一个候选”
    store.setSetting('config', JSON.stringify({ keymap: { candNext: ['C-f', 'TAB'], commit: ['RET', 'C-j'] } }));
    const cs = new ConfigStore(store);
    assert.deepEqual(cs.get().keymap.candNext, ['C-f', 'TAB']);
    assert.deepEqual(cs.get().keymap.commit, ['RET', 'C-j']);
    assert.deepEqual(cs.get().keymap.accept, []);
    assert.deepEqual(cs.get().keymap.right, ['<right>'], 'C-f 也还是你原来给的用处');
    // 把 Tab 腾出来就能给它
    const km = cs.set({ keymap: { candNext: DEFAULT_KEYMAP.candNext as string[], accept: ['TAB'] } }).keymap;
    assert.deepEqual(km.accept, ['TAB']);
    assert.deepEqual(JSON.parse(store.setting('config')!), { keymap: { right: ['<right>'], commit: ['RET', 'C-j'] } });
    // 只占了新操作的一个键：别的键还给它；Emacs 的切换键也不抢
    store.setSetting('config', JSON.stringify({ keymap: { pageNext: ['M-n', 'C-v'] }, emacsToggleKey: 'C-y' }));
    const c = new ConfigStore(store).get();
    assert.deepEqual(c.keymap.pageNext, ['M-n', 'C-v']);
    assert.deepEqual(c.keymap.paste, ['M-v']);
    assert.equal(c.emacsToggleKey, 'C-y');
    store.setSetting('config', JSON.stringify({ emacsToggleKey: 'C-v' }));
    assert.deepEqual(new ConfigStore(store).get().keymap, { ...DEFAULT_KEYMAP, paste: ['C-y', 'M-v'] });
    // 自己写的两个操作撞了键，照旧整张不收
    store.setSetting('config', JSON.stringify({ keymap: { left: ['C-t'], right: ['C-t'] } }));
    const orig = console.error;
    console.error = () => {};
    try {
      assert.deepEqual(new ConfigStore(store).get().keymap, DEFAULT_KEYMAP);
    } finally {
      console.error = orig;
    }
    store.close();
  });

  test('Tab 那个操作换了名字：自己给它定的键接着用', () => {
    const store = new UserStore(':memory:');
    store.setSetting('config', JSON.stringify({ keymap: { pickNext: ['TAB', 'C-o'] } }));
    const cs = new ConfigStore(store);
    assert.deepEqual(cs.get().keymap, { ...DEFAULT_KEYMAP, accept: ['TAB', 'C-o'] });
    cs.set({ autoSpace: false });
    assert.deepEqual(JSON.parse(store.setting('config')!).keymap, { accept: ['TAB', 'C-o'] });
    store.close();
  });

  test('存着的双拼布局坏了：丢掉它，选了自己的布局时退回默认的方案', () => {
    const store = new UserStore(':memory:');
    const orig = console.error;
    console.error = () => {};
    try {
      store.setSetting('config', JSON.stringify({ shuangpin: 'custom', shuangpinLayout: 'zh V', perPage: 7 }));
      const c = new ConfigStore(store).get();
      assert.deepEqual([c.shuangpin, c.shuangpinLayout, c.perPage], ['mspy', '', 7]);
      store.setSetting('config', JSON.stringify({ shuangpin: 'abc', shuangpinLayout: 'zh=V' }));
      assert.equal(new ConfigStore(store).get().shuangpin, 'abc');
    } finally {
      console.error = orig;
    }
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
