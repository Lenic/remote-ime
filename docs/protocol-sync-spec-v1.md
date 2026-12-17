# 输入法协议与同步规格 v1

> **阅读导航（2026-12-17 拆分）**：本文为拆分来源原文，保留备查。日常阅读请看短文档：[v1 大纲](v1/00-大纲.md) · [协议接口](v1/01-协议接口.md) · [服务端设计](v1/02-服务端设计.md) · [Emacs 前端设计](v1/03-Emacs前端设计.md) · [同步与远程](v1/04-同步与远程.md) · [v2 后续规划](v2/后续规划.md)

## 文档状态

| 项目 | 内容 |
|---|---|
| 状态 | 已决断：§7 的 24 项 Lenic 已于 2026-12-17 全部决断（23 项定稿、1 项暂缓），本规格按决断修订 |
| 决断日期 | 2026-12-17（§7 决断记录） |
| 定稿日期 | 2026-12-16 |
| 背景 | v1（微软双拼 + Emacs 前端 + 本地 Node 服务端）已本地调通、响应快 |
| 本文目的 | 把协议与同步具体化到可实现 |

### 修订记录

| 时间 | 修订 |
|---|---|
| 14:14 | 完整编码方案的架构支持；连接时配置同步（§1.5） |
| 14:16 | 澄清形码表述与实现排期（见下） |
| 14:22 | query 联动已 commit 内容（§1.4.1） |
| 14:24 | 整句组合会话（§1.4.2） |
| 14:27–14:29 | 连续输入链与句子边界（§1.4.3） |
| 14:33 | 服务端核心输入管道用 RxJS（§8） |
| 15:27 | commit 自学习：关联热度、删词语义与黑名单（§1.4.4） |
| 16:37 | App 级能力与状态：capabilities 随 App/焦点变化、每 App 中英策略与管理页面、英文补全（§1.2.1） |
| 17:11 | commit 历史保存与清空规则定稿：capabilities.update / 60 秒无活动 / 句末标点 / context.clear 等触发清空，替代原 TTL 30 分钟口径（§1.4.1、§1.4.3） |
| 17:20 | `commit.undo` 由 v2 预留提前为必做：上屏后 2 秒内删词撤回学习，含各客户端触发判定可行性（§1.4.5） |
| 17:43 | 整句输入回车确认：光标不在末尾时回车直接整句上屏，不必空格逐段推进到末尾（§1.4.2） |
| 2026-12-17 10:22 | 五笔不支持、只做拼音输入法：删除五笔架构支持与暂缓项，codes 表等预留作废（§1.5.1、§2.5、§7 #7） |
| 2026-12-17 10:21 | 预置关联表（词间联动热度随预置下发、冷启动联动）、本地多远程分别保存与多来源合并、用户自造词量级高于预置（分档排序）（§1.4.1、§1.4.4、§2） |
| 2026-12-17 | §7 的 24 项全部决断并按决断修订全文：多级预置双表合并（#1）、token 不落库（#3）、远程自托管（#6）、config 永不落库（#8）、上下文联动推断规则（#11）、App 标识粒度（#21）、同步模型重定——用户词不上行、预置只向下流（#22，覆盖 #4/#19 旧口径）；五笔来源当时暂缓（#7，后于 10:22 决断不支持） |

### 原始设计要点

Lenic 的原始设计以 `tech-proposal-v0.md` §9、§10、§15 原文为准。
本规格只做工程化落地，不改其语义；与原文冲突处以原文为准，并回改本规格。

- 手动同步，不用实时同步
- 远程服务器多级，每级可有上级
- 预置词库 SVN 式版本增量
- 移除历史后记重置版本，低于重置版本全量更新
- 用户词不上行：本地只备份/导入用户词，预置词与预置关联只从上级向下流（2026-12-17 决断 #22，取代早期「接收开关」口径）；本地可配多个远程、分别保存（10:21）
- 备份只备业务信息，恢复全量覆盖
- 连接单密码、无用户名
- 组合中捕获带 Ctrl 等控制键的快捷键

### 编码方案口径（2026-12-17 10:22 决断）

- **只做拼音输入法**：全拼、双拼；当前已实现微软双拼，
  全拼与其他双拼架构预留（config 方案字段、解码分派），实现顺序另定。
- **五笔不支持**（10:22 决断，取代此前架构支持/来源暂缓口径）：
  不预留五笔 scheme、codes 形码表与混输；双拼形码辅助码同样不做。
- 客户端设置连接时同步给服务端，后续 query 不再重复传输；config 开放可扩展。

## 目录

- §0 总则
- §1 本地协议：传输、hello 与 App 级能力/状态、query/commit、上下文联动、整句组合、连续输入链、自学习删词、commit.undo、config、心跳、错误、v2 预留、多客户端
- §2 同步规格：原则、拓扑与角色、预置双表合并、用户词（只备份/导入）、表结构、HTTP API、备份恢复
- §3 与 v1 现状差异清单与迁移步骤
- §4 非目标 · §5 安全小结 · §6 验收方式
- §7 决断记录（24 项，2026-12-17 Lenic 决断）
- §8 服务端实现建议（RxJS）

## 0. 总则

- 两条链路、两种服务形态分开（§2.2）：**本地热路径**（前端 ↔ 本地服务器，WebSocket）与**预置拉取链路**（本地服务器 → 远程服务器、远程 → 上级，HTTP，只向下流预置词）。前端永不直连远程；本地不编辑、不查看远程。
- 服务端会话状态只存内存、永不落库（决断 #8）：每会话的 config、token、近期 commit 历史（§1.4.1）、当前 App/实际能力（§1.2.1）、整句组合状态（§1.4.2，决断 #12 放服务端）。数据库只存永久数据（预置词、用户词、关联/黑名单、App 策略、密码哈希等，§2.5）。多前端并发按会话隔离、互不干扰。
- 兼容原则：消息只增字段、不改已有字段语义；接收方忽略未知字段、未知消息类型（回 `error{code:"unknown_type"}` 或静默，见 §1.7）；破坏性变更升协议主版本。
- 编码：UTF-8。拼音一律无空格无调全拼、ü 记 `v`（如 `nihao`、`lv`）；分音节形式 `ni hao` 只出现在展示/注释字段。

## 1. 本地协议（WebSocket + JSON）

### 1.1 传输

- WebSocket，一帧一条 JSON 文本消息。默认 `ws://127.0.0.1:17321`，只绑回环；显式开启远程监听时必须 `wss://`（TLS）+ 密码防爆破（§1.2）。
- 单帧上限 64KB（候选/配置绰绰有余）；超限服务端关连接并记日志。
- 全异步：前端不阻塞等回复；每条请求带递增 `seq`（前端本地计数，从 1 起），回复原样带回 `seq`；前端只认与当前组合对应的最新 `seq`，旧回复丢弃。

### 1.2 hello 鉴权、版本协商、能力声明

连接建立后第一条必须是 `hello`，5 秒内未发或鉴权失败，服务端关连接。

```jsonc
// 前端 → 服务端（二选一：password 首次/服务端重启后重连，token 常规重连）
{"type":"hello","protocol":1,"client":{"kind":"emacs","name":"ime.el","version":"0.2.0","deviceId":"macbook-01"},
 "capabilities":["candidates","config","commit","context","cursorTracking","surroundingText"],
 "commitUndo":"full",
 "config":{ /* 完整 client config，见 §1.5；连接时同步，后续 query 不再重复传 */ },
 "password":"……"}            // 或 "token":"……"
```

- `protocol`：协议主版本整数。服务端支持范围外回 `error{code:"protocol_unsupported","supported":[1]}` 并关连接。
- `client.kind`：`emacs` | `normal`（普通窗口薄壳）| `chrome`；`deviceId`：本机稳定标识（首次生成后存本地），用于备份来源标记与日志，不做鉴权。
- `capabilities`：前端声明的**基线能力**（本前端代码最多能支持什么），不是连接期间不变的实际能力。同一前端切换 App/输入框/buffer 后实际能力可变，须按 §1.2.1 用 `capabilities.update` 上报当前 App 的实际能力，服务端按「基线 ∩ 当前实际能力」裁剪下发（如当前 App 不支持 `surroundingText` 就不启用周围文本兜底）。v1 能力词表：
  - `candidates`、`config`、`commit`、`sync-status`：基础能力
  - `context`：query 联动 commit 上下文（§1.4.1）
  - `composition`：整句组合会话（§1.4.2）
  - `cursorTracking`：能感知光标移动/鼠标点击/焦点切换（§1.4.3）
  - `surroundingText`：能取光标前后文本（§1.4.3）
  - `appState`：能感知 App/焦点切换并上报 App 标识、实际能力与中英状态（§1.2.1）
  - `commitUndo`（独立字段，非数组项）：上屏后短时删词撤回 commit 的**检测等级**
    `full` / `partial` / `none`（§1.4.5）；hello 声明基线等级，
    `capabilities.update` 上报当前 App/控件的实际等级，生效等级取两者较低者
    （`none` < `partial` < `full`），缺省按 `none`（旧前端兼容）
  - v2 预留能力见 §1.8
  - 不声明 `context` 的前端不带 context 字段，服务端按独立 query 处理，完全兼容。
  - 不声明 `cursorTracking`/`surroundingText` 的前端不启用连续输入链自动 context（§1.4.3），
    回落 §1.4.1 手动指定联动。
- `config`：客户端完整设置随 hello 一次性同步（§1.5），服务端只按会话在内存保存并据此解码、永不落库（决断 #8）；hello.ok 回服务端合并默认值后的生效 config，前端以回包为准校准本地。
- 鉴权：单密码、无用户名。服务端只存 scrypt 哈希（盐+哈希，永久数据落库）。密码校验通过后发会话 token（随机 32 字节 hex），**token 只存服务端内存、永不落库**（决断 #3）：服务端重启后全部 token 失效，所有客户端连接自然断开，重连时重新用密码鉴权——少维护一套 token 表与吊销逻辑。运行期间重连优先 token，token 无效回落密码；改密码 = 清空内存中全部 token。
- 断开提示：连接断开时前端须提示用户（状态指示/通知），用户能自然意识到本地服务器可能已停并去查其状态（决断 #3）；断开期间英文直通、后台退避重连（§1.6），重连需密码时提示输入（前端可本地保存密码自动重连，保存与否由前端决定）。
- 防爆破：同一来源连续失败 5 次锁定 60 秒，指数退避；回环连接同样适用（防本机其它进程乱试），但阈值可放宽配置。

```jsonc
// 服务端 → 前端
{"type":"hello.ok","protocol":1,"server":{"name":"ime-server","version":"0.2.0"},
 "token":"……",  // 仅服务端内存有效，重启即失效（决断 #3）
 "capabilities":["candidates","config","commit","context","sync-status"],
 "config":{ /* 见 §1.5 */ },
 "presetVersion":128,"resetVersion":100}
```

`presetVersion/resetVersion` 让前端能显示词库状态、判断是否该提醒同步（只展示，不自动同步——手动同步原则）。

#### 1.2.1 App 级能力与状态（16:37 Lenic 想法）

Lenic 2026-12-16 16:37 指出：切换不同程序后 capabilities 可能改变，每次切换到新 App 应重新检查支持哪些能力；记录离开 App 时的中/英状态，切回时恢复或按配置切到目标状态；服务端有页面管理到过的所有 App 及每 App 策略；英文状态用英文词库补全。

**结论：会变，原设计若把 capabilities 当连接级常量会有问题。** 同一前端在不同宿主里的实际能力不同，例如：

| 前端 | 能力为何随 App/焦点变 |
|---|---|
| macOS 普通窗口 | 不同 App 对周围文本、光标跟踪、组合文本的支持程度不同，有的只给 marked text，有的拒绝取周围文本 |
| Chrome | 普通 input/textarea、contenteditable、跨域 iframe、canvas 类编辑器能力各异 |
| Emacs | 不同 buffer / major mode 下，是否适合中文输入、能否取周围文本、是否密码/代码语境都不同（能力可变，但 App 策略粒度为 Emacs 整体，决断 #21） |

因此分两层：

- **基线能力**：hello 时声明，表示本前端最多能支持什么（§1.2）。
- **实际能力**：当前 App/输入框里此刻真能用的子集，焦点变化时重新检测上报；服务端只按实际能力启用功能（如自动 context、周围文本、整句），不假设 hello 声明在所有 App 都成立。

```jsonc
// 前端 → 服务端：App/焦点切换、输入框类型变化时发（只在变化时发，去抖；Emacs 内 buffer/major mode 变化只更新实际能力，app.id 恒为 emacs）
{"type":"capabilities.update","seq":45,
 "app":{"id":"macos:com.apple.Terminal","displayName":"Terminal","kind":"normal"},
 "capabilities":["candidates","config","commit","appState"],
 "commitUndo":"partial","mode":"en"}
// 服务端 → 前端：回该 App 的策略与应进入的中英状态，前端据此切换
{"type":"app.state","seq":45,"appId":"macos:com.apple.Terminal",
 "policy":"english","mode":"en","capabilities":["candidates","config","commit","appState"],
 "commitUndo":"partial"}
// 用户在 App 内手动切换中英时上报，服务端即时记为该 App 的 last_mode
{"type":"app.mode","appId":"macos:com.apple.Terminal","mode":"zh"}
```

- `app.id`：稳定标识，带前端命名空间（粒度决断 #21）。macOS 用 bundleId（取不到时进程名兜底）；**终端按 tty 区分**：能拿到宿主终端的 tty 时标识为 `macos:<bundleId>:tty:<tty>`（不同终端窗口/标签的中英策略互不影响），拿不到则退回 bundleId；Chrome 用域名（不记完整 URL/路径）；**Emacs 整体算一个**，标识恒为 `emacs`，不按 major mode / buffer 细分。
- `capabilities.update` 的实际能力必须是 hello 基线的子集；超出基线或未知能力服务端忽略。`commitUndo` 实际等级同理不得高于 hello 基线（§1.4.5），如 Chrome 切到 canvas 编辑器时由 `full` 降为 `partial`/`none`、macOS 切到取不到周围文本的 App 时降为 `partial`。未声明 `appState` 的旧前端不发本消息，服务端按 hello 基线处理，完全兼容。
- 前端在每次激活/焦点切换时重新检测：当前 App、输入框类型、能否取周围文本、能否感知光标移动、是否密码框（密码框一律降为最小能力：不取周围文本、不记 context、不学词）。
- `query`/`composition.update` 可选带 `appId` 校验：与服务端会话当前 App 不一致说明请求已过期（用户刚切走），服务端按最小能力处理（不启用自动 context/周围文本），回包带 `appId` 供前端丢弃过期候选；不回错误，打字路径不断。
- 多前端并发时每会话独立维护当前 App 与实际能力（§1.9），互不覆盖。
- `capabilities.update` 表示切换 App/焦点：服务端收到即**清空该会话近期 commit 历史并断开连续输入链**（§1.4.1 清空规则、§1.4.3），旧 App 的上文不带进新 App；新 App 输入从空 context 起步（周围文本兜底除外）。

