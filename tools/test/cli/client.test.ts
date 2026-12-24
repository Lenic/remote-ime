// 命令行模拟客户端连真的服务端（小词库）：打一段、选候选、提交；连按两次 C-g 取消；M-j；
// 上屏后退格撤回学习；断线时 Enter 按副本上屏；服务端重启后 seg.resume 接着编辑。

import type { ImeServer } from '../../../server/src/net/index.ts';

import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';

import { startServer } from '../../../server/src/net/index.ts';
import { openTestCore, PASSWORD, until } from '../../../server/test/net/fixtures.ts';
import { BAR_GRACE_MS, ImeClient } from '../../src/cli/client.ts';
import { segmentText } from '../../src/cli/render.ts';

const tc = openTestCore();
let server: ImeServer = await startServer({ core: tc.core, config: tc.config, port: 0, log: () => {} });
const url = () => `ws://127.0.0.1:${server.port}`;
after(async () => {
  await server.close();
  tc.close();
});

async function connected(
  opts: { noContext?: boolean; apps?: string[]; readClipboard?: () => string } = {},
): Promise<ImeClient> {
  const c = new ImeClient({ url: url(), password: PASSWORD, reconnect: { minMs: 50, maxMs: 200 }, ...opts });
  c.connect();
  await until(() => c.link === 'online');
  await until(() => c.idle);
  return c;
}

/** 记下客户端发出去的消息。 */
function spy(c: ImeClient): Record<string, unknown>[] {
  const sent: Record<string, unknown>[] = [];
  const ws = (c as unknown as { ws: WebSocket }).ws;
  const orig = ws.send.bind(ws);
  ws.send = (d: string) => {
    sent.push(JSON.parse(d) as Record<string, unknown>);
    orig(d);
  };
  return sent;
}

/** 等日志里出现匹配的一行，返回这一行。 */
async function logged(c: ImeClient, re: RegExp): Promise<string> {
  await until(() => c.logs.some((l) => re.test(l)));
  return c.logs.find((l) => re.test(l))!;
}

/** 一个一个地按键，按完等所有回复回来。 */
async function press(c: ImeClient, ...names: string[]): Promise<void> {
  for (const n of names) c.key(n);
  await until(() => c.idle);
}

