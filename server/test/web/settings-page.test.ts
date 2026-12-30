// 设置页在真的浏览器里（server/web/settings.html）：登录、改配置、出错提示，以及别的网页打不进来。
//
// 用的是构建出来的页面和服务端原样的安全策略：类型检查看不出来的，真的打开点一遍才知道。
// 本机没有 Chrome 时跳过；CI 设 REMOTE_IME_BROWSER_E2E=1，这时缺了算失败。
// 设 REMOTE_IME_SCREENSHOT_DIR 时把浅色、深色的页面截图存到那个目录。

import type { ChildProcess } from 'node:child_process';
import type { AddressInfo } from 'node:net';

import type { TestServer } from '../net/fixtures.ts';

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Cloud } from '../../src/cloud/index.ts';
import { UserStore } from '../../src/learn/store.ts';
import { DEFAULT_PANEL_APPS, loadCertificate, schemeOf, setPassword, SETTINGS_PATH } from '../../src/net/index.ts';
import { Reranker } from '../../src/rerank/index.ts';
import { FakeR2, FAST, PASSPHRASE } from '../cloud/fake-r2.ts';
import { tempDir } from '../engine/fixtures.ts';
import { PASSWORD, startTestServer, TestSocket } from '../net/fixtures.ts';
import { fakeModelDir, ReadyChild } from '../rerank/fixtures.ts';

import { Chrome, chromePath } from './chrome.ts';

const required = process.env.REMOTE_IME_BROWSER_E2E === '1';
if (required && !chromePath) throw new Error('找不到 Chrome');

const shotDir = process.env.REMOTE_IME_SCREENSHOT_DIR;

const TABS = ['常用', '按键', '应用和网站', '词库和备份', '高级'];

