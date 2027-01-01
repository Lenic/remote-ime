// 设置页的接口（server/src/net/api.ts）和对别的网页的防护（origin.ts）。
// 用 node:http 发请求：Origin、Host、Cookie 这些头 fetch 不让随便改。

import type { IncomingHttpHeaders } from 'node:http';

import type { TestServer } from './fixtures.ts';

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { after, before, beforeEach, describe, test } from 'node:test';

import { UserStore } from '../../src/learn/store.ts';
import {
  canonicalKey,
  checkHost,
  CONFIG_LIMITS,
  DEFAULT_CONFIG,
  Lockout,
  schemeOf,
  setPassword,
  SESSION_TTL_MS,
  WebSessions,
} from '../../src/net/index.ts';
import { FakeR2, PASSPHRASE } from '../cloud/fake-r2.ts';

import { PASSWORD, startTestServer, TestSocket } from './fixtures.ts';

interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 每个接口返回的形状都不同，断言时逐项查
  body: any;
}

/** 发一个请求。默认像设置页那样带上同源的 Origin 和 JSON 类型；headers 里给 undefined 就不带那个头。 */
function call(
  port: number,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string | undefined> = {},
): Promise<Reply> {
  const text = typeof body === 'string' ? body : JSON.stringify(body ?? '');
  const all: Record<string, string | undefined> = {
    ...(method === 'GET' ? {} : { origin: `http://127.0.0.1:${port}` }),
    // DELETE 的正文长度 node:http 不会自己写上
    ...(body === undefined
      ? {}
      : { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(text)) }),
    ...headers,
  };
  return new Promise((ok, fail) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        method,
        path,
        headers: Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined)) as Record<string, string>,
      },
      (res) => {
        let got = '';
        res.setEncoding('utf8');
        res.on('data', (d) => (got += d));
        res.on('end', () => {
          let parsed: unknown = got;
          try {
            parsed = JSON.parse(got);
          } catch {
            // 不是 JSON 就原样留着
          }
          ok({ status: res.statusCode!, headers: res.headers, body: parsed });
        });
      },
    );
    req.on('error', fail);
    req.end(body === undefined ? undefined : text);
  });
}

const cookieOf = (r: Reply) => r.headers['set-cookie']![0]!.split(';')[0]!;

