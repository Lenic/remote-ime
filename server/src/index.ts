// remote-ime 服务端入口。第 1 步服务端核心会在这里接上引擎、段状态机、学习和连接层，
// 见 docs/architecture.md 第 1、3 节。引擎、用户词库和学习已由 core.ts 接好。

export { BACKUP_DIR, openCore, USERDB_FILE, type Core, type CoreOptions } from './core.ts';

/** 协议主版本：和 v1 不兼容，记为 2（docs/architecture.md 第 3 节）。 */
export const PROTOCOL_VERSION = 2;

/** 默认端口：WebSocket 和网页共用，沿用 v1 的默认值（docs/architecture.md 第 9 节）。 */
export const DEFAULT_PORT = 17321;

/** 默认监听地址：只在本机（docs/architecture.md 第 7、9 节）。 */
export const DEFAULT_HOST = '127.0.0.1';