**每 App 中英策略**

服务端记录每个到过的 App 及其策略，激活时按下表决定进入状态（Lenic 原意：默认切换过去就是英文，页面上可调整为英文/中文/记录上次状态，记录上次时第一次使用中文）：

| policy | 激活时状态 | 说明 |
|---|---|---|
| `english` | 英文 | 新 App 的默认策略 |
| `chinese` | 中文 | 固定中文 |
| `remember` | 上次离开时状态；无记录（首次）为中文 | 靠 `app.mode` 持续记录 last_mode |

- 口径关系（决断 #20）：**默认策略 = 英文**；只有选了 `remember` 的 App，首次才为中文，之后恢复上次。两者不冲突。全局默认策略可在管理页面改（`appDefaultPolicy`，属永久数据、落库，见 §1.5.2 边界）。
- 固定英文/中文只约束激活瞬间，用户在 App 内仍可手动切换；切走再回来重新按策略设置。`remember` 则恢复手动切换后的状态。
- 前端收到 `app.state` 后切换模式并更新光标色等指示；服务端不直接控制前端 UI，只给目标状态。

**服务端管理页面**

- 本地 Web 页面（与服务端同进程，默认只绑回环，单密码鉴权同 §1.2），列出输入法到过的所有 App：显示名、标识、策略（英文/中文/记录上次）、上次状态、最后使用时间。
- 可逐 App 改策略、删除记录（下次按新 App 处理）、设全局默认策略；改动即时生效，下次激活该 App 时应用。
- 接口占位：`GET /admin/apps`、`PUT /admin/apps/<appId>`（改 policy）、`DELETE /admin/apps/<appId>`；页面形态与鉴权细节实现时定，不进本地 WS 协议。

**英文状态补全**

- 英文模式下用英文词库（preset 的 en 层 + 用户英文词）做前缀补全：query 的 `code` 为已输入英文前缀，候选 `type:"english"`（不带 pinyin），空格确认选中候选，未选中时空格按原样上屏加空格，标点直接上屏。
- 大小写：候选保留词库原形，用户首字母大写时首选跟随大写；全大写输入不补全（多为缩写/常量）。
- config `englishCompletion` 开关（§1.5.3）；密码框、代码类 App 可由前端按实际能力关闭。英文 commit 同样学习频次（用户词，pinyin 字段存英文词本身或空，实现时定）。

**存储与隐私**

- 表 `app_states`（§2.5）：`(app_id, display_name, policy, last_mode, updated_at, device_id, deleted)`。
- App 列表能反映使用习惯，**只存本地、永不同步**（决断 #22：状态不同步，只同步永久内容中的预置词下行）；管理页面需鉴权；不记窗口标题、完整 URL、buffer 名等超出标识粒度的数据；config `appStateTracking` 可整体关闭记录（关后不建新记录、策略一律按全局默认）。App 策略/last_mode 是永久数据、落库（与 config 永不落库不冲突，§1.5.2）。

**可行性**

- Emacs：可靠。焦点、光标都可感知，是首选验证场；「App」粒度为 Emacs 整体一个（决断 #21），不细分 major mode/buffer。
- Chrome：普通输入框与 contenteditable 可靠（域名、控件类型、选区可感知）；跨域 iframe 只能感知失焦，canvas 类编辑器降级为最小能力。
- macOS：依赖宿主。App 标识（bundleId）与周围文本/光标能力的获取方式和可靠性需逐 App 实测（InputMethodKit 客户端信息与各 App 实现差异），实测前按推断型降级：标识取不到时用进程名，能力一律从严（宁可少启用，不可误启用）。


### 1.3 query / candidates

```jsonc
{"type":"query","seq":42,"code":"nihk","page":0,
 "context":[{"commitId":"c-000123"},{"commitId":"c-000122","weight":0.5},
            {"text":"今天天气","weight":0.8}]}
```

- `code`：用户原始按键串（全拼/简拼/双拼码），服务端按**会话 config 的编码方案**解码（§1.5.1），query 不再重复传 scheme/pageSize——连接时已同步。仅临时覆盖时可带 `scheme`/`pageSize`（如临时英文），不带则用会话设置。
- `page` 从 0 起；翻页就是同 `code` 换 `page` 再 query，不设单独翻页消息。翻页 query 应带与首页相同的 `context`，保证各页排序一致。
- `context`（可选，§1.4.1）：客户端指定本次 query 联动哪些已 commit 内容参与候选生成/排序。**不带 context = 独立 query**，与现状完全兼容；带了才联动，哪些 query 联动、联动哪些 commit 全由客户端决定（不默认只联动最后一次）。
- 联想预测：`code` 为空字符串 + 带 `context` = 预测下一词候选（上屏后联想），`page` 照常分页；`code` 为空且不带 context 回空候选。

```jsonc
{"type":"candidates","seq":42,"code":"nihk","page":0,"pageSize":5,
 "hasMore":true,"total":37,"ms":1,
 "items":[
   {"text":"你好","pinyin":"nihao","freq":86.2,"source":"preset","type":"word"},
   {"text":"你号","pinyin":"nihao","freq":41.0,"source":"preset","type":"word"},
   {"text":"拟好","pinyin":"nihao","freq":12.5,"source":"user","type":"word"}
 ]}
```

候选字段（定稿）：

| 字段 | 必填 | 说明 |
|---|---|---|
| `text` | 是 | 上屏文本 |
| `pinyin` | 是 | 该候选的全拼（commit 学习与去重靠它）；英文候选可缺省 |
| `freq` | 是 | 排序分（log 归一化 0–100 量纲，用户词叠加后可超 100），前端只展示/调试用，不参与逻辑 |
| `source` | 是 | `preset` 预置 / `user` 用户词 / `en` 英文 / `emoji` / `sentence` 整句（v2） |
| `type` | 是 | `char` 单字 / `word` 词 / `sentence` 整句（v2）/ `symbol` |
| `comment` | 否 | 注释（读音、简繁对照等），前端不支持注释能力时服务端不发 |
| `consumed` | 否 | 本候选消耗的 `code` 长度（逐词提交剩余编码继续组合时用，v1 可不发=全消耗） |

- `hasMore`：是否还有下一页；`total`：总候选数（可为估算/上限截断值，前端只作展示）。单字母规则（每页前 3/5 单字、其余词，第二页次级，第三页起只单字）是服务端排序策略，不进协议，前端无感知。
- 空结果：`items:[]`、`hasMore:false`，不是错误。

### 1.4 commit 学习

```jsonc
{"type":"commit","seq":43,"commitId":"c-000123","text":"你好","pinyin":"nihao","code":"nihk","source":"preset"}
// 回复（可省略，前端不等待；发则带 seq 与 commitId）
{"type":"commit.ok","seq":43,"commitId":"c-000123"}
```

- 前端选词上屏后发 commit，服务端做用户词学习：`user_words` 中 (text,pinyin) 频次 +1（衰减/最近使用加成是服务端排序策略，不进协议）、更新 `updated_at` 与 `device_id`。
- 整句/逐词提交时每个词各发一条；用户自造词（候选里没有、自己拼的）同样发，`source:"user"`，服务端新建用户词。
- `commitId`：每条 commit 的唯一标识，供后续 query 的 `context` 引用（§1.4.1）。**客户端生成**（决断 #9；会话内单调递增即可，如 `c-<递增序号>` 或 UUID）：commit 是单向通知、前端不等待回复，客户端生成则上屏瞬间就拿到 id、可立即用于下一次 query，不依赖 commit.ok 往返；服务端生成则必须等回包才能引用，多一跳且断连重发易重复。服务端只校验会话内不重复，重复 id 以后到为准覆盖。客户端不带 commitId 时服务端代生成并在 commit.ok 回（兼容兜底，此时该 commit 只能等回包后引用）。
- 服务端按**会话**在内存保存近期 commit 历史，供 context 按 id 解析：结构为有序列表 + 索引 `commitId → {text, pinyin, time, chainId}`（chainId 可空，§1.4.3）；上限默认最近 **50 条且总字数 ≤ 512 字**（先到为准，超出淘汰最旧）；**只存内存、不落库**（隐私 §1.4.1）。保存上限/空闲清空时长/开关走 config（§1.5.3 `contextHistory`），`enabled:false` 时不保存且立即清空已有历史、context 的 id 引用全部解析失败（按未知 id 处理）。清空触发条件见 §1.4.1「保存与清空规则」。
- 误选纠正（选词后立刻退格重选）走 `commit.undo`，**必做**（17:20 提前，见 §1.4.5）：上屏后 2 秒内删掉该词即撤回本次学习并使 commitId 从历史失效。

#### 1.4.1 query 联动 commit 上下文（context）

Lenic 2026-12-16 14:22 想法：

- 已 commit 的内容可加入 query，服务端联合之前 commit 的内容生成 candidates。
- 哪些 query 联动、联动哪些 commit（不只最后一次）由客户端指定。
- 目的：候选更准。

**保存与清空规则（17:11 定稿，替代原 TTL 30 分钟口径）**

保存方式同 §1.4：按会话内存保存 `commitId → {text, pinyin, time, chainId}`，
上限 50 条 / 512 字，只存内存不落库。满足任一条件即清空（整表或当前句，见各条）：

| 触发 | 清空范围 | 说明 |
|---|---|---|
| 收到 `capabilities.update` | 整表 | 切换 App/焦点/输入框，旧上文不带进新 App；同时断链（§1.4.3） |
| **60 秒无 query/composition 活动** | 整表 | 滑动计时：每次 `query` / `composition.*` 活动重置计时；到时自动清空并断链。ping、心跳不重置计时 |
| 句末标点 commit（`。？！…；`、换行） | 当前句 | 一句话写完即清空当前句 context，新句从空 context 起步；链本身可延续到新句。保留策略走 config `contextKeepSentences`（默认 0=清空，决断 #16；>0 时保留最近 K 句降权，§1.4.3） |
| 客户端显式 `context.clear` | 整表 | 客户端判定上文失效时主动发（见下），同时断链 |
| 断连 | 整表 | 会话结束即丢弃，重连后旧 commitId 全部失效 |
| config `contextHistory.enabled:false` | 整表 | 关闭历史保存时立即清空，之后只剩 text 直传可用 |

```jsonc
// 客户端显式清空最近 commit 列表（reason 供调试/日志计数，不记原文）
{"type":"context.clear","reason":"manual"}
// reason: manual | cursorMoved | focusChanged | edited | sentenceEnd | idle
```

- 清空后旧 `commitId` 引用**静默失效**（按未知 id 跳过，不报错，同下文引用规则）；
  `text` 直传不受影响，仍可作 context（客户端自带上文时兜底）。
- 全量清空 = 断链：链状态一并释放，新输入起新 `chainId`（§1.4.3）；
  句末标点只清当前句、不算断链。
- 变更标注：原「TTL 30 分钟无新 commit 清空」作废，改为上表事件触发 +
  60 秒无 query/composition 活动滑动清空；config 字段 `ttlMs` 相应改为
  `idleClearMs`（默认 60000，§1.5.3）。

**引用方式（两种并存，可混排）**

```jsonc
"context":[
  {"commitId":"c-000123"},              // id 引用：省流量，服务端查会话历史解析
  {"commitId":"c-000120","weight":0.5}, // 可带权重（默认 1.0，范围 0–2）
  {"text":"今天天气","weight":0.8}       // text 直传：兜底跨会话/服务端重启/非本输入法上屏的文本
]
```

- 数组顺序 = 上下文顺序（建议按上屏先后、最近的放最后或最前由客户端约定一种，服务端按数组顺序拼接语义、权重独立生效）；同一 commitId 可重复出现（强调），服务端按权重累加。
- 未知/已淘汰/已失效的 commitId：静默跳过该项，不报错（历史淘汰是常态）；全部解析失败等价于不带 context。
- 客户端可用 `weight` 表达距离衰减（如最近一次 1.0、往前逐个 ×0.7），衰减策略在客户端，服务端只按权重用；服务端也可对无 weight 项按位置默认衰减（实现策略，不进协议）。
- 条数上限：单次 context 最多 20 项、text 直传单项 ≤ 64 字，超限截断（不报错）。

**服务端使用方式**

- 候选生成仍以 `code` 解码为主，context 只参与**排序与补全**，不改变候选集合的编码匹配；联想预测（空 code + context）例外，候选集由 context 生成。
- 打分占位公式（权重为实现策略，可调不进协议）：

  ```
  先分档、档内打分（10:21 量级决断）：预置档 0–100（预置频次/预置关联热度），
  用户档 101 起（用户自造词/用户关联）；同编码候选用户档整体在预置档之前，
  不是裸数值相加。档内 score = baseFreq + contextScore，
  contextScore = Σ_i weight_i × affinity(context_i, candidate)，
  affinity 同样分档：用户关联命中 > 预置关联命中 > 无关联。
  用户档热度随时间衰减但下限保持在预置档之上（长期不用是否降档走服务端配置、默认不降），
  误造靠 commit.undo/删词纠正；同编码多用户词档内竞争。
  ```

  `affinity` 可插拔：v1 先用词共现/搭配表（如有）或简单启发（与上文组成常见词组、重复词降权等）；后续接语言模型打分、整句解码的已确定前缀（context = 已确定部分，query = 待解码部分），接口不变。
- rerank 回填（§1.8 `candidates.rerank`）与 context 叠加：小模型可用同一 context 异步重排，同 seq 回填规则不变。
- `candidates` 回包可带 `contextUsed`（实际解析成功的项数）供前端调试/展示，不带不影响逻辑。

