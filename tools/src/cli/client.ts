// 命令行模拟客户端的逻辑（不碰终端，方便写测试）：照真实客户端的分工来，验证协议，
// 也让人不用 Emacs 或 macOS 客户端就能在终端里打字（docs/architecture.md 第 2、3、6 节）。
//
//   截键    客户端自己判断：有段时所有键都截下；没有段时只有中文状态下的字母、反引号、M-j 开启一段
//   计时    连按两次 C-g（doubleCancelMs）、上屏后退格撤回学习（undoWindowMs）都在客户端
//   副本    最近一次收到的段状态；断线时 Enter 按副本原样上屏，单按 C-g 丢掉，重连后 seg.resume 接着编辑
//   心跳    每 heartbeatMs 发 ping，连续 heartbeatMisses 次没回、或者按了键 keyTimeoutMs 还没回复，就判定断开
//
// 按键名用 Emacs 的写法（见 keys.ts）。终端里没法单按 Shift，切换中英文用 C-\（Emacs 的 toggle-input-method）。
// 为了简单，按键一个一个发：上一个回复回来之前，后面的键先排队（本机往返在毫秒级，打字感觉不到）。

import type { ClientMessage, Config, ServerMessage } from '../../../server/src/net/index.ts';
import type { SegmentOpName, SegmentState } from '../../../server/src/segment/index.ts';
import { DEFAULT_CONFIG, PROTOCOL_VERSION } from '../../../server/src/net/index.ts';
import { printable } from './keys.ts';

/** 切换中英文的键：终端里没法单按 Shift，用 Emacs 的 C-\ 代替。 */
export const TOGGLE_KEY = 'C-\\';

export type Link = 'connecting' | 'online' | 'offline';

/** 不带 seq 的客户端消息（seq 由客户端加）。 */
type Outgoing = ClientMessage extends infer M ? (M extends { seq: number } ? Omit<M, 'seq'> : never) : never;

export interface ClientOptions {
  url: string;
  password: string;
  /** 读不到光标前文字的模拟：不发 context，改发 lastCommit，让服务端用上次提交的那段 */
  noContext?: boolean;
  /** 毫秒时间，测试用 */
  now?: () => number;
  /** 状态变了（要重画） */
  onChange?: () => void;
  /** 密码错、协议版本不对这类没法自动恢复的错误 */
  onFatal?: (message: string) => void;
  /** 断线后重连的间隔：从 minMs 开始翻倍，最多 maxMs */
  reconnect?: { minMs: number; maxMs: number };
}

interface Pending {
  seq: number;
  at: number;
  /** 发的是不是按键（只有按键按 keyTimeoutMs 判断断开） */
  key: boolean;
}

export class ImeClient {
  // ---- 给界面看的状态 ----
  link: Link = 'connecting';
  /** 没有段时的中英状态 */
  mode: 'zh' | 'en' = 'zh';
  /** 已经上屏的文字（模拟的文档） */
  doc = '';
  /** 开着的段：id、最近一次收到的状态（副本）、开段时的上下文 */
  seg: { id: string; state: SegmentState; context?: string } | null = null;
  config: Config = structuredClone(DEFAULT_CONFIG) as Config;
  /** 最近一条提示（出错、断线等） */
  notice = '';
  /** 最近一次按键往返的毫秒数 */
  lastRtt: number | null = null;

  private readonly opts: ClientOptions;
  private readonly now: () => number;
  private ws: WebSocket | null = null;
  private seq = 0;
  private nextSegId = 1;
  private pending: Pending | null = null;
  private readonly queue: string[] = [];
  private lastUndoLockAt = -Infinity;
  /** 上屏后退格撤回学习：最近一次提交的段、从它末尾删了几个字、上次按退格（或上屏）的时间 */
  private undo: { segId: string; length: number; deleted: number; at: number } | null = null;
  /** noContext 时：上次提交的那段还有几个字在光标前 */
  private lastCommitKeep = 0;
  private pingOutstanding = false;
  private missed = 0;
  private timers: ReturnType<typeof setInterval>[] = [];
  private reconnectDelay: number;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private helloSeq = -1;
  private resuming = false;

  constructor(opts: ClientOptions) {
    this.opts = opts;
    this.now = opts.now ?? (() => performance.now());
    this.reconnectDelay = opts.reconnect?.minMs ?? 500;
  }

  // ---------- 连接 ----------

