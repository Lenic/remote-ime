// 命令行模拟客户端的逻辑（不碰终端，方便写测试）：照真实客户端的分工来，验证协议，
// 也让人不用 Emacs 或 macOS 客户端就能在终端里打字、调试服务端（docs/architecture.md 第 2、3、6 节）。
//
//   截键    客户端自己判断：有段时所有键都截下；没有段时只有中文状态下的字母、反引号、M-j 开启一段，
//           其余键交给模拟的文档（应用自己的按键：移光标、删字、换行、输入字符）
//   文档    每个模拟的应用一份文档和光标；段画在文档光标处，提交的文字插在那里，光标前的文字是上下文
//   计时    连按两次 C-g（doubleCancelMs）、上屏后退格撤回学习（undoWindowMs）都在客户端
//   数字    紧接着上一个键（FAST_DIGIT_MS 内）按的数字带 unseen 告诉服务端：来不及看清候选，数字照打（需求 5.3）；
//           按按下那一刻算，排着队也不变
//   副本    最近一次收到的段状态；断线时 Enter 按副本原样上屏，单按 C-g 丢掉，重连后 seg.resume 接着编辑；
//           服务端说没有这一段时用副本重建一次，还不行就按显示的文字上屏
//   心跳    每 heartbeatMs 发 ping，连续 heartbeatMisses 次没回、或者按了键 keyTimeoutMs 还没回复，就判定断开
//   应用    给了应用列表（--app）时模拟 macOS：连上和切换应用时发 app.focus，按回复定中英；切换中英时发 app.lang
//   日志    每个操作一行（按了什么 → 段、候选、上屏、延迟），排版在 log.ts；界面和日志文件（logfile.ts）从 onLog 拿
//   粘贴    段里按 C-v、C-y（键位表里的 paste）读剪贴板，或者在终端里直接粘贴（paste()）；没有段时直接粘贴的进文档。
//           内容不写进日志，只写有几个字
//   接收    给了 receive 时，当远程打字的接收方（3.4）：remote.key 当成自己键盘上按的，按下的时刻照电脑上的算；
//           remote.stop 时照显示的上屏
//   查询    query()：客户端这边的（段、候选、锁定、上下文、配置、连接、应用）直接答，服务端的发 query 消息
//
// 按键名用 Emacs 的写法（见 keys.ts）。终端里没法单按 Shift，切换中英文用 C-\（Emacs 的 toggle-input-method）；
// 段里 M-j 也行（键位表里的 toggleLang）。
// 为了简单，按键一个一个发：上一个回复回来之前，后面的键先排队（本机往返在毫秒级，打字感觉不到）。

import type { ClientMessage, Config, QueryKind, ServerMessage } from '../../../server/src/net/index.ts';
import type { CandidateBar, Lang, SegmentOpName, SegmentState } from '../../../server/src/segment/index.ts';

import {
  connectPinned,
  DEFAULT_CONFIG,
  MAX_START_TEXT,
  PROTOCOL_VERSION,
  QUERY_KINDS,
  SERVER_VERSION,
} from '../../../server/src/net/index.ts';
import { cleanPaste, MAX_PASTE_CHARS, pasteLabel } from '../../../server/src/segment/index.ts';
import { convertSymbol } from '../../../server/src/segment/punct.ts';

import { printable } from './keys.ts';
import {
  candLine,
  compact,
  contextNote,
  formatResult,
  lockGroups,
  redactText,
  segLine,
  stateLine,
  unitDetail,
} from './log.ts';

/** 切换中英文的键：终端里没法单按 Shift，用 Emacs 的 C-\ 代替。 */
const TOGGLE_KEY = 'C-\\';

/**
 * 终端里的备用键（服务端键位表里没有这个键时才用）：没把 Option 当 Meta 的终端发不出 M-S-d，
 * 用 Shift+Delete 删词（Shift 表示“上方”，和 M-S-d 一样）。
 */
const LOCAL_KEYS: Readonly<Record<string, SegmentOpName>> = { 'S-<delete>': 'deleteWord' };

/** 内部排队用的动作（不是按键；parseKeys 不会产生 << 开头的名字）。 */
const SWITCH_APP = '<<switch-app>>';
const FOCUS = '<<focus>>';
const QUERY = '<<query>>';
const PASTE = '<<paste>>';
const FINISH = '<<finish>>';

/** 离上一个键不到这么久（毫秒）的数字算接着打字，不选候选：人来不及看清刚变的候选。三个客户端一样。 */
export const FAST_DIGIT_MS = 300;

/** 翻看候选的键：是冲着候选去的，后面紧接着按的数字也是选。 */
const BROWSE_OPS: ReadonlySet<SegmentOpName> = new Set<SegmentOpName>(['candNext', 'candPrev', 'pageNext', 'pagePrev']);

/** 客户端这边答的查询（不用问服务端）。 */
const LOCAL_QUERIES = ['seg', 'cand', 'locks', 'ctx', 'config', 'link', 'apps', 'help'] as const;

/** 日志最多留几行。 */
const MAX_LOGS = 500;

export const QUERY_HELP = [
  '查询（C-q 后输入，回车执行）：',
  '  seg 段的每个单元  cand 整个候选条  locks 锁定的词（按先后）  ctx 下次开段发的上下文',
  '  config [项]  配置  link 连接  apps 模拟的应用',
  '  word <双拼编码|汉字> 词库里的这个词  learned 上次提交学了什么  stats 用户词库条数',
  '  app [bundle id] 应用和网站的中英设置  segs 服务端开着的段',
];