**联动集合规则（决断 #11，2026-12-17 Lenic 定稿）**

联动范围不按固定条数截断，按句子与光标行为推断哪些 commit 仍可用：

- **句内全保留（优先规则）**：用户持续输入时，当前句内的 commit 全部保留为联动 context；跨句号/换行（句末标点）断开，新句不带上一句（与 §1.4.1 清空规则、§1.4.3 句子边界一致；保留句数 config `contextKeepSentences` 默认 0，决断 #16）。
- **句内断点降权**：按下中文逗号、顿号等句内断点后，断点之前的 commit 降为参考（权重降低），不再强依据；断点之后的新 commit 为强依据。
- **删除键推断**：用户连续按删除键时，客户端/服务端按删除次数与被删字数推断哪些 commit 已被删掉——被删覆盖的 commit 废弃（移出联动集合），未被触及的仍可用。
  - 边界：删除推断**仅在连续输入链内成立**；中间发生过选词上屏、标点 commit 或其它输入后，推断基准重置（以最近一次 commit 的上屏位置为新基准重新累计），不跨基准外推。
- **左右移动光标**：同删除推断思路，按移动距离推断光标落点与各 commit 的相对位置，判断哪些 commit 仍在光标之前、可用作上文，哪些已越过、应废弃或降权。
- **上下移动光标 / 鼠标移动光标**：服务端不知道客户端一行多宽，无法推断光标落点——此时先前 commit 只作参考（降权），不强依赖；不因此清空历史。
- 能拿到光标附近文本的客户端（`surroundingText`，§1.4.3）是另一套逻辑，不在本推断规则考虑范围内；两套逻辑不混用同一联动集合的判定。
- 切换 buffer/窗口/输入框：清空或按目标分别保存联动集合，不串话（`capabilities.update` 已整表清空，§1.4.1）。
- 用户删改已上屏文本时 context 失效：退格删掉刚上屏的词 → 客户端从联动集合移除对应 commitId，并在 2 秒窗口内发 `commit.undo` 撤回学习与历史（§1.4.5）；大段编辑/光标跳走 → 按上文上下/鼠标移动口径降为参考，或改用 text 直传光标前文本兜底。
- 密码框/敏感输入：前端不发 commit、不带 context（宿主标记 secure 时强制）。

**隐私与同步**

- commit 历史与 context 只在本地服务器内存中，**不进同步、不上行、不落库**（用户词本身也不上行，决断 #22）；备份不含；日志不记录原文（只记条数/长度）。
- config `contextHistory.enabled:false` 可整体关闭历史保存（此时仅 text 直传可用）；关闭后已存历史立即清空。

#### 1.4.2 整句组合会话（composition）

Lenic 2026-12-16 14:24 思路，类似 Windows XP 微软拼音整句输入：

- 可以一直输入，服务端持续根据输入生成候选。
- 用户可移动光标，回到之前已生成的候选中修改某些候选。
- 修改之后再生成候选，会更精准。

本节把整句模式定为**有状态组合会话**，是 query/commit 的超集：

- query 是单段/无状态模式。
- 整句模式在其上加服务端维护的整句状态与段级锁定。
- 开关走 config `sentenceMode`（§1.5.3，默认关，决断 #13；先在 Emacs 前端试手感）。
- 前端须在 capabilities 声明 `composition`，服务端才接受本节消息。
- 不声明/未开时，整句消息回 `error{bad_request}` 并指出需开 sentenceMode，
  前端回落 query 模式。

**组合会话模型（状态放服务端，决断 #12）**

- 每会话至多一个进行中的组合（composition），`compositionId` 客户端生成（同 commitId 理由：不等待往返；新组合换新 id，旧 id 的迟到消息服务端丢弃）。
- 服务端维护整句状态，前端只渲染与发操作：

```jsonc
// 服务端状态（回包 composition.state 同构下发）
{"compositionId":"s-0007",
 "rawCode":"nihkwomfxuexi",          // 原始编码串（用户实际按键）
 "segments":[
   {"index":0,"code":"nihk","pinyin":"nihao","text":"你好","locked":false,
    "candidates":[{"text":"你好","pinyin":"nihao","freq":86.2,"source":"preset","type":"word"},
                  {"text":"拟好","pinyin":"nihao","freq":12.5,"source":"user","type":"word"}],
    "selected":0,"page":0,"hasMore":false},
   {"index":1,"code":"womf","pinyin":"women","text":"我们","locked":true, /* ... */},
   {"index":2,"code":"xuexi","pinyin":"xuexi","text":"学习","locked":false /* ... */}
 ],
 "cursorSegment":2,                  // 光标所在段（候选条展示该段候选）
 "contextUsed":3}                    // 本次解码实际用的 context 项数（调试）
```

- `segments[]` 每段：`code`（该段消耗的原始编码）/ `pinyin` / `text`（当前选中）/ `candidates`（该段候选，同 §1.3 字段）/ `selected` / `locked`（用户已确认该段，硬约束）/ `page`、`hasMore`（段内翻页）。
- 切分由服务端决定并可随重解码变化（段数、边界都可变），前端不假设段数稳定，只按回包渲染；`index` 仅本次回包内有效，操作消息引用段时带 `index` + 回包 `seq` 对应的状态版本（见下 `stateVersion`），版本过期服务端回最新 state 让前端重渲染、不执行该操作（防竞态错段）。

**消息**

```jsonc
// 追加/删除编码、整串替换（打字、退格、粘贴编码都走它）；context 同 §1.4.1 可选
{"type":"composition.update","seq":50,"compositionId":"s-0007",
 "op":"append","code":"xuexi","context":[{"commitId":"c-000123"}]}
// op: append 追加 code | backspace 删尾 n 个编码字符（n 可选默认1）
//     replace 整串替换 rawCode（前端本地编辑/纠错后同步）| setCode 改某段编码（带 index）
// 改某段候选 → 该段 locked，触发其余未锁定段重新解码
{"type":"composition.select","seq":51,"compositionId":"s-0007","stateVersion":7,
 "index":0,"candidateIndex":1}        // 或 "text":"拟好" 直接指定（自造词/改字）
// 移动光标段（不重解码，只换候选条展示段）
{"type":"composition.cursor","seq":52,"compositionId":"s-0007","index":1}
// 上屏：整句或部分；commitIds 与每段一一对应（前端生成，供 context 引用）
{"type":"composition.commit","seq":53,"compositionId":"s-0007",
 "uptoIndex":1,"commitIds":["c-000124","c-000125"]}   // 省略 uptoIndex = 整句上屏
{"type":"composition.cancel","seq":54,"compositionId":"s-0007"}
// 统一回包：最新整句状态（update/select/cursor/commit 部分上屏后都回）
{"type":"composition.state","seq":51,"stateVersion":8, /* 同上状态结构 */ }
```

- `composition.update`：持续输入的主消息。append 后服务端增量解码（尾部未锁定段优先重切，前部锁定段不动）；backspace 删编码后重解码，删空 rawCode 等价 cancel；replace/setCode 全量重解码（锁定段保留，除非其 code 被改则该段解锁）。
- `composition.select`：用户回头改某段。选中即 `locked:true`（用户确认过的段不再被重解码改动），并触发**其余未锁定段重新解码**——这是「改完更精准」的核心：锁定段作锚点约束前后段。再次 select 同段换候选仍 locked；显式解锁走 `{"op":"unlock","index":n}`（select 消息的变体）后该段参与重解码。
- `composition.cursor`：只移动 `cursorSegment` 并回 state（或前端本地先行移动、异步通知服务端保持一致；回包可省，前端不等待）。
- `composition.commit`：整句上屏（省略 `uptoIndex`）或**部分上屏**（上屏到 `uptoIndex` 段为止，未上屏尾部保留为新组合继续编辑，rawCode/segments 截断后回 state）。每段上屏等价一条 commit：服务端逐段做用户词学习并登记 commit 历史，`commitIds` 由前端预生成、与上屏段一一对应（缺省服务端代生成并在回包 `committed:[{commitId,text}]` 回）。部分上屏规则见下（决断 #14）。
- `composition.cancel`：放弃整句，不上屏不学习，状态清除；前端英文直通/切换输入框时发。
- 与 query/commit 关系：整句模式内不再发 query（段候选随 state 下发，段内翻页走 `composition.update{op:"page",index,page}`）；commit 学习语义不变，只是批量由 composition.commit 触发。两种模式可按 config/前端能力并存（Emacs 整句、普通窗口单段），互不影响；同一会话中途切换模式须先 commit 或 cancel 当前组合。

**重新解码规则**

- 锁定段为**硬约束**：text 与切分边界固定，作为已确定锚点；未锁定段在锚点之间联合解码。改中间段（select 锁定新候选）后，其前后未锁定段的切分边界可随之调整（如改出更长词则相邻段编码重新划分），锁定段本身边界不动。
- 打分：段候选分同 §1.4.1（baseFreq + userWordBonus + contextScore），整句目标为全段总分最大 + 段间搭配/语言模型分（占位）；`context`（联动已 commit 内容）作为句首已确定上下文参与首段及全句打分，规则同 §1.4.1。
- 算法占位：切分+选词联合优化走 Viterbi/beam search 接口（状态=编码位置，转移=词候选，锁定段为强制路径点），beam 宽度/剪枝为实现策略不进协议；v1 可先贪心最长匹配+词频，接口不变后续换 LM/小模型（rerank 回填同 §1.8，以新 stateVersion 回新 state）。
- 性能约定：update 是每键消息，服务端增量解码只重算受影响尾部/锚点间区间；回包 state 只带变化段也可（`segments` 全量为默认，`partial:true` + 变化段列表为可选优化，前端声明能力后才用）。

**前端交互（建议，键位走 keybindings 动作映射）**

- 候选条两层：上层整句预览（各段 text 拼接，当前段高亮、锁定段加标记如实线/变色），下层当前段候选（数字/空格选词同单段模式）。
- 光标移动：整句模式下 `prev`/`next` 动作（默认 Ctrl+B/F）移动光标段（与单段模式左右移高亮共用动作名，前端按模式解释）；`pagePrev`/`pageNext`（Ctrl+P/N）翻当前段候选页；无组合时全部透传宿主（不变）。
- 空格确认当前段并推进光标到下一段（该段 locked）；光标在末段时空格=整句上屏（决断 #14：空格推进、末段空格整句上屏、回车随时整句上屏；另支持 `composition.commit` 的 `uptoIndex` 显式部分上屏，标点键触发时先上屏已确认部分再上屏标点）；C-g cancel。数字选词等价 select 当前段该候选并推进。
- **回车确认整句（Lenic 2026-12-16 17:43）**：组合激活时敲回车，无论光标在哪个分段（含回头改完前面、光标停在中间），都按当前各段选定结果整体上屏并结束 composition，不必空格逐段推进到末尾。未显式选定的段取当前已生成结果（该段 `text`，即当前首选/重解码后的结果）；已锁定段按锁定结果上屏。协议上等价于前端发 `composition.commit`（省略 `uptoIndex`，整句上屏），各段 commit/学习/历史登记语义不变；回车与末段空格等价收尾。
- 回车拦截范围：**仅组合激活时**拦截回车作整句确认；无组合时回车透传宿主（换行/发送等宿主语义不变）。英文模式不进组合，回车不拦截（临时英文的「回车上屏编码」是单段 query 模式的既有语义，与整句回车确认分开，§1.5.3 `tempEnglish`）。前端须保证拦截后不把回车再透传给宿主，避免上屏后多一个换行/误发消息。
- 一直输入：打字只 append 编码、整句预览持续更新，不强制逐词确认——XP 微软拼音手感；想改回头 Ctrl+B 移到该段换候选即可。

**与 commit context 的联动与边界**

- 整句/部分 commit 的每段都进 commit 历史，后续 query/composition 的 context 可按 commitId 联动（§1.4.1 不变）；整句上屏后其各段 commitId 连续，客户端通常整组联动或只联动末段，由客户端决定。
- **上屏后不可改**：已 commit 段不在组合状态内，光标移不回去改；改已上屏文本只能靠宿主编辑；2 秒内整段删掉可发 `commit.undo` 撤回该段学习与历史（§1.4.5），超时或改字则删掉重打。部分上屏的尾部未上屏段仍可改——这是部分上屏与整句上屏的取舍点。
- 隐私同 §1.4.1：组合状态只存本地服务器内存，不落库、不进同步；断连即丢弃（前端保留 rawCode 可重连后 replace 恢复，锁定信息丢失可接受）。

#### 1.4.3 连续输入链与句子边界（自动 context）

Lenic 2026-12-16 14:27–14:29 思路：

- 监视用户是否持续输入，且没有移动光标（含鼠标）。
- 若持续输入、未移光标，服务端就能拿到连续 commit 的内容。
- 再根据中文标点判断一句话是否写完：没写完的话，哪怕已经 commit 了，
  也可以据此判断接下来输入的内容。
- 结合整句输入逻辑（§1.4.2），就更精准。

前提是客户端能知道用户是否移动光标、能否拿到光标前后文本。
本节先答前提（能力矩阵），再定链与句子边界设计。

**前提：三前端能力矩阵（结论 + 需实测项）**

