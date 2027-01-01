// 客户端和服务端之间的协议（docs/architecture.md 第 3 节）：WebSocket，一帧一条 JSON 消息，协议主版本 2。
//
// 通用约定：
//   - 客户端发的每条消息带 type 和递增的 seq，服务端的回复原样带回 seq；服务端主动推的 config、app.lang、remote.*、typing.start、typing.stop 不带 seq
//   - 只加字段、不改已有字段的含义；收到不认识的字段就忽略
//   - 单条消息上限 64 KB，超过就断开连接
//
// 本文件只有类型和消息的检查，全是普通的同步函数，客户端（命令行模拟客户端、以后的外壳）也照它来。

import type { AlsoKey } from '../engine/index.ts';
import type { Lang, SegmentOpName, SegmentResume, SegmentState } from '../segment/index.ts';

import type { Config } from './config.ts';

import { isFullWidthPunct } from '../segment/index.ts';

/** 协议主版本。不兼容的改动才加一。 */
export const PROTOCOL_VERSION = 2;

/** 单条消息上限（字节），超过就断开连接。 */
export const MAX_MESSAGE_BYTES = 64 * 1024;

/** 一个连接上同时开着的段最多几个（每个段一个 segId）。 */
export const MAX_SEGMENTS = 8;

/** 开段时收进来的英文（seg.start 的 text）最多几个字符。 */
export const MAX_START_TEXT = 100;

/** 开段时光标前文字最多取多少个字；配置里的 contextChars 不能超过它。 */
export const MAX_CONTEXT_CHARS = 200;

// ---------- 客户端 → 服务端 ----------

/** 第一条消息：协议版本、客户端是什么、密码。5 秒内没发或密码错就断开。 */
export interface HelloMsg {
  type: 'hello';
  seq: number;
  version: number;
  client: {
    /** 是哪种客户端、什么版本：如 { name: 'emacs', version: '0.2.0' } */
    name: string;
    version?: string;
    /** 这台设备的编号：第一次运行时自己编一个，以后不变。服务端靠它认出重连的是同一台；不带就按名字和地址认 */
    id?: string;
    /** 给人看的设备名，如“我的 iPhone”；不带就写客户端的名字和地址 */
    device?: string;
    /** 会接收别的电脑转来的按键（remote.start、remote.key、remote.stop） */
    receive?: boolean;
    /** 能替这台电脑上远程打字的网页收键（typing.start、typing.stop）：macOS 客户端有键盘拦截，⌘N 也拿得到 */
    capture?: boolean;
  };
  password: string;
}

/**
 * 开始一段。光标前文字有两种给法：
 *   context     客户端读得到光标前的文字时直接给（服务端只取最后 contextChars 个字）
 *   lastCommit  读不到时，告诉服务端上一次提交的那段里还有前几个字在光标前（客户端自己数光标偏移，
 *               退格时同时缩短）；服务端用这个连接（macOS 按应用）上次提交的那段的前这么多个字
 * 两个都不给就没有上下文。context 是空串表示读到了、光标前什么都没有。
 */
export interface SegStartMsg {
  type: 'seg.start';
  seq: number;
  segId: string;
  /** 起始语言，默认中文；反引号开启的英文段是 'en' */
  lang?: Lang;
  context?: string;
  lastCommit?: number;
  /** 初始编码：客户端截下的第一个字母，按双拼键处理 */
  keys?: string;
  /** keys 只有一个键时，它还可能是哪几个键，见 SegKeyMsg */
  also?: AlsoKey[];
  /**
   * 已经打在应用里、现在收进段里的英文，原样放进段（Emacs 没有段时的 M-j：光标左边的字母和一个英文标点）。
   * 客户端接着发 toggleLang，怎么转成中文、再按一次怎么还原，就和在段里打的英文完全一样。
   */
  text?: string;
}

