// 远程打字（docs/architecture.md 3.4）：网页收这台电脑的按键，服务端转给选中的那台设备，设备当成自己键盘上按的。
//
//   设备   服务端启动以后连过的客户端，断开了也留着，只记在内存里；一台设备一行，靠 hello 里的编号认
//   目标   选了哪台设备，服务端记着；没选过时是最近连上的、能接收的那台
//   网页   同时只有一个网页在打字，后点进去的算数
//   接管   网页所在的电脑上有 macOS 客户端时，由它截键（⌘N 网页拿不到），送到这里；它没截的键还是网页送
//
// 网页走 /api/typing 上的 WebSocket：别的网页连不上（origin.ts），要先在网页上登录。
// 按键只经手，不留、不写日志。

import type { WebSocket } from 'ws';

import type { TypingDevice, TypingKeys, TypingState } from './api-types.ts';
import type { Config, ConfigStore } from './config.ts';
import type { HelloMsg, ServerMessage, TypingCaptureMsg, TypingKeyMsg } from './protocol.ts';

import { hostname } from 'node:os';

import { canonicalKey } from './config.ts';
import { isThisComputer } from './origin.ts';

/** 网页连的地址。 */
export const TYPING_SOCKET = '/api/typing';

/** 最多记几台设备，再多就去掉最早连上的、现在不在线的。 */
const MAX_DEVICES = 50;

/** 客户端没说自己叫什么时的名字：是哪种客户端。 */
const CLIENT_LABELS: Readonly<Record<string, string>> = {
  macos: 'macOS',
  emacs: 'Emacs',
  ios: 'iPhone',
  cli: '命令行客户端',
};

/** iOS 的 App 选电脑时连一下试试用的，不是设备：手机是它的键盘。 */
const TRIAL = 'ios-app';

/** 按键名：一个字符，或者 SPC、RET、C-a、M-S-d、<left> 这样的。 */
const KEY_NAME = /^(?:(?:[CMS]-)*(?:[!-~]|SPC|RET|DEL|TAB|<[a-z]+>)|[^\p{C}\p{Z}])$/u;

interface Device {
  id: string;
  name: string;
  receive: boolean;
  /** 现在连着的，最后连上的在最后；转给它 */
  links: WebSocket[];
}

/** 能替网页收键的客户端。 */
interface Captor {
  ws: WebSocket;
  source: string;
  /** 告诉过它正在打到哪台设备上；null 是没有 */
  to: string | null;
  /** 它说真的接管了 */
  on: boolean;
}

interface Page {
  ws: WebSocket;
  source: string;
  /** 网页在哪台电脑上，写给收的那一方看 */
  from: string;
  /** 登录还算不算数 */
  allowed: () => boolean;
  alive: boolean;
}

const send = (ws: WebSocket, m: ServerMessage | TypingState) => {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m));
};

/** 两个连接是不是从同一台电脑来的：网页开在 127.0.0.1，客户端连的是局域网地址，也算。 */
const sameComputer = (a: string, b: string) => a === b || (isThisComputer(a) && isThisComputer(b));

/** 这台电脑叫什么，给人看的 */
export const thisComputer = () => hostname().replace(/\.(local|lan)$/, '') || '这台电脑';

export class Typing {
  private readonly config: ConfigStore;
  /** 最近连上的在最后 */
  private readonly devices = new Map<string, Device>();
  private readonly pages = new Set<Page>();
  private readonly captors = new Set<Captor>();
  private chosen: string | null = null;
  /** 正在打字的网页，和现在真的在收的那个连接（设备不在线时没有） */
  private active: { page: Page; to: WebSocket | null } | null = null;
  /** 等着回 pong 的连接；值是这期间又转了键，要再问一次 */
  private readonly asking = new Map<WebSocket, boolean>();
  private pageTimer: NodeJS.Timeout | undefined;

  constructor(config: ConfigStore) {
    this.config = config;
  }

  // ---------- 设备 ----------