| 能力 | Emacs 前端 | macOS 普通窗口（InputMethodKit） | Chrome 插件前端 |
|---|---|---|---|
| 知道光标移动（键盘） | **能，最强**：point 变化可经 post-command-hook / 位置对比感知，方向键、C-f/b、搜索跳转、undo 全部可见 | **推断**：组合中移动光标通常使宿主中断组合（commit/cancel 回调），非组合时输入法收不到按键、不知道光标动了；靠焦点/输入框切换回调（activate/deactivate、setValue 变化）推断断链 | **能（页面内）**：selectionchange / keyup / focus 事件可感知选区变化；切标签页/窗口靠 visibility/focus |
| 知道鼠标点击移光标 | **能**：mouse 事件与 point 跳变可感知（点击后 point 与上次上屏位置不一致即断链） | **推断**：点击别处多半触发组合中断或焦点切换；同一输入框内点击移光标且无组合时输入法无感知——**需实测**各宿主 App 行为 | **能**：click/selectionchange 可感知；跨域 iframe 内点击只能感知失焦、拿不到细节 |
| 取光标前/后文本 | **能，任意取**：buffer-substring 直接取 point 前后任意字数（注意窄化/只读/特殊 buffer 兜底） | **不保证**：IMKTextInput 的 selectedRange / attributedSubstringFromRange 能否取到周围文本**依赖宿主 App 实现**，有的只给 marked text、有的给全文、有的拒绝；取不到是常态预期，须兜底——**需逐 App 实测**（备忘录、浏览器、VS Code、终端等） | **分控件**：普通 input/textarea 可取 value + selectionStart/End；contenteditable 可取选区与周围文本（Selection/Range API）；跨域 iframe、canvas 类编辑器（在线文档/代码编辑器自绘）受限或取不到 |
| 结论 | 链与周围文本都可完整实现，**自动 context 的首选验证场** | 链靠「组合中断/焦点变化」推断、宁可误断不可误连；周围文本只作锦上添花，取不到用 commit 历史兜底 | 页面内普通控件可完整实现；受限场景自动降级为 commit 历史兜底 |

一句话：**猜想成立，但强度分前端**——Emacs 全成立；Chrome 普通网页输入框成立、复杂编辑器降级；macOS 薄壳只能推断断链、周围文本不保证。协议因此把两项做成能力声明（`cursorTracking`/`surroundingText`），服务端不假设前端一定能给。

**连续输入链（input chain）**

- 客户端维护 `chainId`（客户端生成，断链换新）：持续输入且光标未移动期间，所有 commit 归入同一链，commit 消息带 `chainId`；query/composition.update 可带 `chainId` 声明「本次输入延续该链」，服务端据此自动组装 context（见下），客户端不必逐条列 commitId。
- **断链/降权事件**（客户端判定，决断 #11）：切换 buffer/窗口/输入框/标签页、焦点丢失、输入法中英切换后在别处输入 → **断链**，客户端发 `context.reset{"chainId":旧}` 通知服务端（可省略，服务端见新 chainId 即知旧链结束），新输入起新 chainId。光标移动按方向分级，不一律断链：**左右移动**按移动距离推断各 commit 是否仍可用（§1.4.1 联动集合规则）；**上下移动/鼠标点击移光标**因服务端不知行宽、无法推断落点，链内 commit 降为参考（降权不强依赖），不断链不清历史；搜索跳转/Home/End 等大跨度移动按上下移动口径降权，落点明确越出链内文本时断链。用户删改已上屏文本：连续删除键按次数推断废弃被删 commit（仅链内、选词/标点后重置基准，§1.4.1）；退格删到链内文本之外或大段编辑 → 断链。
- 宁可误断、不可误连：感知不确定的前端（macOS 推断型）一旦怀疑光标动过就断链——误断只是少一点 context，误连会把无关上文喂进排序、候选明显变差。
- 服务端按会话保存链状态：chainId → 链内 commit 序列（引用 §1.4 会话历史，不另存文本副本）；链内条目随 commit 历史上限淘汰。
- **清空与断链关系**（§1.4.1 清空规则）：全量清空（`capabilities.update`、60 秒无活动、`context.clear`、断连、关历史）即断链，链状态一并释放、新输入起新 chainId；`capabilities.update` 同时是断链事件（切换 App/焦点），客户端不必再单独发 `context.reset`。
- 单纯断链（移光标/切 buffer 等发 `context.reset` 或换新 chainId）只停自动联动，不清历史：手动 context 仍可按 commitId 引用历史内条目，直到触发上表任一清空条件。客户端若判定上文整体失效，应发 `context.clear` 而非只 reset。

**句子边界与自动 context**

- 句末标点判定句完：`。？！…；` 及换行 = 一句话写完；逗号、顿号、冒号（`，、：`）不完句（分句延续）；引号/括号闭合不单独完句，跟随其前标点。标点集走 config `sentenceBoundary` 可调（§1.5.3）。
- **未完句自动联动**：链内当前未写完的句子的全部 commit 自动作为 query/composition 的 context（决断 #11：句内全保留，不按固定条数截断；逗号/顿号之前的 commit 降权参考，删除/左右移动推断废弃的除外，上下/鼠标移动后整体降权参考；权重细则为实现策略）。服务端组装，客户端只带 chainId。哪怕这些词已经 commit 上屏，只要句子没写完，就参与判断接下来输入——这是本节核心，等于把 §1.4.1 的手动指定升级为按链自动指定。
- 句完之后：句末标点 commit 触发清空当前句 context（§1.4.1 清空规则），新句独立判断、链可延续；可 config 保留最近 K 句降权联动（`contextKeepSentences` 默认 0，决断 #16），适合写长段落时保持话题一致。
- 与整句模式叠加：composition.update 带 chainId 时，链内未完句已 commit 部分作句首已确定上下文参与整句解码（§1.4.2 的 context 入口不变，只是来源从手动列表换成链自动组装）；整句 commit 的各段归入当前链，句末标点上屏即触发句完判定。
- 手动 context 优先：query 同时带显式 `context` 数组与 `chainId` 时，以显式数组为准（客户端明确指定时不自动组装），chainId 仅登记链延续。
- 周围文本兜底/增强：声明 `surroundingText` 的前端可在组合开始时带 `surroundingBefore`（光标前至多 N 字，默认 64）——覆盖非本输入法输入的文本、粘贴内容、链断后重连等 commit 历史没有的上文；服务端将其与链内 commit 合并去重（以周围文本为地面真相、commit 历史补权重信息）。取不到周围文本时纯用 commit 历史（已有设计），功能不缺席、只是上文可能不全。

```jsonc
// commit 带链归属；query 只带 chainId，服务端自动组装未完句 context
{"type":"commit","seq":60,"commitId":"c-000130","chainId":"ch-0003","text":"今天","pinyin":"jintian"}
{"type":"query","seq":61,"code":"tq","page":0,"chainId":"ch-0003",
 "surroundingBefore":"我们决定今天"}        // 可选，声明 surroundingText 才带
{"type":"context.reset","chainId":"ch-0003","reason":"focusChanged"}  // 只断链不清历史；reason: focusChanged|bufferChanged|edited|manual（左右/上下/鼠标移光标不发 reset，按决断 #11 推断/降权）
{"type":"context.clear","reason":"manual"}  // 清空最近 commit 列表并断链（§1.4.1）
```

**开关与隐私**

- config `contextAuto`（§1.5.3，默认开，决断 #15；仅对声明 `cursorTracking` 的前端生效，macOS 推断型实测可靠后再开）：关则客户端不维护链、不带 chainId，完全回落 §1.4.1 手动联动；前端未声明 `cursorTracking` 时服务端忽略 chainId 自动组装（防误连）。手动显式 context 永远优先。
- 周围文本只取光标前 N 字（默认 64，config 可调；光标后文本默认不取，确需时另开开关），只进本地服务器内存参与当次排序，**不落库、不同步、日志不记原文**（同 §1.4.1）；链状态同口径。能取周围文本的客户端走这套逻辑，与 §1.4.1 的按键推断逻辑分开、不混用（决断 #11）。
- 密码框/敏感输入：不维护链、不取周围文本、不发 commit（同 §1.4.1）。


#### 1.4.4 自学习与删词（关联热度 / 黑名单）

Lenic 2026-12-16 15:27 想法：

- 需要自学习的词由多个词构成时（假设词库里没有「手动同步」这个整词，
  它由「手动」+「同步」构成），不用单独学习「手动同步」这个新词（不造新词条），
  只把两者关联起来、增加**拼音关联热度**；下次再输入「手动同步」的拼音时，
  由热度拉高该组合的匹配度，组合候选排序靠前。
- 用户打得越多，关联热度越大，排名越靠前。
- 删除自造组合词：立即断开关联，热度归 0。
- 删除系统词库的词：加入黑名单，永不再启用，除非用户再次手工造词。
- 删除用户自造词：直接从用户词库删除。
- 黑名单词的移除时机由实现决定（本规格决定：查询时过滤，见下）。

**关联热度（bigram）：预置层 + 用户层**

- **预置关联**（10:21）：远程除预置词（编码+词+频次，频次归一化 0–100）外
  维护预置关联表，一条记录存一对 `(prev → next)` + 热度（0–100）；
  按 prev 查后置关联、按 next 查前置关联，双向可查。
  随预置同一版本链下发（§2.3），用户拉取后冷启动即有联动、是成熟词库。
- **用户关联**：本地自学习产生（下述学习触发），只存本地随备份/导入，
  量级在用户档（101 起，§1.4.1 分档）；查询时两层叠加、用户层优先，
  删词/undo 只动用户层、不污染预置层。

- 学习触发：同一连续输入链（§1.4.3）内相邻两次 commit，或整句组合（§1.4.2）内相邻两段，
  构成一条关联 `(prev, next)`；每次出现热度增加一个增量（决断 #17：增量 1、半衰期 30 天衰减、上限封顶，参数走服务端配置不进协议）。
  例：假设词库里没有「手动同步」这个整词，先后 commit「手动」「同步」
  → 关联 `(shoudong 手动 → tongbu 同步)` 热度 +增量。
  这里**不单独学习「手动同步」这个新词、不造新词条**，只记关联。
- 排序使用：下次再输入「手动同步」的拼音，query 的拼音组合能切分为
  「前词 + 后词」且 context/链内上一词命中 `prev` 时，
  `next` 候选按关联热度加分、匹配度被拉高；热度越高组合候选排名越靠前。
  这是 §1.4.1 打分中 `affinity(context_i, candidate)` 的**本地实现之一**
  （共现/搭配表的一种），后续接语言模型时接口不变、权重可调。
- 跨句不学（决断 #18）：句末标点（§1.4.3 句子边界）两侧的相邻词不建关联；
  断链（切 buffer/焦点丢失等）同样不学，避免把无关相邻词学成搭配。
- 热度衰减与上限：占位——可按时间衰减、设上限防单条关联压死排序，
  增量/衰减/上限按决断 #17，属服务端排序策略、不进协议；先上线看手感再调。

```sql
CREATE TABLE associations(            -- 用户关联热度（bigram，用户档 101 起），用户层数据
  prev_text TEXT NOT NULL, prev_pinyin TEXT NOT NULL,
  next_text TEXT NOT NULL, next_pinyin TEXT NOT NULL,
  heat REAL NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL, device_id TEXT NOT NULL,
  PRIMARY KEY(prev_text, prev_pinyin, next_text, next_pinyin));
CREATE INDEX idx_assoc_prev ON associations(prev_pinyin, prev_text);
```

**删词语义（按来源分派）**

| 删除对象 | 语义 |
|---|---|
| 自造组合词（关联构成，如「手动同步」） | 断开对应关联、热度归 0（删 `associations` 行）；组成词本身不受影响 |
| 系统词库词（preset 来源） | 加入黑名单（见下），永不再出现在候选；预置词库本身不改 |
| 用户自造词（user 来源） | 从 `user_words` 删除（墓碑 `deleted=1`，随用户词备份/导入传播，§2.4），并清除以它为 prev/next 的全部关联 |

- 黑名单词的复活：用户**再次手工造词**（`word.add` 或自造上屏同词）时，
  自动移出黑名单并写入用户词库，此后按用户词参与排序。
- 同词多音：删除/黑名单/造词都以 `(text, pinyin)` 为身份，只影响该读音条目。

**黑名单过滤（决定：查询时过滤）**

```sql
CREATE TABLE blacklist(               -- 用户层数据，只随备份/导入（决断 #22）
  text TEXT NOT NULL, pinyin TEXT NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  device_id TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(text, pinyin));
```

- 时机：候选生成后**第一时间过滤**——query/整句解码从词库取出候选后、
  排序分页前，剔除命中黑名单的 `(text, pinyin)`；联想预测同样过滤。
- 理由：不改预置词库，预置拉取更新（§2.3）不会把已删词「复活」；
  黑名单是用户层数据，只存本地、随用户词备份/导入（§2.4、§2.7），不上行（决断 #22）。
- 性能：黑名单通常很小，服务端启动/变更时载入内存集合，过滤为 O(候选数) 哈希查找，
  不进热路径 SQL；整句解码在段候选生成处同样查内存集合。
- 备份：用户词备份包含黑名单（业务信息），恢复全量覆盖时一并恢复。

**协议：word.add / word.delete**

```jsonc
{"type":"word.delete","seq":70,"text":"手动同步","pinyin":"shoudongtongbu"}
// 组合词可带构成，服务端据此断关联；不带则服务端按切分尝试匹配关联
{"type":"word.delete","seq":71,"text":"手动同步","parts":[{"text":"手动","pinyin":"shoudong"},{"text":"同步","pinyin":"tongbu"}]}
{"type":"word.add","seq":72,"text":"手动同步","pinyin":"shoudongtongbu"}  // 手工造词：入用户词库；若在黑名单则先移出
{"type":"word.ok","seq":70,"action":"associationCleared"}  // action: associationCleared|blacklisted|userWordDeleted|added|unblacklisted
```

- 来源判定在服务端：前端只报 `text`/`pinyin`（及可选 `parts`），
  服务端按「是否关联组合 → 是否用户词 → 是否预置词」顺序分派上表语义，
  前端不需知道词的来源；`word.ok.action` 回报实际执行的语义供前端提示。
- 前端删词入口占位：候选高亮时快捷键删词（如 Ctrl+Delete，键位走 config 动作表 §1.5.3）、
  词库管理界面删词；具体键位与 UI 不进协议，能力声明加 `wordManage` 才启用。
- `word.add`/`word.delete` 从 §1.8 v2 预留提升为本节定义；实现排期随自学习模块，
  未声明 `wordManage` 的前端不发、服务端对未知前端回 `unknown_type` 兼容。


#### 1.4.5 commit.undo：上屏后短时删词撤回（必做）

Lenic 2026-12-16 17:20 决定：`commit.undo` 现在就有必要做，不再放 v2。
用户不小心提交后，只要在**提交后 2 秒内删除这个词**，就撤回这次 commit；
判定依据是用户按键/编辑操作——直接按删除键、选中词后删除、选中后覆盖，
都应能发现「删的是刚上屏的词」并发出 undo。

**语义（撤回学习，不删宿主文本）**

