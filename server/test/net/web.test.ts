// 网页（server/src/net/web.ts）和候选条的画法（server/web/bar-render.js）。

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { barHtml, escapeHtml, segmentHtml } from '../../web/bar-render.js';
import { startTestServer, type TestServer } from './fixtures.ts';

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

  test('只提供白名单里的文件', async () => {
    for (const p of ['/web/', '/web/README.md', '/web/bar-render.d.ts', '/web/../package.json', '/web/%2e%2e/package.json', '/web/nope.html']) {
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
      '<div class="bar horizontal"><span class="cand"><span class="n">1</span>候0</span>'
        + '<span class="cand hl"><span class="n">2</span>候1</span><span class="cand"><span class="n">3</span>候2</span></div>',
    );
  });

  test('不止一页时写页码，竖排', () => {
    const h = barHtml(bar(2, 0, 1, 3), 'vertical');
    assert.match(h, /^<div class="bar vertical">/);
    assert.match(h, /<span class="page">2\/3<\/span><\/div>$/);
    assert.doesNotMatch(barHtml(bar(2)), /class="page"/);
  });

  test('候选里的文字转义', () => {
    assert.equal(escapeHtml(`<a href="x">&'`), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;');
    assert.match(barHtml({ items: [{ text: '<b>' }], page: 0, pages: 1, highlight: 0 }), /&lt;b&gt;/);
  });

  test('终端里的段：粗细下划线、分隔符、光标在分隔符右边', () => {
    const h = segmentHtml({
      units: [{ text: '张', locked: true }, { text: '三', locked: true }, { text: '丰', sep: true }, { text: '<' }],
      cursor: 2,
      separator: '·',
    });
    assert.equal(
      h,
      '<div class="seg"><span class="lk">张</span><span class="lk">三</span><span class="ul sep">·</span>'
        + '<span class="caret"></span><span class="ul">丰</span><span class="ul">&lt;</span></div>',
    );
    assert.match(segmentHtml({ units: [{ text: '你' }], cursor: 1 }), /你<\/span><span class="caret"><\/span><\/div>$/);
    assert.equal(segmentHtml({ units: [], cursor: 0 }), '<div class="seg"><span class="caret"></span></div>');
  });
});