/** 停下来，等边打边出的候选条显示出来、看清楚。 */
async function pause(c: ImeClient): Promise<void> {
  await until(() => c.candidates !== null);
  await new Promise((r) => setTimeout(r, BAR_GRACE_MS + 20));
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
      assert.equal(bar()!.highlight, -1); // 段尾边打边出的，默认不高亮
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

  test('段尾边打边出的候选：数字直接选，往后猜的词把没打的音节补上；C-g 撤回后数字就是数字；连按两次照样取消', async () => {
    const c = await connected();
    try {
      await press(c, ...keys('ni'));
      assert.equal(c.seg!.state.candidates!.items[0]!.text, '你好');
      await pause(c);
      await press(c, '1');
      assert.equal(view(c), '[你][好]|');
      assert.equal(c.seg!.state.candidates, null);
      await press(c, 'C-g', '2');
      assert.equal(view(c), '你2|');
      await press(c, ...keys('xi'));
      assert.ok(c.seg!.state.candidates);
      await press(c, 'C-g', 'C-g');
      assert.equal(c.seg, null);
    } finally {
      c.stop();
    }
  });

  test('emoji 候选：按数字换成 emoji，C-g 换回去；回车上屏', async () => {
    const c = await connected();
    try {
      await press(c, ...keys('nihktmqi'));
      const n = c.seg!.state.candidates!.items.length;
      assert.equal(c.seg!.state.candidates!.items[n - 1]!.text, '🌈');
      await pause(c);
      await press(c, String(n));
      assert.equal(view(c), '🌈|');
      await press(c, 'C-g');
      assert.equal(view(c), '你好·天气|');
      await press(c, ...keys('wotmqi'));
      await pause(c);
      await press(c, String(c.candidates!.items.length), 'RET');
      assert.equal(c.doc, '你好天气我⛅');
    } finally {
      c.stop();
    }
  });

  test('边打边出的候选停下来才显示：接着打就收起，没显示时数字就是数字，刚冒出来的一瞬间也是', async () => {
    const c = await connected();
    try {
      const sent = spy(c);
      await press(c, ...keys('ni'));
      assert.ok(c.seg!.state.candidates, '服务端已经给了候选');
      assert.equal(c.candidates, null);
      await press(c, '1');
      assert.equal(view(c), '你1|');
      assert.equal(sent.at(-1)!.unseen, true);
      await press(c, ...keys('xi'));
      const t0 = performance.now();
      await until(() => c.candidates !== null);
      assert.ok(performance.now() - t0 > 300, '停够了才显示');
      await press(c, '2'); // 刚冒出来，来不及看
      assert.equal(view(c), '你1喜2|');
      await press(c, ...keys('xi'));
      await pause(c);
      await press(c, 'n');
      assert.equal(c.candidates, null, '接着打就收起');
      await press(c, 'i');
      await pause(c);
      const top = c.candidates!.items[0]!.text;
      await press(c, '1');
      assert.equal(sent.at(-1)!.unseen, undefined);
      assert.ok(view(c)!.includes(`[${Array.from(top)[0]}]`), '看清楚了再按就是选');
    } finally {
      c.stop();
    }
  });

  test('C-f、M-n 马上叫出候选条；光标左移后不用等；没显示时 C-g 直接撤销锁定', async () => {
    const c = await connected();
    try {
      await press(c, ...keys('ni'), 'M-n');
      assert.equal(c.candidates!.highlight, -1);
      assert.equal(c.candidates!.page, 0);
      await press(c, 'x', 'i');
      assert.equal(c.candidates, null);
      // 连着按，不等回复：C-f 叫出来的，后面的空格选它
      c.key('C-f');
      c.key('SPC');
      await until(() => c.idle);
      assert.ok(c.seg!.state.units.some((u) => u.lockId !== undefined));
      await press(c, ...keys('xi'));
      assert.ok(c.seg!.state.candidates);
      assert.equal(c.candidates, null);
      await press(c, 'C-g');
      assert.ok(!c.seg!.state.units.some((u) => u.lockId !== undefined), '不用先收起候选');
      await press(c, 'M-b');
      assert.equal(c.candidates!.highlight, 0);
    } finally {
      c.stop();
    }
  });

  test('粘贴：C-v、C-y 读剪贴板，在终端里直接粘贴也行；上屏的是全文，日志里只有几个字', async () => {
    let clip = 'hunter2。\nsecret';
    const c = await connected({ readClipboard: () => clip });
    try {
      const sent = spy(c);
      await press(c, 'n', 'i', 'C-v');
      assert.equal(sent.at(-1)!.type, 'seg.paste');
      assert.equal(view(c), '你hunter2。⏎secret（共 15 字）|');
      await press(c, 'M-b', 'C-d', 'C-y');
      assert.equal(view(c), '你hunter2。⏎secret（共 15 字）|');
      c.paste('direct');
      await until(() => c.idle);
      c.query('seg');
      c.query('segs');
      await until(() => c.idle);
      await press(c, 'RET');
      assert.equal(c.doc, '你 hunter2。\nsecretdirect');
      // 文档里有了粘贴的内容：下一段的上下文也不写进日志
      await press(c, 'w', 'o');
      c.query('ctx');
      // 没有段时直接粘贴的进文档；断线时在段里不起作用
      await press(c, 'RET');
      c.paste('secret again');
      await until(() => c.idle);
      assert.ok(c.doc.endsWith('我secret again'));
      const log = c.logs.join('\n');
      for (const word of ['hunter2', 'secret', 'direct']) assert.ok(!log.includes(word), log);
      assert.match(log, /C-v 〔粘贴 15 字〕 → 你〔粘贴 15 字〕\|/);
      assert.match(log, /上屏「你 〔粘贴 15 字〕〔粘贴 6 字〕」/);
      // 空的、太长的：段不动
      await press(c, 'n', 'i');
      const n = sent.length;
      clip = '';
      await press(c, 'C-v');
      clip = 'x'.repeat(10_001);
      await press(c, 'C-v');
      assert.equal(sent.length, n);
      assert.match(c.notice, /最多粘贴 10000/);
      assert.equal(view(c), '你|');
    } finally {
      c.stop();
    }
  });

  test('粘贴过的段断线重连后接着编辑，全文还在；断线时按回车上屏全文', async () => {
    const c = await connected();
    try {
      await press(c, 'n', 'i', 'C-v'); // 读不了剪贴板：说一声，段不动
      assert.match(c.notice, /直接粘贴/);
      const text = `开头\n${'长'.repeat(500)}\n结尾`;
      c.paste(text);
      await until(() => c.idle);
      (c as unknown as { ws: WebSocket }).ws.close();
      await until(() => c.link === 'offline');
      await until(() => c.link === 'online' && c.idle);
      await press(c, 'h', 'k');
      assert.equal(c.seg!.state.text, `你${text}好`);
      await press(c, 'RET');
      assert.equal(c.doc, `你${text}好`);
    } finally {
      c.stop();
    }
  });

  test('Tab 选高亮的下一个：没有高亮选第一个，左移后选第二个；没显示时不起作用，也不重新等停顿', async () => {
    const c = await connected();
    try {
      const sent = spy(c);
      await press(c, ...keys('ni'));
      const t0 = performance.now();
      await new Promise((r) => setTimeout(r, 250));
      await press(c, 'TAB');
      assert.equal(sent.at(-1)!.op, 'pickNext');
      assert.equal(sent.at(-1)!.unseen, true);
      assert.equal(view(c), '你|');
      await until(() => c.candidates !== null);
      assert.ok(performance.now() - t0 < 700, '从打字算起停够了就显示，不从 Tab 算');
      await press(c, 'TAB'); // 刚冒出来，来不及看
      assert.equal(view(c), '你|');
      assert.ok(c.candidates, '候选条还在，不闪');
      await pause(c);
      await press(c, 'TAB');
      assert.equal(view(c), '[你][好]|');
      await press(c, ...keys('xi'), '<left>');
      const second = c.candidates!.items[1]!.text;
      await press(c, 'TAB');
      assert.ok(view(c)!.endsWith(`[${second}]|`), view(c)!);
    } finally {
      c.stop();
    }
  });

  test('停顿设成 0：和以前一样一直显示，数字直接选', async () => {
    const c = await connected();
    try {
      tc.config.set({ candidateDelayMs: 0 });
      await until(() => c.config.candidateDelayMs === 0);
      await press(c, ...keys('ni'));
      assert.ok(c.candidates);
      await press(c, '1');
      assert.equal(view(c), '[你][好]|');
    } finally {
      tc.config.reset();
      c.stop();
    }
  });

  test('段里的键按服务端下发的键位表发：C-a、C-f、M-n、C-d、退格、别的快捷键不起作用', async () => {
    const c = await connected();
    try {
      await press(c, ...keys('nihkwo'));
      assert.equal(view(c), '你好·我|');
      await press(c, 'C-a');
      assert.equal(view(c), '|你好·我');
      await press(c, 'C-f');
      assert.equal(c.seg!.state.candidates!.highlight, 1);
      await press(c, 'C-t', 'C-d');
      assert.equal(view(c), '|好·我');
      await press(c, 'C-e', 'DEL');
      assert.equal(view(c), '好|');
      await press(c, 'SPC'); // 段尾第一个空格留在段里，第二个才提交
      assert.equal(view(c), '好 |');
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

  test('连按两次看的是按键的间隔，服务端慢也不会判断错', async () => {
    let now = 0;
    const c = new ImeClient({ url: url(), password: PASSWORD, now: () => now });
    c.connect();
    await until(() => c.link === 'online');
    // 两下 C-g 隔 gap 毫秒按，都排在一个很慢的键后面；第一下的回复又过了 delay 毫秒才来
    const twice = async (gap: number, delay: number) => {
      await press(c, ...keys('wo'));
      const priv = c as unknown as { pending: unknown; drain(): void };
      const slow = (priv.pending = { seq: -1, at: now, key: true, label: '慢' });
      c.key('C-g');
      now += gap;
      c.key('C-g');
      assert.equal(priv.pending, slow);
      now += delay;
      priv.pending = null;
      priv.drain();
      now += delay; // 第一下 C-g 已经发出去，还没等到回复
      await until(() => c.idle);
    };
    try {
      await twice(100, 600);
      assert.equal(c.seg, null, '间隔 0.1 秒：取消整段');
      await twice(600, 0);
      assert.notEqual(c.seg, null, '间隔 0.6 秒：不算连按');
    } finally {
      c.stop();
    }
  });

  test('反引号开英文段：空格照打，第二个空格提交；M-j 把左边的字母转成一段', async () => {
    const c = await connected();
    try {
      await press(c, '`');
      assert.equal(view(c), '`|'); // 引导符：打了第二个字符就没有了
      await press(c, ...keys('Hi'), 'SPC');
      assert.equal(view(c), 'Hi |');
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

  test('段尾空格后打的是英文；C-\\ 把光标左边的字母和一个英文标点转成中文，再按还原；提交后回到中文', async () => {
    const c = await connected();
    try {
      await press(c, ...keys('wo'), 'SPC', ...keys('ok,nihk'));
      assert.equal(view(c), '我 ok,nihk|');
      await press(c, 'C-\\');
      assert.equal(c.seg!.state.text, '我 ok，你好');
      assert.equal(c.seg!.state.lang, 'zh');
      await press(c, 'C-\\');
      assert.equal(view(c), '我 ok,nihk|');
      await press(c, 'C-\\', 'C-\\', 'RET'); // 切到英文，再转一次
      assert.equal(c.doc, '我 ok，你好');
      assert.equal(c.mode, 'zh');
    } finally {
      c.stop();
    }
  });

  test('段尾空格后 M-b 回到中文里又是中文，数字键选候选；段里 M-j 和 C-\\ 一样，切成英文后数字原样输入', async () => {
    const c = await connected();
    try {
      await press(c, ...keys('woxihr'), 'SPC');
      assert.equal(c.seg!.state.lang, 'en');
      await press(c, 'M-b');
      assert.equal(c.seg!.state.lang, 'zh');
      assert.ok(c.seg!.state.candidates);
      await press(c, '1');
      assert.equal(c.seg!.state.text, '我喜欢 ');
      assert.ok(c.seg!.state.units[1]!.lockId);
      await press(c, 'M-b', 'M-j');
      assert.equal(c.seg!.state.lang, 'en');
      assert.equal(c.seg!.state.candidates, null);
      await press(c, '2', 'SPC');
      assert.equal(c.seg!.state.text, '我 2 喜欢 ');
      await press(c, 'M-j');
      assert.equal(c.seg!.state.lang, 'zh');
      assert.ok(c.seg!.state.candidates);
    } finally {
      c.stop();
    }
  });

  test('M-b 左移一个词，← 左移一个字', async () => {
    const c = await connected();
    try {
      await press(c, ...keys('wonihk'), 'M-b');
      assert.equal(view(c), '我·|你好');
      await press(c, '<right>', '<right>', '<left>');
      assert.equal(view(c), '我·你|好');
      await press(c, 'C-g', 'C-g');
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
      const sent = spy(c);
      await press(c, ...keys('nihk'), 'RET', ...keys('wo'));
      const starts = sent.filter((m) => m.type === 'seg.start');
      assert.equal(starts[0]!.context, undefined);
      assert.equal(starts[0]!.lastCommit, undefined);
      assert.equal(starts[1]!.lastCommit, 2);
      assert.equal(starts[1]!.context, undefined);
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
  test('文档有光标：段开在光标处，光标前的文字当上下文，提交的文字插在光标处', async () => {
    const c = await connected();
    try {
      const sent = spy(c);
      await press(c, 'C-\\', ...keys('abcd'), 'C-\\', '<left>', '<left>');
      assert.equal(c.docCursor, 2);
      await press(c, ...keys('nihk'));
      assert.equal(view(c), '你·好|'); // 整段正好是一个系统词时拆开（架构 4.2）
      assert.equal(sent.find((m) => m.type === 'seg.start')!.context, 'ab');
      await press(c, 'RET');
      assert.equal(c.doc, 'ab你好cd');
      assert.equal(c.docCursor, 4);
      // 文档自己的键：C-a 行首、C-e 行尾、C-d 删光标后的字
      await press(c, 'C-a', 'C-d', 'C-e');
      assert.equal(c.doc, 'b你好cd');
      assert.equal(c.docCursor, 5);
    } finally {
      c.stop();
    }
  });

  test('读不到光标前文字时，lastCommit 跟着左右移动和末尾的退格走，按别的键就不发', async () => {
    const c = await connected({ noContext: true });
    try {
      const sent = spy(c);
      const starts = () => sent.filter((m) => m.type === 'seg.start');
      await press(c, ...keys('nihkwo'), 'RET');
      assert.equal(c.doc, '你好我');
      // 末尾退格：上次提交的那段跟着缩短
      await press(c, 'DEL', ...keys('tm'), 'RET');
      assert.equal(starts()[1]!.lastCommit, 2);
      assert.equal(c.doc, '你好天');
      // 左右移动：光标还在这段里就跟着数
      await press(c, ...keys('qi'), 'RET', '<left>', '<left>', '<right>', ...keys('wo'), 'RET');
      assert.equal(c.doc, '你好天我气');
      assert.equal(starts()[3]!.lastCommit, undefined); // “气”只有一个字，左移两次就出了这段
      await press(c, ...keys('nihk'), 'RET', '<left>', ...keys('tm'), 'RET');
      assert.equal(starts()[5]!.lastCommit, 1);
      // 按了别的键（C-a）：不再发
      await press(c, 'C-a', ...keys('tm'), 'RET');
      assert.equal(starts()[6]!.lastCommit, undefined);
    } finally {
      c.stop();
    }
  });

  test('M-j：跳过光标前的空格；左边的英文标点一起转；带大写字母的英文单词不转换', async () => {
    const c = await connected();
    try {
      await press(c, 'C-\\', ...keys(';nihk  '), 'M-j');
      assert.equal(view(c), '；你·好|'); // 整段正好是一个系统词时拆开（架构 4.2）
      await press(c, 'RET');
      assert.equal(c.doc, '；你好');
      await press(c, ...keys(' Hello'), 'M-j');
      assert.equal(c.seg, null);
      assert.match(c.notice, /没有要转换的英文/);
      assert.equal(c.doc, '；你好 Hello');
      // 数字里的点、配对的右括号不转；紧挨着光标的逗号转
      await press(c, ...keys(' 3.'), 'M-j', ...keys(' foo()'), 'M-j');
      assert.equal(c.seg, null);
      await press(c, ...keys(' react,'), 'M-j');
      assert.equal(view(c), '，|');
      assert.match(c.doc, / react$/);
    } finally {
      c.stop();
    }
  });

  test('M-j 转成的段：再按一次还原，整段取消时原文放回文档', async () => {
    const c = await connected();
    try {
      await press(c, 'C-\\', ...keys('a,nihk '), 'M-j');
      assert.equal(view(c), '，你·好|');
      assert.equal(c.doc, 'a');
      await press(c, 'M-j');
      assert.equal(view(c), ',nihk|');
      await press(c, 'C-g', 'C-g');
      assert.equal(c.seg, null);
      assert.equal(c.doc, 'a,nihk ');
      // 退格删空的不放回
      await press(c, 'DEL', 'M-j', 'DEL', 'DEL', 'DEL');
      assert.equal(c.seg, null);
      assert.equal(c.doc, 'a');
    } finally {
      c.stop();
    }
  });

  test('英文候选：数字选、空格不选；收候选的 C-g 不算连按两次', async () => {
    const c = await connected();
    try {
      await press(c, '`', ...keys('git'));
      assert.deepEqual(
        c.seg!.state.candidates!.items.map((i) => i.text),
        ['GitHub', 'GitLab', 'GitHub Actions'],
      );
      c.query('cand');
      assert.match(c.logs.at(-1)!, /没有高亮/);
      await press(c, ' ', ...keys('git'));
      await pause(c);
      await press(c, '2');
      assert.equal(view(c), 'git GitLab|');
      await press(c, ' ', ...keys('git'), 'C-f', 'C-g', 'C-g', '4');
      assert.equal(view(c), 'git GitLab git4|');
      await press(c, 'C-g', 'C-g');
      assert.equal(c.seg, null, '候选收起以后照旧连按两次取消');
    } finally {
      c.stop();
    }
  });

  test('服务端没有这一段：用副本重建一次；重建也不行就按显示的文字上屏', async () => {
    const c = await connected();
    try {
      await press(c, ...keys('nihkwo'));
      c.seg!.id = 'gone-1'; // 服务端没有这个 segId
      await press(c, 'C-a');
      assert.equal(view(c), '你好·我|'); // 出错的那个键丢掉，段用副本重建回来
      await press(c, 'C-a');
      assert.equal(view(c), '|你好·我');
      await logged(c, /no_segment/);
      await press(c, 'RET');
      assert.equal(c.doc, '你好我');

      await press(c, ...keys('tm'));
      c.seg!.id = 'gone-2';
      c.seg!.state = { ...c.seg!.state, units: [{ kind: 'hanzi', text: '天', keys: 't' }], text: '天' }; // 副本不合法
      await press(c, 'C-a');
      assert.equal(c.seg, null);
      assert.equal(c.doc, '你好我天');
      assert.match(c.notice, /已按显示的文字上屏/);
    } finally {
      c.stop();
    }
  });

  test('断线：切换中英不起作用；断开那一刻排着的回车按副本上屏', async () => {
    const c = await connected();
    try {
      await press(c, ...keys('tmqi'));
      // 模拟按键超时：在等回复时又按了回车，然后判定断开
      const priv = c as unknown as {
        queue: { name: string; at: number }[];
        pending: unknown;
        goOffline(why: string): void;
      };
      priv.pending = { seq: 999, at: 0, key: true, label: 'x' };
      priv.queue.push({ name: 'RET', at: 0 });
      priv.goOffline('测试');
      assert.equal(c.link, 'offline');
      assert.equal(c.seg, null);
      assert.equal(c.doc, '天气');
      await press(c, 'C-\\');
      assert.equal(c.mode, 'zh');
      assert.match(c.logs.at(-1)!, /切换中英不起作用/);
      await until(() => c.link === 'online', 5000);
    } finally {
      c.stop();
    }
  });

  test('第一个字母的回复还没来就断线：副本里有它，回车上屏', async () => {
    const c = await connected();
    try {
      c.key('w');
      (c as unknown as { goOffline(why: string): void }).goOffline('测试');
      c.key('RET');
      assert.equal(c.doc, 'w');
    } finally {
      c.stop();
    }
  });

  test('配置推送：日志写出改了什么，心跳间隔变了就重开计时器', async () => {
    const c = await connected();
    try {
      assert.equal(c.timerIntervals, '5000/1000');
      tc.config.set({ heartbeatMs: 2000, perPage: 7 });
      await until(() => c.config.heartbeatMs === 2000);
      assert.equal(c.timerIntervals, '2000/1000');
      const line = await logged(c, /配置推送/);
      assert.match(line, /heartbeatMs 5000 → 2000/);
      assert.match(line, /perPage 5 → 7/);
    } finally {
      tc.config.reset();
      c.stop();
    }
  });

  test('模拟应用：进入时的中英听服务端，切换时发 app.lang；切换应用时提交段，每个应用一份文档', async () => {
    const a = 'com.example.cli-a';
    const b = 'com.example.cli-b';
    const c = await connected({ apps: [a, b] });
    try {
      assert.equal(c.mode, 'en'); // 第一次进入是英文
      await press(c, 'C-\\');
      assert.equal(c.mode, 'zh');
      await until(() => tc.core.store.app(a)?.last === 'zh');
      await press(c, ...keys('nihk'));
      c.switchApp();
      await until(() => c.idle && c.app.id === b);
      assert.equal(c.apps[0]!.chars.join(''), '你好'); // 切走前按显示的提交了
      assert.equal(c.mode, 'en');
      await press(c, ...keys('hi'));
      assert.equal(c.doc, 'hi');
      c.switchApp();
      await until(() => c.idle && c.app.id === a);
      assert.equal(c.mode, 'zh'); // 记住了上次的中文
      assert.equal(c.doc, '你好');
      await logged(c, new RegExp(`前台应用 ${a.replace(/\./g, '\\.')} → 进入时中文`));
      const web = `http://127.0.0.1:${server.port}`;
      const post = (method: string, path: string, body: object, headers = {}) =>
        fetch(web + path, {
          method,
          headers: { origin: web, 'content-type': 'application/json', ...headers },
          body: JSON.stringify(body),
        });
      const cookie = (await post('POST', '/api/session', { password: PASSWORD })).headers
        .getSetCookie()[0]!
        .split(';')[0]!;
      assert.equal((await post('PATCH', '/api/apps', { id: a, mode: 'en' }, { cookie })).status, 200);
      await until(() => c.mode === 'en'); // 设置页改了前台应用的设置：马上跟着变
      await logged(c, /设置页改了 .* → 现在英文/);
    } finally {
      c.stop();
    }
  });

  test('模拟浏览器里的网站（bundle id@域名）：按域名记，不改应用的状态', async () => {
    const [a, b] = ['com.example.cli-web@zh.example.com', 'com.example.cli-web'];
    const c = await connected({ apps: [a, b] });
    try {
      assert.equal(c.mode, 'en');
      await press(c, 'C-\\');
      await until(() => tc.core.store.site('zh.example.com')?.last === 'zh');
      c.switchApp();
      await until(() => c.idle && c.app.id === b);
      assert.equal(c.mode, 'en');
      c.switchApp();
      await logged(c, /前台应用 com\.example\.cli-web@zh\.example\.com → 进入时中文/);
    } finally {
      c.stop();
    }
  });

  test('Shift+Delete 是 M-S-d 的备用键：把高亮的词从词库删掉', async () => {
    const c = await connected();
    try {
      await press(c, ...keys('nihkwo'), 'C-a');
      assert.equal(c.seg!.state.candidates!.items[0]!.text, '你好');
      await press(c, 'S-<delete>');
      assert.ok(tc.core.store.isHidden('ni hao', '你好'));
      await press(c, 'C-g', 'C-g');
    } finally {
      tc.core.store.unhide('ni hao', '你好');
      c.stop();
    }
  });

  test('日志：每个操作一行，写段、候选、上屏和延迟', async () => {
    const c = await connected();
    try {
      await press(c, ...keys('vhsjfg'), 'M-b', '2', 'RET');
      const lines = c.logs.slice(-9);
      assert.match(lines[0]!, /^v 开段 s\d+，光标前没有字 → v\|\s+[\d.]+ms$/);
      assert.match(lines[6]!, /^M-b → 张三·\|风 {3}候选 1\/\d+: \*1\.\S+ 2\.\S+/);
      assert.match(lines.at(-1)!, /^RET → 上屏「张三\S」/);
      await press(c, ...keys('ni'), 'C-g', 'C-g');
      assert.match(c.logs.at(-1)!, /^C-g（连按两次） → 取消整段/);
      await press(c, ...keys('ni'), 'C-t');
      assert.equal(c.logs.at(-1), 'C-t → 段里不起作用');
      await press(c, 'C-g', 'C-g');
    } finally {
      c.stop();
    }
  });

  test('查询：客户端这边的直接答，服务端的排在按键后面问', async () => {
    const c = await connected();
    try {
      await press(c, ...keys('nihkwo'), 'C-a', 'SPC');
      const from = c.logs.length;
      c.query('seg');
      c.query('locks');
      c.query('cand');
      c.query('ctx');
      c.query('config perPage');
      c.query('link');
      c.query('word nihk');
      c.query('segs');
      c.query('nope');
      await until(() => c.idle);
      const out = c.logs.slice(from).join('\n');
      assert.match(
        out,
        /\? seg\n {2}s\d+ 中文 光标在第 2 个单元前 {2}显示「你好我」\n {2}你\(ni,锁1首\) 好\(hk,锁1\) ·我\(wo\)/,
      );
      assert.match(out, /\? locks\n {2}锁1「你好」/);
      assert.match(out, /\? cand\n {2}候选 1\/\d+: \*1\.我/);
      assert.match(out, /\? ctx\n {2}光标前没有字/);
      assert.match(out, /perPage = 5/);
      assert.match(out, /\? link\n {2}online/);
      assert.match(out, /\? word nihk\n {2}code: nihk\n {2}readings: ni hao\n {2}lexicon: \{text=你好/);
      assert.match(out, /\? segs\n {2}\{segId=s\d+ state=/);
      assert.match(out, /\? nope：不认识的查询/);
      await press(c, 'RET');
      c.query('learned');
      await until(() => c.idle);
      assert.match(
        c.logs.slice(-6).join('\n'),
        /\? learned\n {2}segId: s\d+\n {2}length: 3\n {2}deleted: 0\n {2}changes: \{kind=word/,
      );
    } finally {
      c.stop();
    }
  });
});