```jsonc
// 前端 → 服务端：删掉的正是刚上屏的词（reason 供调试/统计，不记原文）
{"type":"commit.undo","seq":80,"commitId":"c-000123","reason":"backspace"}
// reason: backspace | selectionDelete | selectionReplace | cut | manual
// 一次删掉多个刚上屏词（选中整段删除/覆盖）可批量带 commitIds
{"type":"commit.undo","seq":81,"commitIds":["c-000123","c-000124"],"reason":"selectionDelete"}
// 服务端 → 前端（可省略，前端不等待；发则回报是否真的撤回）
{"type":"commit.undo.ok","seq":80,"commitId":"c-000123","applied":true}
// applied:false 的原因：expired（超窗口）| alreadyUndone | unknown
```

- **回滚本次学习增量**，且只回滚这一次 commit 造成的增量，不动历史积累：
  - 用户词频次减去本次增量（下限 0）；该词若由本次 commit 新建且回滚后频次归 0，
    删除该用户词（墓碑同 §1.4.4 删用户词，随备份/导入传播）。
  - 关联热度（§1.4.4）减去本次增量：含 `prev → 本词` 一条；
    若后续 commit 已建 `本词 → next` 且未被一并 undo，该条一并回滚
    （本词已不在文本中，关联不成立）；热度归 0 的关联行删除。
  - 为能精确回滚，服务端在会话内存中为近期 commit 保存学习增量快照
    （频次增量、关联增量、是否新建词），至少保留到 undo 窗口过期；
    快照不落库、不进同步（同 commit 历史口径）。用户词不上行（决断 #22），
    回滚只改本地数据，无需向远程传播。
- **历史与上下文失效**：该 commitId 从会话 commit 历史移除，
  后续 context/链自动组装不再引用它（§1.4.1、§1.4.3）；
  客户端同时从本地联动集合移除。链本身不断（用户还在原地改字），
  但被删词不再作上文；重打的新词 commit 后按正常链延续。
- **不负责删宿主文本**：undo 发出时词已在宿主里被删掉，
  服务端只撤学习与历史，不回发任何删字指令，也不要求前端恢复文本。
- **窗口**：默认上屏后 **2000ms** 内删除才触发，config `commitUndoWindowMs`
  可调（§1.5.3，决断 #23），0 = 关闭自动 undo。
  计时以客户端上屏时刻（单调时钟）为准判定是否发 undo；
  服务端以 commit 接收时刻复核，容忍本地往返的小误差，不因毫秒级偏差拒绝。
- **幂等与过期**：同一 commitId 重复 undo 只生效一次，后续回
  `applied:false, reason:"alreadyUndone"`；超窗口、未知/已清空的 commitId
  一律忽略不报错（`applied:false`），不回滚学习——超窗口删除视为正常编辑，
  学习保留（用户确实打过这个词）；context 引用失效仍由客户端不再引用保证。

**触发判定（客户端职责）**

- commit 上屏时客户端记录：`commitId`、上屏文本、文本范围（起止位置）、上屏时刻。
  只需保留窗口内最近若干条（窗口过期即丢弃记录）。
- 窗口内出现编辑操作，且被删/被覆盖的范围**完整覆盖**该上屏范围时，
  发 `commit.undo`。典型操作：
  - **退格逐字删完**：连续退格删掉的正是该词全部字符（中间无其它输入/光标移动）。
  - **选中后删除**：选区覆盖该词，按 Delete/退格删除。
  - **选中后覆盖**：选区覆盖该词，直接打字/粘贴替换。此时新输入若走本输入法
    并再次 commit，客户端应先发（或同批先处理）旧词 undo 再发新词 commit，
    避免学到「旧词 → 新词」的假关联；undo 的 `reason:"selectionReplace"`。
  - **剪切**：选区覆盖该词并剪切，同选中删除。
  - 一次删除覆盖多个刚上屏词：批量带 `commitIds`，逐个按上文回滚。
- **部分删除/改字不触发**（决断 #24）：只删掉词的一部分、或在词中间改字，
  不发 undo、不回滚学习；客户端仅把该 commitId 移出 context 联动集合
  （文本已变，不宜再作上文）。占位：将来可按剩余/新文本重新 commit
  （config `commitUndoPartialDelete:"recommit"`），但剩余片段多半不是完整词，
  自动学习易污染词库，默认不开。
- 判定从严：范围对不齐、中间有光标移动/切焦点、删的是否该词不确定时，
  **宁可不发 undo**——漏撤只多学一次，误撤会把用户真打的词学习抹掉。
  这与 §1.4.3「宁可误断不可误连」同一原则。

**分客户端可行性（协议全通，检测能力分级）**

结论先行：**所有客户端都能发 `commit.undo`，但「发现删的是刚上屏词」的
可靠程度分前端**，因此能力分 `full` / `partial` / `none` 三级声明，
服务端逻辑不分级（收到即按上文语义执行），分级只决定客户端敢不敢自动发。

| 客户端 | 等级 | 退格逐字删 | 选中删除 | 选中覆盖/剪切 | 依据 |
|---|---|---|---|---|---|
| Emacs | **full** | 可靠 | 可靠 | 可靠 | buffer 变化钩子（before/after-change-functions）精确给出被删范围与文本，与记录的上屏范围（marker）比对即可；选区、剪切、覆盖都是普通 buffer 编辑，无一漏网 |
| Chrome 插件 | **full**（普通控件）/ **partial–none**（受限场景） | 可靠 | 可靠 | 可靠 | 普通 input/textarea 用 value+selectionStart/End 前后比对，contenteditable 用 beforeinput/input 事件 + Selection/Range 比对，删除范围可精确判定；canvas 类编辑器（自绘渲染）拿不到文本与选区，只能靠 keydown 退格推断，降 `partial`；跨域 iframe 插件进不去、只能感知失焦，降 `none` |
| macOS 普通窗口 | **partial** | 推断 | 多不可见 | 多不可见 | 组合外按键感知受限：退格键在输入法激活时通常可感知（**需逐 App 实测**），但无法确认删的正是刚上屏词，只能按「2 秒内、连续退格字数 = 上屏词长、中间无其它操作」推断；鼠标选中后删除/覆盖/剪切发生在宿主内，输入法多半看不见，取得到周围文本（§1.4.3）的 App 可用文本 diff 校验、接近 full，取不到只能放弃该路径 |

- **能力声明**：hello 基线 + `capabilities.update` 实际等级（§1.2/§1.2.1），
  字段 `commitUndo: "full" | "partial" | "none"`，生效取较低者。
  例：Chrome 基线 `full`，切到 canvas 编辑器上报 `partial`、跨域 iframe 上报 `none`；
  macOS 基线 `partial`，个别 App 实测周围文本可靠后可对该 App 上报 `full`
  （不得超过基线，基线需先在前端版本中放开）。
- **降级策略**：
  - `partial` 只做退格推断路径（时间窗 + 字数 + 无中间操作），
    选中删除/覆盖不猜；推断条件不齐就不发。
  - `none` 不自动发 undo，用户误选学习只能靠后续正确输入自然稀释、
    或词库管理手动删词（§1.4.4）；协议与服务端不受影响。
  - 等级随 App/控件变化时随 `capabilities.update` 一并上报，
    切换瞬间未过期的上屏记录按新等级判定（降级后不再自动发）。
- 密码框/敏感输入不发 commit，自然无 undo（同 §1.4.1）。

**与删词（§1.4.4）的区别**：`commit.undo` 是「这次上屏不算数」的短时纠错，
只回滚一次增量、不进黑名单、词以后照常出现；
`word.delete` 是「这个词以后不要了」的长期决定（断关联/黑名单/删用户词）。
两者不互相替代，undo 不触发删词语义。


### 1.5 config：连接时同步、会话生效、开放可扩展

#### 1.5.1 编码方案（只做拼音：全拼/双拼；五笔不支持）

本节定义的是协议与服务端架构需预留的拼音方案空间，不代表各方案同时交付：当前已实现微软双拼；全拼、其他双拼方案先在 config 方案字段与解码分派层面支持，实现顺序另定、非第一时间交付。**五笔不支持**（2026-12-17 10:22 决断）：不预留五笔 scheme、codes 形码表与混输，双拼形码辅助码同样不做。

| scheme | 说明 | 服务端解码 |
|---|---|---|
| `quanpin` | 全拼（含简拼/首字母）；架构支持，实现顺序另定 | 拼音索引：全拼前缀 + initials |
| `microsoft-shuangpin` / `xiaohe` / `ziranma` / `sogou` / `abc` / `ziguang` 等 | 双拼，方案表服务端内置（声母/韵母键位映射），config 只传方案名；自定义方案可传 `shuangpinMap` 覆盖；微软双拼已实现，其他方案架构支持、实现顺序另定；不做双拼形码辅助码 | 先按方案表解码为全拼音节串，再走拼音索引（v1 微软双拼已验证此路径） |

- 排序：拼音类按量级分档（用户档 > 预置档，§1.4.1）+ 档内频次/热度 + 单字母规则。

#### 1.5.2 连接时同步与变更（config 永不落库，决断 #8）

hello 携带完整 client config 一次性同步，服务端按**会话**在内存保存，后续 query/commit 不再重复传输设置；hello.ok 回合并默认值后的生效 config。

```jsonc
{"type":"hello", /* ...鉴权字段... */, "config":{
  "schemaVersion":1,
  "scheme":"microsoft-shuangpin", "pageSize":5,
  "keybindings":{"next":"C-f","prev":"C-b","pageNext":"C-n","pagePrev":"C-p",
                 "select":"SPC","cancel":"C-g","toggleChinese":"C-\\"},
  "fuzzy":false, "traditional":false, "punctuation":"fullwidth"
  /* 开放对象，未知字段保留透传，见 §1.5.3 */
}}
// 变更：增量更新，只改本会话内存中的 config
{"type":"config.update","seq":44,"config":{"scheme":"xiaohe"}}
// 服务端可把生效 config 广播给同机其它前端会话（内存广播，不落库）；
// 其它前端是否采纳由其自身决定，不覆盖其显式会话设置
{"type":"config","config":{ /* 合并后全量 */ }}
```

- **config 永不落库**（决断 #8）：数据库中没有会话信息，只有永久数据。config 只活在连接会话的内存里，断连即丢弃；设置的持久化由**客户端自己**负责（前端本地保存、每次 hello 重新同步），服务端不存、不跨设备同步 config。
- **与永久数据的边界**：以下不是 config、是永久数据，落库保存——预置词（上级镜像表/本级表/合并视图）、用户词、关联热度、黑名单、App 策略与 last_mode（`app_states`）、全局默认 App 策略（管理页面设置，存 `meta`）、密码哈希、预置版本号。判断标准：重启服务端后仍应存在的才落库；只对当前连接有意义的（config、token、commit 历史、组合状态、链状态）一律内存。
- **多前端互不干扰**：每连接独立会话 config（Emacs 用微软双拼、普通窗口用小鹤可并存）；config.update 只改本会话，广播仅供其它前端参考采纳。
- 键位以**动作名**为键，默认 Ctrl+F/B/N/P；Vim 风格 C-h/l/j/k（必须带控制键，裸字母归编码——已确认）。只捕获已绑定键，其余透传宿主。
- 前端离线兜底：连不上时用本地保存的 config 做英文直通/本地降级，连上后以 hello.ok 回包为准。

#### 1.5.3 开放可扩展与预留配置清单

config 是开放 JSON 对象 + `schemaVersion`：服务端对未知字段**保留透传**（存会话内存、广播带回，永不落库），不校验不丢弃，前端可先行实验新设置、服务端后补语义。已知字段服务端校验类型，非法值回 `error{bad_request}` 并指出字段。

预留清单（默认值 / 生效侧）：

| 字段 | 默认 | 生效侧 | 说明 |
|---|---|---|---|
| `scheme` / `shuangpinMap` | microsoft-shuangpin / null | 服务端解码 | 编码方案与自定义双拼映射 |
| `fuzzy` + `fuzzyRules` | false / [] | 服务端解码 | 模糊音（zh/z、n/l、en/eng 等逐项） |
| `traditional` | false | 服务端展示 | 简繁转换（OpenCC 显示层） |
| `candidateSort` | "freq" | 服务端排序 | freq / recent / fixed（固定首选） |
| `userWordWeight` | 1.0 | 服务端排序 | 用户词加权系数 |
| `sentenceMode` / `llm` | false / false | 服务端 | 整句组合会话开关（§1.4.2，默认关，决断 #13）、LLM 重排开关（v2） |
| `punctuation` + `punctuationMap` | fullwidth / 内置表 | 前端 | 标点全半角与映射表下发 |
| `keybindings` | Ctrl+F/B/N/P… | 前端 | 快捷键全表（动作→键） |
| `toggleChineseMode` | "key" | 前端 | 中英切换方式（键/Shift 单击等） |
| `tempEnglish` / `capsLockBehavior` | true / "english" | 前端 | 临时英文（回车上屏编码）、大写锁定行为 |
| `skin` | null | 前端展示 | 皮肤/候选条样式下发（普通窗口前端用） |
| `pageSize` / `candidateLayout` | 5 / "horizontal" | 前端+分页 | 每页数、横竖排 |
| `mixed` | null | 服务端解码 | 混输方案组合（v2） |
| `contextHistory` | `{enabled:true,maxItems:50,maxChars:512,idleClearMs:60000}` | 服务端 | commit 历史保存开关、上限与空闲清空时长（§1.4/§1.4.1）；关闭即清空。原 `ttlMs`（30 分钟）已由 `idleClearMs`（60 秒无 query/composition 活动）替代 |
| ~~`contextDefaultCount`~~ | — | — | 已作废（决断 #11）：联动范围按句内全保留 + 推断规则，不按固定条数；字段保留透传、服务端忽略 |
| `contextAuto` | true（决断 #15） | 前端+服务端 | 连续输入链自动 context 开关（§1.4.3）；关则回落手动联动 |
| `contextKeepSentences` | 0 | 服务端 | 句完后保留几句降权联动（§1.4.3，决断 #16）；0=新句清空 |
| `sentenceBoundary` | "。？！…；\n" | 服务端 | 句完标点集（§1.4.3）；逗号顿号冒号默认不完句 |
| `surroundingBeforeMax` | 64 | 前端 | 光标前文本最多取字数（§1.4.3）；0=不取 |
| `englishCompletion` | true | 服务端+前端 | 英文模式英文词库前缀补全开关（§1.2.1） |
| `appStateTracking` | true | 前端+服务端 | 记录每 App 策略与上次中英状态（§1.2.1）；关则不记录、按全局默认 |
| `appDefaultPolicy` | "english" | 服务端 | 新 App 默认策略：english / chinese / remember（§1.2.1，决断 #20）；管理页面设置的值属永久数据落库，config 中出现时仅作会话覆盖 |
| `commitUndoWindowMs` | 2000 | 前端+服务端 | 上屏后删词触发 `commit.undo` 的窗口（§1.4.5，决断 #23）；0=关闭自动 undo |
| `commitUndoPartialDelete` | "ignore" | 前端 | 部分删除/改字处理（§1.4.5，决断 #24）：ignore=不触发 undo、仅失效 context 引用；recommit=占位 |

