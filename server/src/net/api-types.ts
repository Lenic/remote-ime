// 设置页接口回的内容（接口的说明在 api.ts 开头）。服务端照着回，网页（server/web/settings/api.ts）照着用，
// 两边是同一份：这边改了字段，那边没跟着改，pnpm typecheck 就会报。
// 只有类型，网页用 import type 引过去，不会把服务端的代码带进浏览器。

import type { CloudView, DeviceBackups } from '../cloud/index.ts';
import type { BuiltinScheme } from '../engine/index.ts';
import type { AppRow } from '../learn/store.ts';
import type { WordPage } from '../learn/words.ts';
import type { RerankStatus } from '../rerank/index.ts';

import type { Config, CONFIG_LIMITS, Keymap, MACOS_TOGGLE_KEYS } from './config.ts';

/** GET /api/config */
export interface ConfigReply {
  config: Readonly<Config>;
  defaults: Readonly<Config>;
  /** 数字配置项的范围 [最小, 最大] */
  limits: Readonly<Record<keyof typeof CONFIG_LIMITS, readonly [number, number]>>;
  server: { name: string; version: string };
  remote: RemoteInfo | null;
}

/** 局域网连接：别的设备填哪个地址、核对哪个指纹 */
export interface RemoteInfo {
  /** wss://192.168.1.5:17323 这样的，这台电脑有几个 IP 就有几个 */
  urls: string[];
  /** 证书的 SHA-256 指纹 */
  fingerprint: string;
}

/** PATCH /api/config */
export type ConfigSaved = Pick<ConfigReply, 'config'>;

/** GET /api/shuangpin */
export interface ShuangpinReply {
  /** 内置的方案，layout 是布局文件的内容，给自己写的当底稿 */
  builtin: { id: BuiltinScheme; name: string; layout: string }[];
  /** 自己写的那份：叫什么，哪些音节打不出来，哪些编码对应几个音节；没写过是 null */
  custom: {
    name: string;
    missing: readonly string[];
    shared: readonly (readonly [code: string, syllables: readonly string[]])[];
  } | null;
}

/** GET、DELETE /api/rerank；这个服务端没有带小模型时是 null（只有测试里这样） */
export interface RerankReply {
  status: RerankStatus | null;
}

/** GET /api/apps */
export interface AppsReply {
  apps: AppRow[];
  /** 自带的终端名单：bundle id → 名字 */
  terminals: Readonly<Record<string, string>>;
}

/** GET /api/sites；id 是域名 */
export interface SitesReply {
  sites: AppRow[];
}

/** GET /api/words */
export type WordsReply = WordPage;

/** DELETE /api/words、/api/hidden：真的删了、恢复了几个 */
export interface CountReply {
  count: number;
}

/** 每一类各有多少；导入的文件里没有的那几类是 null */
export interface Tally {
  words: number;
  /** 学到的词里有几个是自造的 */
  made: number;
  pairs: number;
  hidden: number;
  apps: number | null;
  sites: number | null;
  config: number | null;
}

/** POST /api/import/check、/api/cloud/restore/check */
export interface ImportCheck {
  /** 文件是什么时候导出的，没写就是 null */
  exportedAt: string | null;
  file: Tally;
  now: Tally;
}

/** POST /api/import、/api/cloud/restore */
export interface ImportResult {
  /** 换掉以前的数据备份在哪 */
  backup: string;
  /** 这个版本用不上、跳过了的配置项 */
  ignored: string[];
}

/** GET /api/cloud，和会改它的那几个接口 */
export interface CloudReply extends CloudView {
  limits: { keep: readonly [number, number]; passphrase: number };
  defaults: { keep: number };
}

/** GET /api/cloud/backups */
export interface CloudBackupsReply {
  devices: DeviceBackups[];
}

// ---------- 远程打字的网页（typing.ts），走 /api/typing 上的 WebSocket ----------

/** 网页 → 服务端 */
export type TypingRequest =
  /** 选一台设备，服务端记着 */
  | { type: 'choose'; id: string }
  /** 点进输入框、离开输入框 */
  | { type: 'focus' }
  | { type: 'blur' }
  /** 一个键（protocol.ts 的 RemoteKeyMsg） */
  | { type: 'key'; key: string; at: number };

export interface TypingDevice {
  id: string;
  name: string;
  online: boolean;
  /** 会不会接收按键；不会的列出来，但选不了 */
  receive: boolean;
}

export interface TypingKeys {
  /** 段里用得上的键，统一写法（C-a、M-S-d）：带修饰键的只收这些，别的留给浏览器 */
  ops: string[];
  /** 粘贴的键：剪贴板在这台电脑上，送不过去 */
  paste: string[];
  /** 单按哪个修饰键切换中英 */
  toggle: (typeof MACOS_TOGGLE_KEYS)[number];
}

/** 服务端 → 网页：有变化就整份发一次 */
export interface TypingState {
  /** 最近连上的在最前面 */
  devices: TypingDevice[];
  chosen: string | null;
  /** 现在谁在打字：这个网页、另一个网页、没有 */
  typing: 'you' | 'other' | 'no';
  /** 这台电脑上的 macOS 客户端接管了按键：⌘N 也送得过去，单按切换键由它认 */
  captured: boolean;
  keys: TypingKeys;
}

/** 出错时回的 */
export interface ErrorReply {
  error: string;
  /** 键位撞了：已经用着这个键的操作 */
  conflict?: keyof Keymap;
  /** R2 那边没成功时的原因代号 */
  code?: string;
}
