// 设置页各块共用的类型：取到的数据，和能对它做的事。

import type { AppMode, AppRow } from '../../src/learn/store.ts';
import type { ConfigReply } from '../../src/net/api-types.ts';
import type { ConfigPatch } from '../../src/net/config.ts';

/** 应用名单里的一行；untouched 是没设置过也没切换过的。 */
export interface ListedApp extends AppRow {
  untouched: boolean;
}

/** GET /api/config、/api/apps、/api/sites 的结果合在一起。 */
export interface PageData extends ConfigReply {
  apps: ListedApp[];
  /** 自带的终端 bundle id → 名字 */
  terminals: Readonly<Record<string, string>>;
  sites: AppRow[];
  /** 取到的时间；变了就是整页重新取过，各块跟着重新取自己的 */
  stamp: number;
}

/** 对一个应用、一个网站能做的事。 */
export interface ModeActions {
  saveMode: (id: string, mode: AppMode) => Promise<void>;
  forget: (id: string) => Promise<void>;
}

/** 每一块（tabs.tsx 里 sections 列的那些）都收到这一份，各取所需。 */
export interface PageProps extends PageData {
  /** 存几项配置；出错时往外抛，由那一项自己把原因显示在旁边 */
  save: (patch: ConfigPatch) => Promise<void>;
  forApps: ModeActions;
  forSites: ModeActions & { forgetAll: () => Promise<void> };
  /** 出错时先问它：是登录过期就回到登录框，返回 true */
  checkExpired: (err: unknown) => boolean;
  /** 整页重新取一遍 */
  reload: () => Promise<void>;
}
