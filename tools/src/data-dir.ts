// 数据目录：万象原始文件、系统词库索引、user.db、备份都放在这里（docs/architecture.md 第 8 节）。
// 下载和建库脚本在第 2 个 PR（数据构建）里加。

import { homedir } from 'node:os';
import { join } from 'node:path';

/** 默认数据目录 `~/.config/remote-ime/`，启动参数可以改。 */
export function defaultDataDir(home: string = homedir()): string {
  return join(home, '.config', 'remote-ime');
}
