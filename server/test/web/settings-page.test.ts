// 设置页在真的浏览器里（server/web/settings.html）：登录、改配置、出错提示，以及别的网页打不进来。
//
// 页面没有编译这一步，模板里写错了不会有人提醒，所以要真的打开点一遍。
// 本机没有 Chrome 时跳过；CI 设 REMOTE_IME_BROWSER_E2E=1，这时缺了算失败。
// 设 REMOTE_IME_SCREENSHOT_DIR 时把浅色、深色的页面截图存到那个目录。

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';

import { DEFAULT_PANEL_APPS, SETTINGS_PATH } from '../../src/net/index.ts';
import { PASSWORD, startTestServer, TestSocket, type TestServer } from '../net/fixtures.ts';
import { Chrome, chromePath } from './chrome.ts';

const required = process.env.REMOTE_IME_BROWSER_E2E === '1';
if (required && !chromePath) throw new Error('找不到 Chrome');

const shotDir = process.env.REMOTE_IME_SCREENSHOT_DIR;

describe('设置页（真的浏览器）', { skip: chromePath ? false : '找不到 Chrome', timeout: 120_000 }, () => {
  let ts: TestServer;
  let base: string;
  let page: Chrome;

  before(async () => {
    if (shotDir) mkdirSync(shotDir, { recursive: true });
    ts = await startTestServer();
    const { store } = ts.core;
    store.putApp({ id: 'com.tencent.xinWeChat', mode: 'last', last: 'zh', name: '微信' });
    store.putApp({ id: 'com.microsoft.VSCode', mode: 'en', last: 'zh', name: 'Code' });
    store.putApp({ id: 'com.apple.finder', mode: 'last', last: null, name: '访达' });
    store.putApp({ id: 'com.example.a-very-long-bundle-identifier.without-a-name', mode: 'last', last: 'en' });
    for (const id of ['zhihu.com', 'mail.example.co.jp', 'zh.wikipedia.org']) store.setSiteLang(id, 'zh');
    base = `http://127.0.0.1:${ts.server.port}`;
    page = await Chrome.launch();
  });
  after(async () => {
    await page?.close();
    await ts?.stop();
  });

  const row = (label: string) => `[role=group][aria-label="${label}"]`;
  const field = (label: string) => `${row(label)} input`;
  const textOf = (selector: string) => `document.querySelector(${JSON.stringify(selector)})?.innerText`;
  // 等到要点的东西出现再点：配置推给客户端时，页面自己可能还没收到保存的回应、还没画出“恢复默认”
  const click = async (selector: string, text = '') => {
    const target = `[...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.innerText.includes(${JSON.stringify(text)}))`;
    await page.waitFor(`!!${target}`);
    await page.eval(`${target}.click()`);
  };
  const saved = (label: string) => page.waitFor(`${textOf(row(label))}.includes('已保存')`);
  async function shots(name: string): Promise<void> {
    if (!shotDir) return;
    await page.screenshot(join(shotDir, `${name}-light.png`));
    await page.screenshot(join(shotDir, `${name}-dark.png`), { dark: true });
  }

  test('先登录：密码不对说清楚，对了进配置页；页面里的脚本读不到会话 cookie', async () => {
    await page.goto(`${base}${SETTINGS_PATH}`);
    await page.waitFor(`!!document.querySelector('input[type=password]')`);
    await shots('login');
    await page.fill('input[type=password]', 'wrong');
    await page.waitFor(`${textOf('.error')} === '密码不对'`);
    await page.fill('input[type=password]', PASSWORD);
    await page.waitFor(`${textOf('main')}?.includes('词与词之间的分隔符')`);
    assert.equal(await page.eval('document.cookie'), '');
    // 刷新不用重新登录
    await page.goto('about:blank');
    await page.goto(`${base}${SETTINGS_PATH}`);
    await page.waitFor(`!!document.querySelector('main')`);
    await shots('config');
  });

  test('每种控件都能改，改完马上存、推给连着的客户端', async () => {
    const s = await TestSocket.login(ts.url);
    const pushed = async () => {
      const m = await s.next();
      assert.ok(m.type === 'config');
      return m.config;
    };

    await click(field('中英文之间自动加空格'));
    assert.equal((await pushed()).autoSpace, false);
    await saved('中英文之间自动加空格');
    await click(field('打中文时出候选'));
    assert.equal((await pushed()).chineseCandidates, false);
    await saved('打中文时出候选');
    await click(field('候选里带 emoji'));
    assert.equal((await pushed()).emojiCandidates, false);
    await saved('候选里带 emoji');
    await click(field('打英文时出候选'));
    assert.equal((await pushed()).englishCandidates, false);
    await saved('打英文时出候选');

    await click(`${row('候选条方向')} button`, '竖排');
    assert.equal((await pushed()).barOrientation, 'vertical');
    await click(`${row('候选条的皮肤')} button`, '简洁');
    assert.equal((await pushed()).barSkin, 'plain');

    await click(`${row('打了就提交整段的标点')} button`, '；');
    assert.deepEqual((await pushed()).endPunct, ['。', '？', '！', '……', '；']);

    await page.fill(field('词与词之间的分隔符'), '·');
    assert.equal((await pushed()).separator, '·');

    await page.fill(field('锁定的词两边的符号'), '〔〕');
    assert.deepEqual((await pushed()).lockMarks, ['〔', '〕']);
    await page.waitFor(`${textOf(row('锁定的词两边的符号'))}.includes('今天·天气〔很好〕')`);

    await page.fill(field('每页候选数'), '7');
    assert.equal((await pushed()).perPage, 7);

    await page.fill(field('连按两次取消整段的间隔'), '0.8'); // 显示秒，存毫秒
    assert.equal((await pushed()).doubleCancelMs, 800);

    await page.fill(field('停下打字多久出候选'), '0.3');
    assert.equal((await pushed()).candidateDelayMs, 300);

    await page.fill(field('提交整段'), 'RET  C-j');
    assert.deepEqual((await pushed()).keymap.commit, ['RET', 'C-j']);
    s.close();
  });

  test('应用：设过或切换过的直接列出来，其余收着；改了马上存；删掉就不见了', async () => {
    const { store } = ts.core;
    const s = await TestSocket.login(ts.url);
    await s.request({ type: 'app.focus', app: 'com.tencent.xinWeChat' });
    assert.equal(await page.eval(`${textOf(row('微信'))}.includes('com.tencent.xinWeChat · 上次是中文')`), true);
    await click(`${row('微信')} button`, '英文');
    assert.deepEqual(await s.next(), { type: 'app.lang', app: 'com.tencent.xinWeChat', lang: 'en' });
    await saved('微信');
    await page.waitFor(`document.querySelector('${row('微信')} [aria-pressed=true]').innerText === '英文'`);
    s.close();

    assert.equal(await page.eval(`document.querySelector('section[aria-label="应用"] summary').innerText`), '没切换过的 2 个应用');
    await page.eval(`document.querySelector('section[aria-label="应用"] details').open = true`);
    await click(`${row('访达')} button`, '中文');
    await saved('访达');
    assert.equal(store.app('com.apple.finder')?.mode, 'zh');
    assert.equal(await page.eval(`!!document.querySelector('${`details ${row('访达')}`}')`), true, '改完不从眼前跳走');
    await click(`${row('Code')} button`, '删除');
    await page.waitFor(`!document.querySelector('${row('Code')}')`);
    assert.equal(store.app('com.microsoft.VSCode'), undefined);
  });

  test('网站：改、删一个、点两下全部删除', async () => {
    const { store } = ts.core;
    const section = 'section[aria-label="网站"]';
    await click(`${row('zhihu.com')} button`, '英文');
    await saved('zhihu.com');
    assert.equal(store.site('zhihu.com')?.mode, 'en');
    await click(`${row('zh.wikipedia.org')} button`, '删除');
    await page.waitFor(`!document.querySelector('${row('zh.wikipedia.org')}')`);
    assert.deepEqual(store.sites().map((s) => s.id), ['mail.example.co.jp', 'zhihu.com']);
    await shots('sites');
    await click(`${section} .actions button`, '全部删除');
    assert.equal(store.sites().length, 2, '还要再点一下');
    await click(`${section} .actions button`, '不删了');
    await click(`${section} .actions button`, '全部删除');
    await click(`${section} .actions button`, '删掉全部 2 个');
    await page.waitFor(`${textOf(section)}.includes('还没有记下网站')`);
    assert.deepEqual(store.sites(), []);
  });

  test('终端：移除自带的，从用过的应用里加，恢复默认', async () => {
    const list = () => ts.config.get().panelApps;
    await click(`${row('Warp')} button`, '移除');
    await page.waitFor(`!document.querySelector('${row('Warp')}')`);
    assert.ok(!list().includes('dev.warp.Warp-Stable'));
    const add = row('加一个终端');
    const options = await page.eval(`[...document.querySelectorAll('${add} option')].map((o) => o.innerText)`);
    assert.ok(options.includes('Warp') && options.includes('微信') && !options.includes('Ghostty'), options.join());
    await page.eval(`(() => { const e = document.querySelector('${add} select'); e.value = 'com.tencent.xinWeChat'; e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await page.waitFor(`!document.querySelector('${add} button:last-child').disabled`);
    await click(`${add} button`, '添加');
    await page.waitFor(`!!document.querySelector('section[aria-label="终端"] ${row('微信')}')`);
    assert.equal(list().at(-1), 'com.tencent.xinWeChat');
    await saved('加一个终端');
    await shots('apps');
    await click(`${add} button`, '恢复默认');
    await page.waitFor(`!document.querySelector('section[aria-label="终端"] ${row('微信')}')`);
    assert.deepEqual(list(), DEFAULT_PANEL_APPS);
  });

  test('恢复默认', async () => {
    await click(`${row('每页候选数')} button`, '恢复默认');
    await page.waitFor(`document.querySelector(${JSON.stringify(field('每页候选数'))}).value === '5'`);
    assert.equal(ts.config.get().perPage, 5);
    assert.equal(await page.eval(`${textOf(row('每页候选数'))}.includes('恢复默认')`), false);
  });

  test('填得不对：旁边写原因，不保存；改对了提示就没了', async () => {
    await page.fill(field('每页候选数'), '99');
    await page.waitFor(`${textOf(`${row('每页候选数')} .error`)} === '要填 5 到 9 之间的数'`);
    await page.fill(field('右移一个字'), 'M-b');
    await page.waitFor(`${textOf(`${row('右移一个字')} .error`)} === '这个键已经用在“左移到词首”上了'`);
    await page.fill(field('左移一个字'), 'b');
    await page.waitFor(`${textOf(`${row('左移一个字')} .error`)}?.includes('要用来打字')`);
    assert.equal(ts.config.get().perPage, 5);
    assert.deepEqual(ts.config.get().keymap.right, ['M-f', '<right>']);
    await shots('errors');
    await page.fill(field('每页候选数'), '6');
    await saved('每页候选数');
    assert.equal(await page.eval(`!!document.querySelector(${JSON.stringify(`${row('每页候选数')} .error`)})`), false);
  });

  test('宽窗口、窄窗口里都不横向溢出，说明和控件不重叠，出错提示也不顶歪', async () => {
    await page.fill(field('每页候选数'), '99'); // 带着一条出错提示一起量
    await page.waitFor(`!!document.querySelector(${JSON.stringify(`${row('每页候选数')} .error`)})`);
    await page.eval(`document.querySelectorAll('details').forEach((d) => { d.open = true; })`);
    for (const width of [1200, 860, 390]) {
      await page.resize(width);
      const problems = await page.eval(`(() => {
        const out = [];
        const box = (e) => e.getBoundingClientRect();
        if (document.documentElement.scrollWidth > innerWidth) out.push('页面比窗口宽');
        for (const r of document.querySelectorAll('.row')) {
          const name = r.getAttribute('aria-label');
          const [card, about, control] = [r.parentElement, r.querySelector('.about'), r.querySelector('.control')].map(box);
          if (control.left < card.left || control.right > card.right || about.right > card.right) out.push(name + '：超出卡片');
          if (about.right > control.left && about.bottom > control.top) out.push(name + '：说明和控件重叠');
          if (about.width < 180) out.push(name + '：说明太窄');
          for (const c of r.querySelectorAll('.control > *')) if (box(c).height > 70) out.push(name + '：控件被挤成好几行');
        }
        return out;
      })()`);
      assert.deepEqual(problems, [], `宽 ${width}`);
    }
    await page.fill(field('每页候选数'), '6');
  });

  test('在别处改了配置，切回来就是新的', async () => {
    ts.config.set({ separator: '/' });
    await page.eval(`document.dispatchEvent(new Event('visibilitychange'))`);
    await page.waitFor(`document.querySelector(${JSON.stringify(field('词与词之间的分隔符'))}).value === '/'`);
  });

  test('更新了代码、服务端还没重启：写明要重启，不是一片空白', async () => {
    const reload = async () => {
      await page.goto('about:blank');
      await page.goto(`${base}${SETTINGS_PATH}`);
    };
    const block = (urls: string[]) => page.send('Network.setBlockedURLs', { urls });
    await page.send('Network.enable');
    await block(['*/settings/apps.js']); // 旧服务端的名单里没有新文件
    await reload();
    await page.waitFor(`getComputedStyle(document.querySelector('.stuck')).visibility === 'visible'`);
    await block([]);
    // 正常打开时没有这一句
    await reload();
    await page.waitFor(`!!document.querySelector('main')`);
    assert.equal(await page.eval(`!!document.querySelector('.stuck')`), false);
    // 文件都在、接口没有
    await page.eval(`(() => { const real = window.fetch; window.fetch = (p, o) => p === '/api/sites' ? Promise.resolve(new Response('{"error":"没有这个接口"}', { status: 404 })) : real(p, o); })()`);
    await page.eval(`document.dispatchEvent(new Event('visibilitychange'))`);
    await page.waitFor(`${textOf('.error')}?.includes('服务端还是旧的')`);
  });

  test('别的网页（本机另一个端口）带着 cookie 也读不到、改不了、连不上', async () => {
    const other = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<p>别的网页</p>'));
    await new Promise<void>((ok) => other.listen(0, '127.0.0.1', ok));
    try {
      ts.logs.length = 0;
      const before = structuredClone(ts.config.get());
      await page.goto(`http://127.0.0.1:${(other.address() as AddressInfo).port}/`);
      const result = await page.eval(`(async () => {
        const base = ${JSON.stringify(base)};
        const attempt = (path, init) => fetch(base + path, { credentials: 'include', ...init }).then((r) => r.type, () => 'blocked');
        const ws = new WebSocket(base.replace('http', 'ws'));
        const socket = await new Promise((ok) => { ws.onopen = () => ok('open'); ws.onerror = () => ok('blocked'); });
        return {
          read: await attempt('/api/config'),
          write: await attempt('/api/config', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{"perPage":9}' }),
          // 不用预检的“简单请求”，浏览器会真的发出去，靠服务端拒绝
          guess: await attempt('/api/session', { method: 'POST', mode: 'no-cors', body: '{"password":"x"}' }),
          socket,
        };
      })()`);
      assert.deepEqual(result, { read: 'blocked', write: 'blocked', guess: 'opaque', socket: 'blocked' });
      assert.deepEqual(ts.config.get(), before);
      assert.deepEqual(ts.logs, [], '试密码没有走到核对密码那一步');
    } finally {
      other.closeAllConnections();
      other.close();
    }
  });

  test('退出登录后回到登录框；全程没有脚本错误、没有被安全策略拦下的东西', async () => {
    page.errors.splice(0, page.errors.length, ...page.errors.filter((e) => !e.includes('CORS'))); // 上一个测试故意惹出来的
    await page.goto(`${base}${SETTINGS_PATH}`);
    await page.waitFor(`!!document.querySelector('header button')`);
    await click('header button', '退出登录');
    await page.waitFor(`!!document.querySelector('input[type=password]')`);
    assert.deepEqual(page.errors, []);
  });
});