### 1.6 心跳与重连

- 应用层心跳：前端每 25 秒发 `{"type":"ping","seq":n}`，服务端回 `{"type":"pong","seq":n}`；60 秒无 pong 视为断连。WebSocket 协议层 ping/pong 可并行，应用层为准（Emacs websocket.el 对协议层支持不一）。
- 断连行为：前端立即英文直通（打字不能断）并提示用户连接已断开（决断 #3），后台指数退避重连（1s→2s→5s→上限 30s），重连先试 token；重连成功后若组合串还在，自动重发 query 恢复候选。
- 服务端重启：token 只存内存（决断 #3），重启后全部失效，客户端重连须重新用密码鉴权（前端本地存了密码可自动完成；没存则提示用户输入，用户也能由此察觉本地服务器刚重启/曾停止）。

### 1.7 错误

```jsonc
{"type":"error","seq":42,"code":"unauthorized","message":"未鉴权"}
```

错误码词表（定稿，`message` 给人看、`code` 给程序判断）：

| code | 含义 | 前端动作 |
|---|---|---|
| `unauthorized` | 未 hello 或 token/密码无效（含服务端重启后 token 失效） | 重新 hello 并用密码鉴权 |
| `protocol_unsupported` | 协议主版本不支持 | 提示升级，关连接 |
| `bad_request` | JSON 坏/字段缺失/类型错 | 记日志，丢弃该请求 |
| `unknown_type` | 未知消息类型 | 忽略（向前兼容） |
| `rate_limited` | 鉴权失败锁定中 | 等 `retryAfterMs` 后重试 |
| `internal` | 服务端内部错误 | 英文直通兜底，稍后重试 |

### 1.8 v2 预留（只占位，不实现）

| 消息 | 用途 |
|---|---|
| `candidates.rerank` | 小模型异步重排回填：同 `seq`、新顺序，前端若已选词/已换组合则丢弃 |
| `sentence`（query 的 `mode:"sentence"`） | 整句候选，`type:"sentence"` 混排在候选首位 |
| `correction` | 纠错建议（多打/漏打字母的近似匹配，降权排后） |
| `word.add` / `word.delete` | 手动加词/删词，语义见 §1.4.4（关联断开/黑名单/用户词删除） |

`commit.undo`、`word.add`/`word.delete` 已分别提升为 §1.4.5、§1.4.4 的正式定义，不再是 v2 预留。`sync.trigger`/`sync.status` 按决断 #5 提前实现：前端（如 Emacs `M-x ime-sync`）触发本地服务器手动拉取预置词并查看结果，同步本体在本地服务器（§2），消息形状实现时按本节占位定稿。能力声明对应加 `rerank`、`sentence`、`correction`、`composition`（§1.4.2 整句组合会话，sentenceMode 开且声明才启用）；旧前端不声明，服务端不发。

### 1.9 多客户端并发

- 每连接独立会话（鉴权状态、client 信息、基线能力、当前 App 与实际能力、commit 历史）；`seq`、`commitId` 各连接独立计数/命名空间，互不影响、不可跨会话引用（跨会话用 text 直传兜底）。
- 学习对所有连接生效；config 只存各会话内存（决断 #8），广播仅供其它前端参考采纳、不强制覆盖；候选不广播、commit 历史不广播；App 策略（永久数据）变更对所有连接生效，但当前 App 状态不跨会话共享。
- 同一 deviceId 多连接（如 Emacs 两个 frame）允许，不互踢。

## 2. 同步规格（决断 #1、#6、#22 及 10:00 补充决断）

### 2.1 原则

- 手动触发，不用实时。本地由用户触发拉取（命令/设置页，或前端 `M-x ime-sync`，决断 #5）；远程拉上级可手动或定时。
- **只同步永久内容，且只有预置一条下行通道**（决断 #22）：预置词（编码+词+频次）与预置关联从上级逐级向下流；用户词、用户关联热度、黑名单、App 状态、config 一律不上行、不跨级同步。本地可配置多个远程，分别保存、互不覆盖（10:21，§2.3）。
- 本地用户词只做**备份/导入**（文件级全量覆盖，§2.7），没有同步通道。
- 备份只备业务信息，恢复全量覆盖。
- 数据库只存永久数据；会话信息（config、token、commit 历史、组合/链状态）只存内存（决断 #3、#8）。

以下数据是本地会话内存数据，**不进任何同步通道、不备份、不落库**：

- config、token
- commit 历史、query context（§1.4.1）
- 整句组合状态（§1.4.2）
- 连续输入链状态与周围文本（§1.4.3）

### 2.2 两种服务形态：本地服务器与远程服务器（完全分开）

**本地服务器与远程服务器是两种不同的服务形态、两套不同的逻辑，不是同一逻辑换个角色开关的简单理解**（2026-12-17 10:00 Lenic 补充决断）。即使实现上同属一个代码库，也必须按两种服务形态分别定义职责边界，互不越界：

| | 本地服务器 | 远程服务器 |
|---|---|---|
| 部署位置 | 用户本机（回环） | 自托管服务器（决断 #6），可多级 |
| 服务对象 | 本机前端（Emacs/普通窗口/Chrome） | 下级远程服务器与本地服务器（只供预置词拉取） |
| 核心逻辑 | 输入热路径：鉴权、query/commit、学习、上下文、整句、App 策略 | 预置词维护与分发：本级编辑、上级拉取、双表合并、版本发布 |
| 词库职责 | 保存拉取到的预置合并视图供查询；用户词/关联/黑名单只在本地 | 维护本级预置表 + 上级镜像表，合并后向下分发 |
| 管理界面 | 本地管理页面，只管本地（App 策略等） | 远程自身的管理（编辑/备份/导入本级预置），只在远程自身进行 |
| 对另一方的权限 | **不编辑远程、没有页面查看远程**；对远程只有「拉取预置词」一个客户端动作 | 不感知、不管理任何本地服务器的用户词与状态 |

- 本地管理页面**不含远程管理入口**：不能在本地查看、编辑远程的预置词或设置；远程的编辑/管理只在远程自身完成（其管理 API/页面，§2.6）。
- 本地服务器对远程的唯一交互：手动触发时按 §2.6 API 拉取预置词增量/全量并应用到本地镜像；拉取失败不影响打字路径。
- 远程服务器多级：每一级远程对上级是拉取方（拉上级合并视图存入自己的上级镜像表），对下级是分发方（分发自己的合并视图）；但这不改变其「远程形态」逻辑，与本地形态仍是两套。
- 形态判定在部署时定死（本地形态 / 远程形态两个入口），运行期不切换、不混跑：本地形态不开放预置分发 API，远程形态不提供输入法 WS 热路径。

```
上级远程 ──预置合并视图（只向下）──▶ 下级远程 ──预置合并视图──▶ 本地服务器 ──WS──▶ 前端
                                        ▲                        │
                          本级编辑/备份/导入（只在远程自身）      └─ 用户词只备份/导入（文件），不上行
```

**远程形态选型（决断 #6）：自托管。** 远程服务器用与本地相同的 Node 技术栈自托管部署（两种服务形态、同一代码库），不采用 Cloudflare。判断依据：

- Cloudflare Workers 免费版 CPU 时间上限 10ms，首次同步/合并几十 MB 词库的计算量远超此限；付费版虽可放宽，仍要为平台限制绕弯。
- 词库存储量大（预置整表+变更历史可达百 MB 级），D1 等托管存储的单库/单行限制与计费模型不适合这种大表整表覆盖与增量应用。
- 同步拉取数据量大时，平台的请求时长/响应大小限制会让全量拉取超时或被截断。
- 自托管与本地共用表结构与合并逻辑，多级天然成立，数据量多大都不受平台限制。将来确需公网常驻又不想维护服务器时，再重新评估托管方案。

### 2.3 预置词库与预置关联：双表合并 + 多来源 + SVN 式版本增量（决断 #1、10:21）

预置内容两部分、同一版本链：预置词（编码+词+频次，频次归一化 0–100，
无频次冷启动排序无依据）与预置关联（`(prev → next)` 一条记录 + 热度 0–100，
prev 索引查后置、next 索引查前置，双向可查）。

每一级远程维护两张预置表，共同构成提供给下游的预置词：

- **上级镜像表**（`preset_upstream_words`）：从上级拉取的预置词，**与上级的合并视图完全一致**，本级不修改它；上级更新时整表/增量同步进来。
- **本级表**（`preset_own_words`）：与上级表完全相同的一套结构，只在本级修改（本级编辑/备份/导入的预置词，如公司术语）；**上级修改不影响本级表**。
- **合并视图**（`preset_words` / `preset_associations` 物化表）：下游获取时按两表条目的**更新时间升序覆盖**——时间靠后的内容覆盖靠前的；两表共同维护一份提供给下游的预置内容。词的删除以墓碑条目参与覆盖（靠后的墓碑删掉靠前的词，靠后的新增可复活靠前的墓碑）；关联以热度 0 表示断开、同样参与覆盖。时间相同（同毫秒）时本级表条目后应用（确定性兜底）。词与关联各有上级镜像/本级两表，规则相同。
- 本地服务器无本级编辑职责（§2.2），合并视图即其查询词库与预置关联。

**本地多远程（10:21）**

- 本地可配置多个远程服务器（`preset_sources`）；每个远程的词与关联拉到本地后存入该来源自己的镜像命名空间（`source_id` 区分），**分别保存、互不覆盖**；停用/移除某来源只重算合并视图。
- 多来源合并视图：同一词条多来源都有时频次各自归一化 0–100 后取最大值，某来源墓碑只撤该来源贡献；同一对关联多来源都有时热度归一化到同一量纲（0–100）后**取最大值并封顶 100**，不简单相加；来源优先级只作同值兜底。
- 远程拉上级仍是单上级双表合并；多来源只发生在本地汇聚多个远程这一层。本地对每远程各记已同步版本。

**版本规则**

- 提供给下游的版本号由**当前服务维护、与词库来源无关**：合并视图发生任何变化——本级预置词更新，或上级同步导致合并结果变化——版本号 +1，并把合并 diff 记入下游变更链（`preset_changes`）。下级只认这个版本号做增量拉取，不关心变化来自哪张表。
- 版本号单调递增；`meta.preset_version` 是本级合并视图当前版本，已同步的上级/各远程版本记在 `preset_sources.synced_version`，`meta.reset_version` 是最近一次移除历史的重置版本。
- 每条下游变更记录带 `kind ∈ {word, association}`，词与关联同一版本链：词 `(version, op, text, pinyin, freq, layer, updated_at)`，关联 `(version, op, prev_text, prev_pinyin, next_text, next_pinyin, heat, updated_at)`（heat=0 即断开）；`op ∈ {add, modify, delete}`；词条身份 = `(text, pinyin)`（多音字同词不同音是不同词条），关联身份 = `(prev, next)` 两端 `(text,pinyin)`。
- 拉取流程（本地拉远程、远程拉上级，同一套）：拉取方报已同步版本 → 提供方比对：相同=无更新；拉取方版本 ≥ `reset_version` → 返回 `(拉取方版本, 最新版本]` 全部变更，拉取方**单事务**按 version 升序应用到上级镜像表、重算合并视图，成功后更新已同步版本，失败回滚保持旧版下次重来；拉取方版本 < `reset_version` → 增量链已断，返回全量整表，拉取方整表覆盖镜像表后更新版本。
- 热词更新 = 在某一级本级表编辑一批词，合并视图变化、该级版本号 +1，下级下次拉取即得；无特殊通道。
- 移除历史（远程管理操作，只在远程自身）：把当前合并视图物化为基线、清空下游变更记录、`reset_version = preset_version`（版本号继续往上，不回退，避免下级误判无更新）。之后新变更从 `preset_version+1` 继续。

### 2.4 用户词：只存本地，只备份/导入（决断 #22）

- 用户词、关联热度、黑名单只存在本地服务器，**不上行远程、没有同步通道、没有接收开关**。早期「用户词上行 + 接收开关 + 上行加密」口径全部作废（决断 #4 因此无对象、作废）。
- 换设备/迁移靠**备份/导入**：导出用户词备份文件（业务信息，含关联热度与黑名单，§2.7），在新设备导入全量覆盖。
- 每条用户词：`(text, pinyin, freq, updated_at, device_id, deleted)`，身份 `(text,pinyin)`；删除靠墓碑 `deleted=1`，随备份/导入传播，不物理删（导入全量覆盖后墓碑仍保留，防止旧备份再导入时复活已删词）。
- 频次冲突口径（决断 #2 采用 LWW）：仅当导入以合并方式进行（非默认的全量覆盖）或将来出现多来源合并时，冲突按 `updated_at` last-write-wins 整条胜出、相同比 `device_id` 字典序；不做频次相加。默认导入仍是全量覆盖、不比新旧（§2.7）。
- App 状态（`app_states`）与 config 同样永不同步：App 状态只存本地永久数据，config 只存会话内存（决断 #8、#22）。

### 2.5 SQLite 表结构（定稿；只存永久数据）

单文件 `ime.db`（WAL），取代 v1 的 dict.db+user.db 双文件（迁移见 §3）。**无 tokens 表、无 settings 表**——token 与 config 只存内存（决断 #3、#8）。