  /** 一个客户端登录了；返回断开时要叫的函数。 */
  attach(ws: WebSocket, client: HelloMsg['client'], source: string): () => void {
    if (client.name === TRIAL) return () => {};
    const where = isThisComputer(source) ? thisComputer() : source;
    const id = client.id !== undefined ? `id:${client.id}` : `${client.name}@${where}`;
    const old = this.devices.get(id);
    const device: Device = {
      id,
      name: client.device ?? `${CLIENT_LABELS[client.name] ?? client.name}（${where}）`,
      receive: client.receive === true,
      links: [...(old?.links ?? []), ws],
    };
    const captor: Captor | null = client.capture ? { ws, source, to: null, on: false } : null;
    if (captor) this.captors.add(captor);
    this.devices.delete(id); // 重新放到最后
    this.devices.set(id, device);
    if (this.devices.size > MAX_DEVICES) {
      const gone = [...this.devices.values()].find((d) => !d.links.length);
      if (gone) this.devices.delete(gone.id);
      if (gone?.id === this.chosen) this.chosen = null;
    }
    this.update();
    return () => {
      const now = this.devices.get(id);
      if (now) now.links = now.links.filter((x) => x !== ws);
      if (captor) this.captors.delete(captor);
      this.update();
    };
  }

  /** 把键交给对的那个连接：目标上线了就开始，换了、断了就结束；然后告诉所有网页。 */
  private update(): void {
    // 有网页开着时才定下来：第一次打开选最近连上的
    if (this.chosen === null && this.pages.size)
      this.chosen = [...this.devices.values()].findLast((d) => d.receive)?.id ?? null;
    if (this.active) {
      const target = this.chosen === null ? undefined : this.devices.get(this.chosen);
      const to = (target?.receive && target.links.at(-1)) || null;
      if (to !== this.active.to) {
        if (this.active.to) send(this.active.to, { type: 'remote.stop' });
        this.active.to = to;
        if (to) {
          send(to, { type: 'remote.start', from: this.active.page.from });
          this.probe(to);
        }
      }
    }
    const { page, to } = this.active ?? {};
    for (const c of this.captors) {
      const name = page && to && sameComputer(page.source, c.source) ? this.devices.get(this.chosen!)!.name : null;
      if (name === c.to) continue;
      c.to = name;
      if (name === null) c.on = false;
      send(c.ws, name === null ? { type: 'typing.stop' } : { type: 'typing.start', to: name });
    }
    for (const p of this.pages) this.tell(p);
  }

  // ---------- 接管按键的客户端 ----------

  /** 客户端发来的：接管了没有、截下的键。晚到的（刚离开输入框）不算。 */
  fromClient(ws: WebSocket, m: TypingCaptureMsg | TypingKeyMsg): void {
    const captor = [...this.captors].find((c) => c.ws === ws);
    if (!captor || captor.to === null || !this.active || !this.check(this.active.page)) return;
    if (m.type === 'typing.key') return this.forward(m.key, m.at);
    captor.on = m.on;
    this.tell(this.active.page);
  }

  /** 转一个键给正在收的那台设备。 */
  private forward(key: unknown, at: unknown): void {
    const to = this.active?.to;
    if (!to || typeof key !== 'string' || !KEY_NAME.test(key)) return;
    if (typeof at !== 'number' || !Number.isFinite(at)) return;
    send(to, { type: 'remote.key', key, at });
    this.probe(to);
  }

  /**
   * 问一下对方还在不在（WebSocket 自带的 ping，客户端不用写代码就会回）：手机锁屏、走远了，连接看着还是好的，
   * 键却没有人收。过了 keyTimeoutMs 没回就断开这个连接，网页马上看得到它不在线；它要是还在，自己会重连。
   */
  private probe(ws: WebSocket): void {
    if (this.asking.has(ws)) {
      this.asking.set(ws, true);
      return;
    }
    this.asking.set(ws, false);
    const timer = setTimeout(() => ws.terminate(), this.config.get().keyTimeoutMs);
    const done = () => {
      clearTimeout(timer);
      ws.off('pong', done);
      ws.off('close', done);
      const again = this.asking.get(ws);
      this.asking.delete(ws);
      if (again && ws.readyState === ws.OPEN) this.probe(ws);
    };
    ws.on('pong', done);
    ws.on('close', done);
    ws.ping();
  }

