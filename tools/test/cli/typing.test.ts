// 远程打字走完一整趟：真的 Chrome 里的网页收键 → 服务端转发 → 命令行客户端接收、打成汉字。
// 没有 Chrome 时跳过；CI 设 REMOTE_IME_BROWSER_E2E=1，这时缺了算失败。
// 设 REMOTE_IME_SCREENSHOT_DIR 时把页面截图存到那个目录。

import type { TestServer } from '../../../server/test/net/fixtures.ts';

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';

import { TYPING_PATH } from '../../../server/src/net/index.ts';
import { PASSWORD, startTestServer, TestSocket, until } from '../../../server/test/net/fixtures.ts';
import { Chrome, chromePath } from '../../../server/test/web/chrome.ts';
import { ImeClient } from '../../src/cli/client.ts';

if (process.env.REMOTE_IME_BROWSER_E2E === '1' && !chromePath) throw new Error('找不到 Chrome');
const shotDir = process.env.REMOTE_IME_SCREENSHOT_DIR;

const BOX = 'document.querySelector("[role=application]")';
const boxSays = (text: string) => `${BOX}?.innerText.includes(${JSON.stringify(text)})`;

describe(
  '远程打字（真的浏览器 → 命令行客户端）',
  { skip: chromePath ? false : '找不到 Chrome', timeout: 60_000 },
  () => {
    let ts: TestServer;
    let page: Chrome;
    const clients: ImeClient[] = [];

    /** 一台会接收的设备。 */
    async function receiver(name: string): Promise<ImeClient> {
      const c = new ImeClient({
        url: ts.url,
        password: PASSWORD,
        receive: { id: name, name },
        reconnect: { minMs: 50, maxMs: 200 },
      });
      clients.push(c);
      c.connect();
      await until(() => c.link === 'online');
      return c;
    }

    before(async () => {
      if (shotDir) mkdirSync(shotDir, { recursive: true });
      ts = await startTestServer();
      page = await Chrome.launch();
    });
    after(async () => {
      for (const c of clients) c.stop();
      await page?.close();
      await ts?.stop();
    });

    /** 像人一样按一个键：code 是位置，key 是字符。mods：Alt 1、Ctrl 2、Meta 4、Shift 8。 */
    async function press(code: string, key: string, modifiers = 0): Promise<void> {
      for (const type of ['rawKeyDown', 'keyUp'])
        await page.send('Input.dispatchKeyEvent', { type, code, key, modifiers });
    }
    const type = async (letters: string) => {
      for (const ch of letters) await press(`Key${ch.toUpperCase()}`, ch);
    };
    const clickBox = () => page.mouse(BOX);
    const clickAway = () => page.mouse('document.querySelector("h1")');
    const shot = async (name: string) => {
      if (!shotDir) return;
      await page.screenshot(join(shotDir, `typing-${name}-light.png`), { width: 480 });
      await page.screenshot(join(shotDir, `typing-${name}-dark.png`), { width: 480, dark: true });
    };

    test('登录、选设备、点进框里打字，离开时照显示的上屏', async () => {
      await page.goto(`http://127.0.0.1:${ts.server.port}${TYPING_PATH}`);
      await page.waitFor(`!!document.querySelector('input[type=password]')`);
      await page.fill('input[type=password]', PASSWORD);
      await page.waitFor(boxSays('先选一台设备'));
      await shot('none');

      const c = await receiver('测试手机');
      await page.waitFor(boxSays('点这里开始打字'));
      await shot('idle');
      await clickBox();
      await page.waitFor(boxSays('正在打字，字显示在 测试手机 上'));
      await until(() => c.receivingFrom !== null);
      await shot('on');

      await type('nihk');
      await until(() => c.seg?.state.text === '你好');
      // ⌘ 和 ⌥ 都能移词；⌘← 不会让浏览器后退；框里始终不显示打的字
      await press('KeyB', '∫', 1);
      await until(() => c.seg?.state.cursor === 0);
      await press('KeyF', 'f', 4);
      await until(() => c.seg?.state.cursor === 2);
      await press('ArrowLeft', 'ArrowLeft', 4);
      assert.ok(!(await page.eval('document.body.innerText')).includes('你好'));
      await press('KeyV', 'v', 4);
      await page.waitFor(`document.querySelector('[role=status]').innerText.includes('粘贴还送不过去')`);
      await press('Enter', 'Enter');
      await until(() => c.doc === '你好');

      // 单按 Shift 切成英文，再切回来
      await press('ShiftLeft', 'Shift');
      await until(() => c.mode === 'en');
      await type('ok');
      await press('ShiftLeft', 'Shift');
      await until(() => c.doc === '你好ok' && c.mode === 'zh');

      // 打了一半点别的地方：上屏，对方不再接收
      await type('xi');
      await clickAway();
      await until(() => c.doc.startsWith('你好ok') && c.doc.length > 4 && c.seg === null);
      assert.equal(c.receivingFrom, null);
      const { doc } = c;
      await type('wo');
      await new Promise((ok) => setTimeout(ok, 100));
      assert.equal(c.doc, doc);
      assert.deepEqual(page.errors, []);
    });

    test('紧接着打的数字是数字，停一下再按是选候选：按电脑上的间隔算', async () => {
      const c = clients[0]!;
      await clickBox();
      await page.waitFor(boxSays('正在打字'));
      await type('ni');
      await until(() => c.idle && !!c.candidates);
      await new Promise((ok) => setTimeout(ok, 350));
      await press('Digit1', '1');
      await until(() => c.seg?.state.text === '你好');
      // 连按两次 Esc 取消整段
      await press('Escape', 'Escape');
      await press('Escape', 'Escape');
      await until(() => c.seg === null);
      await clickAway();
    });

    test('设备断开：框变灰、不收键，段留着，连上接着打', async () => {
      const c = clients[0]!;
      const before = c.doc;
      await clickBox();
      await page.waitFor(boxSays('正在打字'));
      await type('ni');
      await until(() => c.idle && c.seg?.state.text === '你');
      const link = c as unknown as { goOffline(why: string): void; connect(): void };
      const { connect } = link;
      let retried = false;
      link.connect = () => void (retried = true); // 先不让它重连
      link.goOffline('测试');
      await page.waitFor(boxSays('测试手机 不在线'));
      await shot('offline');
      await type('x');
      await until(() => retried);
      link.connect = connect;
      c.connect();
      await page.waitFor(boxSays('正在打字'));
      await type('hk');
      await until(() => c.idle && c.seg?.state.text === '你好');
      await press('Enter', 'Enter');
      await until(() => c.doc === `${before}你好`);
      await clickAway();
    });

    test('下拉框：不能接收的是灰的，开着时不重排；选了另一台，键就到另一台', async () => {
      const other = new ImeClient({ url: ts.url, password: PASSWORD });
      clients.push(other);
      other.connect();
      await until(() => other.link === 'online');
      const second = await receiver('另一台');
      const options = `[...document.querySelectorAll('[role=option]')].filter((e) => e.checkVisibility())`;
      const names = `${options}.map((e) => e.innerText.split('\\n')[0].replace(/(在线|不在线|还不能接收)$/, ''))`;
      await page.mouse(`document.querySelector('[role=combobox]')`);
      const first = await page.waitFor(`((all) => all.length === 3 && all)(${names})`);
      if (shotDir) {
        // shot 要改窗口大小，下拉框会收起来，所以直接截现在的画面
        const { data } = await page.send('Page.captureScreenshot');
        writeFileSync(join(shotDir, 'typing-list.png'), Buffer.from(data, 'base64'));
      }
      assert.equal(first[0], '另一台');
      assert.match(first[1], /^命令行客户端（/);
      assert.equal(await page.eval(`${options}[1].getAttribute('aria-disabled')`), 'true');
      // 第一台重连：服务端那边它到了最前面，开着的下拉框不动
      clients[0]!.stop();
      await page.waitFor(`${options}[2].innerText.includes('不在线')`);
      const again = await receiver('测试手机');
      await page.waitFor(`!${options}[2].innerText.includes('不在线')`);
      assert.deepEqual(await page.eval(names), first);
      await page.mouse(`${options}[0]`);
      await page.waitFor(`!${options}.length`);
      await clickBox();
      await page.waitFor(boxSays('字显示在 另一台 上'));
      await type('ni');
      await until(() => second.seg?.state.text === '你');
      assert.equal(again.seg, null);
      assert.deepEqual(page.errors, []);
    });

    test('macOS 客户端接管了：写明白，单按 Shift 归它认，没接管时照旧', async () => {
      const c = clients.find((x) => x.receivingFrom !== null)!;
      await press('Enter', 'Enter');
      await until(() => c.seg === null);
      const mac = await TestSocket.open(ts.url);
      await mac.request({ type: 'hello', version: 2, client: { name: 'macos', capture: true }, password: PASSWORD });
      const start = await mac.next();
      assert.equal(start.type, 'typing.start');
      await mac.request({ type: 'typing.capture', on: true });
      await page.waitFor(`document.body.innerText.includes('按键由 macOS 客户端接管')`);
      // 客户端的提示浮在框下面 10 到 34 点（HintPanel.pinGap），网页在那里不放字
      const gap = `(() => {
        const box = document.querySelector('#typing-box').getBoundingClientRect();
        const texts = [...document.querySelectorAll('main p')].map((p) => p.getBoundingClientRect().top);
        return Math.min(...texts.filter((top) => top > box.top)) - box.bottom;
      })()`;
      assert.equal(await page.eval(gap), 44);
      await shot('captured');
      const { mode } = c;
      await press('ShiftLeft', 'Shift'); // 中间的字母被截走了，网页看着像单按
      await mac.request({ type: 'typing.key', key: 'C-\\', at: 1 });
      await until(() => c.mode !== mode);
      await mac.request({ type: 'typing.key', key: 'C-\\', at: 2 });
      await until(() => c.mode === mode);
      mac.close();
      await page.waitFor(`document.body.innerText.includes('⌘N 归浏览器')`);
    });

    test('另一个网页点进去了：这边写明白，再点一下换回来', async () => {
      const second = clients.find((c) => c.receivingFrom !== null)!;
      const takeover = `(async () => {
      const ws = new WebSocket(location.origin.replace('http', 'ws') + '/api/typing');
      await new Promise((ok) => (ws.onopen = ok));
      ws.send('{"type":"focus"}');
      globalThis.another = ws;
    })()`;
      await page.eval(takeover);
      await page.waitFor(boxSays('另一个网页正在用'));
      await until(() => second.seg === null); // 换人时打了一半的上屏
      const { doc } = second;
      await type('ni');
      await clickBox();
      await page.waitFor(boxSays('正在打字'));
      await type('wo');
      await until(() => second.seg?.state.text === '我');
      assert.equal(second.doc, doc);
      await page.eval('globalThis.another.close()');
    });
  },
);