```sql
CREATE TABLE preset_sources(          -- 本地配置的远程来源（多远程分别保存，10:21）
  source_id TEXT PRIMARY KEY, name TEXT, url TEXT NOT NULL,
  credential_ref TEXT,                -- 凭据引用；密码只存本地配置不进备份
  enabled INTEGER NOT NULL DEFAULT 1, priority INTEGER NOT NULL DEFAULT 0,
  synced_version INTEGER NOT NULL DEFAULT 0, reset_version INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL);

CREATE TABLE preset_upstream_words(   -- 镜像表：远程=上级镜像；本地=每远程一份（source_id 区分）
  source_id TEXT NOT NULL,            -- 远程形态固定 'upstream'；本地为 preset_sources.source_id
  text TEXT NOT NULL, pinyin TEXT NOT NULL, pinyin_seg TEXT, initials TEXT,
  freq REAL NOT NULL, layer TEXT NOT NULL,   -- char/base/ext/domain/en/emoji；freq 归一化 0–100
  updated_at INTEGER NOT NULL,                -- 条目更新时间（合并覆盖排序依据）
  deleted INTEGER NOT NULL DEFAULT 0,         -- 墓碑参与覆盖
  PRIMARY KEY(source_id, text, pinyin));

CREATE TABLE preset_own_words(        -- 本级表：只在本级修改（仅远程形态有编辑职责）
  text TEXT NOT NULL, pinyin TEXT NOT NULL, pinyin_seg TEXT, initials TEXT,
  freq REAL NOT NULL, layer TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(text, pinyin));

CREATE TABLE preset_words(            -- 合并视图（物化）：两表按 updated_at 升序覆盖的结果
  text TEXT NOT NULL, pinyin TEXT NOT NULL, pinyin_seg TEXT, initials TEXT,
  freq REAL NOT NULL, layer TEXT NOT NULL,
  version INTEGER NOT NULL,                  -- 最后修改它的下游版本
  PRIMARY KEY(text, pinyin));
CREATE INDEX idx_preset_pinyin ON preset_words(pinyin);
CREATE INDEX idx_preset_initials ON preset_words(initials);

CREATE TABLE preset_upstream_associations(  -- 预置关联镜像（每来源一份，10:21）
  source_id TEXT NOT NULL,
  prev_text TEXT NOT NULL, prev_pinyin TEXT NOT NULL,
  next_text TEXT NOT NULL, next_pinyin TEXT NOT NULL,
  heat REAL NOT NULL DEFAULT 0,       -- 0–100；0=断开，参与覆盖
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(source_id, prev_text, prev_pinyin, next_text, next_pinyin));

CREATE TABLE preset_own_associations(       -- 本级预置关联（仅远程形态有编辑职责）
  prev_text TEXT NOT NULL, prev_pinyin TEXT NOT NULL,
  next_text TEXT NOT NULL, next_pinyin TEXT NOT NULL,
  heat REAL NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL,
  PRIMARY KEY(prev_text, prev_pinyin, next_text, next_pinyin));

CREATE TABLE preset_associations(     -- 预置关联合并视图（物化）：多来源归一化取最大值封顶 100
  prev_text TEXT NOT NULL, prev_pinyin TEXT NOT NULL,
  next_text TEXT NOT NULL, next_pinyin TEXT NOT NULL,
  heat REAL NOT NULL,
  PRIMARY KEY(prev_text, prev_pinyin, next_text, next_pinyin));
CREATE INDEX idx_preset_assoc_prev ON preset_associations(prev_pinyin, prev_text);
CREATE INDEX idx_preset_assoc_next ON preset_associations(next_pinyin, next_text);
-- 一条记录双向可查：prev 索引查后置关联，next 索引查前置关联

CREATE TABLE preset_changes(          -- 下游变更链（仅远程形态需要；本地可不建）；词与关联同链
  version INTEGER NOT NULL, op TEXT NOT NULL,  -- add/modify/delete
  kind TEXT NOT NULL DEFAULT 'word',  -- word / association
  text TEXT NOT NULL, pinyin TEXT NOT NULL, freq REAL, layer TEXT,
  prev_text TEXT, prev_pinyin TEXT, heat REAL,  -- kind=association 时 text/pinyin 为 next 词
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(version, kind, text, pinyin));

-- codes 形码表已作废：五笔不支持（2026-12-17 10:22 决断），不建表、不预留。

CREATE TABLE user_words(
  text TEXT NOT NULL, pinyin TEXT NOT NULL, freq REAL NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL, device_id TEXT NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(text, pinyin));
CREATE INDEX idx_user_pinyin ON user_words(pinyin);

CREATE TABLE associations(            -- 用户关联，见 §1.4.4；只存本地，随备份/导入
  prev_text TEXT NOT NULL, prev_pinyin TEXT NOT NULL,
  next_text TEXT NOT NULL, next_pinyin TEXT NOT NULL,
  heat REAL NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL, device_id TEXT NOT NULL,
  PRIMARY KEY(prev_text, prev_pinyin, next_text, next_pinyin));
CREATE INDEX idx_assoc_prev ON associations(prev_pinyin, prev_text);

CREATE TABLE blacklist(               -- 见 §1.4.4；只存本地，随备份/导入
  text TEXT NOT NULL, pinyin TEXT NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  device_id TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(text, pinyin));

CREATE TABLE app_states(              -- 见 §1.2.1；永久数据，只存本地，永不同步
  app_id TEXT PRIMARY KEY,            -- emacs / chrome:<域名> / macos:<bundleId>[:tty:<tty>]
  display_name TEXT,
  policy TEXT NOT NULL DEFAULT 'english',  -- english / chinese / remember
  last_mode TEXT,                     -- zh / en；remember 策略恢复用，首次为空按中文
  updated_at INTEGER NOT NULL, device_id TEXT, deleted INTEGER NOT NULL DEFAULT 0);

CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT);
-- meta 键：preset_version（合并视图版本）、reset_version、device_id、
--        password_hash、app_default_policy、schema_version
-- 每远程已同步版本在 preset_sources.synced_version（多远程，10:21）
-- 无 tokens 表（token 只存内存，决断 #3）；无 settings 表（config 永不落库，决断 #8）
```

### 2.6 同步 HTTP API（只有预置拉取 + 远程自身管理）

基址为远程服务器地址；JSON；鉴权 `Authorization: Bearer <远程密码>`（远程独立设密码，单密码体系）。大响应（全量整表）支持 gzip。**没有用户词接口**——用户词不上行（决断 #22）。

| 接口 | 谁调用 | 说明 |
|---|---|---|
| `GET /sync/meta` | 下级/本地 | `{presetVersion, resetVersion, serverTime}`，拉取第一步先探 |
| `GET /sync/preset?since=<已同步版本>` | 下级/本地 | 增量：`{fromVersion,toVersion,resetVersion,changes:[{version,op,kind,text,pinyin,freq,layer,prevText,prevPinyin,heat,updatedAt}]}`（kind=word/association，词与关联同链）；需全量时回 `{full:true,toVersion,resetVersion,words:[...],associations:[...]}`。返回的是提供方**合并视图**的变更 |
| `POST /admin/preset/publish` | 远程自身管理 | 提交一批词/关联 add/modify/delete 写入**本级表**（关联 heat=0 即断开）；合并视图变化则版本号 +1（热词/公司词派发入口）。只在远程自身调用，本地无此入口 |
| `POST /admin/preset/compact` | 远程自身管理 | 移除历史（§2.3） |
| `GET /backup/preset` / `POST /backup/preset` | 远程自身管理 | 本级预置备份/导入：含本级词表与本级预置关联业务信息，**不含版本号/变更历史**；导入全量覆盖本级表后重算合并视图、版本号 +1 |
| `GET /backup/user` / `POST /backup/user` | 本地自身 | 用户词备份/导入（本地形态接口）：含用户词、关联热度、黑名单业务信息；导入全量覆盖（§2.7）。不经远程 |

- 拉取一次的完整时序（本地手动触发，对全部已配置远程逐个执行）：每来源 `GET /sync/meta` → 比版本 → `GET /sync/preset?since=` → 单事务应用到该来源镜像命名空间（词+关联）→ 重算多来源合并视图 → 更新该来源 `synced_version`；单来源失败不影响其他来源。远程拉上级同理，另在合并视图变化时推进自身 `preset_version` 并记下游变更链。
- 任一步失败：已应用事务不回滚（版本已推进是事实），未完成则版本不推进，下次拉取重跑幂等。
- 本地形态不开放 `/sync/*` 与 `/admin/*` 分发/管理接口（§2.2 两种形态边界）；其管理页面只管本地（App 策略、用户词备份/导入），不含远程查看/编辑入口。

### 2.7 备份与恢复

- 两类备份独立：本级预置备份（远程自身）、用户词备份（本地自身）；格式 JSON Lines（一行一条）或 SQLite 导出，字段只含业务信息，不含版本号/变更历史/App 状态/config。
- 恢复/导入只有全量覆盖一种语义，不考虑备份比现行数据古老的问题（Lenic 原文）。导入是管理操作，需二次确认，导入前自动留一份当前数据快照防手滑（工程兜底，不改语义）。
- 预置导入只覆盖本级表，上级镜像表不受影响；导入后重算合并视图、版本号 +1，下级下次拉取增量即得。

## 3. 与 v1 现状差异清单

### 3.1 已实现且符合规格

- WebSocket + JSON 一帧一条；hello 单密码鉴权、scrypt 哈希存储；query/candidates 带 `seq`、分页、`hasMore`；commit 学习；ping/pong；多连接并发（每连接独立 authed 状态）；单字母规则；断连英文直通（Emacs 前端）。

### 3.2 要改的（按优先级）

| # | 现状 | 规格 | 改动量 |
|---|---|---|---|
| 1 | hello 只带 password，回 `version:1` | 带 protocol/client/capabilities，hello.ok 带 token（仅内存）、能力集、preset/reset 版本 | 服务端+前端各一处 |
| 2 | token 发了但不存不校验，重连仍要密码 | token 只存服务端内存并校验（决断 #3，永不落库）；服务端重启 token 全失效、重连重新密码鉴权；前端断开须提示用户 | 服务端小改，前端存 token + 断开提示 |
| 3 | 候选字段 `word/layer` | `text/source/type/freq`（过渡期双发 `word`+`text`，前端切完删 `word`） | 服务端映射一处，前端读字段 |
| 4 | config 写死在服务端代码，键位名 `left/right/down/up` 且 left=C-f 与语义反着 | config 按会话存内存、永不落库（决断 #8），动作名 `next/prev/pageNext/pagePrev`，config.update 增量 + 内存广播参考采纳；设置持久化归客户端 | 服务端中改，前端按 config 绑键并本地保存设置（现写死 C-f/b/n/p） |
| 5 | error 只有 message | 加 `code` 词表 | 小改 |
| 6 | 无心跳定时、无自动重连（断开只提示） | 25s ping、退避重连、组合恢复；断开明确提示用户（决断 #3） | 前端小改 |
| 7 | dict.db（只读）+ user.db 双文件，user_words 无 device_id | 合并 ime.db + §2.5 表结构（无 tokens/settings 表；预置双表+合并视图） | 迁移脚本 |
| 8 | 无同步、无远程形态 | §2 全套：本地/远程两种服务形态分开实现（同代码库、职责边界见 §2.2，非角色开关）；远程自托管（决断 #6）；只有预置拉取下行，用户词只备份/导入（决断 #22）；本地无远程查看/编辑入口 | 新模块，最大块 |
| 9 | query 不带 scheme/context，commit 不带 code/source/commitId | 补字段；context 联动见 #13 | 小改 |
| 10 | 鉴权失败无限速 | 5 次锁定退避 | 服务端小改 |
| 11 | 只支持微软双拼，scheme 写死 | 架构上预留全拼/双拼方案表按会话 config 分派解码（config 字段、解码分派接口）；各方案实现排期靠后、顺序另定，非第一时间交付；五笔不支持（10:22 决断），不预留 | 先做解码分派骨架；全拼/其他双拼实现后续分批 |
| 12 | config 写死服务端、hello 不带设置 | hello 同步完整 config、config.update 增量、开放字段透传；config 只存会话内存永不落库（决断 #8） | 服务端会话层 + 前端 hello 带 config 并本地保存设置 |
| 13 | commit 无 id、服务端不存历史、query 无 context（旧占位 prevText 作废） | commitId（客户端生成）+ 会话 commit 历史（上限 50 条/512 字、清空规则、config 开关）+ query context 联动排序与空 code 联想（§1.4.1） | 服务端历史存储+排序加分，前端维护联动集合；可分两步：先存历史+id 引用解析（排序暂不加分），再接共现/LM 打分 |
| 14 | 无整句组合，只有单段 query | 整句组合会话 composition.*（§1.4.2）：服务端维护 rawCode/segments/locked/光标段，select 锁定触发未锁定段重解码，部分上屏保留尾部；sentenceMode 默认关、能力声明 composition 才启用 | 服务端新模块（切分+解码+状态机，最大块之一）；前端两层候选条+段光标。可分步：先整句预览+整句上屏，再段锁定重解码，最后部分上屏 |
| 15 | 无链概念，context 只能手动逐条指定 | 连续输入链 chainId + 句子边界 + 未完句句内全保留自动 context + 逗号降权 + 删除/左右移动推断、上下/鼠标移动降权参考（决断 #11，§1.4.1/§1.4.3）；能力声明 cursorTracking 分前端降级；周围文本为另一套逻辑、不混用 | 前端监视光标/焦点/删除键（Emacs 先行、Chrome 次之、macOS 推断型最后）；服务端链状态+自动组装+推断。可分步：先 Emacs 链+自动 context，再推断规则，最后 macOS/Chrome |
| 16 | commit 只给单字/单词频次 +1，无关联学习、无删词/黑名单 | 关联热度 bigram（链内相邻 commit/整句相邻段学习、排序加分）+ 删词三语义 + 黑名单查询时过滤 + word.add/delete（§1.4.4） | 服务端学习/排序/过滤 + 两张新表；前端删词入口。可分步：先黑名单+删词，再关联学习 |
| 17 | capabilities 连接时定死、无 App 概念、英文模式无补全 | hello 基线能力 + capabilities.update 按 App/焦点上报实际能力与标识（收到即清空 commit 历史并断链，§1.4.1）、每 App 中英策略（默认英文/固定中文/记录上次）+ 本地管理页面（只管本地）+ 英文词库补全（§1.2.1）；标识粒度：Emacs 整体一个、终端按 tty、其余 bundleId/域名（决断 #21） | 服务端 app_states 表+策略解析+本地管理页面；前端焦点监视与模式切换。Emacs 先行、Chrome 次之、macOS 标识/tty 获取需逐 App 实测 |
| 18 | 无 commit.undo，误选上屏即学习、无法撤回 | **必做**（17:20 提前）：上屏后 2 秒内删词发 `commit.undo`，服务端回滚本次频次/关联增量并失效历史；能力分级 `commitUndo: full/partial/none` 随 hello/capabilities.update 上报（§1.4.5） | 服务端学习增量快照+回滚（小改）；前端记录上屏范围并监视删除。Emacs full 先行、Chrome 普通控件 full、macOS partial 只做退格推断且需逐 App 实测 |
| 19 | 无手动拉取入口 | 前端触发手动拉取预置（`sync.trigger`/`sync.status`，Emacs `M-x ime-sync`，决断 #5）；只拉预置、不上传任何用户数据（决断 #22） | 服务端拉取模块（随 #8）+ 前端命令 |