/** 在光标处输入一个字符：字母、数字、标点、空格；也可以直接是全角标点（手机键盘上写的就是它），“——”“……”算一个。 */
export interface SegKeyMsg {
  type: 'seg.key';
  seq: number;
  segId: string;
  key: string;
  /**
   * 紧接着上一个打字的键按的（0.3 秒内），人来不及看清边打边出的候选和改法：数字照常输入，不选（需求 5.3）。
   * 只有客户端知道，所以随键一起发；只有数字键用得上。
   */
  unseen?: boolean;
  /** 这个数字对应的改法（state.changes 的 digit）没画出来（Emacs 一行里放不下）：当作没有那一处 */
  hidden?: boolean;
  /**
   * 键上写的就是这个字（手机的 123 页）：数字永远是数字，不选候选和改法；半角符号不换成全角。
   */
  literal?: boolean;
  /**
   * 手机键盘：从手指落的地方看，还可能是想按哪几个键，各比按下的不像多少（架构 4.9）。滑过去选的、长按出来的不带，
   * 就照按的。落点的坐标不发。只放在内存里，跟着这一段，上屏或取消就没了；不写文件，不写日志。
   */
  also?: AlsoKey[];
}

/** 段内操作；pick 带页内序号，toggleChange 带第几处可能转错的词（state.changes），toWord 带第几个单元，都从 1 开始。 */
export interface SegOpMsg {
  type: 'seg.op';
  seq: number;
  segId: string;
  op: SegmentOpName;
  index?: number;
}

/**
 * 把一块文字粘贴进段里（光标处）。客户端自己读剪贴板；里面是图片、文件、空的就不发。
 * 一段里加起来不能超过 MAX_PASTE_CHARS 个字，客户端先查好再发：超过时服务端回 bad_message，段不变；
 * 超过一条消息的上限就断线了。
 */
export interface SegPasteMsg {
  type: 'seg.paste';
  seq: number;
  segId: string;
  text: string;
}

/** 重连后把客户端副本发回，服务端重建这一段（锁定词靠 lockId 恢复）。 */
export interface SegResumeMsg extends SegmentResume {
  type: 'seg.resume';
  seq: number;
  segId: string;
}

/**
 * 上屏后按退格撤回学习：从刚提交的那段（segId）末尾一共删了 deleted 个字。
 * 计时在客户端：只看退格键，上屏后时间窗内连按，每按一次重新计时；按了别的键就停止计数。
 * 每次发的是从上屏算起一共删的字数，服务端按最新的数重算。
 */
export interface CommitUndoMsg {
  type: 'commit.undo';
  seq: number;
  segId: string;
  deleted: number;
}

/** macOS：前台应用换了，或者浏览器里换了网站，服务端回这个应用、这个网站进入时的中英状态。 */
export interface AppFocusMsg {
  type: 'app.focus';
  seq: number;
  /** 应用标识：macOS 是 bundle id */
  app: string;
  /** 应用的名字，设置页里显示用；旧客户端不带 */
  name?: string;
  /** 浏览器才有：现在这个网页的域名，问的是这个网站的状态；不在哪个网站上（地址栏、新标签页）时是空串 */
  site?: string;
}

/** 客户端告诉服务端这个应用（有 site 时是这个网站）现在的中英状态（切换时发），服务端记下给“记住上次状态”用。 */
export interface AppLangInMsg {
  type: 'app.lang';
  seq: number;
  app: string;
  site?: string;
  lang: Lang;
}

/** 心跳：客户端每 heartbeatMs 发一次，服务端回 pong。 */
export interface PingMsg {
  type: 'ping';
  seq: number;
}

/** 调试查询的种类（命令行模拟客户端用），内容见 query.ts。 */
export const QUERY_KINDS = ['word', 'learned', 'stats', 'app', 'segs'] as const;
export type QueryKind = (typeof QUERY_KINDS)[number];

/** 调试查询（命令行模拟客户端用）：只读，见 query.ts。 */
export interface QueryMsg {
  type: 'query';
  seq: number;
  what: QueryKind;
  /** 查询的参数，如 word 的双拼编码或汉字 */
  arg?: string;
}

/**
 * 远程打字时接管了按键没有（docs/architecture.md 3.5）：收到 typing.start 以后，真的在拦了才发 true；
 * 权限没了、前台不是浏览器了发 false，网页就自己收。
 */
export interface TypingCaptureMsg {
  type: 'typing.capture';
  seq: number;
  on: boolean;
}

/** 接管时截下的一个键，服务端当成网页上按的转给设备。key、at 同 RemoteKeyMsg。 */
export interface TypingKeyMsg {
  type: 'typing.key';
  seq: number;
  key: string;
  at: number;
}