export type Link = 'connecting' | 'online' | 'offline';

/** 不带 seq 的客户端消息（seq 由客户端加）。 */
type Outgoing = ClientMessage extends infer M ? (M extends { seq: number } ? Omit<M, 'seq'> : never) : never;

export interface ClientOptions {
  url: string;
  password: string;
  /** 加密连接时服务端证书的指纹；给了就只认它 */
  fingerprint?: string;
  /** 读不到光标前文字的模拟：不发 context，改发 lastCommit，让服务端用上次提交的那段 */
  noContext?: boolean;
  /** 模拟的应用（macOS 的 bundle id，浏览器里的网站写成 bundle id@域名）；给了就发 app.focus / app.lang，每个应用一份文档 */
  apps?: string[];
  /** 读系统剪贴板；读不了时抛错，说明为什么 */
  readClipboard?: () => string;
  /** 当远程打字的接收方：设备的编号，和列在网页上的名字 */
  receive?: { id: string; name: string };
  /** 毫秒时间，测试用 */
  now?: () => number;
  /** 每条日志（也存在 logs 里） */
  onLog?: (line: string) => void;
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
  /** 日志里这个请求写成什么（按了什么键、做了什么） */
  label: string;
}

/** --app 里写的一个应用：bundle id，浏览器里的网站是 bundle id@域名。 */
function appAndSite(id: string): { app: string; site?: string } {
  const at = id.indexOf('@');
  return at < 0 ? { app: id } : { app: id.slice(0, at), site: id.slice(at + 1) };
}

/** 一个模拟的应用：自己的文档、光标（在第几个字前面）和中英状态。 */
export interface AppDoc {
  id: string;
  chars: string[];
  cursor: number;
  mode: Lang;
  /**
   * 读不到光标前文字时发的 lastCommit（架构 6.2）：上次提交的那段还剩 len 个字，光标前有其中 keep 个。
   * 只按过退格（光标在这段末尾）、左右移动且光标仍在这段里时保留，按别的键就丢掉。
   */
  last: { keep: number; len: number } | null;
  /** 文档里有粘贴的内容：光标前的文字不写进日志 */
  pasted?: boolean;
}

export class ImeClient {
  // ---- 给界面看的状态 ----
  link: Link = 'connecting';
  /**
   * 开着的段：id、最近一次收到的状态（副本）、开段时的上下文、是否已经用副本重建过；
   * M-j 从文档里收进段的原文（整段取消时放回去）、是否已经发了取消整段
   */
  seg: {
    id: string;
    state: SegmentState;
    context?: string;
    resumed?: boolean;
    original?: string;
    cancel?: boolean;
  } | null = null;
  config: Config = structuredClone(DEFAULT_CONFIG) as Config;
  /** 最近一条提示（出错、断线等） */
  notice = '';
  /** 最近一次按键往返的毫秒数 */
  lastRtt: number | null = null;
  /** 模拟的应用；没给 apps 时只有一个 id 为空串的文档，不发应用消息 */
  readonly apps: AppDoc[];
  /** 前台应用是 apps 里的第几个 */
  appIndex = 0;
  /** 正在接收哪台电脑的按键；没有就是 null */
  receivingFrom: string | null = null;
  /** 最近的日志，最多 MAX_LOGS 行 */
  readonly logs: string[] = [];

  private readonly opts: ClientOptions;
  private readonly now: () => number;
  private ws: WebSocket | null = null;
  private seq = 0;
  private nextSegId = 1;
  private pending: Pending | null = null;
  /**
   * 排着的键和按下它的时刻：连按两次 C-g 看的是按键间隔，服务端慢也不会判断错；
   * unseen 是紧接着上一个键按的数字；text 是粘贴的内容
   */
  private readonly queue: { name: string; at: number; unseen?: boolean; text?: string }[] = [];
  /** 正在处理的这个键是什么时候按的 */
  private pressedAt = 0;
  private pressedUnseen = false;
  /** 上一个键是什么时候按的；翻看候选的键不算（记成 -Infinity） */
  private lastKeyAt = -Infinity;
  private lastUndoLockAt = -Infinity;
  /** 电脑上的时刻加上它，就是这边的时刻；收到这一次的第一个键时定 */
  private remoteOffset: number | null = null;
  /** 上屏后退格撤回学习：最近一次提交的段、从它末尾删了几个字、上次按退格（或上屏）的时间 */
  private undo: { segId: string; length: number; deleted: number; at: number } | null = null;
  private pingOutstanding = false;
  private missed = 0;
  private timers: ReturnType<typeof setInterval>[] = [];
  /** 计时器按哪个间隔开的（配置推送改了就重开） */
  private timerConfig = '';
  private reconnectDelay: number;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private resuming = false;
  private readonly queries: string[] = [];

  constructor(opts: ClientOptions) {
    this.opts = opts;
    this.now = opts.now ?? (() => performance.now());
    this.reconnectDelay = opts.reconnect?.minMs ?? 500;
    const ids = opts.apps?.length ? opts.apps : [''];
    // 模拟应用时第一次进入是英文（需求第 8 节），连上后按服务端回的 app.lang 定；不模拟应用时是中文
    this.apps = ids.map((id) => ({ id, chars: [], cursor: 0, mode: opts.apps?.length ? 'en' : 'zh', last: null }));
  }

