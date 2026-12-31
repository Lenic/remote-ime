// 候选条页面在真的浏览器里（server/web/bar.html）：换皮肤、给阴影留的空白、移动高亮时不挪动。
// macOS 客户端里用的是 WebKit，那边另有测试（clients/macos/Tests/RemoteImeUITests）；这里量的是样式本身。
//
// 本机没有 Chrome 时跳过；CI 设 REMOTE_IME_BROWSER_E2E=1，这时缺了算失败。
// 设 REMOTE_IME_SCREENSHOT_DIR 时把每套皮肤的浅色、深色截图存到那个目录。

import type { AddressInfo } from 'node:net';

import type { TestServer } from '../net/fixtures.ts';

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';

import { BAR_SKINS, serveWeb } from '../../src/net/index.ts';
import { startTestServer } from '../net/fixtures.ts';

import { Chrome, chromePath } from './chrome.ts';

if (process.env.REMOTE_IME_BROWSER_E2E === '1' && !chromePath) throw new Error('找不到 Chrome');
const shotDir = process.env.REMOTE_IME_SCREENSHOT_DIR;

describe('候选条页面（真的浏览器）', { skip: chromePath ? false : '找不到 Chrome', timeout: 120_000 }, () => {
  let ts: TestServer;
  let page: Chrome;

  async function open(url: string): Promise<void> {
    await page.goto(url);
    // 浏览器里没有外壳：装一个假的，记下页面回报的消息
    await page.eval(
      `window.msgs = []; window.webkit = { messageHandlers: { remoteIme: { postMessage: (m) => { msgs.push(m); } } } }; 1`,
    );
  }

  /** 固定成浅色，不然跟着这台电脑：晚上自动切成深色的 Mac 上，量颜色的就不过 */
  const light = () =>
    page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });

  before(async () => {
    if (shotDir) mkdirSync(shotDir, { recursive: true });
    ts = await startTestServer();
    page = await Chrome.launch();
    await light();
    await open(`http://127.0.0.1:${ts.server.port}/web/bar.html`);
  });
  after(async () => {
    await page?.close();
    await ts?.stop();
  });

  const items = ['实时', 'internal', '是', '时', '☕'].map((text) => ({ text }));
  const segment = { units: [{ text: '我们' }, { text: '实时', locked: true }], cursor: 2 };
  /** 画一次，返回回报的大小，和候选条、每个候选的位置。 */
  const draw = (
    p: object,
    highlight = -1,
  ): Promise<{
    size: { w: number; h: number; margin: number; glass?: number };
    box: number[];
    cands: number[][];
    radius: string;
    background: string;
    shadow: string;
  }> =>
    page.eval(`(() => {
    remoteIme.render(${JSON.stringify({ candidates: { items, page: 0, pages: 3, highlight }, ...p })});
    const rect = (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; };
    const box = document.querySelector('.box');
    return {
      size: msgs.findLast((m) => m.type === 'size'),
      box: rect(box),
      cands: [...document.querySelectorAll('.cand')].map(rect),
      radius: getComputedStyle(box).borderTopLeftRadius,
      background: getComputedStyle(box).backgroundColor,
      shadow: getComputedStyle(box).boxShadow,
    };
  })()`);

  test('每套皮肤四边都留了空白，阴影伸不出去；不给皮肤（旧客户端）时不留', async () => {
    for (const skin of BAR_SKINS) {
      const { size, box } = await draw({ skin });
      assert.ok(size.margin > 0, skin);
      assert.deepEqual(box.slice(0, 2), [size.margin, size.margin], skin);
      assert.ok(
        Math.abs(size.w - box[2]! - size.margin * 2) <= 1 && Math.abs(size.h - box[3]! - size.margin * 2) <= 1,
        skin,
      );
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
      assert.deepEqual(
        [d.size.w, d.size.h, d.box, d.cands],
        [none.size.w, none.size.h, none.box, none.cands],
        `高亮第 ${i + 1} 个`,
      );
    }
  });

  test('液态玻璃：外壳能垫玻璃时只画半透明的底、不画阴影，告诉外壳圆角；大小、位置和 macOS 皮肤一样', async () => {
    for (const p of [{}, { segment }, { orientation: 'vertical' }]) {
      const macos = await draw({ skin: 'macos', ...p }, 1);
      assert.equal(macos.size.glass, undefined);
      const glass = await draw({ skin: 'glass', glass: true, ...p }, 1);
      assert.equal(glass.size.glass, 15);
      assert.equal(glass.background, 'rgba(255, 255, 255, 0.25)');
      assert.equal(glass.shadow, 'none');
      assert.deepEqual(
        [glass.size.w, glass.size.h, glass.box, glass.cands],
        [macos.size.w, macos.size.h, macos.box, macos.cands],
      );
      // 垫不了玻璃（旧客户端不说、旧系统、开着“减弱透明度”）：和 macOS 皮肤完全一样
      for (const no of [{}, { glass: false }]) assert.deepEqual(await draw({ skin: 'glass', ...no, ...p }, 1), macos);
    }
    // 能垫玻璃，但用的是别的皮肤：不垫
    for (const skin of ['macos', 'plain', 'nope'])
      assert.equal((await draw({ skin, glass: true })).size.glass, undefined, skin);
    // 什么都没有画：不垫
    await page.eval(`remoteIme.render({ candidates: null, skin: 'glass', glass: true })`);
    assert.equal(await page.eval(`'glass' in msgs.findLast((m) => m.type === 'size')`), false);
  });

  test('液态玻璃：字的深浅跟着玻璃走，不跟系统；没有玻璃时跟系统', async () => {
    const color = () => page.eval(`getComputedStyle(document.querySelector('.box')).color`) as Promise<string>;
    const light = 'rgb(26, 26, 26)';
    const dark = 'rgb(255, 255, 255)';
    await draw({ skin: 'glass', glass: true, dark: true });
    assert.equal(await color(), dark);
    await page.eval('remoteIme.look(false)');
    assert.equal(await color(), light);
    await draw({ skin: 'glass', glass: true, dark: false });
    assert.equal(await color(), light);
    await page.eval('remoteIme.look(true)');
    assert.equal(await color(), dark);
    // 测试用的浏览器是浅色的：别的皮肤不管玻璃是什么颜色
    const macos = await draw({ skin: 'macos' });
    for (const skin of ['macos', 'glass']) {
      assert.deepEqual(await draw({ skin, dark: true }), macos, skin);
      const before = await color();
      await page.eval('remoteIme.look(true)');
      assert.equal(await color(), before, skin);
    }
  });

  test('液态玻璃的字在最难看清的底上，对比度也不低于 4', () => {
    const css = readFileSync(new URL('../../web/skins/glass.css', import.meta.url), 'utf8');
    /** which：0 浅色，1 深色 */
    const color = (which: 0 | 1, name: string) => {
      const hex = css.match(new RegExp(`--${name}: light-dark\\(#([0-9a-f]+), #([0-9a-f]+)\\);`))![which + 1]!;
      return (hex.length === 3 ? [...hex].map((c) => c + c) : hex.match(/../g)!).map((h) => parseInt(h, 16));
    };
    /** 薄底的明暗（255 或 0）和不透明度 */
    const veil = css
      .match(/--veil: light-dark\(rgb\((\d+) \1 \1 \/ (\d+)%\), rgb\((\d+) \3 \3 \/ (\d+)%\)\);/)!
      .slice(1)
      .map(Number);
    const lum = (c: number[]) => {
      const [r, g, b] = c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const contrast = (a: number[], b: number[]) => {
      const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
      return (x! + 0.05) / (y! + 0.05);
    };
    // macOS 27.0 上截图量的（26.7 上没有这么极端）：浅色的玻璃垫在黑底上，深色的垫在白底上
    for (const [which, glass] of [
      [0, 0x99],
      [1, 0xb6],
    ] as const) {
      const [shade, percent] = [veil[which * 2]!, veil[which * 2 + 1]!];
      const worst = (glass * (100 - percent) + shade * percent) / 100;
      for (const name of ['text', 'number']) {
        const c = contrast(color(which, name), [worst, worst, worst]);
        assert.ok(c >= 4, `${name}：${c.toFixed(1)}`);
      }
    }
  });

  test('皮肤的文件取不到时用简洁的，不会是光秃秃的字；取得到了自己换回来', async () => {
    // 2026-12-23 真机遇到：没重启的旧服务端发出了新页面，却不认识皮肤文件，回 404
    let missing = true;
    const proxy = createServer((req, res) => {
      if (missing && req.url!.startsWith('/web/skins/'))
        return void res.writeHead(404, { 'content-type': 'text/plain' }).end('没有这个页面\n');
      void serveWeb(req, res);
    });
    await new Promise<void>((ok) => proxy.listen(0, '127.0.0.1', ok));
    try {
      await open(`http://127.0.0.1:${(proxy.address() as AddressInfo).port}/web/bar.html`);
      const bare = await draw({ skin: 'macos' });
      assert.equal(bare.radius, '8px');
      assert.equal(bare.size.margin, 16);
      // 玻璃皮肤底下那套没取到：也用简洁的，不垫玻璃
      const noGlass = await draw({ skin: 'glass', glass: true });
      assert.equal(noGlass.radius, '8px');
      assert.equal(noGlass.size.glass, undefined);
      missing = false;
      await page.waitFor(
        `(remoteIme.render(${JSON.stringify({ candidates: { items, page: 0, pages: 3, highlight: -1 }, skin: 'macos' })}), getComputedStyle(document.querySelector('.box')).borderTopLeftRadius === '15px')`,
      );
      assert.equal((await draw({ skin: 'plain' })).radius, '8px');
      // 只有玻璃那一份没取到：用底下那套，取到了自己换成玻璃
      const half = await draw({ skin: 'glass', glass: true });
      assert.equal(half.radius, '15px');
      assert.equal(half.size.glass, undefined);
      assert.equal(half.background, 'rgb(238, 238, 238)');
      await page.waitFor(
        `(remoteIme.render(${JSON.stringify({ candidates: { items, page: 0, pages: 3, highlight: -1 }, skin: 'glass', glass: true })}), msgs.findLast((m) => m.type === 'size').glass === 15)`,
      );
    } finally {
      proxy.closeAllConnections();
      proxy.close();
      await open(`http://127.0.0.1:${ts.server.port}/web/bar.html`);
    }
  });

  /** 限宽时画一次：段那一行现在露出来的字（光标写成 |），候选现在的字，各部分多宽。 */
  const fitted = (p: object): Promise<{ seg: string; cands: string[]; box: number; row: number; caret: number }> =>
    page.eval(`(() => {
    remoteIme.render(${JSON.stringify({ skin: 'macos', maxChars: 40, maxWidth: 1000, ...p })});
    const width = (e) => e?.getBoundingClientRect().width ?? 0;
    const seg = document.querySelector('.seg');
    return {
      seg: seg ? [...seg.children].map((e) => (e.className === 'caret' ? '|' : e.textContent)).join('') : '',
      cands: [...document.querySelectorAll('.t')].map((e) => e.textContent),
      box: width(document.querySelector('.box')),
      row: seg ? width(seg) - 18 : 0,
      caret: document.querySelector('.caret')?.getBoundingClientRect().left ?? 0,
    };
  })()`);
  const long = [
    ...'今天下午我们去公园散步然后回家做饭晚上看一部电影明天早上还要上班所以不能睡得太晚不过周末可以多睡一会儿',
  ].map((text, i) => ({ text, ...(i % 4 === 0 ? { sep: true } : {}), ...(i < 4 ? { locked: true } : {}) }));
  const segAt = (cursor: number, units: object[] = long) => ({ candidates: null, segment: { units, cursor } });

  test('段超过最大宽度：只露光标附近，藏了的那边画 …；光标快到边上才挪一点', async () => {
    await fitted({ candidates: null });
    const free = await fitted({ ...segAt(long.length), maxChars: undefined, maxWidth: undefined });
    assert.ok(!free.seg.includes('…') && free.box > 700, '旧客户端不限宽，和原来一样');

    const short = await fitted(segAt(3, long.slice(0, 30)));
    assert.ok(!short.seg.includes('…'), '放得下就全露');

    // 段尾：左边藏起来，右边露到头
    const end = await fitted(segAt(long.length));
    assert.match(end.seg, /^….*一会儿\|$/);
    assert.equal(end.row, 640, '正好 40 个汉字宽');
    // 左移：先不动，露的还是那些字
    const shown = end.seg.replace('|', '');
    const left = await fitted(segAt(long.length - 10));
    assert.equal(left.seg.replace('|', ''), shown);
    // 快到左边才挪，两边都藏着时宽度不变
    const middle = await fitted(segAt(12));
    assert.match(middle.seg, /^…[^|]{4,6}\|.*…$/);
    assert.equal(middle.row, 640);
    const start = await fitted(segAt(0));
    assert.match(start.seg, /^ˌ?\|今天.*…$/);

    // 在段尾接着打：光标停在原处
    const a = await fitted(segAt(48, long.slice(0, 48)));
    const b = await fitted(segAt(49, long.slice(0, 49)));
    assert.ok(Math.abs(a.caret - b.caret) < 0.5, `${a.caret} ${b.caret}`);

    // 屏幕放不下设置的宽度：以屏幕为准
    const narrow = await fitted({ ...segAt(long.length), maxWidth: 400 });
    assert.ok(narrow.box <= 400 && narrow.box > 380, `${narrow.box}`);

    // 粘贴进来的一整块比半行还宽：从中间缩短，光标还在
    const block = { text: '这是粘贴进来的一整块很长的文字'.repeat(4) };
    await fitted({ candidates: null });
    const paste = await fitted({ ...segAt(1, [block, ...long]), maxChars: 20 });
    assert.match(paste.seg, /^这是.+….+文字ˌ\|今/);
    assert.ok(paste.row <= 320);
  });

  /** 段那一行离两边的空（不算内边距）、外框多宽、三行各多宽。 */
  const edges = (p: object): Promise<{ left: number; right: number; box: number; rows: number[]; text: string }> =>
    page.eval(`(() => {
    remoteIme.render(${JSON.stringify({ skin: 'macos', maxChars: 40, maxWidth: 1000, ...p })});
    const rect = (e) => e.getBoundingClientRect();
    const span = (e) => rect(e.lastElementChild).right - rect(e.firstElementChild).left;
    const seg = document.querySelector('.seg');
    const pad = getComputedStyle(seg);
    const shown = [...seg.children].filter((e) => e.className !== 'caret');
    return {
      left: rect(shown[0]).left - rect(seg).left - parseFloat(pad.paddingLeft),
      right: rect(seg).right - parseFloat(pad.paddingRight) - rect(shown.at(-1)).right,
      box: rect(document.querySelector('.box')).width,
      rows: [seg, ...document.querySelectorAll('.bar')].map(span),
      text: [...seg.children].map((e) => (e.className === 'caret' ? '|' : e.textContent)).join(''),
    };
  })()`);

  test('段太长时一个一个删：藏着的字补上来，… 一直顶着左边，这一行一直是满的；放得下了就收窄', async () => {
    const paste = { text: '[这是从网页...用来👨‍👩‍👧看]' };
    const letters = [...'react component'].map((text) => ({ text }));
    const half = { text: 'n' };
    for (const skin of BAR_SKINS) {
      for (const [name, units] of Object.entries({
        汉字和锁定的词: long,
        前面有粘贴的一块: [paste, ...long],
        中间有粘贴的一块: [...long.slice(0, 20), { ...paste, sep: true }, ...long],
        英文和打了一半的字: [...long, ...letters, half],
      })) {
        // 在段尾删；光标在倒数第六个字前面，往左删、往右删
        for (const [how, tail, right] of [
          ['段尾', 0, false],
          ['中间往左', 6, false],
          ['中间往右', 25, true],
        ] as const) {
          await fitted({ candidates: null });
          const now: object[] = [...units];
          let cursor = now.length - tail;
          let full = 0;
          let last = '';
          for (;;) {
            const e = await edges({ skin, candidates: null, segment: { units: now, cursor } });
            const at = `${skin} ${name} ${how} ${e.text}`;
            assert.ok(Math.abs(e.left) < 0.1, `${at}：左边空了 ${e.left}`);
            assert.ok(e.text.includes('|'), at);
            if (!e.text.includes('…')) {
              // 放得下了：框正好包住段，不再是最宽
              assert.ok(Math.abs(e.right) < 0.5 && e.rows[0]! <= 641, `${at}：右边空了 ${e.right}`);
              if (full) break;
            } else {
              full++;
              assert.ok(Math.abs(e.right) < 1, `${at}：右边空了 ${e.right}`);
              assert.notEqual(e.text, last, `${at}：删了字，露的没变`);
              last = e.text;
            }
            if (right ? cursor >= now.length : cursor === 0) break;
            now.splice(right ? cursor : --cursor, 1);
          }
          assert.ok(full > 3, `${skin} ${name} ${how}：只有 ${full} 步放不下`);
        }
      }
    }
  });

  test('段放得下时：浮层和三行里最宽的一样宽，段比下面窄就靠左，和刚打一两个字时一样', async () => {
    const bar = { candidates: { items, page: 0, pages: 3, highlight: -1 } };
    const fixes = {
      changes: [6, 7, 8, 9].map((digit) => ({ digit, text: '中华人民→种花人民' })),
    };
    for (const skin of BAR_SKINS) {
      // 先画一次放不下的，上一次的宽度和字距不能留下来
      await edges({ skin, ...bar, ...fixes, ...segAt(long.length) });
      const only = (await edges({ skin, candidates: null, ...fixes, segment: { units: [{ text: '我' }], cursor: 1 } }))
        .box;
      for (const n of [1, 2, 10, 30]) {
        const e = await edges({ skin, ...bar, ...fixes, segment: { units: long.slice(0, n), cursor: n } });
        const own = await edges({ skin, candidates: null, segment: { units: long.slice(0, n), cursor: n } });
        assert.ok(Math.abs(e.left) < 0.1, `${skin} ${n} 个字：${e.left}`);
        assert.equal(e.rows[0], own.rows[0], '字距不变');
        assert.ok(Math.abs(e.box - Math.max(own.box, only)) < 0.5, `${skin} ${n} 个字：${e.box} ${own.box} ${only}`);
      }
    }
  });

  test('候选太宽：最长的从中间缩短，序号和个数都不少；缩了以后移动高亮也不挪', async () => {
    const bar = (texts: string[], highlight = -1) => ({
      candidates: { items: texts.map((text) => ({ text })), page: 0, pages: 3, highlight },
    });
    const normal = ['实时', 'internal', '是', '时', '☕'];
    assert.deepEqual((await fitted(bar(normal))).cands, normal);
    const wide = ['中华人民共和国中央人民政府驻香港特别行政区联络办公室', '中华人民共和国外交部发言人', '中华', '中'];
    for (const [maxChars, limit] of [
      [40, 640],
      [24, 384],
    ] as const) {
      const d = await fitted({ ...bar(wide), maxChars });
      assert.match(d.cands[0]!, /^中华人?.*….*室$/);
      assert.deepEqual(d.cands.slice(2), wide.slice(2), '短的不动');
      assert.ok(d.box <= limit + 6 && d.box > limit - 40, `${maxChars}：${d.box} ${d.cands}`);
      const at = await draw({ ...bar(wide, 0), skin: 'macos', maxChars });
      const next = await draw({ ...bar(wide, 1), skin: 'macos', maxChars });
      assert.deepEqual(at.cands, next.cands);
    }
    assert.equal((await fitted({ ...bar(wide), maxChars: 40 })).cands[1], wide[1], '缩最长的就够了，别的不缩');
    const vertical = await fitted({ ...bar(wide), maxChars: 20, orientation: 'vertical' });
    assert.ok(vertical.cands[0]!.includes('…') && vertical.cands[1] === wide[1] && vertical.box <= 326);
    // 9 个长候选挤在最窄的宽度里：一个都不藏，宁可宽一点
    const nine = await fitted({ ...bar(Array<string>(9).fill(wide[0]!)), maxChars: 20 });
    assert.ok(nine.cands.length === 9 && nine.cands.every((t) => t.includes('…')) && nine.box > 326);
  });

  test('打字时先不变窄：外壳给了 minWidth 就至少这么宽，不超过最大宽度', async () => {
    const two = { candidates: { items: items.slice(0, 2), page: 0, pages: 1, highlight: -1 } };
    const own = (await fitted(two)).box;
    assert.equal((await fitted({ ...two, minWidth: 300 })).box, 300);
    assert.equal((await fitted({ ...two, minWidth: 50 })).box, own);
    assert.equal((await fitted({ ...two, minWidth: 5000 })).box, 646);
    assert.equal((await fitted({ ...two, minWidth: 5000, maxWidth: 500 })).box, 500);
    // 回报的大小跟着变，面板和玻璃才对得上
    assert.equal((await draw({ ...two, skin: 'macos', minWidth: 300 })).size.w, 332);
    if (!shotDir) return;
    const bar = { candidates: { items, page: 0, pages: 3, highlight: 0 } };
    const wide = ['中华人民共和国中央人民政府驻香港特别行政区联络办公室', '中华人民共和国外交部', '中华', '中', '种'];
    for (const [name, p] of Object.entries({
      'segment-end': { ...segAt(long.length), ...bar },
      'segment-middle': { ...segAt(8), ...bar },
      'long-candidate': { candidates: { ...bar.candidates, items: wide.map((text) => ({ text })) } },
    })) {
      await fitted(p);
      await page.screenshot(join(shotDir, `bar-fit-${name}-light.png`), { width: 700 });
      await page.screenshot(join(shotDir, `bar-fit-${name}-dark.png`), { width: 700, dark: true });
    }
  });

  const changes = [
    { digit: 6, text: '时间→事件' },
    { digit: 7, text: '及是→几十' },
  ];
  /** 每一块（段、候选、可能转错的词）和它们之间的分隔线：[左, 上, 右, 下]。 */
  const blocks = (): Promise<{ box: number[]; blocks: number[][]; rules: number[][] }> =>
    page.eval(`(() => {
    const rect = (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; };
    const box = document.querySelector('.box');
    const of = (rule) => [...box.children].filter((e) => e.classList.contains('rule') === rule).map(rect);
    return { box: rect(box), blocks: of(false), rules: of(true) };
  })()`);

  test('段、候选、可能转错的词各是一块，中间隔一条线；改上去时谁也不挪', async () => {
    for (const skin of BAR_SKINS) {
      for (const orientation of ['horizontal', 'vertical']) {
        const name = `${skin} ${orientation}`;
        for (const [p, want] of [
          [{}, 1],
          [{ changes }, 2],
          [{ segment }, 2],
          [{ segment, changes }, 3],
          [{ segment, changes, candidates: null }, 2],
          [{ changes, candidates: null }, 1],
        ] as const) {
          await draw({ skin, orientation, ...p });
          const b = await blocks();
          assert.equal(b.blocks.length, want, name);
          assert.equal(b.rules.length, want - 1, name);
          b.rules.forEach((r, i) => {
            assert.equal(r[3]! - r[1]!, 1, name);
            assert.ok(b.blocks[i]![3]! + 2 <= r[1]! && r[3]! + 2 <= b.blocks[i + 1]![1]!, `${name}：线上下都空着`);
            assert.ok(r[0]! > b.box[0]! && r[2]! < b.box[2]! && r[2]! - r[0]! > 60, name);
          });
        }
        await draw({ skin, orientation, segment, changes });
        const before = await blocks();
        await draw({ skin, orientation, segment, changes: [{ ...changes[0]!, applied: true }, changes[1]!] });
        assert.deepEqual(await blocks(), before, `${name}：改上去了，位置不变`);
        const rings = await page.eval(
          `[...document.querySelectorAll('.fix')].map((e) => getComputedStyle(e).boxShadow)`,
        );
        assert.match(rings[0], /1\.5px inset$/, `${name}：改上去了，画出框来`);
        assert.equal(rings[1], 'none', name);
      }
    }
  });

  test('段下面的分隔线：锁定的词的粗下划线整条露着，离线还有空；深浅色都看得出线来', async () => {
    for (const skin of BAR_SKINS) {
      for (const dark of [false, true]) {
        await page.send('Emulation.setEmulatedMedia', {
          features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }],
        });
        await draw({ skin, segment, changes });
        // 粗线从基线下 4px 画到 6px（bar.html 的 .lk）
        const [line, rule] = await page.eval(`(() => {
          const lk = document.querySelector('.lk');
          const s = getComputedStyle(lk);
          const mark = document.createElement('span');
          mark.style.cssText = 'display:inline-block;width:0;height:0';
          lk.append(mark);
          const base = mark.getBoundingClientRect().bottom;
          mark.remove();
          const at = (q) => document.querySelector(q).getBoundingClientRect();
          return [base + parseFloat(s.textUnderlineOffset) + parseFloat(s.textDecorationThickness), at('.rule').top];
        })()`);
        // 字体不同，基线的高低差一两个像素：线可以伸出段那一行，但不能挨着分隔线
        assert.ok(rule - line >= 2, `${skin}：离分隔线 ${rule - line}`);
      }
    }
    await light();
  });

  test('候选和可能转错的词各缩各的，都不超过最宽；都在框里', async () => {
    const wide = Array(3).fill({ text: '中华人民共和国外交部发言人' });
    const four = [6, 7, 8, 9].map((digit) => ({ digit, text: digit === 7 ? '元→圆' : '中华人民→种花人民' }));
    for (const orientation of ['horizontal', 'vertical']) {
      const d = await fitted({
        candidates: { items: wide, page: 0, pages: 3, highlight: -1 },
        changes: four,
        orientation,
        maxChars: 24,
      });
      assert.ok(d.box <= 24 * 16 + 6, `${orientation} ${d.box}`);
      assert.ok(d.cands.includes('元→圆'), '短的不缩');
      const { box, blocks: rows } = await blocks();
      assert.ok(
        rows.every((r) => r[2]! <= box[2]!),
        orientation,
      );
    }
    const few = await fitted({
      candidates: { items: wide, page: 0, pages: 3, highlight: -1 },
      changes,
      maxChars: 24,
    });
    assert.ok(
      few.cands[0]!.includes('…') && few.cands.slice(-2).join() === '时间→事件,及是→几十',
      '另一行放得下就不缩',
    );
    const long = [
      { digit: 6, text: '中华人民共和国外交部→中华人民共和国外交不' },
      { digit: 7, text: '元→圆' },
    ];
    const cut = await fitted({ candidates: null, changes: long, maxChars: 20 });
    assert.ok(cut.cands[0]!.includes('…') && cut.cands[1] === '元→圆' && cut.box <= 20 * 16 + 6, `${cut.box}`);
  });

  test('终端里的段、竖排都画得出来，没有报错', async () => {
    for (const skin of BAR_SKINS) {
      for (const [name, p] of Object.entries({
        bar: {},
        terminal: { segment },
        vertical: { orientation: 'vertical' },
        changes: { segment, changes: [{ ...changes[0]!, applied: true }, changes[1]!] },
        'changes-vertical': { segment, changes, orientation: 'vertical' },
      })) {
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