/**
 * 手机把自己学到的交给电脑（docs/architecture.md 8.4）：一份 LearnFile 的 JSON，切成几块依次发，每块回 ack，
 * 最后一块收到才算。是哪台手机看 hello 里的 id。
 */
export interface LearnPutMsg {
  type: 'learn.put';
  seq: number;
  /** 第几块，从 0 开始；一共几块 */
  part: number;
  parts: number;
  data: string;
}

/** 手机取电脑这边合好的那份（不含它自己交来的），从第 0 块起一块一块取。have 是它手里那份的 etag，没变就不用再传。 */
export interface LearnGetMsg {
  type: 'learn.get';
  seq: number;
  part: number;
  have?: string;
}

export type ClientMessage =
  | HelloMsg
  | SegStartMsg
  | SegKeyMsg
  | SegOpMsg
  | SegPasteMsg
  | SegResumeMsg
  | CommitUndoMsg
  | AppFocusMsg
  | AppLangInMsg
  | PingMsg
  | QueryMsg
  | TypingCaptureMsg
  | TypingKeyMsg
  | LearnPutMsg
  | LearnGetMsg;

export type ClientMessageType = ClientMessage['type'];

// ---------- 服务端 → 客户端 ----------

export interface HelloOkMsg {
  type: 'hello.ok';
  seq: number;
  version: number;
  /** bar 是候选条页面的版本，页面变了就不同（web.ts 的 BAR_VERSION）；computer 是电脑的名字，手机的电脑列表里显示 */
  server: { name: string; version: string; bar: string; computer: string };
  /** 全部配置，含默认键位表 */
  config: Config;
  /** 现在的双拼方案拿不拿分号当编码：屏幕上的键盘据此决定放不放分号键 */
  semicolonKey: boolean;
  /** 双拼方案的名字，手机写在空格上 */
  scheme: string;
}

export type HelloErrCode = 'bad_password' | 'bad_version' | 'locked_out' | 'timeout' | 'bad_hello';

export interface HelloErrMsg {
  type: 'hello.err';
  seq?: number;
  code: HelloErrCode;
  message: string;
}

/** 段的三种回复都带：服务端从收到到算完用了多少毫秒（含等小模型）。客户端拿来回的总时间减掉它，就是网络用的。 */
interface Timed {
  ms?: number;
}

/** 每个段操作都回一份完整状态。 */
export interface SegStateMsg extends Timed {
  type: 'seg.state';
  seq: number;
  segId: string;
  state: SegmentState;
}

/** 段已提交：要上屏的最终文字（已加好中英间空格；段尾按空格提交时不含最后那个空格）。 */
export interface SegCommittedMsg extends Timed {
  type: 'seg.committed';
  seq: number;
  segId: string;
  text: string;
}

export interface SegCancelledMsg extends Timed {
  type: 'seg.cancelled';
  seq: number;
  segId: string;
}

/**
 * 一个应用现在该是中文还是英文。回 app.focus 时带 seq；设置页改了前台这个应用的设置时服务端主动推，不带 seq
 * （2026-12-23 加；旧客户端收到不带 seq 的就不管，下次切进这个应用时才用上新的）。
 */
export interface AppLangOutMsg {
  type: 'app.lang';
  seq?: number;
  app: string;
  /** 问的是哪个网站，原样带回 */
  site?: string;
  lang: Lang;
}

/** 设置改了，推给所有连接。 */
export interface ConfigMsg {
  type: 'config';
  config: Config;
  /** 同 hello.ok */
  semicolonKey: boolean;
  scheme: string;
}

export interface PongMsg {
  type: 'pong';
  seq: number;
}

/** 没有别的回复内容的请求（commit.undo、客户端发来的 app.lang、typing.*）回这个。 */
export interface AckMsg {
  type: 'ack';
  seq: number;
}

/**
 * 出错。连接不断开，客户端按 code 处理：
 *   bad_message  消息不是合法的 JSON 对象，或缺字段、字段类型不对
 *   unknown_type 不认识的消息类型
 *   no_segment   segId 对应的段不存在（服务端重启过、已提交或取消）：有副本就用 seg.resume 重建
 *   bad_resume   seg.resume 的副本不合法
 *   too_many_segments  同时开着的段太多
 *   internal     服务端内部出错
 */