  /** 前台应用。 */
  get app(): AppDoc {
    return this.apps[this.appIndex]!;
  }

  /** 是否模拟应用（发 app.focus / app.lang）。 */
  get appsOn(): boolean {
    return Boolean(this.opts.apps?.length);
  }

  /** 前台应用的文档文字。 */
  get doc(): string {
    return this.app.chars.join('');
  }

  /** 前台应用的文档光标（在第几个字前面）。 */
  get docCursor(): number {
    return this.app.cursor;
  }

  /** 没有段时的中英状态（前台应用的）。 */
  get mode(): Lang {
    return this.app.mode;
  }

  set mode(m: Lang) {
    this.app.mode = m;
  }

  /** 现在的候选条；没有候选时是 null。 */
  get candidates(): CandidateBar | null {
    return this.seg?.state.candidates ?? null;
  }

  /** at 这一刻按了 name：是不是紧接着上一个键按的数字；顺便记下这个键。 */
  private fastDigit(name: string, at: number): boolean {
    const fast = /^[0-9]$/.test(name) && at - this.lastKeyAt < FAST_DIGIT_MS;
    const op = this.opOf(name);
    if (op && op !== 'paste' && BROWSE_OPS.has(op)) this.lastKeyAt = -Infinity;
    else if (op || printable(name)) this.lastKeyAt = at;
    return fast;
  }

  // ---------- 连接 ----------

  connect(): void {
    if (this.stopped) return;
    this.link = 'connecting';
    this.changed();
    const { url, fingerprint } = this.opts;
    const ws = fingerprint
      ? connectPinned(url, fingerprint, (actual) =>
          this.fatal(`证书指纹对不上，没有发密码。连到的是 ${actual || '（没有）'}`),
        )
      : new WebSocket(url);
    this.ws = ws;
    ws.onopen = () => {
      this.sendRaw({
        type: 'hello',
        version: PROTOCOL_VERSION,
        client: {
          name: 'cli',
          version: SERVER_VERSION,
          ...(this.opts.receive ? { id: this.opts.receive.id, device: this.opts.receive.name, receive: true } : {}),
        },
        password: this.opts.password,
      });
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
      if (ws !== this.ws) return;
      const unknown = url.startsWith('wss:') && !fingerprint && this.link === 'connecting';
      this.goOffline(unknown ? '连不上（服务端用自己生成的证书的话，要加 --fingerprint）' : '连接断开');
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

  /** 没法自动恢复的错误：说明原因，不再重连。 */
  private fatal(message: string): void {
    this.notice = `登录失败：${message}`;
    this.stop();
    this.changed();
    this.opts.onFatal?.(message);
  }

  private clearTimers(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    this.timerConfig = '';
  }

  private goOffline(why: string): void {
    if (this.link === 'offline' && !this.ws) return;
    const ws = this.ws;
    this.ws = null;
    ws?.close();
    this.clearTimers();
    this.pending = null;
    this.resuming = false;
    this.receivingFrom = null;
    this.link = 'offline';
    this.notice = `${why}，${Math.round(this.reconnectDelay / 100) / 10} 秒后重连`;
    this.log(`断开：${this.notice}${this.seg ? `；段留着：${segLine(this.seg.state)}` : ''}`);
    this.changed();
    if (!this.stopped) {
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        this.connect();
      }, this.reconnectDelay);
      this.reconnectDelay = Math.min(this.reconnectDelay * 2, this.opts.reconnect?.maxMs ?? 8000);
    }
    // 断开前排着的键按断线的规则处理（回车按副本上屏、C-g 取消、其余不起作用），不悄悄丢掉
    this.drain();
  }

  /** 心跳和按键超时的计时器；配置推送改了间隔时重开。 */
  private startTimers(): void {
    this.clearTimers();
    const { heartbeatMs, keyTimeoutMs } = this.config;
    this.timerConfig = `${heartbeatMs}/${keyTimeoutMs}`;
    // 心跳
    this.timers.push(
      setInterval(() => {
        if (this.pingOutstanding) {
          this.missed++;
          if (this.missed >= this.config.heartbeatMisses) return this.goOffline(`连续 ${this.missed} 次心跳没有回复`);
        }
        this.pingOutstanding = true;
        this.sendRaw({ type: 'ping' });
      }, heartbeatMs),
    );
    // 按键超时
    this.timers.push(
      setInterval(
        () => {
          if (this.pending?.key && this.now() - this.pending.at > this.config.keyTimeoutMs) {
            this.goOffline(`按键 ${this.config.keyTimeoutMs} 毫秒没有回复`);
          }
        },
        Math.max(50, Math.floor(keyTimeoutMs / 4)),
      ),
    );
  }

  /** 现在的心跳间隔和按键超时（测试用）。 */
  get timerIntervals(): string {
    return this.timerConfig;
  }

  private sendRaw(m: Outgoing): number {
    const seq = ++this.seq;
    this.ws?.send(JSON.stringify({ ...m, seq }));
    return seq;
  }

  private request(m: Outgoing, key: boolean, label: string): void {
    const seq = this.sendRaw(m);
    this.pending = { seq, at: this.now(), key, label };
  }

  /** 写一条日志（界面、日志文件都从这里拿）。 */
  log(line: string): void {
    this.logs.push(line);
    if (this.logs.length > MAX_LOGS) this.logs.splice(0, this.logs.length - MAX_LOGS);
    this.opts.onLog?.(line);
  }