  // ---------- 网页 ----------

  /** 一个网页连上了（登录已经核对过）。 */
  open(ws: WebSocket, source: string, allowed: () => boolean): void {
    const page: Page = { ws, source, from: isThisComputer(source) ? thisComputer() : source, allowed, alive: true };
    this.pages.add(page);
    ws.on('error', () => {}); // 跟着就是 close
    ws.on('pong', () => (page.alive = true));
    ws.on('message', (data, isBinary) => {
      page.alive = true;
      if (!this.check(page)) return;
      if (!isBinary) this.receive(page, data.toString());
    });
    ws.on('close', () => {
      this.pages.delete(page);
      this.end(page);
      if (!this.pages.size) {
        clearInterval(this.pageTimer);
        this.pageTimer = undefined;
      }
    });
    // 电脑睡着了、网断了，网页来不及说“离开”：问两次没回就算走了，免得设备一直等着
    this.pageTimer ??= setInterval(() => {
      for (const p of this.pages) {
        if (!this.check(p)) continue;
        if (!p.alive) {
          p.ws.terminate();
          continue;
        }
        p.alive = false;
        p.ws.ping();
      }
    }, this.config.get().heartbeatMs);
    this.update();
  }

  /** 退出登录、改了密码：断开，网页会回到登录框。 */
  private check(page: Page): boolean {
    if (page.allowed()) return true;
    this.end(page);
    page.ws.close(4001, 'logged_out');
    return false;
  }

  private receive(page: Page, raw: string): void {
    let m: Record<string, unknown>;
    try {
      m = Object(JSON.parse(raw)) as Record<string, unknown>;
    } catch {
      return;
    }
    switch (m.type) {
      case 'choose': {
        if (typeof m.id !== 'string' || !this.devices.get(m.id)?.receive || m.id === this.chosen) return;
        // 先结束正在打的，免得另一个网页打着打着，字跑到新选的设备上
        this.release();
        this.chosen = m.id;
        return this.update();
      }
      case 'focus':
        if (this.active?.page === page) return;
        this.release();
        this.active = { page, to: null };
        return this.update();
      case 'blur':
        return this.end(page);
      case 'key':
        if (this.active?.page === page) this.forward(m.key, m.at);
    }
  }

  /** 这个网页不打了。 */
  private end(page: Page): void {
    if (this.active?.page !== page) return;
    this.release();
    this.update();
  }

  /** 让设备停下。不告诉网页：接着换人的，只说换完的样子，不然网页以为停了，夹在中间按的键就丢了。 */
  private release(): void {
    if (this.active?.to) send(this.active.to, { type: 'remote.stop' });
    this.active = null;
  }

  /** 按键的配置改了，网页要跟着换。 */
  configChanged(): void {
    for (const p of this.pages) this.tell(p);
  }

  private tell(page: Page): void {
    const devices: TypingDevice[] = [...this.devices.values()]
      .reverse()
      .map(({ id, name, receive, links }) => ({ id, name, receive, online: links.length > 0 }));
    const typing = !this.active ? 'no' : this.active.page === page ? 'you' : 'other';
    const captured = typing === 'you' && [...this.captors].some((c) => c.on);
    send(page.ws, { devices, chosen: this.chosen, typing, captured, keys: typingKeys(this.config.get()) });
  }

  /** 关服务端时断开所有网页。 */
  close(): void {
    clearInterval(this.pageTimer);
    for (const { ws } of this.pages) ws.close(1001, 'shutdown');
  }

  terminate(): void {
    for (const { ws } of this.pages) ws.terminate();
  }
}

/** 网页收键时要知道的：哪些带修饰键的键有用（别的留给浏览器），哪些是粘贴，切换中英按哪个键。 */
function typingKeys({ keymap, macosToggleKey }: Config): TypingKeys {
  const names = (keys: string[]) => keys.map(canonicalKey).filter((k) => k !== null);
  const { paste, ...ops } = keymap;
  return { ops: names(Object.values(ops).flat()), paste: names(paste), toggle: macosToggleKey };
}
