// remote-ime 服务端入口：引擎、用户词库和学习由 core.ts 接好，连接层在 net/，
// 启动服务端的命令在 main.ts（pnpm server），见 docs/architecture.md 第 1、3 节。

export { BACKUP_DIR, openCore, USERDB_FILE, type Core, type CoreOptions } from './core.ts';
export { defaultDataDir } from './data-dir.ts';
export { DEFAULT_HOST, DEFAULT_PORT, PROTOCOL_VERSION } from './net/index.ts';
