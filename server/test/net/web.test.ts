// 网页（server/src/net/web.ts）和候选条的画法（server/web/bar-render.js）。

import type { AddressInfo } from 'node:net';

import type * as Web from '../../src/net/web.ts';

import type { TestServer } from './fixtures.ts';

import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { BAR_SKINS, BAR_VERSION, SETTINGS_PATH, WEB_FILES, WEB_PREFIX } from '../../src/net/index.ts';
import { barHtml, escapeHtml, segmentHtml } from '../../web/bar-render.js';

import { startTestServer } from './fixtures.ts';

describe('网页', () => {
  let ts: TestServer;
  let base: string;
  before(async () => {
    ts = await startTestServer();
    base = `http://127.0.0.1:${ts.server.port}`;
  });
  after(async () => {
    await ts.stop();
  });

  test('候选条页面和它的脚本', async () => {
    const page = await fetch(`${base}/web/bar.html`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type') ?? '', /^text\/html/);
    assert.equal(page.headers.get('cache-control'), 'no-cache');
    const html = await page.text();
    assert.match(html, /import \{ barHtml, segmentHtml \} from '\.\/bar-render\.js'/);
    assert.match(html, /window\.remoteIme = /);

    const js = await fetch(`${base}/web/bar-render.js`);
    assert.equal(js.status, 200);
    assert.match(js.headers.get('content-type') ?? '', /^text\/javascript/);
    assert.match(await js.text(), /export function barHtml/);

    const head = await fetch(`${base}/web/bar.html`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
  });

  test('设置页：每个文件都取得到，页面带内容安全策略，页面引用的文件都在白名单里', async () => {
    for (const [name, { type }] of Object.entries(WEB_FILES)) {
      const r = await fetch(`${base}${WEB_PREFIX}${name}`);
      assert.equal(r.status, 200, name);
      assert.equal(r.headers.get('content-type'), type, name);
      const text = await r.text();
      if (name.startsWith('vendor/')) continue;
      // import 和 src、href 都是相对路径，指到的文件服务端都给；不引用外面的脚本，断网也能用
      for (const [, ref] of text.matchAll(/(?:from |<script[^>]* src=|<link[^>]* href=)['"]([^'"]+)['"]/g)) {
        if (ref!.startsWith('data:')) continue;
        const target = new URL(ref!, `http://x${WEB_PREFIX}${name}`);
        assert.equal(target.host, 'x', `${name} 引用了外面的 ${ref}`);
        assert.ok(target.pathname.slice(WEB_PREFIX.length) in WEB_FILES, `${name} 引用的 ${ref} 不在白名单里`);
      }
    }
    const page = await fetch(`${base}${SETTINGS_PATH}`);
    const csp = page.headers.get('content-security-policy') ?? '';
    assert.match(csp, /script-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(await (await fetch(`${base}/web/vendor/preact-htm.js`)).text(), /as html,/);
  });

  test('每套皮肤：有样式文件，候选条页面加载它，设置页里选得到', async () => {
    const bar = await (await fetch(`${base}/web/bar.html`)).text();
    const settings = await (await fetch(`${base}/web/settings/config.js`)).text();
    for (const skin of BAR_SKINS) {
      // “简洁”写在页面里，别的皮肤没加载到时用它兜底
      if (skin === 'plain') assert.ok(bar.includes('<style data-skin="plain">'));
      else {
        assert.ok(`skins/${skin}.css` in WEB_FILES, skin);
        // 玻璃皮肤还写着叠在哪套上面
        assert.match(
          bar,
          new RegExp(
            `<link rel="stylesheet" href="skins/${skin}\\.css" data-skin="${skin}"( data-glass-over="macos")?>`,
          ),
          skin,
        );
      }
      assert.ok(settings.includes(`['${skin}', '`), skin);
    }
    assert.equal(bar.match(/data-skin="/g)?.length, BAR_SKINS.length);
  });

  test('候选条的文件启动时读好，更新代码后没重启的服务端照发旧的一套；内容变了版本就变', async () => {
    // 复制一份服务端来改，不动仓库里的文件
    const dir = mkdtempSync(join(tmpdir(), 'remote-ime-web-'));
    const root = fileURLToPath(new URL('../../', import.meta.url));
    const copy = async (name: string, edit = false): Promise<typeof Web> => {
      const to = join(dir, name);
      for (const d of ['src', 'web']) cpSync(join(root, d), join(to, d), { recursive: true });
      cpSync(join(root, 'package.json'), join(to, 'package.json'));
      symlinkSync(join(root, 'node_modules'), join(to, 'node_modules'));
      if (edit) writeFileSync(join(to, 'web/skins/macos.css'), '/* 新版 */');
      return import(pathToFileURL(join(to, 'src/net/web.ts')).href);
    };
    const old = await copy('old');
    const http = createServer((req, res) => void old.serveWeb(req, res));
    try {
      assert.equal(old.BAR_VERSION, BAR_VERSION);
      assert.match(BAR_VERSION, /^[0-9a-f]{12}$/);
      assert.notEqual((await copy('new', true)).BAR_VERSION, BAR_VERSION);

      await new Promise<void>((ok) => http.listen(0, '127.0.0.1', ok));
      const at = `http://127.0.0.1:${(http.address() as AddressInfo).port}/web`;
      const get = async (name: string) => (await fetch(`${at}/${name}`)).text();
      const before = [await get('bar.html'), await get('skins/macos.css')];
      for (const f of ['bar.html', 'skins/macos.css']) writeFileSync(join(dir, 'old/web', f), '新版');
      assert.deepEqual([await get('bar.html'), await get('skins/macos.css')], before);
    } finally {
      http.closeAllConnections();
      http.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('只提供白名单里的文件', async () => {
    for (const p of [
      '/web/',
      '/web/settings/',
      '/web/settings/nope.js',
      '/web/skins/nope.css',
      '/web/vendor/package.json',
      '/web/README.md',
      '/web/bar-render.d.ts',
      '/web/../package.json',
      '/web/%2e%2e/package.json',
      '/web/nope.html',
    ]) {
      const r = await fetch(`${base}${p}`);
      // 路径里的 ../ 会被 fetch 规范化掉，变成 /package.json，那时回的是一行字，也不是文件内容
      assert.ok(r.status === 404 || !(await r.text()).includes('"name"'), p);
    }
    assert.equal((await fetch(`${base}/web/nope.html`)).status, 404);
    assert.equal((await fetch(`${base}/web/bar.html`, { method: 'POST' })).status, 405);
    // 别的路径照旧回一行字
    const root = await fetch(`${base}/`);
    assert.match(await root.text(), /remote-ime .*WebSocket 协议版本 2/);
  });
});

describe('候选条的画法', () => {
  const bar = (n: number, highlight = 0, page = 0, pages = 1) => ({
    items: Array.from({ length: n }, (_, i) => ({ text: `候${i}`, kind: 'word' })),
    page,
    pages,
    highlight,
  });

  test('序号从 1 开始，高亮的加 hl', () => {
    const h = barHtml(bar(3, 1));
    assert.equal(
      h,
      '<div class="bar horizontal"><span class="cand"><span class="n">1</span><span class="t" data-t="候0">候0</span></span>' +
        '<span class="cand hl"><span class="n">2</span><span class="t" data-t="候1">候1</span></span>' +
        '<span class="cand"><span class="n">3</span><span class="t" data-t="候2">候2</span></span></div>',
    );
  });

  test('没有高亮（英文候选，highlight 是 -1）时都不加 hl', () => {
    assert.doesNotMatch(barHtml(bar(3, -1)), / hl/);
  });

  test('不止一页时写页码，竖排', () => {
    const h = barHtml(bar(2, 0, 1, 3), 'vertical');
    assert.match(h, /^<div class="bar vertical">/);
    assert.match(h, /<span class="page">2\/3<\/span><\/div>$/);
    assert.doesNotMatch(barHtml(bar(2)), /class="page"/);
  });

  test('候选里的文字转义', () => {
    assert.equal(escapeHtml(`<a href="x">&'`), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;');
    assert.match(
      barHtml({ items: [{ text: '<b>' }], page: 0, pages: 1, highlight: 0 }),
      /data-t="&lt;b&gt;">&lt;b&gt;</,
    );
  });

  test('终端里的段：粗细下划线、分隔符、光标在分隔符右边', () => {
    const h = segmentHtml({
      units: [{ text: '张', locked: true }, { text: '三', locked: true }, { text: '丰', sep: true }, { text: '<' }],
      cursor: 2,
      separator: '·',
    });
    assert.equal(
      h,
      '<div class="seg"><span class="lk">张</span><span class="lk">三</span><span class="ul sep">·</span>' +
        '<span class="caret"></span><span class="ul">丰</span><span class="ul">&lt;</span></div>',
    );
    assert.match(segmentHtml({ units: [{ text: '你' }], cursor: 1 }), /你<\/span><span class="caret"><\/span><\/div>$/);
    assert.equal(segmentHtml({ units: [], cursor: 0 }), '<div class="seg"><span class="caret"></span></div>');
  });
});
