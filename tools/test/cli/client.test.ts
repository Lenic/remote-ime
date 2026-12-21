// 命令行模拟客户端连真的服务端（小词库）：打一段、选候选、提交；连按两次 C-g 取消；M-j；
// 上屏后退格撤回学习；断线时 Enter 按副本上屏；服务端重启后 seg.resume 接着编辑。

import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';

import { startServer, type ImeServer } from '../../../server/src/net/index.ts';
import { openTestCore, PASSWORD, until } from '../../../server/test/net/fixtures.ts';
import { ImeClient } from '../../src/cli/client.ts';
import { segmentText } from '../../src/cli/render.ts';

const tc = openTestCore();
let server: ImeServer = await startServer({ core: tc.core, config: tc.config, port: 0, log: () => {} });
const url = () => `ws://127.0.0.1:${server.port}`;
after(async () => {
  await server.close();
  tc.close();
});

async function connected(opts: { noContext?: boolean } = {}): Promise<ImeClient> {
  const c = new ImeClient({ url: url(), password: PASSWORD, reconnect: { minMs: 50, maxMs: 200 }, ...opts });
  c.connect();
  await until(() => c.link === 'online');
  return c;
}

/** 一个一个地按键，按完等所有回复回来。 */
async function press(c: ImeClient, ...names: string[]): Promise<void> {
  for (const n of names) c.key(n);
  await until(() => c.idle);
}

const keys = (s: string) => Array.from(s);
const view = (c: ImeClient) => (c.seg ? segmentText(c.seg.state) : null);

