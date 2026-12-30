// 用真的 Chrome 开网页的小工具：无界面启动，经过 Chrome 自带的调试协议（CDP）控制，不加依赖。
// 每次用一个临时的用户目录，不碰你平时用的 Chrome。

/* eslint-disable @typescript-eslint/no-explicit-any -- 调试协议的返回值和页面里算出来的值什么形状都有 */

import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CANDIDATES = [
  process.env.CHROME_PATH,
  'google-chrome',
  'chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter((p): p is string => !!p);

/** 本机的 Chrome；没装就是 undefined。 */
export const chromePath = CANDIDATES.find((p) => spawnSync(p, ['--version']).status === 0);

export class Chrome {
  /** 页面里没接住的错误和控制台里的错误（网络请求的 401 之类不算）。 */
  readonly errors: string[] = [];
  private readonly ws: WebSocket;
  private readonly stop: () => Promise<void>;
  private session: string | undefined;
  private nextId = 1;
  private readonly waiting = new Map<number, { ok: (v: any) => void; fail: (e: Error) => void }>();

  private constructor(ws: WebSocket, stop: () => Promise<void>) {
    this.ws = ws;
    this.stop = stop;
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(String(e.data));
      if (m.id !== undefined) {
        const w = this.waiting.get(m.id);
        this.waiting.delete(m.id);
        if (m.error) w?.fail(new Error(m.error.message));
        else w?.ok(m.result);
      } else if (m.method === 'Runtime.exceptionThrown') {
        const d = m.params.exceptionDetails;
        this.errors.push(d.exception?.description ?? d.text);
      } else if (
        m.method === 'Log.entryAdded' &&
        m.params.entry.level === 'error' &&
        m.params.entry.source !== 'network'
      ) {
        this.errors.push(m.params.entry.text);
      }
    });
  }

  static async launch(): Promise<Chrome> {
    const dir = mkdtempSync(join(tmpdir(), 'remote-ime-chrome-'));
    const p = spawn(
      chromePath!,
      [
        '--headless=new',
        '--remote-debugging-port=0',
        `--user-data-dir=${dir}`,
        '--no-first-run',
        '--no-default-browser-check',
        'about:blank',
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    const exited = new Promise<void>((ok) => p.once('exit', () => ok()));
    const stop = async () => {
      p.kill();
      await exited;
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    };
    try {
      const url = await new Promise<string>((ok, fail) => {
        let err = '';
        p.stderr.on('data', (d) => {
          err += d;
          const m = /DevTools listening on (ws:\S+)/.exec(err);
          if (m) ok(m[1]!);
        });
        p.once('exit', () => fail(new Error(`Chrome 没起来：${err}`)));
        setTimeout(() => fail(new Error(`等 Chrome 启动超时：${err}`)), 60_000).unref();
      });
      const ws = new WebSocket(url);
      await new Promise((ok, fail) => {
        ws.addEventListener('open', ok, { once: true });
        ws.addEventListener('error', () => fail(new Error('连不上 Chrome')), { once: true });
      });
      const c = new Chrome(ws, stop);
      const { targetId } = await c.send('Target.createTarget', { url: 'about:blank' });
      c.session = (await c.send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
      for (const domain of ['Page', 'Runtime', 'Log']) await c.send(`${domain}.enable`);
      return c;
    } catch (err) {
      await stop();
      throw err;
    }
  }

  async close(): Promise<void> {
    this.ws.close();
    await this.stop();
  }

  send(method: string, params: object = {}): Promise<any> {
    const id = this.nextId++;
    return new Promise((ok, fail) => {
      this.waiting.set(id, { ok, fail });
      this.ws.send(JSON.stringify({ id, method, params, ...(this.session ? { sessionId: this.session } : {}) }));
    });
  }

  async goto(url: string): Promise<void> {
    await this.send('Page.navigate', { url });
    await this.waitFor(`location.href === ${JSON.stringify(url)} && document.readyState === 'complete'`);
  }

  /** 在页面里算一个表达式，返回结果（要能转成 JSON）；是 Promise 就等它。 */
  async eval(expression: string): Promise<any> {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }

  /** 等到表达式为真，返回它的值。 */
  async waitFor(expression: string, ms = 10_000): Promise<any> {
    const end = Date.now() + ms;
    for (;;) {
      const v = await this.eval(expression).catch(() => undefined); // 正在换页面时会出错，再试
      if (v) return v;
      if (Date.now() > end)
        throw new Error(
          `等不到：${expression}\n页面现在：${await this.eval('document.body?.innerText').catch(String)}\n错误：${this.errors.join('\n')}`,
        );
      await new Promise((r) => setTimeout(r, 30));
    }
  }

  /** 像人一样改一个输入框：全选、打字、按回车。 */
  async fill(selector: string, text: string): Promise<void> {
    await this.eval(
      `(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.focus(); e.select(); })()`,
    );
    await this.send('Input.insertText', { text });
    for (const type of ['keyDown', 'keyUp']) {
      await this.send('Input.dispatchKeyEvent', {
        type,
        key: 'Enter',
        code: 'Enter',
        windowsVirtualKeyCode: 13,
        ...(type === 'keyDown' ? { text: '\r' } : {}),
      });
    }
  }

  /** 像人一样用鼠标点一个元素（表达式算出来的）：滚到看得见的地方，按下、松开。下拉框认的是这些，不认 click()。 */
  async mouse(element: string): Promise<void> {
    const at = await this.waitFor(`((e) => {
      if (!e?.checkVisibility()) return null;
      e.scrollIntoView({ block: 'center', behavior: 'instant' });
      const r = e.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })(${element})`);
    const button = { ...at, button: 'left', clickCount: 1 };
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...button });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...button });
  }

  /** 改窗口的宽度；mobile 是当成手机：滚动条不占地方，按页面自己说的缩放。 */
  async resize(width: number, mobile = false): Promise<void> {
    await this.send('Emulation.setDeviceMetricsOverride', { width, height: 700, deviceScaleFactor: 2, mobile });
  }

  /** 整页截图，存成 PNG。 */
  async screenshot(file: string, opts: { dark?: boolean; width?: number; mobile?: boolean } = {}): Promise<void> {
    await this.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: opts.dark ? 'dark' : 'light' }],
    });
    await this.resize(opts.width ?? 860, opts.mobile);
    // 换深浅色时，按钮、输入框的颜色是渐变过去的，等变完再拍
    await this.eval(`(async () => {
      for (let i = 0; i < 2; i++) await new Promise((ok) => requestAnimationFrame(ok));
      await Promise.allSettled(document.getAnimations().map((a) => a.finished));
    })()`);
    const { cssContentSize: s } = await this.send('Page.getLayoutMetrics');
    const { data } = await this.send('Page.captureScreenshot', {
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: s.width, height: s.height, scale: 1 },
    });
    writeFileSync(file, Buffer.from(data, 'base64'));
  }
}