  /** 把副本整份发回去，让服务端重建这一段（重连后，或服务端说没有这一段时）。 */
  private resume(label: string): void {
    const seg = this.seg!;
    const s = seg.state;
    this.resuming = true;
    this.request(
      {
        type: 'seg.resume',
        segId: seg.id,
        lang: s.lang,
        cursor: s.cursor,
        ...(seg.context !== undefined ? { context: seg.context } : {}),
        units: s.units.map((u) => ({
          kind: u.kind,
          text: u.text,
          ...(u.keys ? { keys: u.keys } : {}),
          ...(u.lockId !== undefined ? { lockId: u.lockId } : {}),
          ...(u.edited ? { edited: true as const } : {}),
        })),
        ...(s.picking ? { picking: true as const } : {}),
      },
      true,
      label,
    );
  }

  private receive(m: ServerMessage): void {
    switch (m.type) {
      case 'hello.ok':
        this.log(`已连接 ${m.server.name} ${m.server.version}（协议 ${m.version}）`);
        this.config = m.config;
        this.link = 'online';
        this.notice = '';
        this.missed = 0;
        this.pingOutstanding = false;
        this.reconnectDelay = this.opts.reconnect?.minMs ?? 500;
        this.startTimers();
        // 模拟 macOS：连上后先告诉服务端前台是哪个应用（重连后服务端已经忘了），排在别的键前面
        if (this.appsOn) this.queue.unshift({ name: FOCUS, at: this.now() });
        if (this.seg) this.resume('重连后用副本重建段'); // 重连：把副本发回去接着编辑
        this.changed();
        this.drain();
        return;
      case 'hello.err':
        this.log(`登录失败 ${m.code}：${m.message}`);
        this.fatal(m.message);
        return;
      case 'pong':
        this.pingOutstanding = false;
        this.missed = 0;
        return;
      case 'config': {
        const changed = (Object.keys(m.config) as (keyof Config)[])
          .filter((k) => JSON.stringify(m.config[k]) !== JSON.stringify(this.config[k]))
          .map((k) => `${k} ${compact(this.config[k])} → ${compact(m.config[k])}`);
        this.log(`配置推送：${changed.join('；') || '没有变化'}`);
        this.config = m.config;
        this.notice = '配置已更新';
        // 心跳、按键超时的间隔变了就按新的重开计时器
        if (this.link === 'online' && this.timerConfig !== `${m.config.heartbeatMs}/${m.config.keyTimeoutMs}`)
          this.startTimers();
        this.changed();
        return;
      }
      case 'app.lang':
        if (m.seq !== undefined) break; // app.focus 的回复，在下面
        // 设置页改了前台这个应用的设置，服务端主动推的
        this.entered(m);
        this.log(`设置页改了 ${m.site ?? m.app} → 现在${m.lang === 'zh' ? '中文' : '英文'}`);
        this.changed();
        return;
      case 'remote.start':
        this.receivingFrom = m.from;
        this.remoteOffset = null;
        this.notice = `正在接收 ${m.from} 的按键`;
        this.log(this.notice);
        this.changed();
        return;
      case 'remote.key':
        if (this.receivingFrom === null) return;
        this.remoteOffset ??= this.now() - m.at;
        this.key(m.key, m.at + this.remoteOffset);
        return;
      case 'remote.stop':
        if (this.receivingFrom === null) return;
        this.log(`${this.receivingFrom} 不打了`);
        this.receivingFrom = null;
        this.notice = '';
        // 排在已经收到的键后面
        this.queue.push({ name: FINISH, at: this.now() });
        this.drain();
        this.changed();
        return;
      default:
        break;
    }
    if (!('seq' in m) || m.seq === undefined || m.seq !== this.pending?.seq) return; // 过期的回复丢掉
    const { label, key } = this.pending;
    if (key) this.lastRtt = this.now() - this.pending.at;
    const rtt = key && this.lastRtt !== null ? `   ${this.lastRtt.toFixed(1)}ms` : '';
    this.pending = null;
    this.resuming = false;
    switch (m.type) {
      case 'seg.state':
        if (this.seg?.id === m.segId) {
          this.seg.state = m.state;
          this.seg.resumed = false;
          this.log(`${label} → ${stateLine(m.state)}${rtt}`);
        }
        break;
      case 'seg.committed':
        if (this.seg?.id === m.segId) {
          const { state } = this.seg;
          this.seg = null;
          this.notePasted(state);
          this.insert(m.text);
          const length = Array.from(m.text).length;
          this.undo = { segId: m.segId, length, deleted: 0, at: this.now() };
          this.app.last = length ? { keep: length, len: length } : null;
          this.log(`${label} → 上屏「${redactText(m.text, state).replace(/\n/g, '⏎')}」${rtt}`);
        }
        break;
      case 'seg.cancelled':
        if (this.seg?.id === m.segId) {
          this.dropSeg(this.seg.cancel);
          this.log(`${label} → 取消整段${rtt}`);
        }
        break;
      case 'ack':
        this.log(label);
        break;
      case 'query.result':
        this.log(label);
        for (const line of formatResult(m.what, m.result)) this.log(line);
        break;
      case 'app.lang': {
        // app.focus 的回复：这个应用进入时的中英状态
        this.entered(m);
        this.log(`${label} → 进入时${m.lang === 'zh' ? '中文' : '英文'}`);
        break;
      }
      case 'error':
        this.log(`${label} → 出错 ${m.code}：${m.message}${rtt}`);
        this.onError(m.code, m.message, m.segId);
        break;
      default:
        break;
    }
    this.changed();
    this.drain();
  }

