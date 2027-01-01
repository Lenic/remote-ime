// 一个连接鉴权之后的会话（server/src/net/session.ts）：seg.* 转成段状态机的调用、提交时学习、
// 上屏后退格撤回学习、光标前上下文、每个应用的中英状态。不经过网络。

import type { Core } from '../../src/core.ts';
import type { Scheme } from '../../src/engine/index.ts';
import type { Learner } from '../../src/learn/learner.ts';
import type { ServerMessage } from '../../src/net/index.ts';
import type { SessionMessage } from '../../src/net/session.ts';
import type { SegmentState } from '../../src/segment/index.ts';

import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';

import { lastChars, Session } from '../../src/net/index.ts';
import { MAX_PASTE_CHARS } from '../../src/segment/index.ts';

import { openTestCore } from './fixtures.ts';

const tc = openTestCore();
after(() => tc.close());

function make(now = () => 0) {
  return new Session({ core: tc.core, config: () => tc.config.get(), now });
}

/** 发一串消息，seq 自动加。 */
function driver(s: Session) {
  let seq = 0;
  return (m: Record<string, unknown>): ServerMessage => s.handle({ seq: ++seq, ...m } as unknown as SessionMessage);
}

const stateOf = (r: ServerMessage): SegmentState => {
  if (r.type !== 'seg.state') throw new Error(`期望 seg.state，实际是 ${JSON.stringify(r)}`);
  return r.state;
};

function typeKeys(send: ReturnType<typeof driver>, segId: string, keys: string): ServerMessage {
  let r!: ServerMessage;
  for (const key of keys) r = send({ type: 'seg.key', segId, key });
  return r;
}