describe('设置页的接口', () => {
  let ts: TestServer;
  let port: number;
  let cookie: string;
  before(async () => {
    ts = await startTestServer({ lockout: new Lockout({ maxFailures: 1000 }) });
    port = ts.server.port;
    cookie = cookieOf(await call(port, 'POST', '/api/session', { password: PASSWORD }));
  });
  after(() => ts.stop());
  beforeEach(() => {
    ts.config.reset();
    ts.logs.length = 0;
  });

  test('登录：发 HttpOnly、SameSite=Strict 的会话 cookie，名字带端口；密码不对是 401', async () => {
    const r = await call(port, 'POST', '/api/session', { password: PASSWORD });
    assert.equal(r.status, 200);
    const c = r.headers['set-cookie']![0]!;
    assert.match(
      c,
      new RegExp(`^remote_ime_${port}=[\\w-]{43}; Path=/api/; HttpOnly; SameSite=Strict; Max-Age=604800$`),
    );
    assert.notEqual(cookieOf(r), cookie, '每次登录是新的会话');

    for (const body of [{ password: 'wrong' }, { password: 1 }, {}]) {
      const bad = await call(port, 'POST', '/api/session', body);
      assert.equal(bad.status, 401);
      assert.deepEqual(bad.body, { error: '密码不对' });
      assert.equal(bad.headers['set-cookie'], undefined);
    }
    assert.ok(!ts.logs.join('\n').includes(PASSWORD));
  });

  test('没登录、会话号不对：读不到也改不了配置', async () => {
    for (const headers of [{}, { cookie: `remote_ime_${port}=nope` }, { cookie: cookie.replace(/^\w+=/, 'other=') }]) {
      assert.equal((await call(port, 'GET', '/api/config', undefined, headers)).status, 401);
      assert.equal((await call(port, 'PATCH', '/api/config', { perPage: 6 }, headers)).status, 401);
    }
    assert.equal(ts.config.get().perPage, 5);
  });

  test('退出后原来的 cookie 失效', async () => {
    const mine = cookieOf(await call(port, 'POST', '/api/session', { password: PASSWORD }));
    assert.equal((await call(port, 'GET', '/api/config', undefined, { cookie: mine })).status, 200);
    const out = await call(port, 'DELETE', '/api/session', undefined, { cookie: mine });
    assert.match(out.headers['set-cookie']![0]!, /Max-Age=0$/);
    assert.equal((await call(port, 'GET', '/api/config', undefined, { cookie: mine })).status, 401);
    assert.equal((await call(port, 'GET', '/api/config', undefined, { cookie })).status, 200, '别的会话不受影响');
  });

  test('量网络来回的一问一答：要登录，什么都不带，不记日志', async () => {
    assert.equal((await call(port, 'GET', '/api/ping')).status, 401);
    const before = ts.logs.length;
    const r = await call(port, 'GET', '/api/ping', undefined, { cookie });
    assert.deepEqual([r.status, r.body], [200, {}]);
    assert.equal(r.headers['cache-control'], 'no-store');
    assert.equal(ts.logs.length, before);
  });

  test('整句小模型：没登录看不到；没有就是 null', async () => {
    assert.equal((await call(port, 'GET', '/api/rerank')).status, 401);
    for (const method of ['GET', 'DELETE']) {
      const r = await call(port, method, '/api/rerank', undefined, { cookie });
      assert.deepEqual([r.status, r.body], [200, { status: null }]);
    }
  });

  test('读配置：现在的值、默认值、数字的范围', async () => {
    ts.config.set({ perPage: 7 });
    const r = await call(port, 'GET', '/api/config', undefined, { cookie: `a=1; ${cookie}; b=2` });
    assert.equal(r.status, 200);
    assert.equal(r.headers['cache-control'], 'no-store');
    assert.equal(r.body.config.perPage, 7);
    assert.deepEqual(r.body.defaults, DEFAULT_CONFIG);
    assert.deepEqual(r.body.limits, CONFIG_LIMITS);
    assert.equal(r.body.server.name, 'remote-ime');
  });

  test('改配置：存下来，推给连着的客户端，日志只写改了哪几项', async () => {
    const s = await TestSocket.login(ts.url);
    const r = await call(
      port,
      'PATCH',
      '/api/config',
      { separator: '·', keymap: { commit: ['RET', 'C-j'] } },
      { cookie },
    );
    assert.equal(r.status, 200);
    assert.equal(r.body.config.separator, '·');
    const pushed = await s.next();
    assert.ok(pushed.type === 'config');
    assert.equal(pushed.config.separator, '·');
    assert.deepEqual(pushed.config.keymap.commit, ['RET', 'C-j']);
    assert.deepEqual(pushed.config.keymap.left, ['C-b', '<left>'], '没改的操作不动');
    assert.ok(ts.logs.includes('设置页改了配置：separator、keymap'));
    s.close();
  });

  test('要不要分号键：连上时说，换了双拼方案马上再说；自己写的布局也算得出', async () => {
    const names: string[] = [];
    const semicolon = async () => {
      const s = await TestSocket.open(ts.url);
      const r = await s.request({ type: 'hello', version: 2, client: { name: 'test' }, password: PASSWORD });
      s.close();
      assert.ok(r.type === 'hello.ok');
      names.push(r.scheme);
      return r.semicolonKey;
    };
    assert.equal(await semicolon(), true, '默认是微软');
    const s = await TestSocket.login(ts.url);
    const { builtin } = (await call(port, 'GET', '/api/shuangpin', undefined, { cookie })).body;
    const layout = (id: string): string => builtin.find((b: { id: string }) => b.id === id).layout;
    const change = async (patch: object) => {
      assert.equal((await call(port, 'PATCH', '/api/config', patch, { cookie })).status, 200);
      const m = await s.next();
      assert.ok(m.type === 'config');
      names.push(m.scheme);
      return m.semicolonKey;
    };
    assert.equal(await change({ shuangpin: 'ziranma' }), false);
    assert.equal(await semicolon(), false);
    assert.equal(await change({ shuangpin: 'custom', shuangpinLayout: layout('sogou') }), true);
    assert.equal(await change({ shuangpinLayout: layout('flypy') }), false);
    assert.equal(await change({ shuangpin: 'mspy', shuangpinLayout: '' }), true);
    assert.deepEqual(names, ['微软', '自然码', '自然码', '搜狗', '小鹤', '微软'], '空格上写的名字');
    s.close();
  });

  test('不合法的值是 400，什么都不改', async () => {
    for (const patch of [
      { perPage: 99 },
      { perPage: 5.5 },
      { nope: 1 },
      { separator: '' },
      { separator: '\n' },
      { lockMarks: ['a'] },
      { englishKey: 'a' },
      { englishKey: ' ' },
      { englishKey: '1' },
      { perPage: 6, contextChars: -1 }, // 一项不对，整个请求都不生效
      { keymap: { constructor: ['C-x'] } },
    ]) {
      const r = await call(port, 'PATCH', '/api/config', patch, { cookie });
      assert.equal(r.status, 400, JSON.stringify(patch));
      assert.equal(typeof r.body.error, 'string');
    }
    assert.deepEqual(ts.config.get(), DEFAULT_CONFIG);
  });

  test('双拼方案：换内置的，存自己写的；写错了说是哪一行，现在的方案照用', async () => {
    const patch = (body: object) => call(port, 'PATCH', '/api/config', body, { cookie });
    const list = (await call(port, 'GET', '/api/shuangpin', undefined, { cookie })).body;
    assert.deepEqual(
      list.builtin.map((b: { id: string; name: string }) => `${b.id} ${b.name}`),
      ['mspy 微软', 'flypy 小鹤', 'ziranma 自然码', 'sogou 搜狗', 'abc 智能ABC', 'ziguang 紫光', 'jiajia 拼音加加'],
    );
    assert.match(list.builtin[1].layout, /^ang=H$/m);
    assert.equal(list.custom, null);
    assert.equal((await call(port, 'GET', '/api/shuangpin')).status, 401);

    assert.equal((await patch({ shuangpin: 'flypy' })).body.config.shuangpin, 'flypy');
    const none = await patch({ shuangpin: 'custom' });
    assert.equal(none.status, 400);
    assert.match(none.body.error, /还没有自己的双拼布局/);
    const bad = await patch({ shuangpin: 'custom', shuangpinLayout: 'zh=V\nabc=D' });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /^布局第 2 行“abc=D”/);
    assert.equal((await patch({ shuangpin: 'qwerty' })).status, 400);
    assert.equal(schemeOf(ts.config.get()).name, '小鹤');

    const layout = `${list.builtin[1].layout.replace('方案名称=小鹤', '方案名称=我的').replace('ing=K', 'ing=;')}`;
    assert.equal((await patch({ shuangpin: 'custom', shuangpinLayout: layout })).status, 200);
    assert.equal(schemeOf(ts.config.get()).name, '我的');
    assert.equal(schemeOf(ts.config.get()), schemeOf(ts.config.get()));
    assert.equal(schemeOf(ts.config.get()).encode('xing'), 'x;');
    const { custom } = (await call(port, 'GET', '/api/shuangpin', undefined, { cookie })).body;
    assert.equal(custom.name, '我的');
    assert.deepEqual(custom.missing, []);
    assert.deepEqual(custom.shared, [['lo', ['lo', 'luo']]]);
    // 正用着就不能清空；换回内置的以后，自己写的还留着
    assert.equal((await patch({ shuangpinLayout: '' })).status, 400);
    await patch({ shuangpin: 'mspy' });
    assert.equal(ts.config.get().shuangpinLayout, layout);
    assert.deepEqual(Object.keys(ts.config.stored()), ['shuangpinLayout']);
    ts.config.reset();
  });

  test('键位表：不认识的键、打字要用的键、撞键、必须留键的操作', async () => {
    const patch = async (keymap: Record<string, string[]>) =>
      (await call(port, 'PATCH', '/api/config', { keymap }, { cookie })).body;
    assert.match((await patch({ left: ['C-<nope>'] })).error, /不认识的按键/);
    assert.match((await patch({ left: ['Ctrl-b'] })).error, /不认识的按键/);
    assert.match((await patch({ left: ['b'] })).error, /要用来打字/);
    assert.match((await patch({ left: ['B'] })).error, /要用来打字/);
    assert.match((await patch({ left: ['C-h', 'C-h'] })).error, /写了两次/);
    assert.equal((await patch({ left: ['M-D'] })).conflict, 'deleteWord', 'M-D 就是 M-S-d');
    assert.match((await patch({ commit: [] })).error, /至少要留一个键/);
    assert.deepEqual(ts.config.get(), DEFAULT_CONFIG);
    const r = await call(port, 'PATCH', '/api/config', { emacsToggleKey: 'C-f' }, { cookie });
    assert.equal(r.status, 400);
    assert.equal(r.body.conflict, 'right', 'Emacs 的切换键也不能和段里的操作撞');
    // 两个操作一起换就不算撞
    assert.equal((await patch({ wordRight: ['M-b'], wordLeft: ['M-f'] })).error, undefined);
    assert.deepEqual((await patch({ pageNext: [] })).config.keymap.pageNext, [], '别的操作可以不留键');
  });

  test('应用：列出记过的，改进入时的中英，马上推给正在前台的客户端；删掉就从英文重新开始', async () => {
    const { store } = ts.core;
    const front = await TestSocket.login(ts.url);
    const other = await TestSocket.login(ts.url);
    await front.request({ type: 'app.focus', app: 'com.example.chat', name: '聊天' });
    await other.request({ type: 'app.focus', app: 'com.example.other' });
    const list = await call(port, 'GET', '/api/apps', undefined, { cookie });
    assert.deepEqual(list.body.apps, [
      { id: 'com.example.chat', mode: 'last', last: null, name: '聊天' },
      { id: 'com.example.other', mode: 'last', last: null },
    ]);
    assert.deepEqual(Object.keys(list.body.terminals), DEFAULT_CONFIG.panelApps);

    const change = (id: unknown, mode: unknown) => call(port, 'PATCH', '/api/apps', { id, mode }, { cookie });
    assert.deepEqual((await change('com.example.chat', 'zh')).body.app, {
      id: 'com.example.chat',
      mode: 'zh',
      last: null,
      name: '聊天',
    });
    assert.deepEqual(await front.next(), { type: 'app.lang', app: 'com.example.chat', lang: 'zh' });
    assert.equal((await change('com.example.chat', 'maybe')).status, 400);
    assert.equal((await change('com.example.never', 'zh')).status, 404);
    assert.equal((await change(3, 'zh')).status, 404);
    assert.equal(store.app('com.example.never'), undefined);

    assert.equal((await call(port, 'DELETE', '/api/apps', { id: 'com.example.chat' }, { cookie })).status, 200);
    assert.deepEqual(await front.next(), { type: 'app.lang', app: 'com.example.chat', lang: 'en' });
    assert.equal(store.app('com.example.chat'), undefined, '推送不会又把它记回去');
    assert.equal((await call(port, 'DELETE', '/api/apps', {}, { cookie })).status, 400);
    await assert.rejects(other.next(200), /超时/, '前台是别的应用，不推');
    assert.ok(!ts.logs.join('\n').includes('com.example'), '日志不写是哪个应用');
    for (const method of ['GET', 'PATCH', 'DELETE'])
      assert.equal((await call(port, method, '/api/apps', method === 'GET' ? undefined : {})).status, 401);
    store.deleteApp('com.example.other');
    front.close();
    other.close();
  });

  test('网站：和应用一样改、删；改回“记住上次”而又没有中文可记的不留；能一次全删', async () => {
    const { store } = ts.core;
    const front = await TestSocket.login(ts.url);
    const focus = (site: string) => front.request({ type: 'app.focus', app: 'com.google.Chrome', site });
    await focus('zhihu.com');
    await front.request({ type: 'app.lang', app: 'com.google.Chrome', site: 'zhihu.com', lang: 'zh' });
    const sites = async () => (await call(port, 'GET', '/api/sites', undefined, { cookie })).body.sites;
    const change = (id: unknown, mode: unknown) => call(port, 'PATCH', '/api/sites', { id, mode }, { cookie });
    const remove = (body: object) => call(port, 'DELETE', '/api/sites', body, { cookie });
    const pushed = (site: string, lang: string) => ({ type: 'app.lang', app: 'com.google.Chrome', site, lang });
    assert.deepEqual(await sites(), [{ id: 'zhihu.com', mode: 'last', last: 'zh' }]);

    assert.equal((await change('zhihu.com', 'en')).status, 200);
    assert.deepEqual(await front.next(), pushed('zhihu.com', 'en'));
    await front.request({ type: 'app.lang', app: 'com.google.Chrome', site: 'zhihu.com', lang: 'en' });
    assert.deepEqual(await sites(), [{ id: 'zhihu.com', mode: 'en', last: 'en' }], '设置过的切回英文也留着');
    await change('zhihu.com', 'last');
    assert.deepEqual(await front.next(), pushed('zhihu.com', 'en'));
    assert.deepEqual(await sites(), []);
    for (const bad of ['https://a.com/b', '', 3]) assert.equal((await change(bad, 'zh')).status, 400);
    assert.equal((await change('a.com', 'maybe')).status, 400);
    assert.equal((await remove({})).status, 400);

    for (const id of ['a.com', 'b.com', 'c.com']) await change(id, 'zh');
    assert.equal(((await focus('b.com')) as { lang: string }).lang, 'zh');
    await remove({ id: 'a.com' });
    assert.deepEqual(
      (await sites()).map((s: { id: string }) => s.id),
      ['b.com', 'c.com'],
    );
    assert.equal((await remove({ all: true })).status, 200);
    assert.deepEqual(await front.next(), pushed('b.com', 'en'));
    assert.deepEqual(await sites(), []);
    assert.equal(store.app('com.google.Chrome'), undefined);
    assert.ok(!/zhihu|\.com/.test(ts.logs.join('\n')), '日志不写是哪个网站');
    for (const method of ['GET', 'PATCH', 'DELETE'])
      assert.equal((await call(port, method, '/api/sites', method === 'GET' ? undefined : {})).status, 401);
    front.close();
  });

  test('用户词库：查一页、删、恢复；日志只写个数', async () => {
    const { store } = ts.core;
    store.putWord({ pinyin: 'zhang san feng', text: '张三丰', count: 2, last: 9, made: true });
    store.putWord({ pinyin: 'xi huan', text: '喜欢', count: 1, last: 8, made: false });
    store.putPair({ prev: '我', next: '张三丰', count: 1, last: 9 });
    store.hide('xi huan', '西环');
    const get = (query: string) => call(port, 'GET', `/api/words${query}`, undefined, { cookie });
    assert.deepEqual((await get('')).body, {
      counts: { made: 1, sys: 1, en: 0, hidden: 1 },
      words: [{ pinyin: 'zhang san feng', text: '张三丰', count: 2, last: 9 }],
    });
    assert.deepEqual(
      (await get(`?kind=sys&sort=count&q=${encodeURIComponent('喜')}`)).body.words.map((w: { text: string }) => w.text),
      ['喜欢'],
    );
    for (const bad of ['?kind=all', '?sort=x', '?offset=-1', '?limit=201', '?limit=1.5', '?limit='])
      assert.equal((await get(bad)).status, 400, bad);

    const made = [{ pinyin: 'zhang san feng', text: '张三丰' }];
    assert.deepEqual(
      (await call(port, 'DELETE', '/api/words', { words: [...made, { pinyin: 'x', text: '没有' }] }, { cookie })).body,
      { count: 1 },
    );
    assert.equal(store.pairCount, 0);
    assert.deepEqual(
      (await call(port, 'DELETE', '/api/hidden', { words: [{ pinyin: 'xi huan', text: '西环' }] }, { cookie })).body,
      { count: 1 },
    );
    assert.ok(!store.isHidden('xi huan', '西环'));
    for (const words of [undefined, '张三丰', [null], [{ pinyin: 1, text: 'x' }], Array(201).fill(made[0])]) {
      assert.equal((await call(port, 'DELETE', '/api/words', { words }, { cookie })).status, 400);
    }
    assert.ok(!/张三丰|西环|zhang/.test(ts.logs.join('\n')), '日志不写是哪个词');
    for (const [method, path] of [
      ['GET', '/api/words'],
      ['DELETE', '/api/words'],
      ['DELETE', '/api/hidden'],
    ] as const) {
      assert.equal((await call(port, method, path, method === 'GET' ? undefined : { words: made })).status, 401);
    }
    store.deleteWord('xi huan', '喜欢');
  });

  test('导出、导入：先检查再替换，自动备份，配置马上推给客户端；密码不带也不变', async () => {
    const { store } = ts.core;
    store.putWord({ pinyin: 'zhang san feng', text: '张三丰', count: 2, last: 9, made: true });
    store.putApp({ id: 'com.example.chat', mode: 'zh', last: null });
    store.setSiteLang('zhihu.com', 'zh');
    ts.config.set({ perPage: 7 });
    const out = await call(port, 'GET', '/api/export', undefined, { cookie });
    assert.equal(out.headers['cache-control'], 'no-store');
    assert.equal(out.body.version, 2);
    assert.deepEqual(out.body.config, { perPage: 7 });
    assert.equal(out.body.sites, undefined);
    assert.ok(!JSON.stringify(out.body).includes('scrypt') && !JSON.stringify(out.body).includes('password'));
    assert.equal((await call(port, 'GET', '/api/export?sites=1', undefined, { cookie })).body.sites.length, 1);

    // 之后变了样，再导入回来
    store.deleteWord('zhang san feng', '张三丰');
    store.deleteApp('com.example.chat');
    ts.config.set({ perPage: 9, autoSpace: false });
    const s = await TestSocket.login(ts.url);
    const before = store.snapshot();
    const file = { ...out.body, config: { perPage: 7, gone: 1 } };
    const check = await call(port, 'POST', '/api/import/check', file, { cookie });
    assert.deepEqual(check.body, {
      exportedAt: out.body.exportedAt,
      file: { words: 1, made: 1, pairs: 0, hidden: 0, apps: 1, sites: null, config: 2 },
      now: { words: 0, made: 0, pairs: 0, hidden: 0, apps: 0, sites: 1, config: 2 },
    });
    assert.deepEqual(store.snapshot(), before, '检查不改东西');

    const errors: unknown[] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => errors.push(a);
    const done = await call(port, 'POST', '/api/import', file, { cookie }).finally(() => {
      console.error = orig;
    });
    assert.equal(done.status, 200);
    assert.deepEqual(done.body.ignored, ['gone']);
    const pushed = await s.next();
    assert.ok(pushed.type === 'config' && pushed.config.perPage === 7 && pushed.config.autoSpace, '整份换掉，不是合并');
    assert.equal(ts.config.get().perPage, 7);
    assert.ok(store.word('zhang san feng', '张三丰')?.made);
    assert.equal(store.app('com.example.chat')?.mode, 'zh');
    assert.equal(store.site('zhihu.com')?.last, 'zh');
    assert.ok(existsSync(done.body.backup));
    const old = new UserStore(done.body.backup);
    assert.deepEqual(old.snapshot(), before);
    old.close();
    const again = await call(port, 'POST', '/api/session', { password: PASSWORD });
    assert.equal(again.status, 200, '密码没变');

    // 比 64 KB 大的文件也收
    const big = {
      ...out.body,
      pairs: Array.from({ length: 3000 }, (_, i) => ({ prev: `前${i}`, next: '后', count: 1, last: 1 })),
    };
    assert.equal((await call(port, 'POST', '/api/import/check', big, { cookie })).body.file.pairs, 3000);
    for (const path of ['/api/import', '/api/import/check']) {
      assert.match((await call(port, 'POST', path, 'nope', { cookie })).body.error, /文件不是合法的 JSON/);
      const bad = await call(port, 'POST', path, { format: 'other' }, { cookie });
      assert.equal(bad.status, 400);
      assert.match(bad.body.error, /不是 remote-ime/);
      assert.equal((await call(port, 'POST', path, file)).status, 401);
      assert.equal((await call(port, 'POST', path, file, { cookie, origin: 'https://evil.example' })).status, 403);
    }
    assert.equal((await call(port, 'GET', '/api/export')).status, 401);
    assert.equal(
      (await call(port, 'GET', '/api/export', undefined, { cookie, 'sec-fetch-site': 'same-site' })).status,
      403,
    );
    assert.ok(!/张三丰|zhihu|com\.example/.test(ts.logs.join('\n')));
    s.close();
    store.deleteWord('zhang san feng', '张三丰');
    store.deleteApp('com.example.chat');
    store.deleteSite('zhihu.com');
  });

  test('备份到 R2：连接、改名、现在备份、列出、恢复、断开；密钥和口令不发回来，日志里也没有', async () => {
    const { store } = ts.core;
    const r2 = await FakeR2.start();
    try {
      const send = (method: string, path: string, body?: unknown) => call(port, method, path, body, { cookie });
      const first = await send('GET', '/api/cloud');
      assert.equal(first.body.settings, null);
      assert.deepEqual(first.body.limits, { keep: [3, 365], passphrase: 12 });
      assert.equal((await send('POST', '/api/cloud/backup')).status, 502);

      const input = { ...r2.target, passphrase: PASSPHRASE };
      assert.equal((await send('PUT', '/api/cloud', { ...input, passphrase: 'short' })).status, 400);
      const wrong = await send('PUT', '/api/cloud', { ...input, secretAccessKey: 'x' });
      assert.equal(wrong.status, 502);
      assert.match(wrong.body.error, /填错了/);
      const linked = await send('PUT', '/api/cloud', input);
      assert.deepEqual(linked.body.settings, {
        endpoint: input.endpoint,
        bucket: input.bucket,
        key: `…${input.accessKeyId.slice(-4)}`,
        keep: 30,
      });
      const again = await send('PUT', '/api/cloud', { passphrase: 'another passphrase' });
      assert.deepEqual([again.status, again.body.code], [502, 'passphrase']);

      const named = await send('PATCH', '/api/cloud', { name: '公司 Mac', keep: 5 });
      assert.equal(named.body.device.name, '公司 Mac');
      assert.equal(named.body.settings.keep, 5);
      assert.equal((await send('PATCH', '/api/cloud', { name: '' })).status, 400);
      assert.equal((await send('PATCH', '/api/cloud', { keep: 1 })).status, 400);

      assert.deepEqual(named.body.merge, { on: true, at: null, error: null, peers: [], replaced: [] });
      assert.equal((await send('POST', '/api/cloud/restore/check', { undo: 5 })).status, 502);
      const synced = await send('POST', '/api/cloud/sync');
      assert.ok(synced.body.merge.at);
      assert.equal(r2.keys.filter((k) => k.endsWith('/learn')).length, 1);
      assert.equal((await send('PATCH', '/api/cloud', { merge: false })).body.merge.on, false);
      assert.equal((await send('PATCH', '/api/cloud', { merge: 'x' })).status, 400);

      store.putWord({ pinyin: 'zhang san feng', text: '张三丰', count: 2, last: 9, made: true });
      const backed = await send('POST', '/api/cloud/backup');
      const { date } = backed.body.status.last;
      const { devices } = (await send('GET', '/api/cloud/backups')).body;
      assert.deepEqual(devices[0].device, { ...named.body.device, mine: true });
      store.deleteWord('zhang san feng', '张三丰');
      const which = { device: devices[0].device.id, date };
      assert.equal((await send('POST', '/api/cloud/restore/check', which)).body.file.made, 1);
      assert.equal(store.word('zhang san feng', '张三丰'), undefined, '检查不改东西');
      const done = await send('POST', '/api/cloud/restore', which);
      assert.ok(existsSync(done.body.backup));
      assert.ok(store.word('zhang san feng', '张三丰'));
      assert.match((await send('POST', '/api/cloud/restore', { ...which, date: '2020-01-01' })).body.error, /没有这份/);

      const said = JSON.stringify([first, wrong, linked, again, named, backed].map((r) => r.body)) + ts.logs.join('\n');
      for (const secret of [input.accessKeyId, input.secretAccessKey, PASSPHRASE]) assert.ok(!said.includes(secret));
      assert.ok(!ts.logs.join('\n').includes('张三丰'));
      const gone = await send('DELETE', '/api/cloud');
      assert.equal(gone.body.settings, null);
      for (const [method, path] of [
        ['GET', ''],
        ['PUT', ''],
        ['PATCH', ''],
        ['DELETE', ''],
        ['POST', '/backup'],
        ['POST', '/sync'],
        ['GET', '/backups'],
        ['POST', '/restore'],
        ['POST', '/restore/check'],
      ] as const) {
        const body = method === 'GET' ? undefined : {};
        assert.equal((await call(port, method, `/api/cloud${path}`, body)).status, 401, path);
        assert.equal(
          (await call(port, method, `/api/cloud${path}`, body, { cookie, origin: 'https://evil.example' })).status,
          403,
          path,
        );
      }
    } finally {
      store.deleteWord('zhang san feng', '张三丰');
      await r2.stop();
    }
  });

  test('正文要是 JSON 对象，不能太大；没有的接口是 404', async () => {
    assert.equal(
      (await call(port, 'PATCH', '/api/config', '{"perPage":6}', { cookie, 'content-type': 'text/plain' })).status,
      415,
    );
    for (const body of ['nope', '[]', 'null']) {
      assert.equal((await call(port, 'PATCH', '/api/config', body, { cookie })).status, 400, body);
    }
    assert.equal(
      (await call(port, 'PATCH', '/api/config', JSON.stringify({ separator: 'x'.repeat(70_000) }), { cookie })).status,
      413,
    );
    assert.equal((await call(port, 'GET', '/api/nope', undefined, { cookie })).status, 404);
    assert.equal(ts.config.get().perPage, 5);
  });
});