export type ErrorCode = 'bad_message' | 'unknown_type' | 'no_segment' | 'bad_resume' | 'too_many_segments' | 'internal';

export interface ErrorMsg {
  type: 'error';
  seq?: number;
  segId?: string;
  code: ErrorCode;
  message: string;
}

/** query 的回复：result 是一个 JSON 值，内容见 query.ts。 */
export interface QueryResultMsg {
  type: 'query.result';
  seq: number;
  what: QueryKind;
  result: unknown;
}

/**
 * 远程打字（docs/architecture.md 3.4）：有人在电脑的网页上选中了这台设备，点进了输入框。只发给 hello 里写了 receive 的。
 * 断线就算结束；重连以后还在打，会再发一次。
 */
export interface RemoteStartMsg {
  type: 'remote.start';
  /** 按键从哪台电脑来：电脑的名字，不知道时是地址 */
  from: string;
}

/**
 * 电脑上按了一个键，当成这台设备自己的键盘上按的来处理，包括查键位表。
 * key 是键位表的写法：a、A、，、SPC、RET、C-a、M-S-d、<left>；C-\ 是切换中英。粘贴的键不会发来：剪贴板在电脑上。
 */
export interface RemoteKeyMsg {
  type: 'remote.key';
  key: string;
  /** 在电脑上按下的时刻（毫秒）：只能和同一次里别的键比，算隔了多久。网络忽快忽慢，用收到的时间算不准 */
  at: number;
}

/** 不打了：还开着的段照显示的上屏。 */
export interface RemoteStopMsg {
  type: 'remote.stop';
}

/**
 * 这台电脑上，远程打字的网页里有人点进了输入框，设备也在线：客户端可以接管按键了。只发给 hello 里写了 capture 的、
 * 和网页在同一台电脑上的。to 是设备的名字；打着的时候换了名字会再发一次。断线就算结束。
 */
export interface TypingStartMsg {
  type: 'typing.start';
  to: string;
}

/** 离开了输入框，或者设备不在线了：别再拦了。 */
export interface TypingStopMsg {
  type: 'typing.stop';
}

/** learn.get 的回复：第 part 块，一共 parts 块；手机手里的没变时 parts 是 0。 */
export interface LearnPartMsg {
  type: 'learn.part';
  seq: number;
  /** 这台电脑的编号 */
  computer: string;
  etag: string;
  part: number;
  parts: number;
  data: string;
}

export type ServerMessage =
  | HelloOkMsg
  | HelloErrMsg
  | SegStateMsg
  | SegCommittedMsg
  | SegCancelledMsg
  | AppLangOutMsg
  | ConfigMsg
  | PongMsg
  | AckMsg
  | QueryResultMsg
  | RemoteStartMsg
  | RemoteKeyMsg
  | RemoteStopMsg
  | TypingStartMsg
  | TypingStopMsg
  | LearnPartMsg
  | ErrorMsg;

// ---------- 检查收到的消息 ----------

const SEGMENT_OPS: ReadonlySet<SegmentOpName> = new Set<SegmentOpName>([
  'right',
  'left',
  'wordRight',
  'wordLeft',
  'start',
  'end',
  'toWord',
  'candNext',
  'candPrev',
  'pageNext',
  'pagePrev',
  'space',
  'pick',
  'accept',
  'toggleChange',
  'deleteLeft',
  'deleteRight',
  'deleteWordRight',
  'deleteToEnd',
  'deleteWord',
  'undoLock',
  'cancel',
  'commit',
  'toggleLang',
]);

const UNIT_KINDS = new Set(['hanzi', 'raw', 'pending', 'en', 'punct', 'emoji', 'paste']);

export class ProtocolError extends Error {
  readonly code: ErrorCode;
  readonly seq: number | undefined;
  readonly segId: string | undefined;
  constructor(code: ErrorCode, message: string, seq?: number, segId?: string) {
    super(message);
    this.code = code;
    this.seq = seq;
    this.segId = segId;
  }

