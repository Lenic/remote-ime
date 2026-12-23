# remote-ime

微软双拼整句输入法：一个 TypeScript 服务端承担全部输入逻辑、学习和数据，Emacs、macOS 等瘦客户端只截键、显示和上屏。目标是找回 XP 时代微软拼音 3.0 的整句手感，按键用 Emacs 风格。

## 文档状态

| 项目 | 内容 |
| --- | --- |
| 状态 | 新版从头重写中：第 0 步原型、第 1 步服务端核心已完成；第 2 步 Emacs 客户端已做完、在用；第 3 步 macOS 客户端已做完、在用；第 4 步的设置页已做完（登录、配置、应用和网站的中英状态、终端名单、用户词库、导出导入、每天备份到 Cloudflare R2），还差远程使用（TLS） |
| 本文职责 | 总览、目录结构、开发命令、许可证和数据署名 |
| 细节去向 | 需求、架构、实测报告见 [docs/](docs/README.md)；每一版改了什么、更新时要做什么见 [CHANGELOG.md](CHANGELOG.md)；协作约定、怎么发版见 [CONTRIBUTING.md](CONTRIBUTING.md) |

### 修订记录

| 日期 | 修订 |
| --- | --- |
| 2026-12-21 | 重写：v1（Node 服务端 + Emacs 前端、雾凇词库）的代码和说明从 main 删掉，换成新版的总览 |
| 2026-12-21 | 第 3 节加“准备数据”：`pnpm data` 下载万象数据并建系统词库 |
| 2026-12-21 | 第 3 节加“评测”：`pnpm eval` 跑 311 句准确率和延迟 |
| 2026-12-21 | 状态加上段状态机（第 4 个 PR） |
| 2026-12-21 | 状态加上学习和 user.db（第 5 个 PR）；评测说明里写明评测也走用户词库那一层 |
| 2026-12-21 | 第 3 节加“试用：服务端和命令行模拟客户端”和“经过 WebSocket 的延迟”（第 6 个 PR） |
| 2026-12-21 | 状态改为第 2 步；第 3 节加“Emacs 客户端”；`pnpm test` 也跑 Emacs 客户端的测试 |
| 2026-12-21 | 3.3 命令行模拟客户端补齐成全功能客户端：文档光标、模拟应用、日志和日志文件、查询、`--keys` 不进画面跑一串键 |
| 2026-12-21 | 状态加上第 3 步；第 3 节加“macOS 客户端”；`pnpm test` 在 macOS 上也跑 macOS 客户端的测试 |
| 2026-12-21 | 状态改为 macOS 客户端做到第 2 个 PR；服务端在 `/web/` 下提供候选条页面 |
| 2026-12-21 | 状态改为 macOS 客户端做到第 3 个 PR |
| 2026-12-21 | 状态改为 macOS 客户端做到第 4 个 PR |
| 2026-12-21 | 状态改为 macOS 客户端做完；3.6 指向第一次真机试用的步骤 |
| 2026-12-22 | 状态加上第 4 步；第 3 节加“设置页” |
| 2026-12-23 | 整体检查：3.3 写明改密码马上生效、端口被占用时怎么办；第 4 节更正设置页的署名（已经有了） |
| 2026-12-23 | 词库里加了 emoji 词表（3.1、第 4 节）：已经建过库的，重跑一次 `pnpm data` 才有 emoji 候选 |
| 2026-12-23 | 设置页加用户词库、导出和导入（3.7），状态跟着改 |
| 2026-12-23 | 设置页加每天备份到 Cloudflare R2（3.7） |
| 2026-12-23 | 版本号统一成 0.6.0，加更新记录 |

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
| `tools/` | 万象数据下载、系统词库构建、评测脚本、命令行模拟客户端、WebSocket 延迟测试 |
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
- **建库**：把万象词表建成只读的 `sysdict.db`（SQLite），约 12 秒、约 104 MB：中文词按无调全拼索引，另有音节表、英文词表、emoji 词表和记录版本与来源的 meta 表。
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

### 3.3 试用：服务端和命令行模拟客户端

不用 Emacs 或 macOS 客户端，在终端里就能打字（先跑过 `pnpm data`）。开两个终端：

```sh
pnpm server   # 终端 1：启动服务端；第一次会让你设定密码，监听 127.0.0.1:17321
pnpm cli      # 终端 2：命令行模拟客户端，输入同一个密码
```