describe('挡住别的网页', () => {
  let ts: TestServer;
  let port: number;
  let cookie: string;
  before(async () => {
    ts = await startTestServer({ lockout: new Lockout({ maxFailures: 2 }) });
    port = ts.server.port;
    cookie = cookieOf(await call(port, 'POST', '/api/session', { password: PASSWORD }));
  });
  after(() => ts.stop());

  test('Origin 不是自己：带着 cookie 也不行，试密码也不算次数', async () => {
    // 本机别的端口和服务端“同站”，SameSite 挡不住，要靠 Origin
    for (const origin of [
      'https://evil.example',
      `http://127.0.0.1:${port + 1}`,
      `http://localhost:${port}`,
      'null',
      undefined,
    ]) {
      assert.equal(
        (await call(port, 'PATCH', '/api/config', { perPage: 6 }, { cookie, origin })).status,
        403,
        String(origin),
      );
      for (let i = 0; i < 3; i++)
        assert.equal((await call(port, 'POST', '/api/session', { password: 'x' }, { origin })).status, 403);
    }
    assert.equal(ts.config.get().perPage, 5);
    const s = await TestSocket.login(ts.url); // 没被锁
    s.close();
  });

  test('GET 看 Origin 和 Sec-Fetch-Site', async () => {
    const get = async (headers: Record<string, string>) =>
      (await call(port, 'GET', '/api/config', undefined, { cookie, ...headers })).status;
    assert.equal(await get({ 'sec-fetch-site': 'same-origin' }), 200);
    assert.equal(await get({ 'sec-fetch-site': 'same-site' }), 403);
    assert.equal(await get({ 'sec-fetch-site': 'cross-site' }), 403);
    assert.equal(await get({ origin: 'https://evil.example' }), 403);
  });

  test('Host 不是本机地址（DNS 重绑定）：网页、接口、WebSocket 都不给', async () => {
    const host = `evil.example:${port}`;
    for (const path of ['/', '/web/settings.html', '/web/bar.html', '/api/config']) {
      assert.equal((await call(port, 'GET', path, undefined, { cookie, host })).status, 403, path);
    }
    const headers = (h: string | undefined) =>
      ({ headers: h === undefined ? {} : { host: h } }) as Parameters<typeof checkHost>[0];
    for (const h of ['127.0.0.1', '127.0.0.1:1', 'localhost:1', 'LOCALHOST', '[::1]:1'])
      assert.equal(checkHost(headers(h)), null, h);
    for (const h of [
      undefined,
      '',
      '127.0.0.1.evil.example',
      'localhost.evil.example:1',
      '10.0.0.1',
      '[::2]:1',
      'a@127.0.0.1',
    ]) {
      assert.notEqual(checkHost(headers(h)), null, String(h));
    }
  });

  test('网页连不了 WebSocket；客户端不带 Origin，照常能连', async () => {
    const upgrade = (extra: Record<string, string>) =>
      new Promise<number>((ok, fail) => {
        const req = httpRequest({
          host: '127.0.0.1',
          port,
          path: '/',
          headers: {
            connection: 'Upgrade',
            upgrade: 'websocket',
            'sec-websocket-version': '13',
            'sec-websocket-key': 'AAAAAAAAAAAAAAAAAAAAAA==',
            ...extra,
          },
        });
        req.on('response', (res) => {
          res.resume();
          ok(res.statusCode!);
        });
        req.on('upgrade', (_res, socket) => {
          socket.destroy();
          ok(101);
        });
        req.on('error', fail);
        req.end();
      });
    assert.equal(await upgrade({}), 101);
    for (const origin of ['https://evil.example', 'null', `http://127.0.0.1:${port}`])
      assert.equal(await upgrade({ origin }), 401, origin);
    assert.equal(await upgrade({ host: 'evil.example' }), 401);
  });

  test('设置页自己输错太多次也会锁，和客户端登录合在一起算', async () => {
    assert.equal((await call(port, 'POST', '/api/session', { password: 'x' })).status, 401);
    const s = await TestSocket.open(ts.url);
    const r = await s.request({ type: 'hello', version: 2, client: { name: 't' }, password: 'x' });
    assert.equal(r.type === 'hello.err' && r.code, 'locked_out');
    assert.equal((await call(port, 'POST', '/api/session', { password: PASSWORD })).status, 429);
    assert.equal((await call(port, 'GET', '/api/config', undefined, { cookie })).status, 200, '已经登录的不受影响');
  });
});