describe('命令行模拟客户端', () => {
  test('中文状态下打字母开一段；左移出候选、选候选；回车提交到文档', async () => {
    const c = await connected();
    try {
      await press(c, ...keys('vhsjfg'));
      assert.equal(view(c), '张三·风|'); // 整段正好是一个系统词时照 librime 拆开（架构 4.2）
      const bar = () => c.seg?.state.candidates ?? null;
      assert.equal(bar(), null);
      await press(c, 'M-b');
      const k = bar()!.items.findIndex((x) => x.text === '丰');
      assert.ok(k >= 0);
      await press(c, String(k + 1));
      assert.equal(view(c), '张三·[丰]|');
      await press(c, 'RET');
      assert.equal(c.seg, null);
      assert.equal(c.doc, '张三丰');
      assert.ok(c.lastRtt !== null && c.lastRtt < 1000);
      // 英文状态：C-\ 切换，字母直接进文档
      await press(c, 'C-\\', ...keys('ok'), 'SPC');
      assert.equal(c.doc, '张三丰ok ');
      await press(c, 'C-\\');
      assert.equal(c.mode, 'zh');
    } finally {
      c.stop();
    }
  });

  test('段里的键按服务端下发的键位表发：C-a、C-f、M-n、C-d、退格、Tab 不起作用', async () => {
    const c = await connected();
    try {
      await press(c, ...keys('nihkwo'));
      assert.equal(view(c), '你好·我|');
      await press(c, 'C-a');
      assert.equal(view(c), '|你好·我');
      await press(c, 'C-f');
      assert.equal(c.seg!.state.candidates!.highlight, 1);
      await press(c, 'TAB', 'C-d');
      assert.equal(view(c), '|好·我');
      await press(c, 'C-e', 'DEL');
      assert.equal(view(c), '好|');
      await press(c, 'SPC');
      assert.equal(c.doc, '好');
    } finally {
      c.stop();
    }
  });

  test('C-g 撤销锁定，0.5 秒内连按两次取消整段', async () => {
    const c = await connected();
    try {
      await press(c, ...keys('woxihr'), 'C-a', 'SPC');
      assert.match(view(c)!, /^\[我\]/);
      await press(c, 'C-g');
      assert.doesNotMatch(view(c)!, /\[/);
      await new Promise((r) => setTimeout(r, 600)); // 隔开，不算连按
      await press(c, 'C-g', 'C-g');
      assert.equal(c.seg, null);
      assert.equal(c.doc, '');
    } finally {
      c.stop();
    }
  });

  test('反引号开英文段：空格照打，第二个空格提交；M-j 把左边的字母转成一段', async () => {
    const c = await connected();
    try {
      await press(c, '`', ...keys('Hi'), 'SPC');
      assert.equal(c.seg?.state.lang, 'en');
      await press(c, 'SPC');
      assert.equal(c.doc, 'Hi');
      await press(c, 'C-\\', ...keys(' nihkwo'), 'C-\\', 'M-j');
      assert.equal(view(c), '你好·我|');
      assert.equal(c.doc, 'Hi ');
      await press(c, 'RET');
      assert.equal(c.doc, 'Hi 你好我');
    } finally {
      c.stop();
    }
  });

  test('上屏后 2 秒内按退格：服务端撤回这次学习', async () => {
    const c = await connected();
    try {
      const count = () => tc.core.store.word('ni hao', '你好')?.count ?? 0;
      const before = count();
      await press(c, ...keys('nihkwo'), 'RET');
      await until(() => count() === before + 1);
      await press(c, 'DEL', 'DEL'); // 删到“你好”里面，这次学的“你好”就撤回
      assert.equal(c.doc, '你');
      await until(() => count() === before);
    } finally {
      c.stop();
    }
  });

  test('读不到光标前文字的模拟：开段时发 lastCommit 而不是 context', async () => {
    const c = await connected({ noContext: true });
    try {
      const sent: string[] = [];
      const ws = (c as unknown as { ws: WebSocket }).ws;
      const orig = ws.send.bind(ws);
      ws.send = (d: string) => {
        sent.push(d);
        orig(d);
      };
      await press(c, ...keys('nihk'), 'RET', ...keys('wo'));
      const starts = sent.map((s) => JSON.parse(s)).filter((m) => m.type === 'seg.start');
      assert.equal(starts[0].context, undefined);
      assert.equal(starts[0].lastCommit, undefined);
      assert.equal(starts[1].lastCommit, 2);
      assert.equal(starts[1].context, undefined);
      await press(c, 'RET');
    } finally {
      c.stop();
    }
  });

  test('断线：有段时回车按副本原样上屏；服务端重启后自动重连，用 seg.resume 接着编辑', async () => {
    const c = await connected();
    try {
      await press(c, ...keys('tmqiv'));
      assert.equal(view(c), '天·气v|');
      const port = server.port;
      await server.close();
      await until(() => c.link === 'offline');
      await press(c, 'C-a'); // 断线时别的键不起作用
      assert.equal(view(c), '天·气v|');
      await press(c, 'RET');
      assert.equal(c.doc, '天气v');
      assert.equal(c.seg, null);

      // 断线时没有段：字母原样当英文
      await press(c, 'a');
      assert.equal(c.doc, '天气va');

      server = await startServer({ core: tc.core, config: tc.config, port, log: () => {} });
      await until(() => c.link === 'online', 5000);
      await press(c, ...keys('nihkwo'));
      assert.equal(view(c), '你好·我|');

      // 再断一次，这回带着段重连
      await server.close();
      await until(() => c.link === 'offline');
      server = await startServer({ core: tc.core, config: tc.config, port, log: () => {} });
      await until(() => c.link === 'online', 5000);
      await until(() => c.idle);
      assert.equal(view(c), '你好·我|');
      await press(c, 'C-a', 'SPC');
      assert.match(view(c)!, /^\[/);
      await press(c, 'RET');
      assert.equal(c.doc, '天气va你好我');
    } finally {
      c.stop();
    }
  });

  test('密码错：不再重连，报告原因', async () => {
    let fatal = '';
    const c = new ImeClient({ url: url(), password: 'wrong', onFatal: (m) => (fatal = m) });
    c.connect();
    await until(() => fatal !== '');
    assert.match(fatal, /密码/);
    assert.match(c.notice, /登录失败/);
  });
});