  connect(): void {
    if (this.stopped) return;
    this.link = 'connecting';
    this.changed();
    const ws = new WebSocket(this.opts.url);
    this.ws = ws;
    ws.onopen = () => {
      this.helloSeq = this.sendRaw({ type: 'hello', version: PROTOCOL_VERSION, client: { name: 'cli', version: '0.2.0' }, password: this.opts.password });
    };
    ws.onmessage = (e) => {
      if (ws !== this.ws) return;
      let m: ServerMessage;
      try {
        m = JSON.parse(String(e.data)) as ServerMessage;
      } catch {
        return;
      }
      this.receive(m);
    };
    ws.onclose = () => {
      if (ws === this.ws) this.goOffline('连接断开');
    };
    ws.onerror = () => {
      // close 跟着就来
    };
  }

  /** 停止：断开、不再重连。 */
  stop(): void {
    this.stopped = true;
    this.clearTimers();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const ws = this.ws;
    this.ws = null;
    ws?.close();
  }

  private clearTimers(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
  }

  private goOffline(why: string): void {
    if (this.link === 'offline' && !this.ws) return;
    const ws = this.ws;
    this.ws = null;
    ws?.close();
    this.clearTimers();
    this.pending = null;
    this.queue.length = 0;
    this.resuming = false;
    this.link = 'offline';
    this.notice = `${why}，${Math.round(this.reconnectDelay / 100) / 10} 秒后重连`;
    this.changed();
    if (this.stopped) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, this.reconnectDelay);
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, this.opts.reconnect?.maxMs ?? 8000);
  }

  private startTimers(): void {
    this.clearTimers();
    // 心跳
    this.timers.push(setInterval(() => {
      if (this.pingOutstanding) {
        this.missed++;
        if (this.missed >= this.config.heartbeatMisses) return this.goOffline(`连续 ${this.missed} 次心跳没有回复`);
      }
      this.pingOutstanding = true;
      this.sendRaw({ type: 'ping' });
    }, this.config.heartbeatMs));
    // 按键超时
    this.timers.push(setInterval(() => {
      if (this.pending?.key && this.now() - this.pending.at > this.config.keyTimeoutMs) {
        this.goOffline(`按键 ${this.config.keyTimeoutMs} 毫秒没有回复`);
      }
    }, Math.max(50, Math.floor(this.config.keyTimeoutMs / 4))));
  }

  private sendRaw(m: Outgoing): number {
    const seq = ++this.seq;
    this.ws?.send(JSON.stringify({ ...m, seq }));
    return seq;
  }

  private request(m: Outgoing, key = true): void {
    const seq = this.sendRaw(m);
    this.pending = { seq, at: this.now(), key };
  }

  private receive(m: ServerMessage): void {
    switch (m.type) {
      case 'hello.ok':
        this.config = m.config;
        this.link = 'online';
        this.notice = '';
        this.missed = 0;
        this.pingOutstanding = false;
        this.reconnectDelay = this.opts.reconnect?.minMs ?? 500;
        this.startTimers();
        if (this.seg) {
          // 重连：把副本发回去接着编辑
          const s = this.seg.state;
          this.resuming = true;
          this.request({
            type: 'seg.resume', segId: this.seg.id, lang: s.lang, cursor: s.cursor,
            ...(this.seg.context !== undefined ? { context: this.seg.context } : {}),
            units: s.units.map((u) => ({ kind: u.kind, text: u.text, ...(u.keys ? { keys: u.keys } : {}), ...(u.lockId !== undefined ? { lockId: u.lockId } : {}), ...(u.edited ? { edited: true as const } : {}) })),
          });
        }
        this.changed();
        this.drain();
        return;
      case 'hello.err':
        this.stopped = true;
        this.notice = `登录失败：${m.message}`;
        this.changed();
        this.opts.onFatal?.(m.message);
        this.stop();
        return;
      case 'pong':
        this.pingOutstanding = false;
        this.missed = 0;
        return;
      case 'config':
        this.config = m.config;
        this.notice = '配置已更新';
        this.changed();
        return;
      default:
        break;
    }
    if (!('seq' in m) || m.seq === undefined || m.seq !== this.pending?.seq) return; // 过期的回复丢掉
    if (this.pending.key) this.lastRtt = this.now() - this.pending.at;
    this.pending = null;
    this.resuming = false;
    switch (m.type) {
      case 'seg.state':
        if (this.seg?.id === m.segId) this.seg.state = m.state;
        break;
      case 'seg.committed':
        if (this.seg?.id === m.segId) {
          this.seg = null;
          this.insert(m.text);
          this.undo = { segId: m.segId, length: Array.from(m.text).length, deleted: 0, at: this.now() };
          this.lastCommitKeep = Array.from(m.text).length;
        }
        break;
      case 'seg.cancelled':
        if (this.seg?.id === m.segId) this.seg = null;
        break;
      case 'error':
        this.notice = `服务端：${m.message}`;
        if ((m.code === 'no_segment' || m.code === 'bad_resume') && this.seg?.id === m.segId) this.seg = null;
        break;
      default:
        break;
    }
    this.changed();
    this.drain();
  }

  // ---------- 按键 ----------

  /** 按了一个键（按键名见 keys.ts）。 */
  key(name: string): void {
    this.queue.push(name);
    this.drain();
  }

  /** 排队的键是否都处理完了（测试用）。 */
  get idle(): boolean {
    return !this.pending && this.queue.length === 0;
  }

  private drain(): void {
    while (!this.pending && this.queue.length) {
      const name = this.queue.shift()!;
      this.handleKey(name);
      this.changed();
    }
  }

  private handleKey(name: string): void {
    const online = this.link === 'online' && !this.resuming;
    if (name !== 'DEL') this.undo = null;
    if (this.seg) return online ? this.segKey(name) : this.offlineSegKey(name);

    // 没有段
    if (name === TOGGLE_KEY) {
      this.mode = this.mode === 'zh' ? 'en' : 'zh';
      return;
    }
    const ch = printable(name);
    if (online && this.mode === 'zh' && ch && /^[a-z]$/.test(ch)) return this.startSeg({ keys: ch });
    if (online && ch === this.config.englishKey) return this.startSeg({ lang: 'en' });
    if (online && name === 'M-j') {
      // 光标左边第一段英文字母，往左到行首、空格或汉字为止
      const m = /[a-z;]+$/.exec(this.doc);
      if (m) {
        this.doc = this.doc.slice(0, m.index);
        this.lastCommitKeep = 0;
        return this.startSeg({ keys: m[0] });
      }
      return;
    }
    if (name === 'DEL') return this.backspace();
    if (name === 'RET') return this.insert('\n', true);
    if (ch) return this.insert(ch, true);
  }

  private startSeg(start: { keys?: string; lang?: 'zh' | 'en' }): void {
    const id = `s${this.nextSegId++}`;
    let context: string | undefined;
    let lastCommit: number | undefined;
    if (this.opts.noContext) lastCommit = this.lastCommitKeep || undefined;
    else context = Array.from(this.doc).slice(-this.config.contextChars).join('');
    this.seg = {
      id,
      state: { units: [], cursor: 0, lang: start.lang ?? 'zh', candidates: null, text: '' },
      ...(context !== undefined ? { context } : {}),
    };
    this.lastUndoLockAt = -Infinity;
    this.request({ type: 'seg.start', segId: id, ...start, ...(context !== undefined ? { context } : {}), ...(lastCommit ? { lastCommit } : {}) });
  }

  private segKey(name: string): void {
    const segId = this.seg!.id;
    const op = (o: SegmentOpName) => this.request({ type: 'seg.op', segId, op: o });
    if (name === TOGGLE_KEY) return op('toggleLang');
    const bound = this.opOf(name);
    if (bound === 'undoLock') {
      const t = this.now();
      if (t - this.lastUndoLockAt <= this.config.doubleCancelMs) {
        this.lastUndoLockAt = -Infinity;
        return op('cancel');
      }
      this.lastUndoLockAt = t;
      return op('undoLock');
    }
    this.lastUndoLockAt = -Infinity;
    if (bound) return op(bound);
    const ch = printable(name);
    if (ch) return this.request({ type: 'seg.key', segId, key: ch });
    // 其他键（Tab、别的快捷键）在段里不起作用
  }

  /** 断线时有段：Enter 按副本原样上屏，单按一次 C-g 丢掉，其他键不起作用（需求 5.6）。 */
  private offlineSegKey(name: string): void {
    const bound = this.opOf(name);
    if (bound === 'commit') {
      const text = this.seg!.state.text;
      this.seg = null;
      this.insert(text, true);
    } else if (bound === 'undoLock') {
      this.seg = null;
    }
  }

  private opOf(name: string): SegmentOpName | null {
    for (const [op, keys] of Object.entries(this.config.keymap)) {
      if (keys.includes(name)) return op as SegmentOpName;
    }
    return null;
  }

  // ---------- 模拟的文档 ----------

  private insert(text: string, typed = false): void {
    this.doc += text;
    if (typed) this.lastCommitKeep = 0;
  }

  private backspace(): void {
    const chars = Array.from(this.doc);
    if (!chars.length) return;
    this.doc = chars.slice(0, -1).join('');
    this.lastCommitKeep = Math.max(0, this.lastCommitKeep - 1);
    const u = this.undo;
    const t = this.now();
    if (u && this.link === 'online' && t - u.at <= this.config.undoWindowMs && u.deleted < u.length) {
      u.deleted++;
      u.at = t;
      this.request({ type: 'commit.undo', segId: u.segId, deleted: u.deleted }, false);
    } else {
      this.undo = null;
    }
  }

  private changed(): void {
    this.opts.onChange?.();
  }
}