describe('会话', () => {
  test('开段、打字、移光标出候选、选候选、提交：每条请求回一条消息，seq 原样带回', () => {
    const send = driver(make());
    let r = send({ type: 'seg.start', segId: 'a', context: '' });
    assert.deepEqual(r, {
      type: 'seg.state',
      seq: 1,
      segId: 'a',
      state: { units: [], cursor: 0, lang: 'zh', candidates: null, text: '' },
    });
    r = typeKeys(send, 'a', 'woxihr');
    assert.equal(stateOf(r).text, '我喜欢');
    assert.equal(r.type === 'seg.state' && r.seq, 7);
    r = send({ type: 'seg.op', segId: 'a', op: 'start' });
    assert.equal(stateOf(r).candidates?.items[0]?.text, '我');
    r = send({ type: 'seg.op', segId: 'a', op: 'pick', index: 1 });
    assert.equal(stateOf(r).units[0]?.lockId, 1);
    r = send({ type: 'seg.op', segId: 'a', op: 'commit' });
    assert.deepEqual(r, { type: 'seg.committed', seq: 10, segId: 'a', text: '我喜欢' });
    // 提交后这一段就没了
    r = send({ type: 'seg.key', segId: 'a', key: 'w' });
    assert.equal(r.type, 'error');
    assert.equal(r.type === 'error' && r.code, 'no_segment');
  });

  test('seg.start 可以带初始编码（M-j）和起始语言；取消后段就没了', () => {
    const s = make();
    const send = driver(s);
    assert.equal(stateOf(send({ type: 'seg.start', segId: 'm', keys: 'nihk' })).text, '你好');
    assert.equal(stateOf(send({ type: 'seg.start', segId: 'e', lang: 'en' })).lang, 'en');
    assert.equal(s.openSegments, 2);
    assert.deepEqual(send({ type: 'seg.op', segId: 'm', op: 'cancel' }), { type: 'seg.cancelled', seq: 3, segId: 'm' });
    assert.equal(s.openSegments, 1);
    // 同一个 segId 再开就换成新的一段
    send({ type: 'seg.start', segId: 'e', keys: 'wo' });
    assert.equal(stateOf(send({ type: 'seg.op', segId: 'e', op: 'end' })).text, '我');
    assert.equal(s.openSegments, 1);
  });

  test('seg.start 可以带应用里收进来的英文（没有段时的 M-j），接着 toggleLang 转成中文', () => {
    const send = driver(make());
    assert.equal(stateOf(send({ type: 'seg.start', segId: 'm', lang: 'en', text: ',nihk' })).text, ',nihk');
    const s = stateOf(send({ type: 'seg.op', segId: 'm', op: 'toggleLang' }));
    assert.equal(s.text, '，你好');
    assert.equal(s.lang, 'zh');
    assert.equal(stateOf(send({ type: 'seg.op', segId: 'm', op: 'toggleLang' })).text, ',nihk');
  });

  test('英文候选跟着配置 englishCandidates 开关；关掉时也不学英文词', () => {
    const send = driver(make());
    const learned = () => {
      const r = send({ type: 'query', what: 'learned' });
      return r.type === 'query.result'
        ? (r.result as { changes: { text: string }[] }).changes.map((c) => c.text)
        : null;
    };
    send({ type: 'seg.start', segId: 'on', lang: 'en' });
    assert.deepEqual(
      stateOf(typeKeys(send, 'on', 'git')).candidates?.items.map((i) => i.text),
      ['GitHub', 'GitLab', 'GitHub Actions'],
    );
    send({ type: 'seg.op', segId: 'on', op: 'commit' });
    assert.deepEqual(learned(), ['git']);
    tc.config.set({ englishCandidates: false });
    try {
      send({ type: 'seg.start', segId: 'off', lang: 'en' });
      assert.equal(stateOf(typeKeys(send, 'off', 'git')).candidates, null);
      send({ type: 'seg.op', segId: 'off', op: 'commit' });
      assert.deepEqual(learned(), []);
      // 段开着时改了设置：按这一段开始时的配置学，和它出没出过候选一致
      send({ type: 'seg.start', segId: 'mid', lang: 'en' });
      typeKeys(send, 'mid', 'git');
      tc.config.set({ englishCandidates: true });
      send({ type: 'seg.op', segId: 'mid', op: 'commit' });
      assert.deepEqual(learned(), []);
    } finally {
      tc.config.set({ englishCandidates: true });
    }
  });

  test('段尾的中文候选跟着配置 chineseCandidates 开关，光标左移后的不受影响', () => {
    const send = driver(make());
    send({ type: 'seg.start', segId: 'on' });
    const bar = stateOf(typeKeys(send, 'on', 'ni')).candidates;
    assert.equal(bar?.items[0]?.text, '你好');
    assert.equal(bar?.highlight, -1);
    tc.config.set({ chineseCandidates: false });
    try {
      send({ type: 'seg.start', segId: 'off' });
      assert.equal(stateOf(typeKeys(send, 'off', 'ni')).candidates, null);
      assert.ok(stateOf(send({ type: 'seg.op', segId: 'off', op: 'left' })).candidates);
    } finally {
      tc.config.set({ chineseCandidates: true });
    }
  });

  test('emoji 候选跟着配置 emojiCandidates 开关；选了以后段里是 emoji 单元，重建后还在', () => {
    const send = driver(make());
    send({ type: 'seg.start', segId: 'on' });
    const items = stateOf(typeKeys(send, 'on', 'nihktmqi')).candidates!.items;
    assert.deepEqual(items.at(-1), { text: '🌈', kind: 'emoji' });
    const st = stateOf(send({ type: 'seg.op', segId: 'on', op: 'pick', index: items.length }));
    assert.deepEqual(st.units, [{ kind: 'emoji', text: '🌈' }]);
    assert.equal(stateOf(send({ type: 'seg.resume', segId: 'on', lang: 'zh', cursor: 1, units: st.units })).text, '🌈');
    tc.config.set({ emojiCandidates: false });
    try {
      send({ type: 'seg.start', segId: 'off' });
      assert.ok(!stateOf(typeKeys(send, 'off', 'nihktmqi')).candidates!.items.some((i) => i.kind === 'emoji'));
    } finally {
      tc.config.set({ emojiCandidates: true });
    }
  });

  test('可能转错的词：toggleChange 或者按数字改上去、改回来；没画出来的照打；提示多少跟着 fixGap', () => {
    const send = driver(make());
    send({ type: 'seg.start', segId: 'on' });
    const before = stateOf(typeKeys(send, 'on', 'nihkxi'));
    assert.deepEqual(before.changes!.slice(0, 2), [
      { digit: 6, text: '喜→西' },
      { digit: 7, text: '喜→系' },
    ]);
    const toggle = (index: number) => stateOf(send({ type: 'seg.op', segId: 'on', op: 'toggleChange', index }));
    const st = toggle(1);
    assert.equal(st.text, '你好西');
    assert.deepEqual(st.changes![0], { digit: 6, text: '喜→西', applied: true });
    assert.deepEqual(toggle(1), before);
    const key = (hidden = false) =>
      stateOf(send({ type: 'seg.key', segId: 'on', key: '6', ...(hidden ? { hidden } : {}) }));
    assert.deepEqual(key(), st);
    assert.deepEqual(key(), before);
    assert.equal(key(true).text, '你好喜 6');
    try {
      tc.config.set({ fixGap: 0 });
      send({ type: 'seg.start', segId: 'off' });
      assert.equal(stateOf(typeKeys(send, 'off', 'nihkxi')).changes, undefined);
    } finally {
      tc.config.reset();
    }
  });

  test('紧接着打字按的数字带 unseen：照打；不带的选候选', () => {
    const send = driver(make());
    send({ type: 'seg.start', segId: 'u' });
    typeKeys(send, 'u', 'ni');
    assert.equal(stateOf(send({ type: 'seg.key', segId: 'u', key: '1', unseen: true })).text, '你 1');
    send({ type: 'seg.start', segId: 'v' });
    typeKeys(send, 'v', 'ni');
    assert.equal(stateOf(send({ type: 'seg.key', segId: 'v', key: '1' })).text, '你好');
  });

  test('手机键盘：点词、照打的数字、带落点', () => {
    const send = driver(make());
    send({ type: 'seg.start', segId: 'p', keys: 'n', also: [{ key: 'b', cost: 3 }] });
    const st = stateOf(send({ type: 'seg.key', segId: 'p', key: 'i', also: [{ key: 'u', cost: 3 }] }));
    assert.ok(!JSON.stringify(st).includes('also'));
    assert.equal(stateOf(send({ type: 'seg.key', segId: 'p', key: '1', literal: true })).text, '你 1');
    const at = stateOf(send({ type: 'seg.op', segId: 'p', op: 'toWord', index: 1 }));
    assert.deepEqual([at.cursor, at.picking], [0, true]);
    const r = send({ type: 'seg.op', segId: 'p', op: 'toWord', index: 9 });
    assert.equal(r.type === 'error' && r.code, 'bad_message');
  });

  test('反引号开的英文段带引导符（配置 englishKey），重建后还在；段尾空格提交时上屏文字和学习都不含它', () => {
    tc.config.set({ englishKey: '\\' });
    try {
      const send = driver(make());
      assert.equal(stateOf(send({ type: 'seg.start', segId: 'l', lang: 'en' })).leader, '\\');
      assert.equal(stateOf(send({ type: 'seg.resume', segId: 'l', lang: 'en', cursor: 0, units: [] })).leader, '\\');
      assert.equal(stateOf(typeKeys(send, 'l', 'hi ')).leader, undefined);
      const r = send({ type: 'seg.op', segId: 'l', op: 'space' });
      assert.equal(r.type === 'seg.committed' && r.text, 'hi');
      // 只有引导符时回车：没有东西上屏
      send({ type: 'seg.start', segId: 'l2', lang: 'en' });
      const e = send({ type: 'seg.op', segId: 'l2', op: 'commit' });
      assert.equal(e.type === 'seg.committed' && e.text, '');
    } finally {
      tc.config.reset();
    }
  });

  test('提交时学习；上屏后退格撤回学习只认最近一次提交的那段', () => {
    const send = driver(make());
    const count = () => tc.core.store.word('xi huan', '喜欢')?.count ?? 0;
    const before = count();
    send({ type: 'seg.start', segId: 'u1', context: '' });
    typeKeys(send, 'u1', 'woxihr');
    send({ type: 'seg.op', segId: 'u1', op: 'commit' });
    assert.equal(count(), before + 1);
    // segId 对不上的撤回不动
    assert.deepEqual(send({ type: 'commit.undo', segId: 'zz', deleted: 2 }), { type: 'ack', seq: 9 });
    assert.equal(count(), before + 1);
    // 删掉“欢”：喜欢没上屏完整，撤回
    send({ type: 'commit.undo', segId: 'u1', deleted: 1 });
    assert.equal(count(), before);
    // 又删一个字、按从上屏算起的总数重算
    send({ type: 'commit.undo', segId: 'u1', deleted: 2 });
    assert.equal(count(), before);
  });

  test('学习出错时照常上屏，不丢这一段', (t) => {
    const errors = t.mock.method(console, 'error', () => {});
    const learner = {
      learn: () => {
        throw new Error('坏了');
      },
    } as unknown as Learner;
    const core: Core = { ...tc.core, typing: (scheme) => ({ ...tc.core.typing(scheme), learner }) };
    const s = new Session({ core, config: () => tc.config.get() });
    const send = driver(s);
    send({ type: 'seg.start', segId: 'a' });
    typeKeys(send, 'a', 'nihk');
    assert.deepEqual(send({ type: 'seg.op', segId: 'a', op: 'commit' }), {
      type: 'seg.committed',
      seq: 6,
      segId: 'a',
      text: '你好',
    });
    assert.equal(send({ type: 'commit.undo', segId: 'a', deleted: 1 }).type, 'ack');
    assert.equal(errors.mock.callCount(), 1);
    assert.ok(!String(errors.mock.calls[0]!.arguments).includes('你好'), '日志里没有上屏文字');
  });

  test('光标前上下文：客户端给的只取最后 contextChars 个字', () => {
    assert.equal(lastChars('一二三四五', 3), '三四五');
    assert.equal(lastChars('ab', 5), 'ab');
    assert.equal(lastChars('ab', 0), '');
    tc.config.set({ contextChars: 2 });
    try {
      const send = driver(make());
      // 这里看不出取了几个字，只确认能开段、不报错
      assert.equal(
        stateOf(send({ type: 'seg.start', segId: 'c', context: '很长的一段光标前文字', keys: 'wo' })).text,
        '我',
      );
    } finally {
      tc.config.reset();
    }
  });

  test('读不到光标前文字时用这个应用上次提交的那段：过了保留时间就不用', () => {
    let t = 0;
    const s = make(() => t);
    const send = driver(s);
    send({ type: 'seg.start', segId: 'p', context: '' });
    typeKeys(send, 'p', 'nihk');
    send({ type: 'seg.op', segId: 'p', op: 'commit' });
    const ctx = (lastCommit?: number) =>
      (s as unknown as { contextFor(m: unknown, c: unknown): string }).contextFor({ lastCommit }, tc.config.get());
    assert.equal(ctx(2), '你好');
    assert.equal(ctx(1), '你');
    assert.equal(ctx(undefined), '');
    assert.equal(ctx(0), '');
    t = 60_001;
    assert.equal(ctx(2), '');
    // 换了应用就是另一份
    t = 0;
    send({ type: 'app.focus', app: 'other' });
    assert.equal(ctx(2), '');
  });

  /** 照客户端那样接着打：一段一段开，标点单独一段；read 是应用给的光标前文字（最多 50 个字），读不到是 null。 */
  function writer(s: Session, read: (doc: string) => string | null) {
    const send = driver(s);
    let doc = '';
    let last = 0;
    let id = 0;
    return (keys: string) => {
      const segId = `w${++id}`;
      const context = read(doc);
      const first = send({
        type: 'seg.start',
        segId,
        ...(context !== null ? { context: lastChars(context, 50) } : last ? { lastCommit: last } : {}),
      });
      stateOf(first);
      let r = typeKeys(send, segId, keys);
      if (r.type === 'seg.state') r = send({ type: 'seg.op', segId, op: 'commit' });
      if (r.type !== 'seg.committed') throw new Error(JSON.stringify(r));
      doc += r.text;
      last = Array.from(r.text).length;
      return doc;
    };
  }

  test('标点单独上屏，引号照样左右配对：读得到、读不到光标前文字都一样', () => {
    for (const read of [(d: string) => d, () => null]) {
      const write = writer(make(), read);
      for (const keys of ['"', 'nihk,', '"', 'wo', ',', '"', 'nihk.', '"']) write(keys);
      assert.equal(write('"'), '“你好，”我，“你好。”“');
      const nested = writer(make(), read);
      for (const keys of ['"', 'wo', "'", 'nihk', "'", '"']) nested(keys);
      assert.equal(nested(','), '“我‘你好’”，');
    }
  });

  test('左引号在 50 个字以前、读不到了：光标还跟在上次提交的后面就记得', () => {
    const write = writer(make(), (d) => d);
    write('"');
    for (let i = 0; i < 15; i++) write('nihkni,');
    assert.ok(write('"').endsWith('，”'));
    // 挪到别处了，前面 50 个字里没有引号：当作没有
    const s = make();
    writer(s, (d) => d)('"');
    const r = driver(s);
    r({ type: 'seg.start', segId: 'x', context: '别处的文字'.repeat(10) });
    assert.equal((r({ type: 'seg.key', segId: 'x', key: '"' }) as { text: string }).text, '“');
  });

  test('进入应用时的中英状态：第一次是英文，之后记住上次；设成默认中文或英文时照设置', () => {
    const send = driver(make());
    assert.deepEqual(send({ type: 'app.focus', app: 'com.example.Chat' }), {
      type: 'app.lang',
      seq: 1,
      app: 'com.example.Chat',
      lang: 'en',
    });
    assert.deepEqual(send({ type: 'app.lang', app: 'com.example.Chat', lang: 'zh' }), { type: 'ack', seq: 2 });
    assert.equal(
      send({ type: 'app.focus', app: 'com.example.Chat' }).type === 'app.lang' &&
        (send({ type: 'app.focus', app: 'com.example.Chat' }) as { lang: string }).lang,
      'zh',
    );
    tc.core.store.putApp({ id: 'com.example.Term', mode: 'en', last: 'zh' });
    assert.equal((send({ type: 'app.focus', app: 'com.example.Term' }) as { lang: string }).lang, 'en');
    tc.core.store.putApp({ id: 'com.example.Term', mode: 'zh', last: 'en' });
    assert.equal((send({ type: 'app.focus', app: 'com.example.Term' }) as { lang: string }).lang, 'zh');
    // 客户端报状态不改设置
    send({ type: 'app.lang', app: 'com.example.Term', lang: 'en' });
    assert.equal(tc.core.store.app('com.example.Term')?.mode, 'zh');
  });

  test('记下应用的名字，切换中英不丢；旧客户端不带名字也行', () => {
    const send = driver(make());
    const row = () => tc.core.store.app('com.example.Named');
    send({ type: 'app.focus', app: 'com.example.Named' });
    assert.deepEqual(row(), { id: 'com.example.Named', mode: 'last', last: null });
    send({ type: 'app.lang', app: 'com.example.Named', lang: 'zh' });
    send({ type: 'app.focus', app: 'com.example.Named', name: '备忘录' });
    send({ type: 'app.lang', app: 'com.example.Named', lang: 'en' });
    send({ type: 'app.focus', app: 'com.example.Named' });
    assert.deepEqual(row(), { id: 'com.example.Named', mode: 'last', last: 'en', name: '备忘录' });
  });

  test('浏览器里的网站：各记各的，几个浏览器共用；浏览器自己和没切换过的网站不留记录', () => {
    const send = driver(make());
    const { store } = tc.core;
    store.putApp({ id: 'b1', mode: 'last', last: 'zh' }); // 以前按应用记的
    const enter = (app: string, site: string) => (send({ type: 'app.focus', app, site }) as { lang: string }).lang;
    assert.deepEqual(send({ type: 'app.focus', app: 'b1', site: 'zhihu.com' }), {
      type: 'app.lang',
      seq: 1,
      app: 'b1',
      site: 'zhihu.com',
      lang: 'en',
    });
    assert.deepEqual(store.sites(), [], '只是去过，不记');
    assert.equal(send({ type: 'app.lang', app: 'b1', site: 'zhihu.com', lang: 'zh' }).type, 'ack');
    assert.equal(enter('b1', 'zhihu.com'), 'zh');
    assert.equal(enter('b2', 'zhihu.com'), 'zh');
    assert.equal(enter('b1', 'zhuanlan.zhihu.com'), 'en');
    assert.equal(enter('b1', ''), 'en', '地址栏、没有域名的页面');
    assert.equal(store.app('b1'), undefined);
    // 设置页以后可以给网站定死一种：切换只改上次的状态
    assert.deepEqual(store.sites(), [{ id: 'zhihu.com', mode: 'last', last: 'zh' }]);
    // 切回英文：和没记过一样，删掉
    send({ type: 'app.lang', app: 'b1', site: 'zhihu.com', lang: 'en' });
    assert.deepEqual(store.sites(), []);
  });

  test('seg.resume 用副本重建一段，锁定的词保留；副本不合法回 bad_resume', () => {
    const send = driver(make());
    send({ type: 'seg.start', segId: 'r', context: '' });
    typeKeys(send, 'r', 'woxihr');
    send({ type: 'seg.op', segId: 'r', op: 'start' });
    const locked = stateOf(send({ type: 'seg.op', segId: 'r', op: 'pick', index: 1 }));

    const send2 = driver(make()); // 像是重连后的新连接
    assert.equal(send2({ type: 'seg.key', segId: 'r', key: 'w' }).type === 'error', true);
    const r = stateOf(
      send2({ type: 'seg.resume', segId: 'r', lang: locked.lang, cursor: locked.cursor, units: locked.units }),
    );
    assert.deepEqual(
      r.units.map((u) => [u.text, u.lockId]),
      locked.units.map((u) => [u.text, u.lockId]),
    );
    assert.equal(r.cursor, locked.cursor);
    // 接着编辑：C-g 解除锁定
    assert.equal(stateOf(send2({ type: 'seg.op', segId: 'r', op: 'undoLock' })).units[0]?.lockId, undefined);

    const bad = send2({
      type: 'seg.resume',
      segId: 'x',
      lang: 'zh',
      cursor: 9,
      units: [{ kind: 'hanzi', text: '我', keys: 'wo' }],
    });
    assert.equal(bad.type === 'error' && bad.code, 'bad_resume');
    const bad2 = send2({
      type: 'seg.resume',
      segId: 'x',
      lang: 'zh',
      cursor: 0,
      units: [{ kind: 'hanzi', text: '我' }],
    });
    assert.equal(bad2.type === 'error' && bad2.code, 'bad_resume');
  });

  test('同时开着的段最多 8 个；pick 序号超出这一页不起作用；已登录后再发 hello 回错误', () => {
    const send = driver(make());
    for (let i = 0; i < 8; i++) assert.equal(send({ type: 'seg.start', segId: `s${i}` }).type, 'seg.state');
    const r = send({ type: 'seg.start', segId: 's8' });
    assert.equal(r.type === 'error' && r.code, 'too_many_segments');
    // 已有的 segId 可以重开
    assert.equal(send({ type: 'seg.start', segId: 's0', keys: 'wo' }).type, 'seg.state');
    send({ type: 'seg.op', segId: 's0', op: 'left' });
    assert.equal(send({ type: 'seg.op', segId: 's0', op: 'pick', index: 9 }).type, 'seg.state');
    const h = send({ type: 'hello', version: 2, client: { name: 'x' }, password: 'p' });
    assert.equal(h.type === 'error' && h.code, 'bad_message');
  });

  test('改了每页候选数，新开的段用新配置', () => {
    tc.config.set({ perPage: 7 });
    try {
      const send = driver(make());
      send({ type: 'seg.start', segId: 'k', keys: 'xi' });
      const bar = stateOf(send({ type: 'seg.op', segId: 'k', op: 'left' })).candidates;
      assert.ok(bar && bar.items.length > 0 && bar.items.length <= 7);
    } finally {
      tc.config.reset();
    }
  });
  test('换双拼方案：打着的一段不变，学习也按它自己的；下一段、调试查询用新的', () => {
    const send = driver(make());
    const count = () => tc.core.store.word('ni hao', '你好')?.count ?? 0;
    const before = count();
    try {
      send({ type: 'seg.start', segId: 'old', context: '' });
      typeKeys(send, 'old', 'ni');
      tc.config.set({ shuangpin: 'flypy' });
      assert.equal(stateOf(typeKeys(send, 'old', 'hk')).text, '你好');
      send({ type: 'seg.op', segId: 'old', op: 'commit' });
      assert.equal(count(), before + 1);
      // 上屏后退格撤回，按学的时候那个方案重算
      send({ type: 'commit.undo', segId: 'old', deleted: 2 });
      assert.equal(count(), before);

      send({ type: 'seg.start', segId: 'new', context: '', keys: 'n' });
      assert.equal(stateOf(typeKeys(send, 'new', 'ihc')).text, '你好');
      send({ type: 'seg.op', segId: 'new', op: 'commit' });
      assert.equal(count(), before + 1);
      const r = send({ type: 'query', what: 'word', arg: 'nihc' });
      assert.deepEqual(r.type === 'query.result' && (r.result as { readings: string[] }).readings, ['ni hao']);
    } finally {
      tc.config.reset();
    }
  });

  test('断线时换了双拼方案：重连后那一段接着用原来的，再开的才用新的', () => {
    const dropped = new Map<string, Scheme>();
    const connect = () => new Session({ core: tc.core, config: () => tc.config.get(), dropped });
    const first = connect();
    const send = driver(first);
    send({ type: 'seg.start', segId: 'e1', context: '' });
    const copy = stateOf(typeKeys(send, 'e1', 'nihk'));
    first.close();
    try {
      tc.config.set({ shuangpin: 'flypy' });
      const send2 = driver(connect());
      const resume = { type: 'seg.resume', lang: copy.lang, cursor: copy.cursor, units: copy.units };
      assert.equal(stateOf(send2({ ...resume, segId: 'e1' })).text, '你好');
      assert.equal(stateOf(typeKeys(send2, 'e1', 'hk')).text, '你好好');
      assert.equal(dropped.size, 0);
      send2({ type: 'seg.start', segId: 'e2', context: '' });
      assert.equal(stateOf(typeKeys(send2, 'e2', 'hc')).text, '好');
    } finally {
      tc.config.reset();
    }
  });

  test('seg.paste：粘进段里，不提交；超过上限回 bad_message，段还在；没有段回 no_segment', () => {
    const send = driver(make());
    send({ type: 'seg.start', segId: 'p', context: '' });
    typeKeys(send, 'p', 'ni');
    const st = stateOf(send({ type: 'seg.paste', segId: 'p', text: '完了。' }));
    assert.deepEqual(st.units.at(-1), { kind: 'paste', text: '完了。', shown: '[完了。]' });
    const over = send({ type: 'seg.paste', segId: 'p', text: 'x'.repeat(MAX_PASTE_CHARS) });
    assert.equal(over.type === 'error' && over.code, 'bad_message');
    assert.equal(stateOf(send({ type: 'seg.key', segId: 'p', key: 'h' })).text, '你完了。h');
    const none = send({ type: 'seg.paste', segId: 'q', text: 'x' });
    assert.equal(none.type === 'error' && none.code, 'no_segment');
  });

  test('粘贴的内容上屏后不留在服务端：上下文里只有同样多的占位，查询里也没有', () => {
    const s = make();
    const send = driver(s);
    send({ type: 'seg.start', segId: 'p', context: '' });
    typeKeys(send, 'p', 'ni');
    send({ type: 'seg.paste', segId: 'p', text: 'hunter2' });
    typeKeys(send, 'p', 'hk');
    const segs = send({ type: 'query', what: 'segs' });
    assert.ok(!JSON.stringify(segs).includes('hunter2'));
    assert.ok(JSON.stringify(segs).includes('〔粘贴 7 字〕'));
    const r = send({ type: 'seg.op', segId: 'p', op: 'commit' });
    assert.equal(r.type === 'seg.committed' && r.text, '你 hunter2 好');
    const ctx = (lastCommit: number) =>
      (s as unknown as { contextFor(m: unknown, c: unknown): string }).contextFor({ lastCommit }, tc.config.get());
    assert.equal(ctx(11), `你 ${'\ufffc'.repeat(7)} 好`);
    assert.equal(ctx(9), `你 ${'\ufffc'.repeat(7)}`);
    const { lastLearn } = s as unknown as { lastLearn: unknown };
    assert.ok(lastLearn && !JSON.stringify(lastLearn).includes('hunter2'));
  });

  test('query：只读查词库、上次学了什么、条数、应用、开着的段', () => {
    const s = make();
    const send = driver(s);
    const q = (what: string, arg?: string) => {
      const r = send({ type: 'query', what, ...(arg !== undefined ? { arg } : {}) });
      if (r.type !== 'query.result') throw new Error(`期望 query.result，实际是 ${JSON.stringify(r)}`);
      return r.result as Record<string, unknown> & unknown[];
    };
    assert.equal(q('learned'), null);
    const before = q('stats');
    send({ type: 'seg.start', segId: 'a', context: '' });
    typeKeys(send, 'a', 'nihkwo');
    const segs = q('segs') as unknown as { segId: string; state: SegmentState }[];
    assert.deepEqual(
      segs.map((x) => [x.segId, x.state.text]),
      [['a', '你好我']],
    );
    send({ type: 'seg.op', segId: 'a', op: 'commit' });
    // 双拼编码：读音、最后的候选（叠了用户词库）、系统词库、学到的词
    const w = q('word', 'nihk');
    assert.deepEqual(w.readings, ['ni hao']);
    assert.equal((w.lexicon as { text: string }[])[0]!.text, '你好');
    assert.ok((w.sys as { text: string }[]).some((e) => e.text === '你好'));
    assert.ok((w.user as { text: string; count: number }[]).some((u) => u.text === '你好' && u.count >= 1));
    assert.equal(q('word', 'nih').note, '不是完整的双拼音节');
    // 汉字：学到的这个词
    assert.ok((q('word', '你好').user as { pinyin: string }[]).some((u) => u.pinyin === 'ni hao'));
    const learned = q('learned');
    assert.equal(learned.segId, 'a');
    assert.ok((learned.changes as { kind: string }[]).length > 0);
    const after = q('stats');
    assert.ok((after.version as number) > (before.version as number));
    // 应用
    send({ type: 'app.focus', app: 'com.example.q' });
    assert.deepEqual(q('app', 'com.example.q'), {
      current: 'com.example.q',
      row: { id: 'com.example.q', mode: 'last', last: null },
    });
    assert.ok((q('app').rows as { id: string }[]).some((r) => r.id === 'com.example.q'));
    // 没给参数的 word 是 bad_message
    const bad = send({ type: 'query', what: 'word' });
    assert.equal(bad.type === 'error' && bad.code, 'bad_message');
  });
});