- **服务端**：同一个端口还在 `/web/` 下提供 macOS 客户端的候选条页面。`--data-dir` 换数据目录，`--port` 换端口，`--set-password` 改密码（服务端开着时也能改，已经连着的客户端不断开，下次连接用新密码，设置页要重新登录）；不在终端里启动时用环境变量 `REMOTE_IME_PASSWORD` 给密码。现在只监听本机，远程使用（TLS）在第 4 步。端口已经有程序在用时会说明并退出，多半是服务端已经开着。Ctrl-C 停止时先写回学习结果。
- **命令行模拟客户端**：`pnpm cli --help` 看全部参数、按键和查询。`--url ws://主机:端口` 换地址，`--no-context` 模拟读不到光标前文字，`--app A --app B` 模拟 macOS 的几个应用（每个应用一份文档，C-o 切换，按应用记中英；浏览器里的网站写成 `bundle id@域名`）；密码也可以用 `REMOTE_IME_PASSWORD` 给。Ctrl-C 退出时把打好的文字打印出来。
- **按键**：中文状态下打字母开始一段，按键和需求 5.2 一样（M-f 右移一字、M-b 左移一词、C-a/C-e、C-f/C-b、M-n/M-p、空格或数字选、段尾空格后打英文、再按空格或按回车提交、C-g 撤销锁定、连按两次取消、M-S-d 删词）；反引号开英文段，打英文时出英文候选；M-j 把光标前的字母和英文标点转成一段，段里则和 C-\ 一样切换中英。没有段时其余的键交给模拟的文档（←→、C-a/C-e、退格、C-d、回车），段开在文档光标处。终端里没法单按 Shift，切换中英用 C-\，段里还会把光标左边的字母转成中文。M- 要终端把 Option 当 Meta（iTerm2、Ghostty、Terminal.app 都有这个设置），也可以用方向键、PageUp/PageDown 和 Shift+Delete（删词）代替。
- **日志和查询**：画面中间是日志，每个操作一行（按了什么 → 段、锁定、候选、上屏、往返毫秒数），连接、断线、配置推送也各一行。C-q 打开查询框：`seg` `cand` `locks` `ctx` `config` `link` `apps` 在客户端答，`word <双拼编码或汉字>` `learned` `stats` `app` `segs` 问服务端（只读）；`help` 看说明。
- **日志文件**：日志同时写进 `~/.config/remote-ime/logs/cli.log`，每行前面是本地时间，满 5 MB 轮换成 `cli.log.1`，最多留 3 个旧文件；文件只给自己读写（里面有打的字和上屏的文字）。`--log-file <文件>` 换位置，`--no-log-file` 不写。
- **复现问题**：`pnpm cli --keys "vhsjfg M-b 2 RET" --query "word vhsjfg" --query learned` 不进画面，按这串键（按键名用空格分开，连着的小写字母逐个按，`<sleep:600>` 停一下（边打边出的候选停下来才显示，用数字选它前先 `<sleep:800>` 或 C-f），`<app>` 切换应用），日志打到标准输出，再执行查询、打印文档后退出。
- **学习是真的**：命令行客户端打的字和正式客户端一样写进数据目录的 user.db。

### 3.4 经过 WebSocket 的延迟

```sh
pnpm bench    # 起一个服务端，把评测的 311 句一个键一个键地经过 WebSocket 打进去，量往返时间
```

用内存里的空 user.db，不读也不改你的数据；顺带确认整句准确率和 `pnpm eval` 一样是 79.42%。

### 3.5 Emacs 客户端

装法和用法见 [clients/emacs/README.md](clients/emacs/README.md)：把 `clients/emacs` 加进 `load-path`、`(require 'ime)`，先 `pnpm server`，再在 Emacs 里用 M-j 或 C-\ 打开。`pnpm test` 会顺带跑 Emacs 客户端的测试（本机有 Emacs 时；连真服务端的那个还要 websocket 包）。

### 3.6 macOS 客户端

第一次在真机上试的步骤、编译安装和用法见 [clients/macos/README.md](clients/macos/README.md)：要 Xcode 或命令行工具，`clients/macos/build.sh` 编译、`install.sh` 装进 `~/Library/Input Methods`，先 `pnpm server`，再在输入法菜单里选 remote-ime、设好密码。在 macOS 上 `pnpm test` 会顺带跑它的 Swift 单元测试和连真服务端的端到端测试；CI 有一个单独的 macOS 任务。

### 3.7 设置页

服务端开着时，用浏览器打开 `http://127.0.0.1:17321/web/settings.html`（`pnpm server` 启动时会打印这个地址），用服务端密码登录。macOS 的输入法菜单里有“打开设置页”，Emacs 里是 `M-x ime-open-settings`。

- **改配置**：改一项存一项，所有客户端马上生效，正在打的那一段不变。能改显示、输入、段里的按键和连接这几类。
- **用户词库**：看学到了哪些词，能搜、能勾上几个一起删；用 M-S-d 删掉的系统词可以恢复。
- **导出和导入**：把词库、应用的中英设置和配置存成一个 JSON 文件，换电脑时导入。导入是整个换掉，之前自动备份一份；想退回去见[架构方案](docs/architecture.md)第 8 节。
- **备份到 Cloudflare R2**：每天一份，加密后传到你自己的存储桶，换电脑或词库坏了能取回来；要先在 Cloudflare 开通，步骤见 [docs/r2-setup.md](docs/r2-setup.md)。
- **应用、网站和终端**：列出用过的应用，和浏览器里切换过中英的网站，逐个选进去时是中文、英文还是记住上次，不要的能删掉；终端名单可以从用过的应用里加，也可以移除。
- **改页面**：没有打包，改完存盘、刷新浏览器就能看到，见 [server/web/README.md](server/web/README.md)。
- **测试**：`pnpm test` 会用本机的 Chrome（无界面、临时的用户目录）把页面点一遍，没装 Chrome 就跳过；`CHROME_PATH` 可以指定别的位置。

## 4. 许可证和数据署名

本仓库代码以 MIT 协议发布，见 [LICENSE](LICENSE)。

输入法用的词库、语法模型、英文词表和 emoji 词表来自[万象拼音](https://github.com/amzxyz/rime_wanxiang)（作者 amzxyz），以 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 授权。这些数据不进仓库，由构建脚本按固定版本下载并校验哈希；设置页底部也写明了来源和授权。