  /** 服务端说一个应用、一个网站现在是中文还是英文。 */
  private entered(m: Extract<ServerMessage, { type: 'app.lang' }>): void {
    const id = m.site === undefined ? m.app : `${m.app}@${m.site}`;
    const a = this.apps.find((x) => x.id === id);
    if (a) a.mode = m.lang;
  }

  /** 出错：服务端没有这一段时用副本重建一次，还不行就按显示的文字上屏，不丢已经打的字。 */
  private onError(code: string, message: string, segId: string | undefined): void {
    const seg = this.seg;
    if (seg && segId === seg.id && code === 'no_segment' && !seg.resumed) {
      seg.resumed = true;
      // 出错那个键之后排着的键是照旧的显示按的，丢掉（切换应用这种动作留着）
      const keep = this.queue.filter((k) => k.name.startsWith('<<'));
      this.queue.length = 0;
      this.queue.push(...keep);
      this.notice = '服务端没有这一段，用副本重建';
      this.resume('服务端没有这一段，用副本重建');
      return;
    }
    if (seg && segId === seg.id && (code === 'no_segment' || code === 'bad_resume')) {
      this.seg = null;
      this.notePasted(seg.state);
      this.insert(seg.state.text, true);
      this.notice = `服务端没法接着编辑这一段（${message}），已按显示的文字上屏`;
      this.log(`没法重建，按显示的上屏「${redactText(seg.state.text, seg.state)}」`);
      return;
    }
    this.notice = `服务端：${message}`;
  }

  // ---------- 按键 ----------

  /** 按了一个键（按键名见 keys.ts）；at 是什么时候按的，不给就是现在。 */
  key(name: string, at = this.now()): void {
    this.queue.push({ name, at, unseen: this.fastDigit(name, at) });
    this.drain();
  }

  /** 在终端里粘贴了一块文字（不是一个键一个键打的）：有段时进段里，没有段时进文档。 */
  paste(text: string): void {
    this.queue.push({ name: PASTE, at: this.now(), text });
    this.drain();
  }

  /** 记下前台应用的文档里有粘贴的内容。 */
  private notePasted(state: SegmentState): void {
    if (state.units.some((u) => u.kind === 'paste')) this.app.pasted = true;
  }

  /** 按 C-v、C-y 时读剪贴板；读不到时说为什么，段不动。 */
  private pasteClipboard(name: string): void {
    let text: string;
    try {
      if (!this.opts.readClipboard) throw new Error('这里读不了剪贴板，在终端里直接粘贴');
      text = this.opts.readClipboard();
    } catch (err) {
      this.notice = err instanceof Error ? err.message : String(err);
      this.log(`${name} → 没粘贴：${this.notice}`);
      return;
    }
    this.pasteText(text, name);
  }

  private pasteText(raw: string, name: string): void {
    const text = cleanPaste(raw);
    const label = `${name} ${pasteLabel(text)}`;
    if (!text) {
      this.notice = '剪贴板里没有文字';
      this.log(`${name} → ${this.notice}`);
      return;
    }
    const seg = this.seg;
    if (!seg) {
      this.app.pasted = true;
      this.insert(text, true);
      this.log(`${label} → 进文档`);
      return;
    }
    if (!this.online) {
      this.log(`${label}（断线）→ 不起作用，重连后接着编辑`);
      return;
    }
    const count = (s: string) => Array.from(s).length;
    const used = seg.state.units.reduce((n, u) => (u.kind === 'paste' ? n + count(u.text) : n), 0);
    if (used + count(text) > MAX_PASTE_CHARS) {
      this.notice = `一段里最多粘贴 ${MAX_PASTE_CHARS} 个字，没粘贴`;
      this.log(`${label} → ${this.notice}`);
      return;
    }
    this.lastUndoLockAt = -Infinity;
    this.request({ type: 'seg.paste', segId: seg.id, text }, true, label);
  }

  /**
   * 切换到下一个模拟的应用（模拟 macOS 换前台应用，不是输入法的按键）：
   * 有段就按显示的提交（和失去焦点时一样），停止撤回学习、丢掉 lastCommit，再发 app.focus。
   */
  switchApp(): void {
    if (this.apps.length < 2) {
      this.notice = '只有一个应用：用 --app 给几个应用的 bundle id';
      this.changed();
      return;
    }
    this.key(SWITCH_APP);
  }

  /**
   * 查询（见 QUERY_HELP）：客户端这边的直接写进日志；服务端的排在按键后面发 query 消息，结果回来写进日志。
   */
  query(cmd: string): void {
    const text = cmd.trim();
    if (!text) return;
    const [what = '', ...rest] = text.split(/\s+/);
    const arg = rest.join(' ');
    if ((LOCAL_QUERIES as readonly string[]).includes(what)) {
      this.log(`? ${text}`);
      for (const line of this.localQuery(what, arg)) this.log(`  ${line}`);
      this.changed();
      return;
    }
    if (!(QUERY_KINDS as readonly string[]).includes(what)) {
      this.log(`? ${text}：不认识的查询，可以查 ${[...LOCAL_QUERIES, ...QUERY_KINDS].join(' ')}`);
      this.changed();
      return;
    }
    this.queries.push(text);
    this.key(QUERY);
  }