### 3.3 迁移步骤

1. 服务端先行双发：candidates 同时给 `text` 与 `word`、hello 兼容旧格式（无 protocol 视为 1、无 capabilities 视为只有 candidates），旧 Emacs 前端不断。
2. 前端升级到新 hello/config/字段/重连后，服务端删双发与旧兼容。
3. 数据迁移脚本：dict.db → preset_upstream_words 并物化 preset_words（version=1、meta.preset_version=1、reset_version=1，内置来源 preset_sources.synced_version=1），user.db → user_words（device_id 填本机、updated_at 缺失填迁移时刻），生成 ime.db 后切换，旧文件留备份。
4. 同步模块最后上：先本地手动拉取对一个自托管远程跑通预置增量/全量，再谈多级双表合并；用户词只验证备份/导入，不做上行。

## 4. 非目标（本规格不管）

本规格不管以下事项：

- 词库选型细节
- 全拼/其他双拼的具体实现排期（五笔不支持，§7 #7 已决断）
- 排序权重
- 整句/纠错/模型实现
- macOS 薄壳与 Chrome 插件实现细节
- 皮肤

协议与架构只给它们留位（§1.8、§1.5.1），不要求第一时间实现。

## 5. 安全小结

- 本地默认只绑回环；远程监听/同步一律 TLS。
- 密码只存 scrypt 哈希落库；token 只存服务端内存、永不落库，重启即失效（决断 #3）。
- config 只存会话内存、永不落库；数据库只有永久数据（决断 #8）。
- 日志默认关（内容是打的字）。
- 以下数据只存本地内存、不落库、不上行、日志不记原文，可 config 关闭
  （§1.4.1/§1.4.2/§1.4.3）：
  - commit 历史、context
  - 整句组合状态
  - 链状态、周围文本
- App 列表（`app_states`）只存本地、永不同步，本地管理页面需鉴权且不含远程管理入口，不记窗口标题/完整 URL/buffer 名（§1.2.1、§2.2）。
- 用户词、关联、黑名单永不上行远程，只随本地备份/导入文件迁移（决断 #22）；远程只向下分发预置词，本地不能查看/编辑远程。

## 6. 验收方式

### 协议

- 用脚本模拟三类前端，各跑 hello→query→commit→config.update→断连重连，
  断言字段与错误码；旧前端连新服务端不断（迁移期）。
- token/config 不落库：服务端重启后旧 token 鉴权失败、须密码重连；重启后 config 回到客户端 hello 同步值；检查 ime.db 无 tokens/settings 表（决断 #3、#8）。
- context 联动：带 id 引用 / 未知 id / text 直传 / 空 code 联想 /
  关闭历史后 id 全失效，各断言候选与 `contextUsed`。
- commit 历史清空：capabilities.update 后旧 commitId 失效、60 秒无
  query/composition 活动自动清空（滑动计时，ping 不续命）、句末标点
  commit 后当前句 context 清空、context.clear 后整表失效且 text 直传
  仍可用、断连重连后旧 id 失效，各断言 `contextUsed`。
- 整句组合：append 持续输入、回头 select 改中间段后未锁定段重解码且锁定段不变、
  部分上屏尾部保留、stateVersion 过期操作被拒并回最新 state、cancel 不学习，
  各断言 state；回车确认：光标停在中间段时回车整句上屏（未选定段取当前
  `text`、锁定段不变）、与末段空格上屏结果一致、无组合时回车透传宿主且
  不产生 composition 消息、组合中回车不向宿主透传（不多换行/误发）。
- 连续输入链与联动推断（决断 #11）：同链未完句全部 commit 自动进 context、句号/换行后新句清空、逗号后前文降权、连续删除键按次数废弃被删 commit（选词/标点后推断基准重置）、左右移动推断可用 commit、上下/鼠标移动后降权参考不断链、切 buffer/焦点丢失断链、显式 context 覆盖自动组装、contextAuto 关时完全回落手动，各断言 `contextUsed` 与候选排序。
- App 级能力与状态：切换 App 后 capabilities.update 上报实际能力且服务端按子集裁剪、
  新 App 默认英文、remember 首次中文且切回恢复上次、固定策略激活时重置、
  Emacs 任意 buffer 标识恒为 `emacs`、终端不同 tty 策略互不影响、
  query 带过期 appId 按最小能力处理、英文模式前缀补全与空格确认，
  各断言 `app.state` 与候选。
- 自学习与删词：链内相邻 commit 建关联且下次同拼音组合排序靠前、跨句不学、
  删组合词后关联归 0、删预置词后候选不再出现且预置同步后不复活、
  手工造词移出黑名单、删用户词清关联，各断言候选与 `word.ok.action`。
- commit.undo：上屏后 2 秒内退格删完/选中删除/选中覆盖各触发 undo 且频次与
  关联热度回滚到 commit 前、新建用户词被撤销删除、历史中 commitId 失效；
  超窗口删除不回滚、重复 undo 幂等、未知 commitId 忽略、部分删除不触发、
  批量 commitIds 逐个回滚，各断言 `commit.undo.ok.applied` 与候选排序；
  能力分级：`none` 前端不发、macOS partial 只认退格推断路径。

### 同步演练

- 预置拉取：增量应用、低于 reset 全量、拉取失败版本不推进且重跑幂等。
- 双表合并（决断 #1）：上级更新不改本级表、本级编辑不改上级镜像表、两表按 updated_at 升序覆盖（含墓碑复活/删除）、合并视图任何变化版本号 +1、下级只认版本号增量拉取。
- 两种形态边界（§2.2）：本地形态无 `/sync/*` 分发与远程管理入口、本地管理页面看不到远程；远程形态无输入 WS 热路径；用户词/关联/黑名单/App 状态/config 在拉取流量中零出现（不上行）。
- 备份/导入：用户词备份恢复全量覆盖、本级预置导入只覆盖本级表并推进版本号。

各留可重复脚本（方案 §11 已有此要求）。

## 7. 决断记录（2026-12-17 Lenic 全部决断）

24 项已于 2026-12-17 经决策页逐条决断：采用推荐默认 16 项、改选 7 项、暂缓 1 项。
下表为决断记录，正文相关章节已按此修订；与早期草案口径冲突处以本表为准。
其中 #22（同步模型重定）覆盖 #4、#19 的旧口径，#8（config 永不落库）与
#3（token 不落库）共同确立「数据库只有永久数据」原则。

| # | 事项 | 决断 | 落点 |
|---|---|---|---|
| 1 | 多级预置版本链合并 | **改选**：上级预置存上级镜像表、与上级完全一致、本级不修改；本级维护完全相同一套、只在本级修改、上级修改不影响本级表；下游按两表更新时间升序覆盖、共同维护一份预置词；下游版本号由当前服务维护、与词库来源无关，合并视图任何变化（含上级同步）版本号 +1，下级只认版本号增量拉取 | §2.3、§2.5 |
| 2 | 用户词频次冲突 | 采用推荐：LWW 整条胜出（仅适用于导入合并等记录合并场景；用户词无同步通道，见 #22） | §2.4 |
| 3 | token 落库与有效期 | **改选**：token 不落库、只存内存；服务端重启客户端重连重新密码鉴权；断开提示用户、自然去查本地服务器状态 | §1.2、§1.6、§2.5 |
| 4 | 用户词上行加密 | 采用推荐，但**已被 #22 覆盖作废**：用户词不上行，无上行加密/接收开关问题 | §2.1、§2.4 |
| 5 | 同步触发入口 | 采用推荐：前端加命令提前做（`M-x ime-sync`，`sync.trigger` 提前实现），触发本地手动拉取预置 | §1.8、§2.1 |
| 6 | 远程服务器形态 | **改选定稿**：自托管，不采用 Cloudflare（CPU 时间上限、大数据同步、存储量问题，依据见 §2.2）；将来公网常驻再评估。补充（10:00）：远程与本地是两种不同服务形态、两套逻辑，本地不编辑/不查看远程，远程管理只在远程自身，本地管理页面只管本地 | §2.2 |
| 7 | 五笔词库来源与默认版本 | **已决断不支持**（2026-12-17 10:22）：只做拼音输入法，删除五笔架构支持/暂缓项，codes 表等预留作废 | §1.5.1、§2.5 |
| 8 | config 持久层默认 | **改选**：config 永不落库，数据库无会话信息、只有永久数据；App 策略等永久数据仍落库，边界见 §1.5.2 | §1.5.2、§2.5 |
| 9 | commitId 谁生成 | 采用推荐：客户端生成，服务端兜底 | §1.4 |
| 10 | commit 历史上限与清空 | 采用推荐：50 条 / 512 字、只存内存，capabilities.update / 60 秒无活动 / 句末标点 / context.clear / 断连等清空 | §1.4.1 |
| 11 | query 默认联动范围 | **改选**：句内 commit 全保留、跨句号/换行断开优先；逗号顿号后前文降权参考；连续删除键按次数推断废弃 commit；左右移动光标同理推断；上下/鼠标移动只参考不强依赖（服务端不知行宽）；能拿光标附近文本的客户端是另一套逻辑、不考虑。删除推断仅连续链内、选词/标点后重置基准 | §1.4.1、§1.4.3 |
| 12 | 整句状态放哪 | 采用推荐：服务端 | §1.4.2 |
| 13 | 默认是否开整句模式 | 采用推荐：默认关，Emacs 先试 | §1.4.2、§1.5.3 |
| 14 | 部分上屏规则 | 采用推荐：空格推进、末段空格整句上屏、回车随时整句上屏，`uptoIndex` 显式部分上屏 | §1.4.2 |
| 15 | 连续输入链自动 context | 采用推荐：默认开，仅 `cursorTracking` 前端生效，手动 context 优先 | §1.4.3 |
| 16 | 句完后保留几句 context | 采用推荐：0 句 | §1.4.3 |
| 17 | 关联热度参数 | 采用推荐：增量 1、半衰期 30 天衰减、上限封顶，服务端配置 | §1.4.4 |
| 18 | 关联是否跨句学习 | 采用推荐：不跨句，断链不学 | §1.4.4 |
| 19 | 黑名单与关联是否同步 | 采用推荐，但**已被 #22 覆盖**：不同步远程，只随用户词备份/导入 | §1.4.4、§2.4 |
| 20 | 新 App 默认策略口径 | 采用推荐：新 App 默认英文；`remember` 首次中文、之后恢复上次 | §1.2.1 |
| 21 | App 标识粒度 | **改选**：Emacs 整体算一个；终端能拿到 tty 时按 tty 区分；其余 macOS bundleId、Chrome 域名 | §1.2.1 |
| 22 | 同步模型（原为 App 状态是否同步） | **改选重定，为准**：只同步永久内容；本地服务器无同步、只备份/导入用户词；本地从远程拉预置只拉覆盖不上传；远程从父级拉预置、自身编辑/备份/导入本级预置；远程向下级与本地开放预置拉取。用户词不上行，#4 作废，黑名单/关联只随备份导入，App 状态不同步 | §2 全章 |
| 23 | commit.undo 窗口 | 采用推荐：2000ms，config 可调、0 关闭 | §1.4.5 |
| 24 | 部分删除/改字处理 | 采用推荐：不触发 undo，仅失效 context 引用 | §1.4.5 |

## 8. 服务端实现建议（2026-12-16 Lenic 确认）

**核心输入管道用 RxJS 控制流程。** Lenic 2026-12-16 14:33 确认：服务端核心是事件流（按键编码、query、commit、上下文链、配置变更、心跳），用 RxJS 表达。每会话一个 Subject 进、候选流出：

- **query 竞态**：`switchMap` 取消旧请求、只认最新结果；协议层 seq 保留作保险，服务端内部不再手写过期丢弃。
- **整句组合状态**（§1.4.2）：编码追加、段锁定、光标移动、重解码用 `scan` 归约成状态流。
- **上下文链与句子边界**（§1.4.3）：commit 流按 chainId `groupBy`、句末标点 `bufferWhen` 切分、断链重置；60 秒无活动清空用活动流 `debounceTime`/`timeout` 触发（§1.4.1），capabilities.update / context.clear 作为清空事件并入同一流。
- **配置下发**（§1.5）：每会话 config 用 `BehaviorSubject` 只存内存（决断 #8，永不落库），config.update 更新本会话并可广播其它前端参考采纳。
- **LLM rerank 回填**（§1.8 预留）：词典候选流与模型结果流 `merge`，模型超时降级只出词典候选。
- **commit.undo 回滚**（§1.4.5）：undo 作为事件并入会话流，按 commitId 查学习增量快照回滚；窗口过期清理同活动流计时。

**不套流的部分**：预置拉取、双表合并、备份/导入、词库发布等请求响应式 CRUD 保持 async/await 命令式，硬套流反而绕。本地/远程两种服务形态（§2.2）共享核心库但入口与职责分开，RxJS 管道只在本地形态的输入热路径。

**调试约定**：每会话一条主管道、操作符分段命名、关键节点留日志，报错能定位到哪一段（日志口径仍守 §5：默认关、不记原文）。
