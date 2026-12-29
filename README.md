# remote-ime

## 太长不读

在 Emacs 和 macOS 上用的双拼整句输入法：一口气打完一句，错了再回头改，两边的按键和词库都一样。

![演示：打完“我可能晚到一会儿，路上堵车”，其中“晚到”错成了“玩到”；按 ⌘B 把光标移回去，候选自己出来，按 2 选对，回车上屏](docs/images/demo.gif)

这是演示动画，不是录屏；里面的字和候选都是服务端真的算出来的。

- **整句准，出字快**：公开评测 [rime-schema-compare](https://github.com/gaboolic/rime-schema-compare/blob/main/report/2026-12-14.md) 的 311 句里，91.6% 整句一字不错；关掉挑整句的小模型是 79.4%。小模型在自己电脑上跑，每个字最多等它 0.1 秒（[怎么量的](docs/architecture.md#48-让小模型再挑一遍2026-12-29)）。
- **改错省事**：手不用离开主键盘，光标移回去就出候选。选过的字锁住不变，不会被后面的字带跑。
- **一处学会，到处能用**：输入逻辑和词库都在同一个服务端，Emacs 里学到的词，别的应用里马上能打。
- **中英文少切换**：Emacs 看光标前是不是汉字，macOS 记住每个应用、每个网站上次用的是中文还是英文。
- **打字不联网**：全在自己电脑上算，服务端只接受本机连接。只有你自己开了 R2 备份，才会上传加密过的词库。

**先看合不合适**：只支持双拼（内置七种方案，也能自己写布局），不支持全拼；现在只有 Emacs 和 macOS 能用；没有安装包，要自己编译，并且开着一个服务端。整句小模型约占 500 MB 内存，内存紧可以在设置页关掉。

## 目录

- [1. 安装和使用](#1-安装和使用)
- [2. 常见问题](#2-常见问题)
- [3. 开发](#3-开发)
- [4. 许可证和署名](#4-许可证和署名)
- [5. 开发计划（Roadmap）](#5-开发计划roadmap)

## 1. 安装和使用

先启动服务端，再装你要用的客户端，两个都装也行。

### 1.1 启动服务端

要先装好 [fnm](https://github.com/Schniz/fnm)，用它装 Node；pnpm 由 Node 自带的 corepack 管。版本都在仓库里写好了，不用自己选。

```sh
git clone https://github.com/Lenic/remote-ime.git
cd remote-ime
fnm use          # 换到仓库指定的 Node 版本
corepack enable
pnpm install
pnpm data        # 下载约 620 MB 的词库、语法模型和整句小模型，再建库；只用跑一次
pnpm server      # 启动；第一次会让你设一个密码，客户端连接时要用
```

打字时 `pnpm server` 要一直开着，电脑重启后要重新启动它。

### 1.2 macOS

要 macOS 12 以上（实际用过的是 15 和 27），以及 Xcode 或命令行工具（`xcode-select --install`）。

1. 服务端开着，另开一个终端，在仓库目录里编译安装：

   ```sh
   cd clients/macos
   ./build.sh && ./install.sh
   ```

2. 在菜单栏的输入法菜单里选 remote-ime，再选“设置服务端…”，填上刚才设的密码。
3. 按系统提示给两个权限，⌘ 组合键才能用来移动光标、选候选。不给也能打字，⌘ 换成 ⌥。
4. 第一次进入一个应用是英文，单按一下 Shift 切成中文。

以后更新要重新编译。想不用每次重给权限，先建一个[签名证书](clients/macos/README.md#13-重新编译后不用重给权限用自己的证书签名可选)再编译。完整步骤见 [macOS 客户端的说明](clients/macos/README.md)。

### 1.3 Emacs

要 Emacs 29.1 以上，先装 websocket 包：`M-x package-install RET websocket`。然后写进配置：

```elisp
(add-to-list 'load-path "/path/to/remote-ime/clients/emacs")
(require 'ime)
(global-set-key (kbd "M-j") #'ime-switch)
```

按 `M-j` 打开，第一次会问服务端密码。光标绿色是中文，蓝色是英文，红色是没连上；再按 `M-j` 切换。详细用法见 [Emacs 客户端的说明](clients/emacs/README.md)。

### 1.4 怎么打字

直接打双拼，没上屏的字随打随变成汉字，打完按回车上屏。下表的 M- 在 macOS 上是 ⌘，C- 是 ⌃：

| 想做什么 | 按什么 |
| --- | --- |
| 上屏 | 回车；或者在末尾连按两次空格；打句号、问号、感叹号也会上屏 |
| 回头改错 | `M-b` `M-f` 往左、往右一个词，`C-b` `C-f` 一个字，光标处自动出候选 |
| 选候选 | 数字 1 到 5 直接选，空格选高亮的 |
| 换掉转错的词 | 候选下面写着“时间→事件”这样的，按它前面的数字（6 到 9）换上去，再按换回来；Tab 换第一处 |
| 翻页、移动高亮 | `M-n` `M-p` 翻页，`C-n` `C-p` 移动高亮 |
| 删字 | `C-d` 删右边一个字，`M-d` 删右边一个词，`C-k` 删到段尾 |
| 收起候选、撤销选过的词 | `C-g`；快速连按两次取消没上屏的整段 |
| 中文后面接着打英文 | 先打一个空格；或者切换中英文 |
| 切换中英文 | macOS 单按 Shift，Emacs 按 `M-j` |
| 粘贴进没上屏的字里 | `C-y` 或 `C-v` |
| 从词库里删掉一个词 | 光标移到这个词上，按 `M-S-d` |

完整的规则见[需求文档](docs/requirements.md#5-未确认段编辑中的一段)第 5 到 8 节。

### 1.5 设置页

服务端开着时，用浏览器打开 `http://127.0.0.1:17321/web/settings.html`，用服务端密码登录。macOS 的输入法菜单里有“打开设置页”，Emacs 里是 `M-x ime-open-settings`。改完马上保存，所有客户端一起生效，正在打的那一段不变。

| 标签页 | 能改什么 |
| --- | --- |
| 常用 | [双拼方案](docs/shuangpin.md)、要不要让小模型再挑一遍整句、没上屏的字显示在哪、候选条的样子、自动加空格、哪些标点直接上屏 |
| 按键 | 切换中英文的键、打字时用的各个按键 |
| 应用和网站 | 每个应用、每个网站进去时是中文、英文还是记住上次；哪些应用把没上屏的字放进悬浮条 |
| 词库和备份 | 查看、删除学到的词，恢复删掉的词；导出和导入；加密备份到自己的 Cloudflare R2，几台电脑合并词库（[开通步骤](docs/r2-setup.md)，这一项还没有在两台电脑上实际用过） |
| 高级 | 连接和断线，一般不用改 |

## 2. 常见问题

macOS 上先点开输入法菜单，前两行写着连没连上、键盘拦截开没开，多数问题能从这里看出来。

**装的时候**

- **`pnpm data` 下载失败**：再跑一次，下好的文件不会重下。要走代理就用 `NODE_USE_ENV_PROXY=1 pnpm data`。[更多](docs/faq.md#21-新电脑上-pnpm-data-报和固定版本不一致)
- **菜单里没有 remote-ime，或者名字空白、是灰的**：注销重新登录一次。[更多](docs/faq.md#24-装完了菜单里没有-remote-ime或者名字是空白灰的切换时被跳过)
- **图标还是旧的**：也是注销重新登录。[更多](docs/faq.md#25-重装后菜单栏里还是旧图标)
- **编译报 `Invalid manifest`**：这台 Mac 的命令行工具坏了，要重装，见[步骤](docs/faq.md#22-buildsh-报-invalid-manifest后面是-undefined-symbols-和-packagedescription)。

**打不了字的时候**

- **没连上，打不出中文**：多半是 `pnpm server` 没在跑，注销和重启都会关掉它，重新启动后几秒内自己连上。还不行，看[按原因查](clients/macos/README.md#12-连不上时)。
- **⌘ 组合键不管用，或者菜单写“没有权限”“收不到按键”**：见[键盘拦截的权限](docs/faq.md#5-键盘拦截的权限)。
- **密码忘了**：在仓库目录里跑 `pnpm server --set-password` 重新设一个。[更多](docs/faq.md#36-服务端密码忘了)

**更新以后**

- **更新了却没变化**：看 [CHANGELOG.md](CHANGELOG.md) 里写的“更新时要做”，重启服务端、重装 macOS 客户端、重新加载 `ime.el` 各管各的。[更多](docs/faq.md#6-更新以后)
- **每次重新编译都要重给权限**：建一个自己的签名证书，做一次就行，见[步骤](docs/faq.md#31-每次重新编译都要重给权限能不能不用)。

**用的时候**

- **想打数字，却选了候选**：接着上一个键马上打，就是数字；停过一下的，先按 `C-g` 收起候选。[更多](docs/faq.md#76-按数字有时选了候选有时打出数字)
- **打字慢，或者占内存多**：在设置页“常用”里看“让小模型再挑一遍”花了多久、占多少，不合适就关掉。[更多](docs/faq.md#79-整句小模型慢占内存或者想关掉)
- **换电脑，学到的词怎么带走**：在设置页导出，到新电脑上导入；导入会整个换掉那台上的词库，换之前自动备份一份。[更多](docs/faq.md#91-学到的词怎么带到另一台电脑)

这里没有的，看[完整的常见问题](docs/faq.md)。

## 3. 开发

| 目录 | 内容 |
| --- | --- |
| `server/` | 服务端：转换引擎、没上屏那一段的编辑、学习、连接 |
| `server/web/` | 候选条和设置页的网页，由服务端提供 |
| `clients/emacs/` | Emacs 客户端 |
| `clients/macos/` | macOS 客户端 |
| `tools/` | 下载数据、建词库、评测、命令行客户端 |
| `docs/` | 需求、架构、实测报告和各种说明 |

服务端和工具用 TypeScript 写，Node 直接运行，不用编译。常用的命令：

```sh
pnpm typecheck   # 类型检查
pnpm test        # 全部测试
pnpm lint        # 查代码风格；pnpm lint:fix 自动修
pnpm eval        # 量整句准确率和每键延迟
pnpm cli         # 不装客户端，在终端里打字试
```

- **怎么调试、怎么评测**：[开发和调试](docs/development.md)。
- **怎么设计的**：[需求文档](docs/requirements.md)和[架构方案](docs/architecture.md)，全部文档见 [docs/](docs/README.md)。
- **提交代码前**：看[协作约定](CONTRIBUTING.md)。
- **每一版改了什么**：[CHANGELOG.md](CHANGELOG.md)。

## 4. 许可证和署名

本仓库的代码以 MIT 协议发布，版权归 Lenic 所有，全文见 [LICENSE](LICENSE)。下面这些来自别人，各自照原来的许可证。

### 4.1 词库和模型

除了整句小模型，都来自[万象拼音](https://github.com/amzxyz/rime_wanxiang)，作者 amzxyz。它们不在本仓库里，`pnpm data` 从万象的仓库下载并校验，许可证全文一起放进数据目录；设置页底部也写明了来源。

| 数据 | 许可证 | 改动 |
| --- | --- | --- |
| 中文词库、英文词表 | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 转成 SQLite：去掉声调，去重，跳过读音不合法的条目，“嗯”的读音记成 en |
| emoji 词表 | 同上 | 去掉不是 emoji 的符号，以及单字对应的“字画在框里”的 emoji；统一成彩色的写法 |
| [语法模型](https://github.com/amzxyz/rime-wanxiang-data) | 发布它的仓库用的也是 CC BY 4.0 | 没有改动 |

整句小模型来自[言泉输入法](https://github.com/shenmin/cassotis-ime)，GPL-3.0，同样不在本仓库里，由 `pnpm data` 从它的仓库下载并校验，许可证全文一起放进数据目录。装的时候在你的电脑上改成 [ONNX Runtime](https://onnxruntime.ai) 能直接跑的样子，权重没有动；跑它的代码是我们自己写的，没有用言泉的代码。

### 4.2 代码

| 用在哪 | 来自 | 许可证 |
| --- | --- | --- |
| 整句解码（`server/src/engine/decoder.ts`） | 照 [librime](https://github.com/rime/librime) 的 `poet.cc` 用 TypeScript 重写，加了增量重算和锁定 | BSD 3-Clause，[全文](server/src/engine/LICENSE.md) |
| 读语法模型、打分（`server/src/engine/gram.ts`） | 照 [librime-octagram](https://github.com/lotem/librime-octagram) 用 TypeScript 重写；文件里的双数组是 [darts-clone](https://github.com/s-yata/darts-clone) 的格式 | BSD 3-Clause，[全文](server/src/engine/LICENSE.md) |
| 设置页的界面组件（`server/web/settings/ui/`、`shadcn.css`） | [shadcn/ui](https://ui.shadcn.com) | MIT，[全文](server/web/settings/ui/LICENSE.md) |

运行时用到的依赖由 `pnpm install` 下载，不在本仓库里：

- **MIT**：[React](https://react.dev)、[Base UI](https://base-ui.com)、[Tailwind CSS](https://tailwindcss.com)、[tw-animate-css](https://github.com/Wombosvideo/tw-animate-css)、[cn](https://github.com/shadcn-ui/cn)、[Vite](https://vite.dev)、[ws](https://github.com/websockets/ws)、[onnxruntime-node](https://github.com/microsoft/onnxruntime)
- **Apache 2.0**：[RxJS](https://rxjs.dev)、[class-variance-authority](https://github.com/joe-bell/cva)
- **ISC**：[Lucide](https://lucide.dev) 图标

### 4.3 参考过的资料

- **双拼方案**：布局文件的格式照 [fcitx5（libime）](https://github.com/fcitx/libime)；键位对照过 libime、[rime-double-pinyin](https://github.com/rime/rime-double-pinyin)、[rime-ice](https://github.com/iDvel/rime-ice)、[libpinyin](https://github.com/libpinyin/libpinyin) 和[双拼练习 Shuang](https://github.com/BlueSky-07/Shuang)，只核对，没有复制它们的代码和文件。
- **评测**：断句的方法和语料来自 [rime-schema-compare](https://github.com/gaboolic/rime-schema-compare)。语料原文是阮一峰的[《科技爱好者周刊》](https://github.com/ruanyf/weekly)，不在本仓库里，跑 `pnpm eval` 时才下载，只用来评测。

## 5. 开发计划（Roadmap）

开发计划只写在这里，一条一行，括号里是对应的 PR。用的时候发现的问题随时修，不列在这里。

“中途加的”是不在最初计划里、边用边提出来的需求。

### 5.1 进行中

现在没有。

### 5.2 接下来

- [ ] 整句小模型试用以后，看速度和内存再定：去不去掉 384 MB 的语法模型，换不换更小的模型（中途加的）
- [ ] R2 备份和词库合并在两台 Mac 上真的用一遍（等 Lenic 开通 R2）

### 5.3 以后

没有排先后：

- [ ] 服务端做成菜单栏程序，不用开着终端
- [ ] 远程使用（TLS）
- [ ] 其他平台：Windows、Linux、Chrome 扩展、Vim、iOS、Android

### 5.4 做完的

**第 0 步：原型**

- [x] 量准确率、每键延迟和内存，在 Mac 上实测截键

**第 1 步：服务端核心**

- [x] 工程骨架、文档入库、CI（#17）
- [x] 一条命令准备万象数据（#19）
- [x] 引擎：双拼切分、整句解码、候选（#20）
- [x] 段状态机：光标、锁定、撤销、标点、英文段（#21）
- [x] 学习和 `user.db`，本机每日备份（#22）
- [x] 协议、登录和命令行客户端（#23、#28）

**第 2 步：Emacs 客户端**

- [x] 连接、段的输入和上屏（#24）
- [x] minibuffer 里显示候选（#25）
- [x] 中英文状态、光标颜色、`M-j`（#26、#34）
- [x] 上屏后退格撤回学习、出错兜底（#27）

**第 3 步：macOS 客户端**

- [x] 连接、段的输入和上屏（#29）
- [x] 网页候选条（#30）
- [x] 键盘拦截，M- 用 ⌘（#31）
- [x] 按应用记中英，状态提示（#32）
- [x] 终端里用悬浮条，读不到上下文时的后备（#33）

**第 4 步：设置页和运维**（还差的在 5.2 和 5.3）

- [x] 登录和配置（#43）
- [x] 每个应用的中英状态（#54）
- [x] 用户词库、导出和导入（#61）
- [x] 在新电脑上也能跑通 `pnpm data`，万象再换语法模型也不会卡住（#67）
- [x] 安装和使用的[常见问题](docs/faq.md)：签名证书、权限这些（#68）
- [x] 没有段时切换中英文的键能在设置页里改（#69）
- [x] 设置页换成 React + TypeScript + Vite，界面不变（#76）
- [x] 设置页用 shadcn/ui 重做界面，分成五个标签页（#77）

**中途加的**

- [x] 段内手感：按词左移、段尾空格接着打英文、把打错状态的字母转成中文（#38）
- [x] 段里的中英文跟着光标走，常用符号保持半角（#40）
- [x] 数字后面的标点看左右两边，数字和符号两边也自动加空格（#41、#50）
- [x] 打英文时出候选（#44）
- [x] 在段尾打中文时边打边出候选，停下打字才显示（#52、#56）
- [x] 中文候选里带 emoji（#55）
- [x] 词库里有的字和同音词都能翻到（#57）
- [x] 浏览器里按网站记中英，能在设置页改（#53、#54）
- [x] 终端名单能在设置页改（#54）
- [x] 候选条的皮肤，默认照 macOS 27 的样子（#58）
- [x] 在 Emacs 的 minibuffer（swiper、`M-x`）里打中文（#60）
- [x] macOS 输入法的双键图标（#62）
- [x] 每天把加密的备份传到 Cloudflare R2（#63）
- [x] 几台电脑学到的词经过 R2 合在一起（#64）
- [x] 候选条的液态玻璃皮肤，在设置页里选，默认不变（#66）
- [x] 统一版本号、更新记录和这份开发计划（#65）
- [x] Tab 选高亮的下一个候选，没有高亮时选第一个，不用去按数字 1（#72）
- [x] 把剪贴板的内容粘贴进没上屏的段里（#72）
- [x] 用 ESLint 和 Prettier 统一代码风格，自动检查里也查（#71）
- [x] 单独打一个词时，词库里有就直接用它，不再拿短词和单字去拼（#75）
- [x] macOS 的普通模式：没上屏的字显示在输入法自己的悬浮条里，全局选或者按应用定（#78）
- [x] 悬浮条最多 40 个汉字宽，段更长时只露光标附近（#78）
- [x] 候选条停稳了再平滑地跟到现在的词下面（#78）
- [x] 段中间也能打字、打空格，C-g 先收起候选；候选马上出，不再等 0.5 秒（#79）
- [x] 没有段时按标点直接上屏，不开段（#79）
- [x] 粘贴的内容用一对符号括起来，只画开头和结尾；Emacs 的编码最多占 20 列（#79）
- [x] 双拼方案内置七种，也能用自己写的布局，在设置页里选（#80）
- [x] Emacs 里汉字后面的标点直接出全角，不开段（#83）
- [x] 候选下面提示可能转错的词，最多四处，按 6 到 9 换上去、换回来（#86）
- [x] 按键重新分工：C- 按字、M- 按词移光标，`C-n` `C-p` 管候选，Tab 接受建议（#86）
- [x] 悬浮条的段、候选、可能转错的词之间画分隔线（#86）
- [x] Emacs 的候选前面不再显示编码（#86）
- [x] 服务端、macOS、Emacs 各有各的版本号，改了哪个就升哪个，漏了自动检查会失败（#86）
- [x] 让本机的小模型从十几种整句里再挑一遍，能在设置页关掉（试验版，#88）