  private localQuery(what: string, arg: string): string[] {
    const seg = this.seg;
    switch (what) {
      case 'seg':
        if (!seg) return ['没有段'];
        return [
          `${seg.id} ${seg.state.lang === 'zh' ? '中文' : '英文'} 光标在第 ${seg.state.cursor} 个单元前  显示「${redactText(seg.state.units.map((u) => u.text).join(''), seg.state)}」`,
          seg.state.units.map(unitDetail).join(' ') || '（空）',
        ];
      case 'cand':
        if (!seg?.state.candidates) return [candLine(null, seg?.state.changes) || '没有候选条'];
        return [
          candLine(seg.state.candidates, seg.state.changes),
          `  ${seg.state.candidates.highlight < 0 ? '没有高亮' : `高亮第 ${seg.state.candidates.highlight + 1} 个`}，每页 ${this.config.perPage} 个`,
        ];
      case 'locks': {
        if (!seg) return ['没有段'];
        const groups = lockGroups(seg.state);
        return groups.length ? groups.map((g) => `锁${g.id}「${g.text}」${g.edited ? ' 改过' : ''}`) : ['没有锁定的字'];
      }
      case 'ctx': {
        const a = this.app;
        if (this.opts.noContext)
          return [
            a.last
              ? `lastCommit=${a.last.keep}（上次提交的那段还剩 ${a.last.len} 个字）`
              : '不发 lastCommit（没有可用的上次提交）',
          ];
        const context = a.chars.slice(Math.max(0, a.cursor - this.config.contextChars), a.cursor).join('');
        return [contextNote(context, undefined, a.pasted)];
      }
      case 'config': {
        if (arg) {
          const v = (this.config as unknown as Record<string, unknown>)[arg];
          return [v === undefined ? `没有配置项 ${arg}` : `${arg} = ${compact(v)}`];
        }
        const { keymap, ...rest } = this.config;
        return [
          Object.entries(rest)
            .map(([k, v]) => `${k}=${compact(v)}`)
            .join(' '),
          `keymap: ${Object.entries(keymap)
            .map(([op, keys]) => `${op}=${keys.join('/')}`)
            .join(' ')}`,
        ];
      }
      case 'link':
        return [
          `${this.link}${this.resuming ? '（正在重建段）' : ''}  ${this.opts.url}  上次按键往返 ${this.lastRtt === null ? '无' : `${this.lastRtt.toFixed(1)}ms`}`,
          `在等回复：${this.pending ? `#${this.pending.seq} ${this.pending.label}` : '无'}  排队 ${this.queue.length} 个  心跳漏了 ${this.missed} 次  计时器 ${this.timerConfig || '未开'}`,
        ];
      case 'apps':
        if (!this.appsOn) return ['没有模拟应用（用 --app 给几个 bundle id）'];
        return this.apps.map(
          (a, i) =>
            `${i === this.appIndex ? '▸' : ' '} ${a.id} ${a.mode === 'zh' ? '中' : '英'} 文档 ${a.chars.length} 字`,
        );
      default:
        return QUERY_HELP;
    }
  }

  /** 排队的键是否都处理完了（测试用）。 */
  get idle(): boolean {
    return !this.pending && this.queue.length === 0;
  }

  private drain(): void {
    while (!this.pending && this.queue.length) {
      const { name, at, unseen, text } = this.queue.shift()!;
      this.pressedAt = at;
      this.pressedUnseen = unseen ?? false;
      if (name === PASTE) {
        this.undo = null;
        this.pasteText(text!, '粘贴');
      } else this.handleKey(name);
      this.changed();
    }
  }

  private get online(): boolean {
    return this.link === 'online' && !this.resuming;
  }

  private handleKey(name: string): void {
    const online = this.online;
    if (name === FOCUS) {
      if (online && this.appsOn)
        this.request({ type: 'app.focus', ...appAndSite(this.app.id) }, false, `前台应用 ${this.app.id}`);
      return;
    }
    if (name === SWITCH_APP) return this.doSwitchApp();
    if (name === FINISH) {
      if (this.seg) this.commitShown('不打了，提交段');
      return;
    }
    if (name === QUERY) {
      const text = this.queries.shift()!;
      if (this.link !== 'online') {
        this.log(`? ${text}：没连上服务端，查不了`);
        return;
      }
      const [what = '', ...rest] = text.split(/\s+/);
      return this.request(
        { type: 'query', what: what as QueryKind, ...(rest.length ? { arg: rest.join(' ') } : {}) },
        false,
        `? ${text}`,
      );
    }
    if (name !== 'DEL') this.undo = null;
    if (this.seg) return online ? this.segKey(name) : this.offlineSegKey(name);

    // 没有段
    if (name === TOGGLE_KEY) {
      if (!online) {
        this.notice = '没连上服务端，切换中英不起作用';
        this.log(`${name}（断线）→ 切换中英不起作用`);
        return;
      }
      this.mode = this.mode === 'zh' ? 'en' : 'zh';
      const to = this.mode === 'zh' ? '中文' : '英文';
      if (this.appsOn)
        this.request(
          { type: 'app.lang', ...appAndSite(this.app.id), lang: this.mode },
          false,
          `${name} → ${to}（告诉服务端 ${this.app.id} 现在是${to}）`,
        );
      else this.log(`${name} → ${to}`);
      return;
    }
    const ch = printable(name);
    if (online && this.mode === 'zh' && ch && /^[a-z]$/.test(ch)) return this.startSeg({ keys: ch }, name);
    if (online && ch === this.config.englishKey) return this.startSeg({ lang: 'en' }, name);
    if (name === 'M-j') return this.convertAtPoint();
    this.docKey(name);
  }

