# remote-ime

微软双拼整句输入法：一个 TypeScript 服务端承担全部输入逻辑、学习和数据，Emacs、macOS 等瘦客户端只截键、显示和上屏。目标是找回 XP 时代微软拼音 3.0 的整句手感，按键用 Emacs 风格。

## 文档状态

| 项目 | 内容 |
| --- | --- |
| 状态 | 新版从头重写中：第 0 步原型已完成，第 1 步服务端核心刚开始 |
| 本文职责 | 总览、目录结构、开发命令、许可证和数据署名 |
| 细节去向 | 需求、架构、实测报告见 [docs/](docs/README.md)；协作约定见 [CONTRIBUTING.md](CONTRIBUTING.md) |

### 修订记录

| 日期 | 修订 |
| --- | --- |
| 2026-12-21 | 重写：v1（Node 服务端 + Emacs 前端、雾凇词库）的代码和说明从 main 删掉，换成新版的总览 |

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

## 4. 许可证和数据署名

本仓库代码以 MIT 协议发布，见 [LICENSE](LICENSE)。

输入法用的词库、语法模型和英文词表来自[万象拼音](https://github.com/amzxyz/rime_wanxiang)（作者 amzxyz），以 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 授权。这些数据不进仓库，由构建脚本按固定版本下载并校验哈希；设置页的“关于”里也会写明来源和授权。
