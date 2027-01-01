# 开发和调试

## 文档状态

| 项目 | 内容 |
| --- | --- |
| 状态 | 现行 |
| 本文职责 | 本机开发的环境和命令，准备数据、评测、命令行模拟客户端、量延迟的细节 |
| 相邻文档 | 第一次安装见[根目录 README](../README.md#1-安装和使用)；改设置页见 [server/web/README.md](../server/web/README.md)；客户端各自的测试见 [macOS](../clients/macos/README.md#5-测试) 、[Emacs](../clients/emacs/README.md#4-测试) 和 [iOS](../clients/ios/README.md#52-测试) 的说明；代码风格和提交约定见 [CONTRIBUTING.md](../CONTRIBUTING.md) |

### 修订记录

| 日期 | 修订 |
| --- | --- |
| 2026-12-30 | 不再用语法模型：第 2 节去掉它，第 3 节的命令和基准跟着改 |
| 2026-12-30 | 第 4 节加 `pnpm server --remote` 和 `pnpm cli --fingerprint` |
| 2026-12-29 | 第 2 节加 `pnpm data model`，第 3 节加 `pnpm eval --rerank` |
| 2026-12-25 | 建立：根目录 README 第 3 节的细节搬到这里（Lenic 要把 README 整理给访客看），内容没有改 |
| 2026-12-31 | 第 1 节加 iOS 客户端的测试 |
| 2026-12-31 | 第 4 节加 `pnpm cli --receive` |
| 2027-01-01 | 第 3 节加 `pnpm eval --touch` |

## 目录

- [1. 环境和命令](#1-环境和命令)
- [2. 准备数据](#2-准备数据)
- [3. 评测](#3-评测)
- [4. 命令行模拟客户端](#4-命令行模拟客户端)
- [5. 经过 WebSocket 的延迟](#5-经过-websocket-的延迟)

## 1. 环境和命令

Node 版本固定在 `.node-version`（用 fnm），pnpm 版本固定在 `package.json` 的 `packageManager`（用 corepack）：

```sh
fnm use
corepack enable
pnpm install
pnpm typecheck   # 各包跑 tsc 类型检查
pnpm test        # 各包跑 node --test
pnpm lint        # 查代码风格：ESLint 和 Prettier
pnpm lint:fix    # 能自动修的都修好
```

- **不用编译**：代码直接用 TypeScript 写，Node 原生去掉类型后运行；`tsc` 只做类型检查。只有设置页要打包，`pnpm server` 启动时自动做。
- **pnpm 工作区**：根目录是工作区，`server`、`server/web` 和 `tools` 是其中的包。
- **测试还会顺带跑**：
  - 本机有 Emacs 时，Emacs 客户端的测试；连真服务端的那个还要 websocket 包。
  - 在 macOS 上，Swift 单元测试和连真服务端的端到端测试。
  - 有 Xcode 时，iOS 客户端里不碰界面的部分；模拟器里的那些慢，平时跳过，加 `REMOTE_IME_IOS_SIMULATOR=1` 才跑。
  - 本机有 Chrome 时，把设置页点一遍（无界面、临时的用户目录）；没装就跳过，`CHROME_PATH` 可以指定别的位置。
- **自动检查**：推到 GitHub 后，CI 跑同样的类型检查、测试和代码风格检查，macOS 和 iOS 客户端有单独的任务。
- **旧代码**：第一版（v1）的代码已从 main 删掉，要看就查 git 历史，删除前的最后一个提交是 `8ef1f52`。

## 2. 准备数据

服务端要用的万象数据不进仓库，一条命令从零准备好：

```sh
pnpm data                        # 下载 + 建库 + 装整句小模型，数据目录默认 ~/.config/remote-ime/
pnpm data fetch                  # 只下载万象数据
pnpm data build                  # 只建库（先校验已下载的文件）
pnpm data model                  # 只装整句小模型
pnpm data --data-dir /某个/目录  # 换数据目录
```

- **下载**：按 `tools/src/wanxiang.ts` 里固定的版本下载约 58 MB，逐个校验 SHA-256 和大小；已有且校验通过的文件不重下，对不上的重下，下载失败不留半截文件。
- **建库**：把万象词表建成只读的 `sysdict.db`（SQLite），约 12 秒、约 106 MB：中文词按无调全拼索引，另有音节表、英文词表、emoji 词表、判断有没有词这样开头的表和记录版本与来源的 meta 表。词表里有、却打不出来的单字，建库时会列出来。
- **整句小模型**：从[言泉输入法](https://github.com/shenmin/cassotis-ime)固定的提交下载约 177 MB，校验后改成 ONNX Runtime 能直接跑的样子，放进数据目录的 `charlm/`；装好了的不重装。装不上只说一声，不算失败，服务端没有它照常能打字，但错得多。版本在 `tools/src/charlm/index.ts`，怎么改的见[架构方案](architecture.md) 4.8。
- **目录**：原始文件在数据目录的 `wanxiang/<版本>/` 下，建好库就不再读，留着是为了重新建库；`sysdict.db` 在数据目录根下。
- **代理**：Node 自带的 fetch 默认不走 `HTTPS_PROXY`，在代理后面跑时加 `NODE_USE_ENV_PROXY=1`。
- **测试**：只用 `tools/test/fixtures/` 里的几行小样本，CI 不下载真数据。

## 3. 评测

引擎或整句小模型怎么用改动后，用这条命令确认准确率和延迟没变差（先跑过 `pnpm data`）：

```sh
pnpm eval                        # 311 句整句准确率、段尾每键延迟、段中间编辑的延迟
pnpm eval --skip-edit            # 只量准确率和段尾打字
pnpm eval --engine               # 只量引擎，不量整句小模型
pnpm eval --changes              # 可能转错的词：各种门槛下能改对多少、提示多少
pnpm eval --touch                # 手机上按偏的键纠正得怎么样，约两分半
pnpm eval --json 结果.json       # 完整结果（含转错的句子）写成 JSON
```

- **语料**：和公开评测 rime-schema-compare 2026-12-14 那次同一份语料、同样的切分和过滤，正好 311 句；第一次跑时下载到数据目录的 `eval/` 下并校验 SHA-256，不进仓库。句子的拼音用系统词库的读音生成。
- **用户词库**：评测和服务端一样经过用户词库那一层，用内存里的空库，结果和只用系统词库一样；不读你的 user.db。
- **先引擎、后小模型**：先只用引擎打一遍，再加上小模型打一遍，两份都写出来。小模型那一遍每个键都等它挑完，没有时间上限，量的是它真正要多久；上一句当上文。没装小模型时，先跑 `pnpm data model`，或者加 `--engine` 只量引擎。
- **基准**（2026-12-30）：只用引擎 221 句全对（71.1%），加上小模型 285 句（91.6%）。整句准不准看后一个数。
- **按偏的键**（`--touch`）：落点是造的，不是真手按的。没按错的 311 句全跑，看改坏几句；别的几种每三句抽一句。名字带“按过一遍”的，先照着打过、知道手往哪边偏。上次的结果见[架构方案](architecture.md) 4.9。
- **其他参数**：`pnpm eval --help` 看全部。
- **不能只看这 311 句**：它们是周刊里的书面话，和平常打的字不一样。用什么语料、量出来多少，见[架构方案](architecture.md) 4.8。

## 4. 命令行模拟客户端

不用 Emacs 或 macOS 客户端，在终端里就能打字（先跑过 `pnpm data`）。开两个终端：

```sh
pnpm server   # 终端 1：启动服务端；第一次会让你设定密码，监听 127.0.0.1:17321
pnpm cli      # 终端 2：命令行模拟客户端，输入同一个密码
```

- **服务端**：同一个端口还在 `/web/` 下提供 macOS 客户端的候选条页面。`--data-dir` 换数据目录，`--port` 换端口，`--set-password` 改密码（服务端开着时也能改，本机已经连着的客户端不断开，下次连接用新密码，设置页要重新登录）；不在终端里启动时用环境变量 `REMOTE_IME_PASSWORD` 给密码。平时只监听本机；`--remote` 另开一个加密的端口给局域网里的设备连，见[常见问题 4.4](faq.md#44-让局域网里的别的设备连上)。端口已经有程序在用时会说明并退出，多半是服务端已经开着。Ctrl-C 停止时先写回学习结果。
- **命令行模拟客户端**：`pnpm cli --help` 看全部参数、按键和查询。`--url ws://主机:端口` 换地址，连开了 `--remote` 的服务端用 `--url wss://IP:17323 --fingerprint <指纹>`，`--no-context` 模拟读不到光标前文字，`--app A --app B` 模拟 macOS 的几个应用（每个应用一份文档，C-o 切换，按应用记中英；浏览器里的网站写成 `bundle id@域名`），`--receive 测试手机` 当远程打字的接收方（在 `/web/typing.html` 上选“测试手机”，名字随便起，换个名字就是另一台设备）；密码也可以用 `REMOTE_IME_PASSWORD` 给。Ctrl-C 退出时把打好的文字打印出来。
- **按键**：中文状态下打字母开始一段，按键和[需求 5.2](requirements.md#52-段内按键) 一样（M-f 右移一字、M-b 左移一词、C-a/C-e、C-f/C-b、M-n/M-p、空格选高亮的、Tab 选它的下一个、数字直接选、段尾空格后打英文、再按空格或按回车提交、C-g 撤销锁定、连按两次取消、M-S-d 删词、C-v 或 C-y 把剪贴板粘贴进段里）；反引号开英文段，打英文时出英文候选；M-j 把光标前的字母和英文标点转成一段，段里则和 C-\ 一样切换中英。没有段时其余的键交给模拟的文档（←→、C-a/C-e、退格、C-d、回车），段开在文档光标处。终端里没法单按 Shift，切换中英用 C-\，段里还会把光标左边的字母转成中文。M- 要终端把 Option 当 Meta（iTerm2、Ghostty、Terminal.app 都有这个设置），也可以用方向键、PageUp/PageDown 和 Shift+Delete（删词）代替。按键读剪贴板只有 macOS 上行；别的系统在终端里直接粘贴，也会进段里。
- **日志和查询**：画面中间是日志，每个操作一行（按了什么 → 段、锁定、候选、上屏、往返毫秒数），连接、断线、配置推送也各一行。C-q 打开查询框：`seg` `cand` `locks` `ctx` `config` `link` `apps` 在客户端答，`word <双拼编码或汉字>` `learned` `stats` `app` `segs` 问服务端（只读）；`help` 看说明。
- **日志文件**：日志同时写进 `~/.config/remote-ime/logs/cli.log`，每行前面是本地时间，满 5 MB 轮换成 `cli.log.1`，最多留 3 个旧文件；文件只给自己读写（里面有打的字和上屏的文字；粘贴进来的不写，只写有几个字）。`--log-file <文件>` 换位置，`--no-log-file` 不写。
- **复现问题**：`pnpm cli --keys "vhsjfg M-b 2 RET" --query "word vhsjfg" --query learned` 不进画面，按这串键（按键名用空格分开，连着的小写字母逐个按，`<sleep:600>` 停一下（紧接着打的数字还是数字，用数字选边打边出的候选前先 `<sleep:400>`；TAB 不用等），`<app>` 切换应用），日志打到标准输出，再执行查询、打印文档后退出。
- **学习是真的**：命令行客户端打的字和正式客户端一样写进数据目录的 user.db。

## 5. 经过 WebSocket 的延迟

```sh
pnpm bench    # 起一个服务端，把评测的 311 句一个键一个键地经过 WebSocket 打进去，量往返时间
```

用内存里的空 user.db，不读也不改你的数据；整句小模型不在里面，量的是引擎和收发消息；小模型要多久看 `pnpm eval`。顺带确认整句准确率和 `pnpm eval` 的“引擎”那一行一样。
