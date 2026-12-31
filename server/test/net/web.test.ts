// 网页（server/src/net/web.ts）和候选条的画法（server/web/bar-render.js）。

import type { AddressInfo } from 'node:net';

import type * as Web from '../../src/net/web.ts';

import type { TestServer } from './fixtures.ts';

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { BAR_SKINS, BAR_VERSION, SETTINGS_PATH, settingsPage, WEB_PREFIX } from '../../src/net/index.ts';
import {
  barHtml,
  capFor,
  changesHtml,
  escapeHtml,
  graphemes,
  segmentHtml,
  segmentWindow,
  shorten,
  splitUnits,
} from '../../web/bar-render.js';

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
    assert.match(html, /import \{ barHtml, .*segmentHtml.* \} from '\.\/bar-render\.js'/);
    assert.match(html, /window\.remoteIme = /);

    const js = await fetch(`${base}/web/bar-render.js`);
    assert.equal(js.status, 200);
    assert.match(js.headers.get('content-type') ?? '', /^text\/javascript/);
    assert.match(await js.text(), /export function barHtml/);

    const head = await fetch(`${base}/web/bar.html`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
  });

  test('设置页：构建出来的文件都取得到，页面带内容安全策略，里面没有策略不许的内联代码', async () => {
    const files = await settingsPage(() => {});
    // 两个页面各一个脚本，共用的部分和样式各一份
    const names = [...files.keys()].map((n) => n.replace(/-[\w-]{8}\./, '-*.')).sort();
    for (const n of ['settings.html', 'settings/settings-*.js', 'settings/typing-*.js', 'typing.html'])
      assert.ok(names.includes(n), `${n} 不在 ${names.join(' ')} 里`);
    assert.equal(names.filter((n) => n.endsWith('.css')).length, 1);
    for (const [name, { type }] of files) {
      const r = await fetch(`${base}${WEB_PREFIX}${name}`);
      assert.equal(r.status, 200, name);
      assert.equal(r.headers.get('content-type'), type, name);
      assert.equal(r.headers.get('cache-control'), 'no-cache', name);
    }
    const page = await fetch(`${base}${SETTINGS_PATH}`);
    assert.equal(
      page.headers.get('content-security-policy'),
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    );
    const html = await page.text();
    assert.match(html, /页面没有加载完整/);
    assert.doesNotMatch(html, /<style|\sstyle=|\son\w+=/);
    // 引用的都是服务端自己的、名单里有的文件；不引用外面的，断网也能用
    const refs = [...html.matchAll(/<(script|link)\b[^>]*>/g)].map(([tag]) => /(?:src|href)="([^"]+)"/.exec(tag)?.[1]);
    assert.equal(refs.length, 3);
    for (const ref of refs) {
      if (ref === 'data:,') continue; // 不要图标
      assert.ok(ref?.startsWith(WEB_PREFIX) && files.has(ref.slice(WEB_PREFIX.length)), ref ?? '有内联的脚本');
    }
    // 没有把服务端的代码打包进来
    for (const [name, { body }] of files) assert.doesNotMatch(body.toString(), /["'`]node:|__vite-browser/, name);
  });

  test('每套皮肤：有样式文件，候选条页面加载它，设置页里选得到', async () => {
    const bar = await (await fetch(`${base}/web/bar.html`)).text();
    const settings = readFileSync(new URL('../../web/settings/config.tsx', import.meta.url), 'utf8');
    for (const skin of BAR_SKINS) {
      // “简洁”写在页面里，别的皮肤没加载到时用它兜底
      if (skin === 'plain') assert.ok(bar.includes('<style data-skin="plain">'));
      else {
        assert.equal((await fetch(`${base}/web/skins/${skin}.css`)).status, 200, skin);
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

  // 画出来的粗细由真的 WebKit 量：clients/macos/Tests/RemoteImeUITests/CandidatePanelTests.swift
  test('下划线的粗细单独写：Safari 26.2 之前的 WebKit 不认写在 text-decoration 里的', async () => {
    const skins = BAR_SKINS.filter((s) => s !== 'plain').map((s) => `skins/${s}.css`);
    for (const f of ['bar.html', ...skins]) {
      const css = (await (await fetch(`${base}/web/${f}`)).text()).replace(/\/\*[^]*?\*\//g, '');
      assert.doesNotMatch(css, /text-decoration\s*:\s*\w+\s+[^;}]/, f);
      if (f === 'bar.html') assert.equal(css.match(/text-decoration-thickness:/g)?.length, 2);
    }
  });

  describe('复制一份服务端来改，不动仓库里的文件', () => {
    const root = fileURLToPath(new URL('../../', import.meta.url));
    let dir: string;
    before(() => {
      dir = mkdtempSync(join(tmpdir(), 'remote-ime-web-'));
    });
    after(() => rmSync(dir, { recursive: true, force: true }));

    /** 复制到 dir/name，不带构建产物；edit 改几个文件，deps 为 false 时像没跑过 pnpm install。 */
    async function copy(name: string, edit: Record<string, string> = {}, deps = true): Promise<typeof Web> {
      const to = join(dir, name, 'server');
      const kept = (from: string) => !/[\\/]web[\\/](dist|node_modules)$/.test(from);
      for (const d of ['src', 'web']) cpSync(join(root, d), join(to, d), { recursive: true, filter: kept });
      cpSync(join(root, 'package.json'), join(to, 'package.json'));
      cpSync(join(root, '../tsconfig.base.json'), join(to, '../tsconfig.base.json'));
      symlinkSync(join(root, 'node_modules'), join(to, 'node_modules'));
      if (deps) symlinkSync(join(root, 'web/node_modules'), join(to, 'web/node_modules'));
      for (const [f, body] of Object.entries(edit)) writeFileSync(join(to, f), body);
      return import(pathToFileURL(join(to, 'src/net/web.ts')).href);
    }

    /** 用这份服务端开一个端口，get 取 /web/ 下的一个文件。 */
    async function serve(web: typeof Web, work: (get: (name: string) => Promise<Response>) => Promise<void>) {
      const http = createServer((req, res) => void web.serveWeb(req, res));
      await new Promise<void>((ok) => http.listen(0, '127.0.0.1', ok));
      try {
        await work((name) => fetch(`http://127.0.0.1:${(http.address() as AddressInfo).port}/web/${name}`));
      } finally {
        http.closeAllConnections();
        http.close();
      }
    }

    test('候选条的文件启动时读好，更新代码后没重启的服务端照发旧的一套；内容变了版本就变', async () => {
      const old = await copy('old');
      assert.equal(old.BAR_VERSION, BAR_VERSION);
      assert.match(BAR_VERSION, /^[0-9a-f]{12}$/);
      const changed = await copy('new', { 'web/skins/macos.css': '/* 新版 */' });
      assert.notEqual(changed.BAR_VERSION, BAR_VERSION);

      await serve(old, async (get) => {
        const texts = async () => [await (await get('bar.html')).text(), await (await get('skins/macos.css')).text()];
        const before = await texts();
        for (const f of ['bar.html', 'skins/macos.css']) writeFileSync(join(dir, 'old/server/web', f), '新版');
        assert.deepEqual(await texts(), before);
      });
    });

    test('设置页：源码没变就不再构建，变了才构建；没重启的服务端照发启动时那一整套', async () => {
      const web = join(dir, 'page/server/web');
      const lines: string[] = [];
      const fresh = async (tag: string): Promise<typeof Web> => {
        lines.length = 0;
        // 地址后面加个记号，等于重新启动一次服务端
        return import(`${pathToFileURL(join(web, '../src/net/web.ts')).href}?${tag}`);
      };
      const log = (line: string) => lines.push(line);

      const first = await copy('page');
      const before = await first.settingsPage(log);
      assert.equal(lines.length, 2, lines.join('\n'));
      assert.match(lines[1]!, /构建好了/);
      assert.deepEqual([...(await (await fresh('same')).settingsPage(log)).keys()], [...before.keys()]);
      assert.deepEqual(lines, [], '源码没变，不用构建');

      // 编辑器的临时文件不算改了；Emacs 的锁文件是指不到东西的符号链接
      symlinkSync('lenic@mac.1234', join(web, 'settings/.#app.tsx'));
      writeFileSync(join(web, 'settings/app.tsx~'), '');
      await (await fresh('temp')).settingsPage(log);
      assert.deepEqual(lines, []);

      writeFileSync(join(web, 'settings/style.css'), 'body { color: #123456 }');
      const after = await (await fresh('changed')).settingsPage(log);
      assert.equal(lines.length, 2);
      const css = (files: typeof after) => [...files.keys()].find((n) => n.endsWith('.css'))!;
      assert.notEqual(css(after), css(before));
      await serve(first, async (get) => {
        assert.match(await (await get('settings.html')).text(), new RegExp(css(before)));
        assert.equal((await get(css(before))).status, 200);
      });
    });

    test('设置页：两个服务端同时第一次启动，各自都拿得到', async () => {
      await copy('twice');
      const script = `import { settingsPage } from ${JSON.stringify(pathToFileURL(join(dir, 'twice/server/src/net/web.ts')).href)};
        console.log([...(await settingsPage(console.error)).keys()].join());`;
      const run = () => promisify(execFile)(process.execPath, ['--input-type=module', '-e', script]);
      const [a, b] = await Promise.all([run(), run()]);
      assert.match(a.stdout, /settings\.html/);
      assert.equal(a.stdout, b.stdout);
      assert.match(a.stderr, /构建好了/);
      assert.match(b.stderr, /构建好了/, '两边真的都在构建');
      const [built, ...rest] = readdirSync(join(dir, 'twice/server/web/dist'));
      assert.match(built!, /^[0-9a-f]{12}$/);
      assert.deepEqual(rest, [], '没有剩下临时的目录');
    });

    test('设置页构建不成：候选条照常，页面上写着原因，改好了刷新就行', async () => {
      const lines: string[] = [];
      const broken = await copy('broken', { 'web/settings/main.tsx': "import './没有这个文件.ts';\n" });
      await assert.rejects(broken.settingsPage((l) => lines.push(l)));
      assert.match(lines.at(-1)!, /设置页没有构建成，输入法不受影响。原因：[^]*没有这个文件/);
      await serve(broken, async (get) => {
        assert.equal((await get('bar.html')).status, 200);
        const page = await get('settings.html');
        assert.equal(page.status, 503);
        assert.match(await page.text(), /没有构建成[^]*没有这个文件[^]*pnpm install/);
        writeFileSync(join(dir, 'broken/server/web/settings/main.tsx'), 'document.title = "好了";\n');
        assert.equal((await get('settings.html')).status, 200);
      });
      await assert.rejects(
        (await copy('no-deps', {}, false)).settingsPage(() => {}),
        /先在仓库里跑一次 pnpm install/,
      );
    });
  });

  test('只提供白名单里的文件', async () => {
    for (const p of [
      '/web/',
      '/web/settings/',
      '/web/settings/nope.js',
      '/web/settings/app.tsx',
      '/web/dist/',
      '/web/vite.config.ts',
      '/web/package.json',
      '/web/skins/nope.css',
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

  test('可能转错的词是另一块：前面写按哪个数字，改上去了的加 on；跟着横排竖排', () => {
    const changes = [
      { digit: 6, text: '时间→事件', applied: true },
      { digit: 7, text: '及是→几十' },
    ];
    const inner =
      '<span class="fix on"><span class="n">6</span><span class="t" data-t="时间→事件">时间→事件</span></span>' +
      '<span class="fix"><span class="n">7</span><span class="t" data-t="及是→几十">及是→几十</span></span>';
    assert.equal(changesHtml(changes), `<div class="bar horizontal fixes">${inner}</div>`);
    assert.equal(changesHtml(changes, 'vertical'), `<div class="bar vertical fixes">${inner}</div>`);
    assert.match(changesHtml([{ digit: 6, text: '<b>' }]), /&lt;b&gt;/);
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

  test('段只露一部分：藏了东西的那边画 …，光标照样在', () => {
    const seg = { units: [...'我们今天去'].map((text) => ({ text })), cursor: 3 };
    const plain = (range: { start: number; end: number }) =>
      segmentHtml(seg, range)
        .replace('<span class="caret"></span>', '|')
        .replace(/<[^>]+>/g, '');
    assert.equal(plain({ start: 0, end: 5 }), '我们今|天去');
    assert.equal(plain({ start: 1, end: 4 }), '…们今|天…');
    assert.equal(plain({ start: 0, end: 3 }), '我们今|…');
    assert.equal(plain({ start: 3, end: 5 }), '…|天去');
  });
});

describe('太宽时怎么缩（纯函数）', () => {
  const window = (n: number, cursor: number, from = 0) =>
    segmentWindow(Array<number>(n).fill(10), cursor, { max: 100, more: 10, margin: 30, from });

  test('段放得下就全露，不管上次从哪开始', () => {
    assert.deepEqual(window(10, 10, 5), { start: 0, end: 10 });
    assert.deepEqual(window(0, 0), { start: 0, end: 0 });
  });

  test('在段尾接着打：一次挪一个字，光标总在里面', () => {
    let from = 0;
    for (let n = 11; n < 40; n++) {
      const w = window(n, n, from);
      assert.deepEqual(w, { start: n - 9, end: n }); // … 占一个字
      from = w.start;
    }
    // 退格：左边补回来，不留空
    assert.deepEqual(window(20, 20, 30), { start: 11, end: 20 });
  });

  test('左右移光标：离边上还有三个字就不动，再近才一个字一个字地挪', () => {
    let from = window(40, 40).start;
    assert.equal(from, 31);
    for (let c = 39; c >= 34; c--) assert.equal((from = window(40, c, from).start), 31, `光标在 ${c}`);
    for (let c = 33; c >= 3; c--) {
      const w = window(40, c, from);
      assert.equal(w.start, c - 3);
      assert.equal(w.end - w.start, w.start === 0 ? 9 : 8, '两边都藏着时少露一个');
      from = w.start;
    }
    assert.deepEqual(window(40, 0, from), { start: 0, end: 9 });
    // 往右
    for (let c = 1; c <= 6; c++) assert.equal(window(40, c, 0).start, 0, `光标在 ${c}`);
    assert.deepEqual(window(40, 7, 0), { start: 2, end: 10 });
    // 一下跳到段首、段尾
    assert.deepEqual(window(40, 40, 0), { start: 31, end: 40 });
    assert.deepEqual(window(40, 0, 31), { start: 0, end: 9 });
  });

  test('宽窄不一的字：露出来的从不超宽，光标总露着，两边至少留出空', () => {
    let seed = 7;
    const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 300; round++) {
      const widths = Array.from({ length: 1 + rand(60) }, () => 5 + rand(16));
      const sum = (a: number, b: number) => widths.slice(a, b).reduce((x, y) => x + y, 0);
      let from = 0;
      for (let k = 0; k < 20; k++) {
        const c = rand(widths.length + 1);
        const { start, end } = segmentWindow(widths, c, { max: 200, more: 16, margin: 50, from });
        const more = (start > 0 ? 16 : 0) + (end < widths.length ? 16 : 0);
        assert.ok(sum(start, end) + more <= 200);
        assert.ok(start <= c && c <= end);
        assert.ok(start === 0 || sum(start, c) >= 50);
        assert.ok(end === widths.length || sum(c, end) >= 50);
        from = start;
      }
    }
  });

  test('粘贴的一块拆成一个字一个：锁定照旧，分隔符只画在头一个前面，光标还在原来的地方', () => {
    const units = [{ text: '我' }, { text: '[粘👨‍👩‍👧]', locked: true, sep: true }, { text: '们', sep: true }];
    const split = splitUnits({ units, cursor: 2, separator: '·' });
    assert.deepEqual(
      split.units.map((u) => [u.text, !!u.locked, !!u.sep]),
      [
        ['我', false, false],
        ['[', true, true],
        ['粘', true, false],
        ['👨‍👩‍👧', true, false],
        [']', true, false],
        ['们', false, true],
      ],
    );
    assert.equal(split.separator, '·');
    assert.deepEqual(
      [0, 1, 2, 3].map((cursor) => splitUnits({ units, cursor }).cursor),
      [0, 1, 5, 6],
    );
    assert.deepEqual(splitUnits({ units: [], cursor: 0 }), { units: [], cursor: 0 });
  });

  test('中间省略：开头多留一个字，emoji 不切开', () => {
    const cut = (t: string, keep: number) => shorten(graphemes(t), keep);
    assert.equal(cut('中华人民共和国', 4), '中华…和国');
    assert.equal(cut('中华人民共和国', 3), '中华…国');
    assert.equal(cut('中华人民共和国', 1), '中…');
    assert.equal(cut('中华人民共和国', 7), '中华人民共和国');
    assert.equal(cut('我👨‍👩‍👧们都👍🏽', 2), '我…👍🏽');
  });

  test('只缩最长的几个候选，短的不动', () => {
    const total = (w: number[], cap: number) => w.reduce((a, b) => a + Math.min(b, cap), 0);
    assert.equal(capFor([100, 20, 20], 30), 70);
    assert.equal(capFor([100, 80, 20], 50), 65);
    for (const w of [[100, 20, 20], [100, 80, 20], [50], [30, 30, 30]])
      assert.equal(total(w, capFor(w, 25)), total(w, Infinity) - 25);
  });
});