describe('设置页（真的浏览器）', { skip: chromePath ? false : '找不到 Chrome', timeout: 120_000 }, () => {
  let ts: TestServer;
  let base: string;
  let page: Chrome;
  const model = fakeModelDir();
  const reranker = new Reranker({
    dataDir: model.dir,
    spawn: () => new ReadyChild() as unknown as ChildProcess,
  });

  before(async () => {
    if (shotDir) mkdirSync(shotDir, { recursive: true });
    ts = await startTestServer({ reranker });
    const { store } = ts.core;
    store.putApp({ id: 'com.tencent.xinWeChat', mode: 'last', last: 'zh', name: '微信' });
    store.putApp({ id: 'com.microsoft.VSCode', mode: 'en', last: 'zh', name: 'Code' });
    store.putApp({ id: 'com.apple.finder', mode: 'last', last: null, name: '访达' });
    store.putApp({ id: 'com.example.a-very-long-bundle-identifier.without-a-name', mode: 'last', last: 'en' });
    // 30 个自造词：张一丰、张一明……，够翻两页
    const last = Date.UTC(2026, 11, 23) / 1000;
    const middle = [
      ['yi', '一'],
      ['er', '二'],
      ['san', '三'],
      ['si', '四'],
      ['wu', '五'],
      ['liu', '六'],
      ['qi', '七'],
      ['ba', '八'],
      ['jiu', '九'],
      ['shi', '十'],
    ];
    for (const [i, [a, b]] of middle.entries()) {
      for (const [j, [c, d]] of [
        ['feng', '丰'],
        ['ming', '明'],
        ['hua', '华'],
      ].entries()) {
        store.putWord({
          pinyin: `zhang ${a} ${c}`,
          text: `张${b}${d}`,
          count: i + 1,
          last: last - (i * 3 + j) * 3600,
          made: true,
        });
      }
    }
    store.putWord({ pinyin: 'xi huan', text: '喜欢', count: 12, last, made: false });
    store.putWord({ pinyin: '@en', text: 'remote-ime', count: 3, last, made: true });
    store.hide('xi huan', '西环');
    for (const id of ['zhihu.com', 'mail.example.co.jp', 'zh.wikipedia.org']) store.setSiteLang(id, 'zh');
    base = `http://127.0.0.1:${ts.server.port}`;
    page = await Chrome.launch();
  });
  after(async () => {
    await page?.close();
    await ts?.stop();
    model.cleanup();
  });

  const row = (label: string) => `[role=group][aria-label="${label}"]`;
  const field = (label: string) => `${row(label)} input`;
  const toggle = (label: string) => `${row(label)} [role=switch]`;
  const alert = (label: string) => `${row(label)} [role=alert]`;
  const confirmBox = (label: string) => `[role=group][aria-label="${label}"]`;
  const textOf = (selector: string) => `document.querySelector(${JSON.stringify(selector)})?.innerText`;
  const find = (selector: string, text = '') =>
    `[...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.innerText.includes(${JSON.stringify(text)}))`;
  // 等到要点的东西出现再点：配置推给客户端时，页面自己可能还没收到保存的回应、还没画出“恢复默认”
  const click = async (selector: string, text = '') => {
    const target = find(selector, text);
    // 上一件事还没做完时按钮是灰的，这时点了没有反应；在别的 Tab 里的看不见，人也点不到
    await page.waitFor(`((e) => !!e && !e.disabled && e.checkVisibility())(${target})`);
    await page.eval(`${target}.click()`);
  };
  /** 换到一个 Tab。 */
  const openTab = async (name: string) => {
    await click('[role=tab]', name);
    await page.waitFor(`${find('[role=tab]', name)}.getAttribute('aria-selected') === 'true'`);
  };
  // 收起来的下拉框还留在页面里，只是看不见
  const options = `[...document.querySelectorAll('[role=option]')].filter((e) => e.checkVisibility())`;
  /** 打开一个下拉框，返回里面有哪些。 */
  const open = async (dropdown: string): Promise<string[]> => {
    await page.mouse(`document.querySelector(${JSON.stringify(dropdown)})`);
    return page.waitFor(`((all) => all.length && all.map((o) => o.innerText))(${options})`);
  };
  /** 在打开的下拉框里点一项，等它收起来。 */
  const pick = async (option: string) => {
    await page.mouse(`${options}.find((e) => e.innerText === ${JSON.stringify(option)})`);
    await page.waitFor(`!${options}.length`);
  };
  const choose = async (dropdown: string, option: string) => {
    await open(dropdown);
    await pick(option);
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
    await page.waitFor(`${textOf('[role=alert]')} === '密码不对'`);
    await page.fill('input[type=password]', PASSWORD);
    await page.waitFor(`${textOf('main')}?.includes('词与词之间的分隔符')`);
    assert.equal(await page.eval('document.cookie'), '');
    // 刷新不用重新登录
    await page.goto('about:blank');
    await page.goto(`${base}${SETTINGS_PATH}`);
    await page.waitFor(`!!document.querySelector('main')`);
    for (const name of TABS) {
      await openTab(name);
      await shots(`tab-${name}`);
    }
    await openTab('常用');
  });

  test('当前的 Tab 写在网址里：刷新还在这里，后退回到上一个，写错了就是第一个', async () => {
    const at = async (name: string) => {
      await page.waitFor(`document.querySelector('[role=tab][aria-selected=true]')?.innerText === '${name}'`);
      // 只看得见这一个 Tab 里的东西
      assert.equal(
        await page.eval(`[...document.querySelectorAll('[role=tabpanel]')].filter((e) => e.checkVisibility()).length`),
        1,
      );
    };
    // 换的时候每一帧都只看得见一个，不会两个叠着闪一下
    const seen = await page.eval(`(async () => {
      const seen = [];
      ${find('[role=tab]', '高级')}.click();
      for (let i = 0; i < 10; i++) {
        await new Promise((ok) => requestAnimationFrame(ok));
        const panels = [...document.querySelectorAll('[role=tabpanel]')].filter((e) => e.checkVisibility());
        seen.push(panels.map((e) => e.querySelector('h2').innerText).join('+'));
      }
      return [...new Set(seen)];
    })()`);
    assert.deepEqual(
      seen.filter((s: string) => s !== '双拼方案'),
      ['连接和断线'],
    );
    await openTab('按键');
    assert.equal(await page.eval('location.hash'), '#keys');
    await page.eval('location.reload()');
    await page.waitFor(`document.readyState === 'complete'`);
    await at('按键');
    await openTab('高级');
    assert.equal(await page.eval('location.hash'), '#advanced');
    await page.eval('history.back()');
    await at('按键');
    await page.eval(`location.hash = 'nothing'`);
    await at('常用');
  });

  test('填完直接换 Tab：照样存；没存成的在那个 Tab 上标出来；填了一半的换回来还在', async () => {
    const type = async (label: string, text: string) => {
      await page.eval(
        `(() => { const e = document.querySelector(${JSON.stringify(field(label))}); e.focus(); e.select(); })()`,
      );
      await page.send('Input.insertText', { text });
    };
    const marked = `${find('[role=tab]', '常用')}.querySelector('[aria-label="有没存上的"]')`;
    await openTab('常用');
    await type('每页候选数', '8');
    await page.mouse(find('[role=tab]', '按键'));
    await page.waitFor(`document.querySelector('[role=tab][aria-selected=true]').innerText === '按键'`);
    await page.waitFor(`document.querySelector(${JSON.stringify(row('每页候选数'))}).textContent.includes('已保存')`);
    assert.equal(ts.config.get().perPage, 8);
    assert.equal(await page.eval(`!!${marked}`), false);

    await openTab('常用');
    await type('每页候选数', '99');
    await page.mouse(find('[role=tab]', '按键'));
    await page.waitFor(`document.querySelector('[role=tab][aria-selected=true]').innerText === '按键'`);
    await page.waitFor(`!!${marked}`);
    assert.equal(ts.config.get().perPage, 8);
    await shots('unsaved');
    await openTab('常用');
    assert.equal(await page.eval(`document.querySelector(${JSON.stringify(field('每页候选数'))}).value`), '99');
    await click(`${row('每页候选数')} button`, '恢复默认');
    await page.waitFor(`!${marked}`);

    // 光标还在框里就按后退键：先存再换
    await openTab('高级');
    await openTab('常用');
    await type('每页候选数', '6');
    await page.eval('history.back()');
    await page.waitFor(`document.querySelector('[role=tab][aria-selected=true]').innerText === '高级'`);
    for (let i = 0; i < 100 && ts.config.get().perPage !== 6; i++) await new Promise((r) => setTimeout(r, 30));
    assert.equal(ts.config.get().perPage, 6);
    await openTab('常用');
  });

  test('每种控件都能改，改完马上存、推给连着的客户端', async () => {
    const s = await TestSocket.login(ts.url);
    const pushed = async () => {
      const m = await s.next();
      assert.ok(m.type === 'config');
      return m.config;
    };

    await click(toggle('中英文之间自动加空格'));
    assert.equal((await pushed()).autoSpace, false);
    await saved('中英文之间自动加空格');
    await click(toggle('打中文时出候选'));
    assert.equal((await pushed()).chineseCandidates, false);
    await saved('打中文时出候选');
    await click(toggle('候选里带 emoji'));
    assert.equal((await pushed()).emojiCandidates, false);
    await saved('候选里带 emoji');
    await page.fill(field('可能转错的词，提示得多还是少'), '4');
    assert.equal((await pushed()).fixGap, 4);
    await click(toggle('打英文时出候选'));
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
    await page.fill(field('粘贴的内容两边的符号'), '«»');
    assert.deepEqual((await pushed()).pasteMarks, ['«', '»']);
    await page.waitFor(`${textOf(row('粘贴的内容两边的符号'))}.includes('«今天下午三...和充电器。»')`);

    await click(`${row('没上屏的字显示在哪')} button`, '普通');
    assert.equal((await pushed()).segmentDisplay, 'panel');
    await page.fill(field('悬浮条、候选条最多多宽'), '50');
    assert.equal((await pushed()).barMaxWidth, 50);

    await page.fill(field('每页候选数'), '7');
    assert.equal((await pushed()).perPage, 7);

    await page.fill(field('连按两次取消整段的间隔'), '0.8'); // 显示秒，存毫秒
    assert.equal((await pushed()).doubleCancelMs, 800);

    await openTab('按键');
    await choose(`${row('macOS')} [role=combobox]`, '右 ⌘');
    assert.equal((await pushed()).macosToggleKey, 'right-command');
    await page.fill(field('Emacs'), ' C-t ');
    assert.equal((await pushed()).emacsToggleKey, 'C-t');
    await click(`${row('Emacs')} button`, '恢复默认');
    assert.equal((await pushed()).emacsToggleKey, 'M-j');

    await page.fill(field('提交整段'), 'RET  C-j');
    assert.deepEqual((await pushed()).keymap.commit, ['RET', 'C-j']);
    assert.equal(
      await page.eval(
        `document.querySelector(${JSON.stringify(field('换第一处可能转错的词；打英文时选第一个补全'))}).value`,
      ),
      'TAB',
    );
    await page.fill(field('换第一处可能转错的词；打英文时选第一个补全'), 'TAB C-o');
    assert.deepEqual((await pushed()).keymap.accept, ['TAB', 'C-o']);
    s.close();
  });

  test('双拼方案：换内置的；自己写一份，写错了说是哪一行，存好了就用它；从文件读入', async () => {
    const section = 'section[aria-label="双拼方案"]';
    const dropdown = `${row('方案')} [role=combobox]`;
    const box = `${section} textarea`;
    const value = () => page.eval(`document.querySelector('${box}')?.value`);
    const write = async (text: string) => {
      await page.eval(`(() => { const e = document.querySelector('${box}'); e.focus(); e.select(); })()`);
      await page.send('Input.insertText', { text });
    };
    await openTab('常用');
    assert.deepEqual(await open(dropdown), [
      '微软',
      '小鹤',
      '自然码',
      '搜狗',
      '智能 ABC',
      '紫光',
      '拼音加加',
      '自己的布局',
    ]);
    await pick('小鹤');
    await saved('方案');
    assert.equal(ts.config.get().shuangpin, 'flypy');

    // 还没有自己的：先出来一个框，底稿是现在的方案，没存以前照用小鹤
    await choose(dropdown, '自己的布局');
    await page.waitFor(`!!document.querySelector('${box}')`);
    const draft: string = await value();
    assert.ok(draft.includes('方案名称=我的布局') && draft.includes('ang=H'), draft);
    assert.equal(ts.config.get().shuangpin, 'flypy');
    await shots('shuangpin');
    await click(`${section} button`, '不写了');
    await page.waitFor(`!document.querySelector('${box}')`);
    await page.waitFor(`document.querySelector('${dropdown}').innerText.includes('小鹤')`);

    await choose(dropdown, '自己的布局');
    await page.waitFor(`!!document.querySelector('${box}')`);
    await write('zh=V\nang H');
    await click(`${section} button`, '保存并使用');
    await page.waitFor(`${textOf(`${section} [role=alert]`)}?.startsWith('布局第 2 行“ang H”：没有等号')`);
    assert.equal(ts.config.get().shuangpin, 'flypy');
    assert.equal(await value(), 'zh=V\nang H', '写了的还在');
    await shots('shuangpin-error');

    await write(draft.replace('ing=K', 'ing=B').replace('ou=Z\n', ''));
    await click(`${section} button`, '保存并使用');
    await page.waitFor(`${textOf(`${section} [role=status].mt-2`)} === '存好了，从下一段起用它。'`);
    assert.equal(ts.config.get().shuangpin, 'custom');
    assert.equal(schemeOf(ts.config.get()).encode('xing'), 'xb');
    await page.waitFor(
      `${textOf(section)}.includes('个音节打不出来：') && ${textOf(section)}.includes('xb（xin、xing）')`,
    );
    await shots('shuangpin-saved');

    // 从文件读入：先放进框里，点了保存才用
    await page.eval(`(() => {
      const files = new DataTransfer();
      files.items.add(new File(['方案名称=文件里的\\nzh=A'], 'sp.dat'));
      const input = document.querySelector('${section} input[type=file]');
      input.files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await page.waitFor(`document.querySelector('${box}').value === '方案名称=文件里的\\nzh=A'`);
    await click(`${section} button`, '保存');
    await page.waitFor(`document.querySelector('${section} button[disabled]')?.innerText === '保存'`);
    assert.equal(schemeOf(ts.config.get()).name, '文件里的');

    // 换回微软：自己的留着，再选时不用重写
    await click(`${row('方案')} button`, '恢复默认');
    await page.waitFor(`!document.querySelector('${box}')`);
    assert.equal(ts.config.get().shuangpin, 'mspy');
    await choose(dropdown, '自己的布局');
    await page.waitFor(`document.querySelector('${box}')?.value.includes('文件里的')`);
    assert.equal(ts.config.get().shuangpin, 'custom');
    ts.config.set({ shuangpin: 'mspy', shuangpinLayout: '' });
    await page.eval('location.reload()');
    await page.waitFor(`!!document.querySelector('main') && !document.querySelector('${box}')`);
  });

  test('整句小模型：看得到占多少内存、每个字花多久；能从头数', async () => {
    await openTab('常用');
    await page.waitFor(`${textOf(row('现在'))}?.includes('正在用，占内存 512 MB，启动时读了 0.4 秒')`);
    const spent = row('打完一个字到显示，花了多久');
    assert.match(await page.eval(textOf(spent)), /还没有数/);
    for (const ms of [8.4, 12, 31]) reranker.record(ms, false);
    reranker.record(100, true);
    await click('button', '刷新');
    const want = '最近 4 次：一半在 12 毫秒以内，95% 在 100 毫秒以内，最慢 100 毫秒；其中 1 次没等到';
    await page.waitFor(`${textOf(spent)}.includes('${want}')`);
    await shots('rerank');
    await click('button', '从头数');
    await page.waitFor(`${textOf(spent)}.includes('还没有数')`);
  });

  test('应用：设过或切换过的直接列出来，其余收着；改了马上存；删掉就不见了', async () => {
    const { store } = ts.core;
    await openTab('应用和网站');
    const s = await TestSocket.login(ts.url);
    await s.request({ type: 'app.focus', app: 'com.tencent.xinWeChat' });
    assert.equal(await page.eval(`${textOf(row('微信'))}.includes('com.tencent.xinWeChat · 上次是中文')`), true);
    await click(`${row('微信')} button`, '英文');
    assert.deepEqual(await s.next(), { type: 'app.lang', app: 'com.tencent.xinWeChat', lang: 'en' });
    await saved('微信');
    await page.waitFor(`document.querySelector('${row('微信')} [aria-pressed=true]').innerText === '英文'`);
    s.close();

    assert.equal(
      await page.eval(`document.querySelector('section[aria-label="应用"] [aria-expanded=false]').innerText`),
      '没切换过的 2 个应用',
    );
    assert.equal(await page.eval(`!!document.querySelector('${row('访达')}')`), false);
    await click('section[aria-label="应用"] button', '没切换过的 2 个应用');
    await click(`${row('访达')} button`, '中文');
    await saved('访达');
    assert.equal(store.app('com.apple.finder')?.mode, 'zh');
    assert.equal(
      await page.eval(`!!document.querySelector('[data-slot=collapsible] ${row('访达')}')`),
      true,
      '改完不从眼前跳走',
    );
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
    assert.deepEqual(
      store.sites().map((s) => s.id),
      ['mail.example.co.jp', 'zhihu.com'],
    );
    await shots('sites');
    await click(`${section} button`, '全部删除…');
    assert.equal(store.sites().length, 2, '还要再点一下');
    await click(`${section} button`, '不删了');
    await click(`${section} button`, '全部删除');
    await click(`${section} button`, '删掉全部 2 个');
    await page.waitFor(`${textOf(section)}.includes('还没有记下网站')`);
    assert.deepEqual(store.sites(), []);
  });

  test('始终用普通模式的应用：移除自带的终端，从用过的应用里加，说明它不是终端，恢复默认', async () => {
    const list = () => ts.config.get().panelApps;
    await click(`${row('Warp')} button`, '移除');
    await page.waitFor(`!document.querySelector('${row('Warp')}')`);
    assert.ok(!list().includes('dev.warp.Warp-Stable'));
    const add = row('加一个应用');
    const candidates = await open(`${add} [role=combobox]`);
    assert.ok(
      candidates.includes('Warp') && candidates.includes('微信') && !candidates.includes('Ghostty'),
      candidates.join(),
    );
    await pick('微信');
    await click(`${add} button`, '添加');
    await page.waitFor(`!!document.querySelector('section[aria-label="普通模式"] ${row('微信')}')`);
    assert.equal(list().at(-1), 'com.tencent.xinWeChat');
    await saved('加一个应用');
    // 自带的终端不问；加进来的先当终端，关掉以后换行照旧
    assert.equal(await page.eval(`!!document.querySelector('${row('Ghostty是终端')}')`), false);
    assert.deepEqual(ts.config.get().notTerminals, []);
    await click(toggle('微信是终端'));
    await saved('微信是终端');
    assert.deepEqual(ts.config.get().notTerminals, ['com.tencent.xinWeChat']);
    await shots('apps');
    await click(`${add} button`, '恢复默认');
    await page.waitFor(`!document.querySelector('section[aria-label="普通模式"] ${row('微信')}')`);
    assert.deepEqual(list(), DEFAULT_PANEL_APPS);
    assert.deepEqual(ts.config.get().notTerminals, [], '移走以后不留着');
  });

  const words = 'section[aria-label="用户词库"]';
  const tab = (name: string) => click(`${words} [role=group] button`, name);
  const listed = () =>
    page.eval(`[...document.querySelectorAll('${words} [data-slot=word]')].map((e) => e.innerText)`) as Promise<
      string[]
    >;
  const listedIs = (count: number, first: string) =>
    page.waitFor(
      `document.querySelectorAll('${words} [data-slot=word]').length === ${count} && document.querySelector('${words} [data-slot=word]')?.innerText === '${first}'`,
    );
  const tick = (word: string) => click(`${words} li label`, word);
  /** 往搜索框里打字，不按回车：打完停一下就该搜。 */
  const search = async (text: string) => {
    await page.eval(
      `(() => { const e = document.querySelector('${words} input[type=search]'); e.focus(); e.select(); })()`,
    );
    if (text) await page.send('Input.insertText', { text });
    else
      for (const type of ['keyDown', 'keyUp'])
        await page.send('Input.dispatchKeyEvent', {
          type,
          key: 'Backspace',
          code: 'Backspace',
          windowsVirtualKeyCode: 8,
        });
  };

  test('用户词库：翻页、搜索、排序；勾上几个删掉；系统词只忘次数；删掉的能恢复', async () => {
    await openTab('词库和备份');
    const { store } = ts.core;
    await listedIs(20, '张一丰');
    assert.equal(
      await page.eval(`${textOf(`${words} [role=group]`)}.replace(/\\s+/g, ' ')`),
      '自造词 30 系统词 1 英文 1 删掉的 1',
    );
    await shots('words');
    await click(`${words} [data-slot=pages] button`, '下一页');
    await listedIs(10, '张七华');
    await choose(`${words} [role=combobox]`, '次数多的在前');
    await listedIs(20, '张十丰');

    await search('zhangsan');
    await listedIs(3, '张三丰');
    assert.equal(await page.eval(`${find(`${words} button[disabled]`, '选中的')}?.innerText`), '删除选中的 0 个');
    await tick('张三丰');
    await tick('张三华');
    await click(`${words} button`, '删除选中的 2 个');
    await listedIs(1, '张三明');
    await page.waitFor(`${textOf(`${words} [role=status]`)} === '删除了 2 个'`);
    assert.equal(store.word('zhang san feng', '张三丰'), undefined);
    assert.ok(store.word('zhang san ming', '张三明'));

    // 搜着的时候换一类：接着按同一个词搜
    await search('xihuan');
    await page.waitFor(`${textOf(words)}.includes('没有搜到')`);
    await tab('系统词');
    await listedIs(1, '喜欢');
    await tick('喜欢');
    await click(`${words} button`, '忘掉选中的 1 个');
    await page.waitFor(`${textOf(words)}.includes('忘掉了 1 个')`);
    assert.equal(store.word('xi huan', '喜欢'), undefined);
    assert.ok(!store.isHidden('xi huan', '喜欢'));
    await tab('删掉的');
    await listedIs(1, '西环');
    await click(`${words} label`, '选中这一页');
    await click(`${words} button`, '恢复选中的 1 个');
    await page.waitFor(`${textOf(words)}.includes('恢复了 1 个')`);
    assert.ok(!store.isHidden('xi huan', '西环'));

    // 最后一页删空了，退到前一页
    await search('');
    await tab('自造词');
    await click(`${words} [data-slot=pages] button`, '下一页');
    await page.waitFor(`document.querySelectorAll('${words} [data-slot=word]').length === 8`);
    await click(`${words} label`, '选中这一页');
    await click(`${words} button`, '删除选中的 8 个');
    await page.waitFor(
      `document.querySelectorAll('${words} [data-slot=word]').length === 20 && !document.querySelector('${words} [data-slot=pages]')`,
    );
    assert.equal((await listed()).length, 20);
  });

  test('导出存成文件；导入先对照、再点一次才换，换完整页是新的，配置推给客户端', async () => {
    await openTab('词库和备份');
    const { store } = ts.core;
    const dir = mkdtempSync(join(tmpdir(), 'remote-ime-export-'));
    const section = 'section[aria-label="导出和导入"]';
    const choose = async (file: string) => {
      const { result } = await page.send('Runtime.evaluate', {
        expression: `document.querySelector('${section} input[type=file]')`,
      });
      await page.send('DOM.setFileInputFiles', { files: [file], objectId: result.objectId });
    };
    try {
      await page.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: dir });
      await click(`${section} button`, '导出');
      const saved = () => readdirSync(dir).filter((f) => /^remote-ime-\d{4}-\d\d-\d\d\.json$/.test(f));
      for (let i = 0; i < 200 && !saved().length; i++) await new Promise((r) => setTimeout(r, 50));
      const file = join(dir, saved()[0] ?? '没有下载到');
      const data = JSON.parse(readFileSync(file, 'utf8'));
      assert.equal(data.words.length, 21);
      assert.equal(data.sites, undefined);

      // 之后多学了一个词、改了一项配置，再用刚才的文件换回来
      store.putWord({ pinyin: 'li si', text: '李四', count: 1, last: 1, made: true });
      ts.config.set({ perPage: 9 });
      const s = await TestSocket.login(ts.url);
      await choose(file);
      const confirm = `${section} ${confirmBox('确认导入')}`;
      await page.waitFor(`!!document.querySelector('${confirm}')`);
      const table = await page.eval(
        `[...document.querySelectorAll('${confirm} tbody tr')].map((r) => [...r.children].map((c) => c.innerText).join('|'))`,
      );
      assert.equal(table[0], '学到的词|22（自造 22）|21（自造 21）');
      assert.equal(table[4], '网站的中英设置|0|文件里没有，不变');
      await shots('import');
      for (const width of [860, 390]) {
        await page.resize(width);
        assert.ok(await page.eval(`document.documentElement.scrollWidth <= innerWidth`), `宽 ${width}`);
      }
      await click(`${confirm} button`, '不导入了');
      await page.waitFor(`!document.querySelector('${confirm}')`);
      assert.ok(store.word('li si', '李四'));

      await choose(file); // 同一个文件再选一次也要有反应
      await click(`${confirm} button`, '备份并导入');
      const m = await s.next();
      assert.ok(m.type === 'config' && m.config.perPage === 7);
      await page.waitFor(`${textOf(section)}.includes('导入好了')`);
      const backup = await page.eval(textOf(`${section} code`));
      assert.ok(existsSync(backup), backup);
      assert.equal(store.word('li si', '李四'), undefined);
      await page.waitFor(`document.querySelector(${JSON.stringify(field('每页候选数'))}).value === '7'`);
      await page.waitFor(`${textOf(`${words} [role=group]`)}.includes('自造词 20')`);
      s.close();

      writeFileSync(join(dir, 'other.json'), '{"a":1}');
      await choose(join(dir, 'other.json'));
      await page.waitFor(`${textOf(`${section} [role=alert]`)} === '不是 remote-ime 的用户数据导出文件'`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('备份到 R2：填好就连接并备份；填的时候切走再回来不会丢；看得到备份、恢复得了；口令对不上时说清楚；断开', async () => {
    await openTab('词库和备份');
    const { store } = ts.core;
    const r2 = await FakeR2.start();
    const section = 'section[aria-label="备份到 R2"]';
    /** 只打字、不按回车。 */
    const type = async (name: string, text: string) => {
      const input = `${section} input[name=${name}]`;
      await page.waitFor(`!!document.querySelector('${input}')`);
      await page.eval(`(() => { const e = document.querySelector('${input}'); e.focus(); e.select(); })()`);
      await page.send('Input.insertText', { text });
    };
    const said = (text: string) => page.waitFor(`${textOf(section)}.includes(${JSON.stringify(text)})`);
    try {
      await type('endpoint', `${r2.target.endpoint}/${r2.bucket}`);
      await type('accessKeyId', r2.target.accessKeyId);
      await type('secretAccessKey', 'wrong');
      await type('passphrase', PASSPHRASE);
      // 去 Cloudflare 的页面复制密钥，再切回来
      await page.eval(`document.dispatchEvent(new Event('visibilitychange'))`);
      await new Promise((r) => setTimeout(r, 200));
      assert.equal(
        await page.eval(`document.querySelector('${section} input[name=accessKeyId]').value`),
        r2.target.accessKeyId,
      );
      assert.equal(await page.eval(`document.querySelector('${section} input[name=passphrase]').type`), 'password');
      await click(`${section} label`, '显示密钥和口令');
      await page.waitFor(`document.querySelector('${section} input[name=passphrase]').type === 'text'`);
      await shots('r2-connect');
      await click(`${section} button`, '连接并备份');
      await said('填错了');
      await type('secretAccessKey', r2.target.secretAccessKey);
      await click(`${section} button`, '连接并备份');
      await said('上次备份成功');
      await said('还没有别的电脑');
      assert.equal(r2.keys.length, 3);
      assert.ok(!(await page.eval('document.documentElement.outerHTML')).includes(PASSPHRASE));

      await page.fill(`${section} ${row('这台电脑的名字')} input`, '公司 Mac');
      await page.waitFor(`${textOf(`${section} ${row('这台电脑的名字')}`)}.includes('已保存')`);
      await page.fill(`${section} ${row('R2 上留最近几份')} input`, '10');
      await page.waitFor(`${textOf(`${section} ${row('R2 上留最近几份')}`)}.includes('已保存')`);

      // 另一台电脑学的词合进来
      const words = store.snapshot().words.length;
      const t = tempDir();
      // 它的钟快一分钟：时间只记到秒，它导入和这台加入要是在同一秒，会算成加入以前的导入，这台就不跟着换
      const other = new UserStore(join(t.dir, 'user.db'), { now: () => Math.floor(Date.now() / 1000) + 60 });
      other.putWord({ pinyin: 'zhao liu', text: '赵六', count: 1, last: 1, made: true });
      const cloud = new Cloud({
        ...FAST,
        dataDir: t.dir,
        backupDir: join(t.dir, 'backups'),
        store: other,
        machine: () => 'other',
        log: () => {},
      });
      await cloud.rename('家里 Mac');
      await cloud.configure({ ...r2.target, passphrase: PASSPHRASE });
      await cloud.sync();
      await click(`${section} button`, '现在合并');
      await said('现在算上了“家里 Mac”');
      assert.equal(store.snapshot().words.length, words + 1);
      // 那台整份换掉了：这台跟着换，写明是哪台，能换回来
      other.replaceAll({ words: [], pairs: [], hidden: [] });
      await cloud.sync();
      await click(`${section} button`, '现在合并');
      await said('“家里 Mac”导入或恢复过备份');
      assert.equal(store.snapshot().words.length, 0);
      await click(`${section} button`, '换回来…');
      await click(`${section} button`, '备份并恢复');
      await said('恢复好了');
      assert.equal(store.snapshot().words.length, words + 1);
      await page.waitFor(`!${textOf(section)}.includes('导入或恢复过备份')`);
      other.close();
      t.cleanup();
      await click(`${section} ${toggle('和别的电脑合并词库')}`);
      await page.waitFor(`!${textOf(section)}.includes('现在算上了')`);
      assert.equal(ts.core.cloud.view.merge.on, false);
      store.deleteWord('zhao liu', '赵六');
      await shots('r2-connected');

      store.putWord({ pinyin: 'li si', text: '李四', count: 1, last: 1, made: true });
      await click(`${section} button`, '看 R2 上的备份');
      await said('公司 Mac（这台）');
      await click(`${section} button`, '恢复…');
      await page.waitFor(`!!document.querySelector('${section} ${confirmBox('确认恢复')}')`);
      await shots('r2-restore');
      for (const width of [860, 390]) {
        await page.resize(width);
        assert.ok(await page.eval(`document.documentElement.scrollWidth <= innerWidth`), `宽 ${width}`);
      }
      await click(`${section} button`, '备份并恢复');
      await said('恢复好了');
      assert.equal(store.word('li si', '李四'), undefined);

      r2.fail = () => 'drop';
      await click(`${section} button`, '现在备份');
      await said('连不上 R2');
      r2.fail = null;

      await click(`${section} button`, '改连接…');
      await type('passphrase', 'another passphrase');
      await click(`${section} button`, '连接并备份');
      await said('几台电脑要填同一个口令');
      await click(`${section} button`, '还是用这个口令');
      await said('上次备份成功');

      await click(`${section} button`, '断开…');
      await said('R2 上的备份不动');
      await page.eval(
        `[...document.querySelectorAll('${section} button')].find((b) => b.innerText === '断开').click()`,
      );
      await page.waitFor(`!!document.querySelector('${section} input[name=endpoint]')`);
      assert.equal(ts.core.cloud.view.settings, null);
    } finally {
      await r2.stop();
    }
  });

  test('恢复默认', async () => {
    await openTab('常用');
    await click(`${row('每页候选数')} button`, '恢复默认');
    await page.waitFor(`document.querySelector(${JSON.stringify(field('每页候选数'))}).value === '5'`);
    assert.equal(ts.config.get().perPage, 5);
    assert.equal(await page.eval(`${textOf(row('每页候选数'))}.includes('恢复默认')`), false);
  });

  test('填得不对：旁边写原因，不保存；改对了提示就没了', async () => {
    await page.fill(field('每页候选数'), '99');
    await page.waitFor(`${textOf(alert('每页候选数'))} === '要填 5 到 9 之间的数'`);
    await openTab('按键');
    await page.fill(field('右移一个字'), 'M-b');
    await page.waitFor(`${textOf(alert('右移一个字'))} === '这个键已经用在“左移到词首”上了'`);
    await page.fill(field('左移一个字'), 'b');
    await page.waitFor(`${textOf(alert('左移一个字'))}?.includes('要用来打字')`);
    await page.fill(field('Emacs'), 'C-f');
    await page.waitFor(`${textOf(alert('Emacs'))} === '这个键已经用在“右移一个字”上了'`);
    assert.equal(ts.config.get().emacsToggleKey, 'M-j');
    assert.equal(ts.config.get().perPage, 5);
    assert.deepEqual(ts.config.get().keymap.right, ['C-f', '<right>']);
    await shots('errors');
    await openTab('常用');
    await page.fill(field('每页候选数'), '6');
    await saved('每页候选数');
    assert.equal(await page.eval(`!!document.querySelector(${JSON.stringify(alert('每页候选数'))})`), false);
  });

  test('输入框：打字时不存，按回车或离开才存一次；只是切到别的窗口不算离开，没改也不存', async () => {
    await openTab('常用');
    const input = `document.querySelector(${JSON.stringify(field('参考光标前多少个字'))})`;
    const saves = () => ts.logs.filter((l) => l.startsWith('设置页改了配置'));
    const type = async (text: string) => {
      await page.eval(`(() => { ${input}.focus(); ${input}.select(); })()`);
      for (const c of text) await page.send('Input.insertText', { text: c });
    };
    ts.logs.length = 0;
    await type('120');
    assert.equal(await page.eval(`${input}.value`), '120');
    // 切到别的窗口：失去焦点的事件有，但焦点还在这个框里
    await page.eval(`${input}.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))`);
    assert.deepEqual(saves(), []);
    await page.eval(`${input}.blur()`);
    await saved('参考光标前多少个字');
    assert.equal(ts.config.get().contextChars, 120);
    await page.eval(`(() => { ${input}.focus(); ${input}.blur(); })()`);
    assert.equal(saves().length, 1);
    // 不对的留在框里，改回原来的，提示就没了，也不用再存
    await page.fill(field('参考光标前多少个字'), '999');
    await page.waitFor(`!!document.querySelector(${JSON.stringify(alert('参考光标前多少个字'))})`);
    assert.equal(await page.eval(`${input}.value`), '999');
    await page.fill(field('参考光标前多少个字'), '120');
    await page.waitFor(`!document.querySelector(${JSON.stringify(alert('参考光标前多少个字'))})`);
    assert.equal(saves().length, 1);
  });

  test('没存成：开关、下拉框回到原来的，旁边写原因', async () => {
    await openTab('常用');
    const before = ts.config.get();
    await page.eval(
      `(() => { window.realFetch = window.fetch; window.fetch = (p, o) => o?.method === 'PATCH' ? Promise.reject(new TypeError('断了')) : window.realFetch(p, o); })()`,
    );
    await click(toggle('中英文之间自动加空格'));
    await page.waitFor(`${textOf(alert('中英文之间自动加空格'))} === '连不上服务端，它在运行吗？'`);
    assert.equal(
      await page.eval(
        `document.querySelector(${JSON.stringify(toggle('中英文之间自动加空格'))}).getAttribute('aria-checked')`,
      ),
      String(before.autoSpace),
    );
    await openTab('按键');
    const dropdown = `${row('macOS')} [role=combobox]`;
    const shown = await page.eval(textOf(dropdown));
    await choose(dropdown, '左 Shift');
    await page.waitFor(`!!document.querySelector('${alert('macOS')}')`);
    assert.equal(before.macosToggleKey, 'right-command');
    assert.equal(shown, '右 ⌘');
    assert.equal(await page.eval(textOf(dropdown)), shown);
    await page.eval('window.fetch = window.realFetch');
  });

  test('宽窗口、窄窗口里都不横向溢出，说明和控件不重叠，出错提示也不顶歪', async () => {
    await openTab('常用');
    await page.fill(field('每页候选数'), '99'); // 带着一条出错提示一起量
    await page.waitFor(`!!document.querySelector(${JSON.stringify(alert('每页候选数'))})`);
    for (const name of TABS) {
      await openTab(name);
      for (const width of [1200, 860, 390]) {
        await page.resize(width);
        const problems = await page.eval(`(() => {
          const out = [];
          const box = (e) => e.getBoundingClientRect();
          const all = (selector) => [...document.querySelectorAll(selector)].filter((e) => e.checkVisibility());
          if (document.documentElement.scrollWidth > innerWidth) out.push('页面比窗口宽');
          const list = box(document.querySelector('[role=tablist]'));
          for (const t of all('[role=tab]')) {
            if (box(t).left < list.left || box(t).right > list.right || t.scrollWidth > t.clientWidth) out.push('Tab 放不下：' + t.innerText);
          }
          for (const e of all('section :is(button, input, label, li *, p)')) {
            const card = box(e.closest('section'));
            if (box(e).width && (box(e).left < card.left || box(e).right > card.right)) out.push('超出卡片：' + (e.innerText || e.tagName));
          }
          const rows = all('[data-slot=field]').filter((r) => r.querySelector('[data-slot=control]'));
          if (!rows.length) out.push('一行都没有');
          for (const r of rows) {
            const name = r.getAttribute('aria-label');
            const [card, about, control] = [r.parentElement, r.querySelector('[data-slot=field-content]'), r.querySelector('[data-slot=control]')].map(box);
            if (control.left < card.left || control.right > card.right || about.right > card.right) out.push(name + '：超出卡片');
            if (about.right > control.left && about.bottom > control.top) out.push(name + '：说明和控件重叠');
            if (about.width < 180) out.push(name + '：说明太窄');
            for (const c of r.querySelectorAll('[data-slot=control] > *')) if (box(c).height > 76) out.push(name + '：控件被挤成好几行');
          }
          return out;
        })()`);
        assert.deepEqual(problems, [], `${name}，宽 ${width}`);
      }
    }
    await openTab('常用');
    await page.fill(field('每页候选数'), '6');
  });

  test('在别处改了配置，切回来就是新的', async () => {
    await openTab('常用');
    ts.config.set({ separator: '/' });
    await page.eval(`document.dispatchEvent(new Event('visibilitychange'))`);
    await page.waitFor(`document.querySelector(${JSON.stringify(field('词与词之间的分隔符'))}).value === '/'`);
  });

  test('脚本没取到，或者服务端是旧的：写明要重启，不是一片空白', async () => {
    const reload = async () => {
      await page.goto('about:blank');
      await page.goto(`${base}${SETTINGS_PATH}`);
    };
    const block = (urls: string[]) => page.send('Network.setBlockedURLs', { urls });
    await page.send('Network.enable');
    await block(['*/settings/*.js']); // 脚本没取到
    await reload();
    await page.waitFor(`getComputedStyle(document.querySelector('.stuck')).visibility === 'visible'`);
    await block([]);
    // 正常打开时没有这一句
    await reload();
    await page.waitFor(`!!document.querySelector('main')`);
    assert.equal(await page.eval(`!!document.querySelector('.stuck')`), false);
    // 文件都在、接口没有
    await page.eval(
      `(() => { const real = window.fetch; window.fetch = (p, o) => p === '/api/sites' ? Promise.resolve(new Response('{"error":"没有这个接口"}', { status: 404 })) : real(p, o); })()`,
    );
    await page.eval(`document.dispatchEvent(new Event('visibilitychange'))`);
    await page.waitFor(`${textOf('[role=alert]')}?.includes('服务端还是旧的')`);
  });

  test('别的网页（本机另一个端口）带着 cookie 也读不到、改不了、连不上', async () => {
    const other = createServer((_req, res) =>
      res.writeHead(200, { 'content-type': 'text/html' }).end('<p>别的网页</p>'),
    );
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

  test('局域网连接：没开时说怎么开；开了显示地址和指纹，从那个地址打开也能用', async () => {
    const section = '[aria-label="局域网连接"]';
    await page.goto(`${base}${SETTINGS_PATH}#advanced`);
    await page.waitFor(`!!document.querySelector('input[type=password]')`);
    await page.fill('input[type=password]', PASSWORD);
    await page.waitFor(`${textOf(section)}?.includes('pnpm server --remote')`);

    const data = tempDir();
    const certificate = loadCertificate(data.dir);
    reranker.resetTiming();
    const lan = await startTestServer({ remote: { port: 0, certificate }, reranker });
    try {
      const password = 'long-enough-password';
      setPassword(lan.core.store, password);
      const { urls, port } = lan.server.remote!;
      const at = (urls[0] ?? `wss://127.0.0.1:${port}`).replace('wss:', 'https:');
      // 自己生成的证书，浏览器会先警告一次；这里当成已经点了“继续访问”
      await page.send('Security.setIgnoreCertificateErrors', { ignore: true });
      await page.goto(`${at}${SETTINGS_PATH}#advanced`);
      await page.waitFor(`!!document.querySelector('input[type=password]')`);
      await page.fill('input[type=password]', password);
      await page.waitFor(`${textOf(section)}?.includes(${JSON.stringify(certificate.fingerprint)})`);
      for (const url of urls) assert.ok((await page.eval(textOf(section))).includes(url), url);
      await shots('remote');

      // 在手机那么窄的窗口里量网络来回。真的量要 20 秒，这里把隔的 0.2 秒缩短
      const line = row('从这台设备打字，网络要多久');
      const button = `${line} button`;
      await page.eval(`(() => {
        const real = setTimeout;
        window.setTimeout = (f, ms, ...more) => real(f, ms === 200 ? 10 : ms, ...more);
      })()`);
      await page.resize(390, true);
      const logged = lan.logs.length;
      await click(button, '量一下来回');
      await page.waitFor(`/第 [3-9]\\d 次/.test(${textOf(line)})`);
      if (shotDir) await page.screenshot(join(shotDir, 'measuring-phone.png'), { width: 390, mobile: true });
      await click(button, '停');
      await page.waitFor(`${textOf(line)}.includes('一半在')`); // 停了也写着量到的
      for (const ms of [8.4, 12, 31]) reranker.record(ms, false);
      await click(button, '再量一次');
      await page.waitFor(`${textOf(line)}.includes('100 次里有')`);
      const said: string = await page.eval(textOf(line));
      assert.match(
        said,
        /\n网络来回：一半在 [\d.]+ 毫秒以内，95% 在 [\d.]+ 毫秒以内\n超过 100 毫秒的：100 次里有 \d+ 次\n/,
      );
      assert.match(said, /服务端算一个字另要：一半在 12 毫秒以内，95% 在 31 毫秒以内（最近 3 个字）/);
      assert.ok(await page.eval(`document.documentElement.scrollWidth <= innerWidth`));
      if (shotDir) {
        await page.screenshot(join(shotDir, 'measured-phone-light.png'), { width: 390, mobile: true });
        await page.screenshot(join(shotDir, 'measured-phone-dark.png'), { width: 390, mobile: true, dark: true });
      }
      assert.equal(lan.logs.length, logged, '量的时候不记日志');

      // 量到一半断线：停下来，说清楚，还能再量
      await click(button, '再量一次');
      await page.waitFor(`/第 [3-9]\\d 次/.test(${textOf(line)})`);
      const network = { latency: 0, downloadThroughput: -1, uploadThroughput: -1 };
      await page.send('Network.emulateNetworkConditions', { ...network, offline: true });
      await page.waitFor(`${textOf(`${line} [role=alert]`)}?.includes('没有回应')`);
      await page.send('Network.emulateNetworkConditions', { ...network, offline: false });
      page.errors.length = 0; // 浏览器自己会记一条“连不上”
      await click(button, '再量一次');
      await page.waitFor(`${textOf(line)}.includes('100 次里有')`);
      assert.equal(await page.eval(`!!document.querySelector(${JSON.stringify(`${line} [role=alert]`)})`), false);
      await page.resize(860);

      await openTab('常用');
      await page.fill(field('每页候选数'), '7');
      await saved('每页候选数');
      assert.equal(lan.config.get().perPage, 7);
      assert.deepEqual(page.errors, []);
    } finally {
      await page.send('Security.setIgnoreCertificateErrors', { ignore: false });
      await lan.stop();
      data.cleanup();
    }
  });

  test('改页面用的开发服务器（pnpm dev）：只在本机，接得上真的服务端，别的网页照样打不进来', async () => {
    const web = fileURLToPath(new URL('../../web/', import.meta.url));
    const vite = join(web, 'node_modules/vite/bin/vite.js');
    // 不用平时的 17322，也不理会 Vite 的“只许开一个”：你可能正开着
    const free = createServer();
    await new Promise<void>((ok) => free.listen(0, '127.0.0.1', ok));
    const { port } = free.address() as AddressInfo;
    await new Promise((ok) => free.close(ok));
    const dev = spawn(process.execPath, [vite, '--port', String(port), '--bypass-lock'], {
      cwd: web,
      env: { ...process.env, REMOTE_IME_PORT: String(ts.server.port) },
      stdio: 'ignore',
    });
    try {
      const at = `http://127.0.0.1:${port}`;
      for (let i = 0; i < 200 && !(await fetch(`${at}${SETTINGS_PATH}`).catch(() => null)); i++)
        await new Promise((r) => setTimeout(r, 50));
      await page.goto(`${at}${SETTINGS_PATH}`);
      await page.waitFor(`!!document.querySelector('input[type=password]')`, 30_000);
      await page.fill('input[type=password]', PASSWORD);
      await page.waitFor(`!!document.querySelector('main')`);
      await page.fill(field('每页候选数'), '8');
      await saved('每页候选数');
      assert.equal(ts.config.get().perPage, 8);
      // 别的网页：接口由服务端拒绝，源码也不给跨域读
      const other = { origin: 'http://127.0.0.1:1' };
      assert.equal((await fetch(`${at}/api/config`, { headers: other })).status, 403);
      const source = await fetch(`${at}/web/settings/main.tsx`, { headers: other });
      assert.equal(source.headers.get('access-control-allow-origin'), null);
      assert.deepEqual(page.errors, []);
    } finally {
      dev.kill();
    }
  });
});
