// 候选条页面在真的浏览器里（server/web/bar.html）：换皮肤、给阴影留的空白、移动高亮时不挪动。
// macOS 客户端里用的是 WebKit，那边另有测试（clients/macos/Tests/RemoteImeUITests）；这里量的是样式本身。
//
// 本机没有 Chrome 时跳过；CI 设 REMOTE_IME_BROWSER_E2E=1，这时缺了算失败。
// 设 REMOTE_IME_SCREENSHOT_DIR 时把每套皮肤的浅色、深色截图存到那个目录。

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';

import { BAR_SKINS, serveWeb } from '../../src/net/index.ts';
import { startTestServer, type TestServer } from '../net/fixtures.ts';
import { Chrome, chromePath } from './chrome.ts';

if (process.env.REMOTE_IME_BROWSER_E2E === '1' && !chromePath) throw new Error('找不到 Chrome');
const shotDir = process.env.REMOTE_IME_SCREENSHOT_DIR;

describe('候选条页面（真的浏览器）', { skip: chromePath ? false : '找不到 Chrome', timeout: 120_000 }, () => {
  let ts: TestServer;
  let page: Chrome;

  async function open(url: string): Promise<void> {
    await page.goto(url);
    // 浏览器里没有外壳：装一个假的，记下页面回报的消息
    await page.eval(`window.msgs = []; window.webkit = { messageHandlers: { remoteIme: { postMessage: (m) => { msgs.push(m); } } } }; 1`);
  }

  before(async () => {
    if (shotDir) mkdirSync(shotDir, { recursive: true });
    ts = await startTestServer();
    page = await Chrome.launch();
    await open(`http://127.0.0.1:${ts.server.port}/web/bar.html`);
  });
  after(async () => {
    await page?.close();
    await ts?.stop();
  });

  const items = ['实时', 'internal', '是', '时', '☕'].map((text) => ({ text }));
  const segment = { units: [{ text: '我们' }, { text: '实时', locked: true }], cursor: 2 };
  /** 画一次，返回回报的大小，和候选条、每个候选的位置。 */
  const draw = (p: object, highlight = -1): Promise<{
    size: { w: number; h: number; margin: number };
    box: number[];
    cands: number[][];
    radius: string;
  }> => page.eval(`(() => {
    remoteIme.render(${JSON.stringify({ candidates: { items, page: 0, pages: 3, highlight }, ...p })});
    const rect = (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; };
    const box = document.querySelector('.box');
    return {
      size: msgs.findLast((m) => m.type === 'size'),
      box: rect(box),
      cands: [...document.querySelectorAll('.cand')].map(rect),
      radius: getComputedStyle(box).borderTopLeftRadius,
    };
  })()`);

  test('每套皮肤四边都留了空白，阴影伸不出去；不给皮肤（旧客户端）时不留', async () => {
    for (const skin of BAR_SKINS) {
      const { size, box } = await draw({ skin });
      assert.ok(size.margin > 0, skin);
      assert.deepEqual(box.slice(0, 2), [size.margin, size.margin], skin);
      assert.ok(Math.abs(size.w - box[2]! - size.margin * 2) <= 1 && Math.abs(size.h - box[3]! - size.margin * 2) <= 1, skin);
      const reach = await page.eval(`(() => {
        // 计算后的样子：颜色在前，后面是 x y 模糊 扩散，可能有 inset
        const shadows = getComputedStyle(document.querySelector('.box')).boxShadow.split(/,(?![^(]*\\))/);
        return Math.max(...shadows.filter((s) => !s.includes('inset')).map((s) => {
          const [x, y, blur, spread] = s.match(/-?[\\d.]+px/g).map(parseFloat);
          return Math.max(Math.abs(x), Math.abs(y)) + blur + spread;
        }));
      })()`);
      assert.ok(reach > 0 && reach <= size.margin, `${skin}：阴影伸出 ${reach}`);
    }
    const old = await draw({});
    assert.equal(old.size.margin, 0);
    assert.equal(old.box[0], 1);
  });

  test('换皮肤马上生效，不认识的名字用简洁的', async () => {
    const macos = await draw({ skin: 'macos' });
    const plain = await draw({ skin: 'plain' });
    assert.equal(macos.radius, '15px');
    assert.equal(plain.radius, '8px');
    assert.equal((await draw({ skin: 'nope' })).radius, '8px');
    assert.equal((await draw({ skin: 'macos' })).radius, '15px');
  });

  test('macOS 皮肤：一行高 30；移动高亮时大小和位置都不变，英文加粗也不挤后面的', async () => {
    const none = await draw({ skin: 'macos' });
    assert.equal(none.box[3], 30);
    for (let i = 0; i < items.length; i++) {
      const d = await draw({ skin: 'macos' }, i);
      assert.deepEqual([d.size.w, d.size.h, d.box, d.cands], [none.size.w, none.size.h, none.box, none.cands], `高亮第 ${i + 1} 个`);
    }
  });

  test('皮肤的文件取不到时用简洁的，不会是光秃秃的字；取得到了自己换回来', async () => {
    // 2026-12-23 真机遇到：没重启的旧服务端发出了新页面，却不认识皮肤文件，回 404
    let missing = true;
    const proxy = createServer((req, res) => {
      if (missing && req.url!.startsWith('/web/skins/')) return void res.writeHead(404, { 'content-type': 'text/plain' }).end('没有这个页面\n');
      void serveWeb(req, res);
    });
    await new Promise<void>((ok) => proxy.listen(0, '127.0.0.1', ok));
    try {
      await open(`http://127.0.0.1:${(proxy.address() as AddressInfo).port}/web/bar.html`);
      const bare = await draw({ skin: 'macos' });
      assert.equal(bare.radius, '8px');
      assert.equal(bare.size.margin, 16);
      missing = false;
      await page.waitFor(`(remoteIme.render(${JSON.stringify({ candidates: { items, page: 0, pages: 3, highlight: -1 }, skin: 'macos' })}), getComputedStyle(document.querySelector('.box')).borderTopLeftRadius === '15px')`);
      assert.equal((await draw({ skin: 'plain' })).radius, '8px');
    } finally {
      proxy.closeAllConnections();
      proxy.close();
      await open(`http://127.0.0.1:${ts.server.port}/web/bar.html`);
    }
  });

  test('终端里的段、竖排都画得出来，没有报错', async () => {
    for (const skin of BAR_SKINS) {
      for (const [name, p] of Object.entries({ bar: {}, terminal: { segment }, vertical: { orientation: 'vertical' } })) {
        assert.equal((await draw({ skin, ...p }, 0)).cands.length, items.length);
        if (!shotDir) continue;
        await page.screenshot(join(shotDir, `bar-${skin}-${name}-light.png`), { width: 420 });
        await page.screenshot(join(shotDir, `bar-${skin}-${name}-dark.png`), { width: 420, dark: true });
      }
    }
    await page.eval(`remoteIme.render(${JSON.stringify({ candidates: null, segment, skin: 'macos' })})`);
    assert.equal(await page.eval(`document.querySelector('.box').getBoundingClientRect().height`), 30);
    assert.deepEqual(page.errors, []);
  });
});