  /**
   * M-j：把光标前的英文转成一段（需求第 8 节，和 Emacs 客户端同一个规则）：先跳过空格和 Tab，
   * 再往前取连续的字母和分号（开头的分号是普通标点；带大写字母的是英文单词，不转换），
   * 左边紧挨着一个能转的英文标点时一起转；没有字母时标点要紧挨着光标。
   * 原文收进一个英文段，再在段里切换，所以再按一次还原。英文状态下也一样。
   */
  private convertAtPoint(): void {
    if (!this.online) {
      this.notice = this.link === 'connecting' ? '正在连接服务端，连上后再按一次' : '没连上服务端';
      this.log(`M-j → ${this.notice}`);
      return;
    }
    const a = this.app;
    let i = a.cursor;
    while (i > 0 && (a.chars[i - 1] === ' ' || a.chars[i - 1] === '\t')) i--;
    const end = i;
    while (i > 0 && /^[a-zA-Z;]$/.test(a.chars[i - 1]!)) i--;
    while (i < end && a.chars[i] === ';') i++;
    const code = a.chars.slice(i, end).join('');
    if (code ? !/[A-Z]/.test(code) : end === a.cursor) {
      if (this.punctBefore(i)) i--;
    } else i = end;
    const text = a.chars.slice(i, end).join('');
    if (!text || text.length > MAX_START_TEXT) {
      this.notice = '光标前没有要转换的英文';
      this.log(`M-j → ${this.notice}`);
      return;
    }
    const original = a.chars.splice(i, a.cursor - i).join('');
    a.cursor = i;
    a.last = null;
    this.startSeg({ lang: 'en', text }, a.pasted ? 'M-j' : `M-j「${text}」`);
    this.seg!.original = original;
    this.queue.unshift({ name: TOGGLE_KEY, at: this.now() });
  }

  /** 文档里第 pos 个字左边紧挨着的是不是 M-j 要跟着转的英文标点；看这一行里左边的字，规则和段里一样。 */
  private punctBefore(pos: number): boolean {
    const { chars } = this.app;
    const ch = chars[pos - 1];
    if (!ch) return false;
    const line = chars.slice(chars.lastIndexOf('\n', pos - 1) + 1, pos - 1);
    const digit = (c: string | undefined) => /^[0-9]$/.test(c ?? '');
    if (digit(line.at(-1)) && (ch === '.' || (/^[,:]$/.test(ch) && digit(chars[pos])))) return false;
    return convertSymbol(ch, line.join(''), []) !== null;
  }

  private startSeg(start: { keys?: string; lang?: Lang; text?: string }, key: string): void {
    const id = `s${this.nextSegId++}`;
    const a = this.app;
    const first = start.text ?? start.keys ?? '';
    let context: string | undefined;
    let lastCommit: number | undefined;
    if (this.opts.noContext) lastCommit = a.last?.keep || undefined;
    else context = a.chars.slice(Math.max(0, a.cursor - this.config.contextChars), a.cursor).join('');
    a.last = null;
    this.seg = {
      id,
      // 打的第一个字母、收进来的原文先放在副本里：回复回来之前断线也不会丢
      state: {
        units: Array.from(first, (ch) => ({ kind: start.keys ? ('pending' as const) : ('en' as const), text: ch })),
        cursor: first.length,
        lang: start.lang ?? 'zh',
        candidates: null,
        text: first,
      },
      ...(context !== undefined ? { context } : {}),
    };
    this.lastUndoLockAt = -Infinity;
    this.request(
      {
        type: 'seg.start',
        segId: id,
        ...start,
        ...(context !== undefined ? { context } : {}),
        ...(lastCommit ? { lastCommit } : {}),
      },
      true,
      `${key} 开段 ${id}${start.lang === 'en' ? '（英文）' : ''}，${contextNote(context, lastCommit, a.pasted)}`,
    );
  }

  private segKey(name: string): void {
    const segId = this.seg!.id;
    const op = (o: SegmentOpName, label = name) => this.request({ type: 'seg.op', segId, op: o }, true, label);
    if (name === TOGGLE_KEY) return op('toggleLang');
    const bound = this.opOf(name);
    if (bound === 'undoLock') {
      // 只是取消候选的高亮、收起英文候选的那一下（dismiss），不算连按两次
      if (this.seg!.state.candidates?.dismiss) {
        this.lastUndoLockAt = -Infinity;
        return op('undoLock');
      }
      const t = this.pressedAt;
      if (t - this.lastUndoLockAt <= this.config.doubleCancelMs) {
        this.lastUndoLockAt = -Infinity;
        this.seg!.cancel = true;
        return op('cancel', `${name}（连按两次）`);
      }
      this.lastUndoLockAt = t;
      return op('undoLock');
    }
    this.lastUndoLockAt = -Infinity;
    if (bound === 'paste') return this.pasteClipboard(name);
    if (bound) return op(bound);
    const ch = printable(name);
    if (ch) {
      const unseen = this.pressedUnseen ? { unseen: true } : {};
      return this.request({ type: 'seg.key', segId, key: ch, ...unseen }, true, name);
    }
    // 其他键（别的快捷键）在段里不起作用
    this.log(`${name} → 段里不起作用`);
  }