  toMessage(): ErrorMsg {
    return {
      type: 'error',
      ...(this.seq !== undefined ? { seq: this.seq } : {}),
      ...(this.segId !== undefined ? { segId: this.segId } : {}),
      code: this.code,
      message: this.message,
    };
  }
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isLang = (v: unknown): v is Lang => v === 'zh' || v === 'en';
/** 还可能是的键：一个字母或分号，差多少不是负的；不会比键盘上的键还多。 */
const isAlso = (v: unknown): v is AlsoKey[] =>
  Array.isArray(v) &&
  v.length <= 26 &&
  v.every(
    (k) =>
      isObj(k) && typeof k.key === 'string' && /^[a-z;]$/.test(k.key) && Number.isFinite(k.cost) && Number(k.cost) >= 0,
  );
/** 编号、名字：不空、不太长、没有控制字符。 */
const isLabel = (v: unknown): v is string =>
  typeof v === 'string' && v.trim() !== '' && v.length <= 128 && !/\p{C}/u.test(v);
const isNat = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

/**
 * 把收到的一帧文字解析成客户端消息；不合法时抛 ProtocolError（带上能认出的 seq）。
 * 只检查服务端要用的字段，不认识的字段原样留着、不管。
 */
export function parseClientMessage(raw: string): ClientMessage {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    throw new ProtocolError('bad_message', '消息不是合法的 JSON');
  }
  if (!isObj(v)) throw new ProtocolError('bad_message', '消息应是一个 JSON 对象');
  const seq = isNat(v.seq) ? v.seq : undefined;
  const segId = typeof v.segId === 'string' ? v.segId : undefined;
  const bad = (what: string): never => {
    throw new ProtocolError('bad_message', `${String(v.type)}：${what}`, seq, segId);
  };
  if (typeof v.type !== 'string') bad('缺少 type');
  if (seq === undefined) bad('seq 应是非负整数');
  const needSegId = () => {
    if (!segId || segId.length > 64) bad('segId 应是 1 到 64 个字符的字符串');
  };
  switch (v.type) {
    case 'hello':
      if (!isNat(v.version)) bad('version 应是整数');
      if (!isObj(v.client) || typeof v.client.name !== 'string') return bad('client.name 应是字符串');
      if (v.client.id !== undefined && !isLabel(v.client.id)) bad('client.id 应是 1 到 128 个字符的字符串');
      if (v.client.device !== undefined && !isLabel(v.client.device)) bad('client.device 应是 1 到 128 个字符的字符串');
      if (v.client.receive !== undefined && typeof v.client.receive !== 'boolean') bad('client.receive 应是布尔值');
      if (v.client.capture !== undefined && typeof v.client.capture !== 'boolean') bad('client.capture 应是布尔值');
      if (typeof v.password !== 'string') bad('password 应是字符串');
      break;
    case 'seg.start':
      needSegId();
      if (v.lang !== undefined && !isLang(v.lang)) bad("lang 应是 'zh' 或 'en'");
      if (v.context !== undefined && typeof v.context !== 'string') bad('context 应是字符串');
      if (v.lastCommit !== undefined && !isNat(v.lastCommit)) bad('lastCommit 应是非负整数');
      if (v.keys !== undefined && (typeof v.keys !== 'string' || !/^[a-z;]*$/.test(v.keys))) bad('keys 应是小写字母');
      if (v.also !== undefined && !isAlso(v.also)) bad('also 应是还可能的几个键和各差多少');
      if (
        v.text !== undefined &&
        (typeof v.text !== 'string' || v.text.length > MAX_START_TEXT || !/^[ -~]*$/.test(v.text))
      ) {
        bad(`text 应是 ${MAX_START_TEXT} 个以内的半角字符`);
      }
      break;
    case 'seg.key':
      needSegId();
      if (typeof v.key !== 'string' || (Array.from(v.key).length !== 1 && !isFullWidthPunct(v.key)))
        bad('key 应是一个字符');
      if (v.unseen !== undefined && typeof v.unseen !== 'boolean') bad('unseen 应是布尔值');
      if (v.hidden !== undefined && typeof v.hidden !== 'boolean') bad('hidden 应是布尔值');
      if (v.literal !== undefined && typeof v.literal !== 'boolean') bad('literal 应是布尔值');
      if (v.also !== undefined && !isAlso(v.also)) bad('also 应是还可能的几个键和各差多少');
      break;
    case 'seg.op':
      needSegId();
      if (typeof v.op !== 'string' || !SEGMENT_OPS.has(v.op as SegmentOpName))
        bad(`不认识的操作 ${JSON.stringify(v.op)}`);
      if ((v.op === 'pick' || v.op === 'toggleChange' || v.op === 'toWord') && !(isNat(v.index) && v.index >= 1))
        bad(`${v.op} 的 index 应是从 1 开始的整数`);
      break;
    case 'seg.paste':
      needSegId();
      if (typeof v.text !== 'string') bad('text 应是字符串');
      break;
    case 'seg.resume':
      needSegId();
      if (!isLang(v.lang)) bad("lang 应是 'zh' 或 'en'");
      if (!isNat(v.cursor)) bad('cursor 应是非负整数');
      if (v.context !== undefined && typeof v.context !== 'string') bad('context 应是字符串');
      if (
        !Array.isArray(v.units) ||
        !v.units.every(
          (u) => isObj(u) && typeof u.kind === 'string' && UNIT_KINDS.has(u.kind) && typeof u.text === 'string',
        )
      ) {
        bad('units 应是单元列表');
      }
      if (v.picking !== undefined && typeof v.picking !== 'boolean') bad('picking 应是布尔值');
      break;
    case 'commit.undo':
      needSegId();
      if (!isNat(v.deleted)) bad('deleted 应是非负整数');
      break;
    case 'app.focus':
    case 'app.lang':
      if (typeof v.app !== 'string' || !v.app || v.app.length > 256) bad('app 应是 1 到 256 个字符的字符串');
      // 不在哪个网站上（空串）时没有状态可记，所以只有 app.focus 能带
      if (v.site !== undefined && !(v.site === '' && v.type === 'app.focus') && !isSite(v.site)) {
        bad('site 应是域名');
      }
      if (v.type === 'app.focus' && v.name !== undefined && (typeof v.name !== 'string' || v.name.length > 256))
        bad('name 应是 256 个字符以内的字符串');
      if (v.type === 'app.lang' && !isLang(v.lang)) bad("lang 应是 'zh' 或 'en'");
      break;
    case 'ping':
      break;
    case 'typing.capture':
      if (typeof v.on !== 'boolean') bad('on 应是布尔值');
      break;
    case 'typing.key':
      if (typeof v.key !== 'string') bad('key 应是字符串');
      if (typeof v.at !== 'number' || !Number.isFinite(v.at)) bad('at 应是数字');
      break;
    case 'learn.put':
      if (!isNat(v.part) || !isNat(v.parts) || v.part >= v.parts) bad('part、parts 不对');
      if (typeof v.data !== 'string') bad('data 应是字符串');
      break;
    case 'learn.get':
      if (!isNat(v.part)) bad('part 应是非负整数');
      if (v.have !== undefined && typeof v.have !== 'string') bad('have 应是字符串');
      break;
    case 'query':
      if (typeof v.what !== 'string' || !(QUERY_KINDS as readonly string[]).includes(v.what))
        bad(`不认识的查询 ${JSON.stringify(v.what)}`);
      if (v.arg !== undefined && (typeof v.arg !== 'string' || v.arg.length > 256))
        bad('arg 应是 256 个字符以内的字符串');
      break;
    default:
      throw new ProtocolError('unknown_type', `不认识的消息类型 ${JSON.stringify(v.type)}`, seq, segId);
  }
  return v as unknown as ClientMessage;
}

/** 像不像一个域名（只挡掉带路径、空白的，不管它存不存在）。 */
export const isSite = (v: unknown): v is string => typeof v === 'string' && /^[^\s/]{1,253}$/.test(v);

/** 只取 SegmentResume 用到的字段（seg.resume 里别的字段不传进段状态机）。 */
export function resumeOf(m: SegResumeMsg): SegmentResume {
  return {
    lang: m.lang,
    cursor: m.cursor,
    ...(m.context !== undefined ? { context: m.context } : {}),
    units: m.units.map((u) => ({
      kind: u.kind,
      text: u.text,
      ...(u.keys !== undefined ? { keys: u.keys } : {}),
      ...(u.lockId !== undefined ? { lockId: u.lockId } : {}),
      ...(u.edited ? { edited: true as const } : {}),
    })),
    ...(m.picking ? { picking: true as const } : {}),
  };
}