test('改了密码（服务端没重启），以前的登录作废', async () => {
  const ts = await startTestServer();
  try {
    const { port } = ts.server;
    const cookie = cookieOf(await call(port, 'POST', '/api/session', { password: PASSWORD }));
    assert.equal((await call(port, 'GET', '/api/config', undefined, { cookie })).status, 200);
    setPassword(ts.core.store, 'new-password');
    assert.equal((await call(port, 'GET', '/api/config', undefined, { cookie })).status, 401);
    const again = cookieOf(await call(port, 'POST', '/api/session', { password: 'new-password' }));
    assert.equal((await call(port, 'GET', '/api/config', undefined, { cookie: again })).status, 200);
  } finally {
    await ts.stop();
  }
});

describe('零件', () => {
  test('会话到期作废', () => {
    let t = 1000;
    const s = new WebSessions({ now: () => t });
    const a = s.create();
    assert.ok(s.has(a));
    t += SESSION_TTL_MS;
    assert.ok(!s.has(a));
    assert.ok(!s.has(undefined));
    // 太多了就去掉最早的
    const first = s.create();
    for (let i = 0; i < 50; i++) s.create();
    assert.ok(!s.has(first));
  });

  test('按键的统一写法', () => {
    assert.equal(canonicalKey('M-S-d'), 'M-S-d');
    assert.equal(canonicalKey('S-M-d'), 'M-S-d');
    assert.equal(canonicalKey('M-D'), 'M-S-d');
    assert.equal(canonicalKey('C--'), 'C--');
    assert.equal(canonicalKey('<left>'), '<left>');
    assert.equal(canonicalKey('S-<delete>'), 'S-<delete>');
    for (const bad of ['', 'C-', 'X-a', '<f1>', 'ESC', 'C-你', 'ab']) assert.equal(canonicalKey(bad), null, bad);
  });
});