  /** 断线时有段：Enter 按副本原样上屏，单按一次 C-g（或 Esc）丢掉，其他键不起作用（需求 5.6）。 */
  private offlineSegKey(name: string): void {
    const bound = this.opOf(name);
    if (bound === 'commit') {
      const { state } = this.seg!;
      this.seg = null;
      this.notePasted(state);
      this.insert(state.text, true);
      this.log(`${name}（断线）→ 按显示的上屏「${redactText(state.text, state)}」`);
    } else if (bound === 'undoLock') {
      this.dropSeg(true);
      this.log(`${name}（断线）→ 丢掉段`);
    } else {
      this.log(`${name}（断线）→ 不起作用，重连后接着编辑`);
    }
  }

  private opOf(name: string): SegmentOpName | 'paste' | null {
    for (const [op, keys] of Object.entries(this.config.keymap)) {
      if (keys.includes(name)) return op as SegmentOpName | 'paste';
    }
    return LOCAL_KEYS[name] ?? null;
  }

  /** 照显示的提交这一段：在线时让服务端提交（会学习），断线时按副本上屏。 */
  private commitShown(why: string): void {
    const { id, state } = this.seg!;
    if (this.online) return this.request({ type: 'seg.op', segId: id, op: 'commit' }, true, why);
    this.seg = null;
    this.notePasted(state);
    this.insert(state.text, true);
    this.log(`${why}（断线）→ 按显示的上屏「${redactText(state.text, state)}」`);
  }

  private doSwitchApp(): void {
    if (this.seg) {
      // 失去焦点时按显示的提交；在线时等服务端提交完，回来以后再切
      if (this.online) this.queue.unshift({ name: SWITCH_APP, at: this.now() });
      this.commitShown('切换应用前提交段');
      if (this.seg) return;
    }
    this.undo = null;
    for (const a of this.apps) a.last = null; // 换了应用，上次提交的那段不再当上下文（架构 6.2）
    this.appIndex = (this.appIndex + 1) % this.apps.length;
    this.notice = `切到 ${this.app.id}`;
    this.handleKey(FOCUS);
  }

  // ---------- 模拟的文档（应用自己的按键） ----------

  /** 没有段时交给文档的键：移光标、删字、换行、输入字符。 */
  private docKey(name: string): void {
    const a = this.app;
    switch (name) {
      case '<left>':
      case 'C-b':
        if (a.cursor > 0) a.cursor--;
        if (a.last) a.last = a.last.keep > 1 ? { ...a.last, keep: a.last.keep - 1 } : null;
        return;
      case '<right>':
      case 'C-f':
        if (a.cursor < a.chars.length) a.cursor++;
        if (a.last) a.last = a.last.keep < a.last.len ? { ...a.last, keep: a.last.keep + 1 } : null;
        return;
      case '<home>':
      case 'C-a':
        while (a.cursor > 0 && a.chars[a.cursor - 1] !== '\n') a.cursor--;
        a.last = null;
        return;
      case '<end>':
      case 'C-e':
        while (a.cursor < a.chars.length && a.chars[a.cursor] !== '\n') a.cursor++;
        a.last = null;
        return;
      case 'DEL':
        return this.backspace();
      case '<delete>':
      case 'C-d':
        a.chars.splice(a.cursor, 1);
        a.last = null;
        return;
      case 'RET':
        return this.insert('\n', true);
      default: {
        const ch = printable(name);
        if (ch) this.insert(ch, true);
        else a.last = null; // 别的键：上次提交的那段不再当上下文
      }
    }
  }

  /** 结束段，不上屏；restore 时把 M-j 收进段的原文放回文档（段里删空了的不放回）。 */
  private dropSeg(restore = false): void {
    const original = this.seg?.original;
    this.seg = null;
    if (restore && original) this.insert(original, true);
  }

  /** 在文档光标处插入文字；typed 是自己打的（不是服务端提交的），打了就不再用上次提交的那段。 */
  private insert(text: string, typed = false): void {
    const a = this.app;
    const chars = Array.from(text);
    a.chars.splice(a.cursor, 0, ...chars);
    a.cursor += chars.length;
    if (typed) a.last = null;
  }

  private backspace(): void {
    const a = this.app;
    if (a.cursor === 0) {
      this.undo = null;
      return;
    }
    a.chars.splice(a.cursor - 1, 1);
    a.cursor--;
    // 光标正好在上次提交那段的末尾时，这段跟着缩短；删在这段中间就不再用
    if (a.last)
      a.last = a.last.keep === a.last.len && a.last.keep > 1 ? { keep: a.last.keep - 1, len: a.last.len - 1 } : null;
    const u = this.undo;
    const t = this.now();
    if (u && this.link === 'online' && t - u.at <= this.config.undoWindowMs && u.deleted < u.length) {
      u.deleted++;
      u.at = t;
      this.request(
        { type: 'commit.undo', segId: u.segId, deleted: u.deleted },
        false,
        `DEL → 撤回学习：${u.segId} 从末尾删了 ${u.deleted} 个字`,
      );
    } else {
      this.undo = null;
    }
  }

  private changed(): void {
    this.opts.onChange?.();
  }
}
