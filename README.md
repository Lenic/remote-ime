# remote-ime

微软双拼整句输入法：一个 TypeScript 服务端承担全部输入逻辑、学习和数据，Emacs、macOS 等瘦客户端只截键、显示和上屏。目标是找回 XP 时代微软拼音 3.0 的整句手感，按键用 Emacs 风格。

## 文档状态

| 项目 | 内容 |
| --- | --- |
| 状态 | 新版从头重写中：第 0 步原型已完成，第 1 步服务端核心进行中（骨架、数据构建、引擎、段状态机、学习和 user.db） |
| 本文职责 | 总览、目录结构、开发命令、许可证和数据署名 |
| 细节去向 | 需求、架构、实测报告见 [docs/](docs/README.md)；协作约定见 [CONTRIBUTING.md](CONTRIBUTING.md) |

### 修订记录

| 日期 | 修订 |
| --- | --- |
| 2026-12-21 | 重写：v1（Node 服务端 + Emacs 前端、雾凇词库）的代码和说明从 main 删掉，换成新版的总览 |
| 2026-12-21 | 第 3 节加“准备数据”：`pnpm data` 下载万象数据并建系统词库 |
| 2026-12-21 | 第 3 节加“评测”：`pnpm eval` 跑 311 句准确率和延迟 |
| 2026-12-21 | 状态加上段状态机（第 4 个 PR） |
| 2026-12-21 | 状态加上学习和 user.db（第 5 个 PR）；评测说明里写明评测也走用户词库那一层 |

## 目录

- [1. 总览](#1-总览)
- [2. 目录结构](#2-目录结构)
- [3. 开发](#3-开发)
- [4. 许可证和数据署名](#4-许可证和数据署名)

## 1. 总览

- **服务端**：一个 Node 进程、一个端口，同时提供 WebSocket 和网页；整句解码用万象词库和万象语法模型。
- **客户端**：第一期是 Emacs 和 macOS；以后的平台只写外壳，协议和服务端不变。
- **进度**：按[架构方案](docs/architecture.md)第 11 节分步做，每一步做完先用、确认后再进下一步。

## 2. 目录结构

| 目录 | 内容 |
| --- | --- |
| `server/` | 服务端：引擎、段状态机、学习、连接层 |
| `server/web/` | 候选条和设置页的网页，由服务端提供 |
| `clients/emacs/` | Emacs 客户端（第 2 步） |
| `clients/macos/` | macOS 客户端（第 3 步） |
| `tools/` | 万象数据下载、系统词库构建、评测脚本 |
| `docs/` | 需求、架构、实测报告 |

根目录是 pnpm 工作区，`server` 和 `tools` 是其中的包。v1 的代码已从 main 删掉，要看旧代码查 git 历史（删除前的最后一个提交是 `8ef1f52`）。

## 3. 开发

Node 版本固定在 `.node-version`（用 fnm），pnpm 版本固定在 `package.json` 的 `packageManager`（用 corepack）：

```sh
fnm use
corepack enable
pnpm install
pnpm typecheck   # 各包跑 tsc 类型检查
pnpm test        # 各包跑 node --test
```

代码直接用 TypeScript 写，Node 原生去掉类型后运行，不需要编译步骤；`tsc` 只做类型检查。推到 GitHub 后 CI 会跑同样的类型检查和测试。

### 3.1 准备数据

服务端要用的万象数据不进仓库，一条命令从零准备好：

```sh
pnpm data                        # 下载 + 建库，数据目录默认 ~/.config/remote-ime/
pnpm data fetch                  # 只下载
pnpm data build                  # 只建库（先校验已下载的文件）
pnpm data --data-dir /某个/目录  # 换数据目录
```

- **下载**：按 `tools/src/wanxiang.ts` 里固定的版本下载约 440 MB（语法模型约 384 MB），逐个校验 SHA-256 和大小；已有且校验通过的文件不重下，对不上的重下，下载失败不留半截文件。
- **建库**：把万象词表建成只读的 `sysdict.db`（SQLite），约 12 秒、约 104 MB：中文词按无调全拼索引，另有音节表、英文词表和记录版本与来源的 meta 表。
- **目录**：原始文件在数据目录的 `wanxiang/<版本>/` 下，语法模型原样留在那里给服务端读；`sysdict.db` 在数据目录根下。
- **代理**：Node 自带的 fetch 默认不走 `HTTPS_PROXY`，在代理后面跑时加 `NODE_USE_ENV_PROXY=1`。
- **测试**：只用 `tools/test/fixtures/` 里的几行小样本，CI 不下载真数据。

### 3.2 评测

引擎改动后用这条命令确认准确率和延迟没变差（先跑过 `pnpm data`）：

```sh
pnpm eval                        # 311 句整句准确率、段尾每键延迟、段中间编辑的延迟
pnpm eval --skip-edit            # 只量准确率和段尾打字
pnpm eval --gram buffer          # 语法模型整份读入（默认按需读、32 MB 页缓存）
pnpm eval --json 结果.json       # 完整结果（含转错的句子）写成 JSON
```

- **语料**：和公开评测 rime-schema-compare 2026-12-14 那次同一份语料、同样的切分和过滤，正好 311 句；第一次跑时下载到数据目录的 `eval/` 下并校验 SHA-256，不进仓库。句子的拼音用系统词库的读音生成。
- **用户词库**：评测和服务端一样经过用户词库那一层，用内存里的空库，结果和只用系统词库一样；不读你的 user.db。
- **基准**：整句准确率 79.42%（247 句全对），逐字 96.56%，和[第 0 步实测报告](docs/step0-report.md)一致。延迟受系统文件缓存影响大：隔一阵第一次跑时语法模型多半不在缓存里，每键 95% 分位会到 2 毫秒左右，紧接着再跑一次才是常态的数字。
- **其他参数**：`--beam`、`--whole-word`、`--context`（每句用上一句当光标前文字）用来做对照实验，`pnpm eval --help` 看全部。

## 4. 许可证和数据署名

本仓库代码以 MIT 协议发布，见 [LICENSE](LICENSE)。

输入法用的词库、语法模型和英文词表来自[万象拼音](https://github.com/amzxyz/rime_wanxiang)（作者 amzxyz），以 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 授权。这些数据不进仓库，由构建脚本按固定版本下载并校验哈希；设置页的“关于”里也会写明来源和授权。
