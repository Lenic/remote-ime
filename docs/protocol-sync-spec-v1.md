# 输入法协议与同步规格 v1（定稿草案）

## 文档状态

| 项目 | 内容 |
|---|---|
| 状态 | 定稿草案，待 Lenic 拍板 §7 的 24 个开放问题后冻结 |
| 定稿日期 | 2026-12-16 |
| 背景 | v1（微软双拼 + Emacs 前端 + 本地 Node 服务端）已本地调通、响应快 |
| 本文目的 | 把协议与同步具体化到可实现 |

### 修订记录（2026-12-16）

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

### 原始设计要点

Lenic 的原始设计以 `tech-proposal-v0.md` §9、§10、§15 原文为准。
本规格只做工程化落地，不改其语义；与原文冲突处以原文为准，并回改本规格。

- 手动同步，不用实时同步
- 远程服务端多级，每级可有上级
- 预置词库 SVN 式版本增量
- 移除历史后记重置版本，低于重置版本全量更新
- 用户词上行由远程接收开关控制
- 备份只备业务信息，恢复全量覆盖
- 连接单密码、无用户名
- 组合中捕获带 Ctrl 等控制键的快捷键

### 编码方案口径（14:14 决定、14:16 澄清）

- 完整功能在**架构上**支持全拼、双拼、五笔；当前已实现微软双拼。
- 全拼、其他双拼与五笔只要求架构预留（config 方案字段、解码分派、codes 表等），
  **不会在第一时间实现**，具体实现顺序另定。
- 此前所说「不做形码」是 MVP 验证时指**不做双拼的形码辅助码**，并非不支持五笔。
- 客户端设置连接时同步给服务端，后续 query 不再重复传输；config 开放可扩展。

## 目录

- §0 总则
- §1 本地协议：传输、hello 与 App 级能力/状态、query/commit、上下文联动、整句组合、连续输入链、自学习删词、commit.undo、config、心跳、错误、v2 预留、多客户端
- §2 同步规格：原则、拓扑、预置词库、用户词、表结构、HTTP API、备份恢复
- §3 与 v1 现状差异清单与迁移步骤
- §4 非目标 · §5 安全小结 · §6 验收方式
- §7 待拍板的 24 个开放问题（附推荐默认）
- §8 服务端实现建议（RxJS）

## 0. 总则

- 两条链路分开：**本地热路径**（前端 ↔ 本地 Node 服务端，WebSocket）与**同步链路**（本地服务端 ↔ 远程服务端、远程 ↔ 上级，HTTP）。前端永不直连远程。
- 服务端无组合状态：组合状态机在前端，服务端只按请求查词/排序/学习。例外是按会话保存的近期 commit 历史（§1.4.1）与当前 App/实际能力（§1.2.1），前者仅供 query 联动上下文排序，后者仅供功能裁剪与中英状态恢复，均不参与组合状态机；多前端并发仍互不干扰（历史按会话隔离）。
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
// 前端 → 服务端（二选一：password 首次/重连兜底，token 常规重连）
{"type":"hello","protocol":1,"client":{"kind":"emacs","name":"ime.el","version":"0.2.0","deviceId":"macbook-01"},
 "capabilities":["candidates","config","commit","context","cursorTracking","surroundingText"],
 "commitUndo":"full",
 "config":{ /* 完整 client config，见 §1.5；连接时同步，后续 query 不再重复传 */ },
 "password":"……"}            // 或 "token":"……"
```

- `protocol`：协议主版本整数。服务端支持范围外回 `error{code:"protocol_unsupported","supported":[1]}` 并关连接。
- `client.kind`：`emacs` | `normal`（普通窗口薄壳）| `chrome`；`deviceId`：本机稳定标识（首次生成后存本地），用于同步冲突裁决与日志，不做鉴权。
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
- `config`：客户端完整设置随 hello 一次性同步（§1.5），服务端按会话保存并据此解码；hello.ok 回服务端合并后的生效 config（持久层与会话层冲突时按 §1.5 规则），前端以回包为准校准本地。
- 鉴权：单密码、无用户名。服务端只存 scrypt 哈希（盐+哈希）。密码校验通过后发会话 token（随机 32 字节 hex），服务端存 token 哈希 + 过期时间（默认 30 天）；重连优先 token，token 失效回落密码。改密码 = 吊销全部 token。
- 防爆破：同一来源连续失败 5 次锁定 60 秒，指数退避；回环连接同样适用（防本机其它进程乱试），但阈值可放宽配置。

```jsonc
// 服务端 → 前端
{"type":"hello.ok","protocol":1,"server":{"name":"ime-server","version":"0.2.0"},
 "token":"……","tokenExpiresAt":1798000000000,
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
| Emacs | 不同 buffer / major mode 下，是否适合中文输入、能否取周围文本、是否密码/代码语境都不同 |

因此分两层：

- **基线能力**：hello 时声明，表示本前端最多能支持什么（§1.2）。
- **实际能力**：当前 App/输入框里此刻真能用的子集，焦点变化时重新检测上报；服务端只按实际能力启用功能（如自动 context、周围文本、整句），不假设 hello 声明在所有 App 都成立。

```jsonc
// 前端 → 服务端：App/焦点切换、输入框类型变化、Emacs major mode 变化时发（只在变化时发，去抖）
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

- `app.id`：稳定标识，带前端命名空间。macOS 用 bundleId（取不到时进程名兜底），Chrome 用域名（不记完整 URL/路径），Emacs 用 major mode（如 `emacs:org-mode`，默认不记 buffer 名，粒度见 §7.21）。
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

- 口径关系：**默认策略 = 英文**；只有选了 `remember` 的 App，首次才为中文，之后恢复上次。两者不冲突，是否如此定稿见 §7.20。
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
- App 列表能反映使用习惯，**只存本地、默认不同步远程**（是否同步见 §7.22）；管理页面需鉴权；不记窗口标题、完整 URL、buffer 名等超出标识粒度的数据；config `appStateTracking` 可整体关闭记录（关后不建新记录、策略一律按全局默认）。

**可行性**

- Emacs：可靠。buffer/major mode、焦点、光标都可感知，是首选验证场；「App」粒度实际是 major mode。
- Chrome：普通输入框与 contenteditable 可靠（域名、控件类型、选区可感知）；跨域 iframe 只能感知失焦，canvas 类编辑器降级为最小能力。
- macOS：依赖宿主。App 标识（bundleId）与周围文本/光标能力的获取方式和可靠性需逐 App 实测（InputMethodKit 客户端信息与各 App 实现差异），实测前按推断型降级：标识取不到时用进程名，能力一律从严（宁可少启用，不可误启用）。


### 1.3 query / candidates

```jsonc
{"type":"query","seq":42,"code":"nihk","page":0,
 "context":[{"commitId":"c-000123"},{"commitId":"c-000122","weight":0.5},
            {"text":"今天天气","weight":0.8}]}
```

- `code`：用户原始按键串（全拼/简拼/双拼码/五笔码），服务端按**会话 config 的编码方案**解码（§1.5.1），query 不再重复传 scheme/pageSize——连接时已同步。仅临时覆盖时可带 `scheme`/`pageSize`（如五笔 z 键拼音反查、临时英文），不带则用会话设置。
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
| `pinyin` | 拼音类是 | 该候选的全拼（commit 学习与去重靠它）；五笔候选可缺省，改带 `code` |
| `code` | 五笔是 | 该候选的完整编码（五笔全码/简码标识），拼音类可缺省 |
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
- `commitId`：每条 commit 的唯一标识，供后续 query 的 `context` 引用（§1.4.1）。**推荐客户端生成**（会话内单调递增即可，如 `c-<递增序号>` 或 UUID）：commit 是单向通知、前端不等待回复，客户端生成则上屏瞬间就拿到 id、可立即用于下一次 query，不依赖 commit.ok 往返；服务端生成则必须等回包才能引用，多一跳且断连重发易重复。服务端只校验会话内不重复，重复 id 以后到为准覆盖。客户端不带 commitId 时服务端代生成并在 commit.ok 回（兼容兜底，此时该 commit 只能等回包后引用）。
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
| 句末标点 commit（`。？！…；`、换行） | 当前句 | 一句话写完即清空当前句 context，新句从空 context 起步；链本身可延续到新句。保留策略走 config `contextKeepSentences`（默认 0=清空，>0 时保留最近 K 句降权，§1.4.3、§7.16） |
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

- 候选生成仍以 `code` 解码为主，context 只参与**排序与补全**，不改变候选集合的编码匹配（五笔/拼音同理）；联想预测（空 code + context）例外，候选集由 context 生成。
- 打分占位公式（权重为实现策略，可调不进协议）：

  ```
  score = baseFreq + userWordBonus + contextScore
  contextScore = Σ_i weight_i × affinity(context_i, candidate)
  ```

  `affinity` 可插拔：v1 先用词共现/搭配表（如有）或简单启发（与上文组成常见词组、重复词降权等）；后续接语言模型打分、整句解码的已确定前缀（context = 已确定部分，query = 待解码部分），接口不变。
- rerank 回填（§1.8 `candidates.rerank`）与 context 叠加：小模型可用同一 context 异步重排，同 seq 回填规则不变。
- `candidates` 回包可带 `contextUsed`（实际解析成功的项数）供前端调试/展示，不带不影响逻辑。

**客户端策略建议（不强制，写给前端实现参考）**

- 组合开始（第一个编码键）时带最近 N 个 commit（推荐默认 **N=3**，§7.11），组合中途 query 沿用同一 context，避免候选跳动；翻页同 context。
- 跨标点/段落断开：句末标点 commit 后服务端已清空当前句 context（上表），客户端联动集合同步清空（新句子不带上一句）；逗号可保留但降权。
- 切换 buffer/窗口/输入框：清空或按目标分别保存联动集合，不串话。
- 用户删改已上屏文本时 context 失效：退格删掉刚上屏的词 → 客户端从联动集合移除对应 commitId，并在 2 秒窗口内发 `commit.undo` 撤回学习与历史（§1.4.5）；大段编辑/光标跳走 → 直接不带 context 或改用 text 直传光标前文本兜底。
- 密码框/敏感输入：前端不发 commit、不带 context（宿主标记 secure 时强制）。

**隐私与同步**

- commit 历史与 context 只在本地服务端内存中，**不进同步、不上行远程、不落库**；备份不含；日志不记录原文（只记条数/长度）。
- config `contextHistory.enabled:false` 可整体关闭历史保存（此时仅 text 直传可用）；关闭后已存历史立即清空。

#### 1.4.2 整句组合会话（composition）

Lenic 2026-12-16 14:24 思路，类似 Windows XP 微软拼音整句输入：

- 可以一直输入，服务端持续根据输入生成候选。
- 用户可移动光标，回到之前已生成的候选中修改某些候选。
- 修改之后再生成候选，会更精准。

本节把整句模式定为**有状态组合会话**，是 query/commit 的超集：

- query 是单段/无状态模式。
- 整句模式在其上加服务端维护的整句状态与段级锁定。
- 开关走 config `sentenceMode`（§1.5.3，默认关，§7.13）。
- 前端须在 capabilities 声明 `composition`，服务端才接受本节消息。
- 不声明/未开时，整句消息回 `error{bad_request}` 并指出需开 sentenceMode，
  前端回落 query 模式。

**组合会话模型（状态放服务端，§7.12）**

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
- `composition.commit`：整句上屏（省略 `uptoIndex`）或**部分上屏**（上屏到 `uptoIndex` 段为止，未上屏尾部保留为新组合继续编辑，rawCode/segments 截断后回 state）。每段上屏等价一条 commit：服务端逐段做用户词学习并登记 commit 历史，`commitIds` 由前端预生成、与上屏段一一对应（缺省服务端代生成并在回包 `committed:[{commitId,text}]` 回）。部分上屏规则细节见 §7.14。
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
- 空格确认当前段并推进光标到下一段（该段 locked）；光标在末段时空格=整句上屏（或推进到句尾待回车上屏，§7.14）；C-g cancel。数字选词等价 select 当前段该候选并推进。
- **回车确认整句（Lenic 2026-12-16 17:43）**：组合激活时敲回车，无论光标在哪个分段（含回头改完前面、光标停在中间），都按当前各段选定结果整体上屏并结束 composition，不必空格逐段推进到末尾。未显式选定的段取当前已生成结果（该段 `text`，即当前首选/重解码后的结果）；已锁定段按锁定结果上屏。协议上等价于前端发 `composition.commit`（省略 `uptoIndex`，整句上屏），各段 commit/学习/历史登记语义不变；回车与末段空格等价收尾。
- 回车拦截范围：**仅组合激活时**拦截回车作整句确认；无组合时回车透传宿主（换行/发送等宿主语义不变）。英文模式不进组合，回车不拦截（临时英文的「回车上屏编码」是单段 query 模式的既有语义，与整句回车确认分开，§1.5.3 `tempEnglish`）。前端须保证拦截后不把回车再透传给宿主，避免上屏后多一个换行/误发消息。
- 一直输入：打字只 append 编码、整句预览持续更新，不强制逐词确认——XP 微软拼音手感；想改回头 Ctrl+B 移到该段换候选即可。

**与 commit context 的联动与边界**

- 整句/部分 commit 的每段都进 commit 历史，后续 query/composition 的 context 可按 commitId 联动（§1.4.1 不变）；整句上屏后其各段 commitId 连续，客户端通常整组联动或只联动末段，由客户端决定。
- **上屏后不可改**：已 commit 段不在组合状态内，光标移不回去改；改已上屏文本只能靠宿主编辑；2 秒内整段删掉可发 `commit.undo` 撤回该段学习与历史（§1.4.5），超时或改字则删掉重打。部分上屏的尾部未上屏段仍可改——这是部分上屏与整句上屏的取舍点。
- 隐私同 §1.4.1：组合状态只存本地服务端内存，不落库、不进同步、不上行；断连即丢弃（前端保留 rawCode 可重连后 replace 恢复，锁定信息丢失可接受）。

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
- **断链事件**（客户端判定，任一发生即断链）：光标移动（方向键/Home/End/搜索跳转等非输入移动）、鼠标点击移光标、切换 buffer/窗口/输入框/标签页、焦点丢失、用户删改已上屏文本（退格删到链内文本之外或大段编辑）、输入法中英切换后在别处输入。断链时客户端发 `context.reset{"chainId":旧}` 通知服务端（可省略，服务端见新 chainId 即知旧链结束；发 reset 的好处是服务端可立即释放链状态），新输入起新 chainId。
- 宁可误断、不可误连：感知不确定的前端（macOS 推断型）一旦怀疑光标动过就断链——误断只是少一点 context，误连会把无关上文喂进排序、候选明显变差。
- 服务端按会话保存链状态：chainId → 链内 commit 序列（引用 §1.4 会话历史，不另存文本副本）；链内条目随 commit 历史上限淘汰。
- **清空与断链关系**（§1.4.1 清空规则）：全量清空（`capabilities.update`、60 秒无活动、`context.clear`、断连、关历史）即断链，链状态一并释放、新输入起新 chainId；`capabilities.update` 同时是断链事件（切换 App/焦点），客户端不必再单独发 `context.reset`。
- 单纯断链（移光标/切 buffer 等发 `context.reset` 或换新 chainId）只停自动联动，不清历史：手动 context 仍可按 commitId 引用历史内条目，直到触发上表任一清空条件。客户端若判定上文整体失效，应发 `context.clear` 而非只 reset。

**句子边界与自动 context**

- 句末标点判定句完：`。？！…；` 及换行 = 一句话写完；逗号、顿号、冒号（`，、：`）不完句（分句延续）；引号/括号闭合不单独完句，跟随其前标点。标点集走 config `sentenceBoundary` 可调（§1.5.3）。
- **未完句自动联动**：链内当前未写完的句子，其全部 commit 自动作为 query/composition 的 context（权重按距离衰减，最近最高；服务端组装，客户端只带 chainId）。哪怕这些词已经 commit 上屏，只要句子没写完，就参与判断接下来输入——这是本节核心，等于把 §1.4.1 的手动指定升级为按链自动指定。
- 句完之后：句末标点 commit 触发清空当前句 context（§1.4.1 清空规则），新句独立判断、链可延续；可 config 保留最近 K 句降权联动（`contextKeepSentences` 默认 0，§7.16），适合写长段落时保持话题一致。
- 与整句模式叠加：composition.update 带 chainId 时，链内未完句已 commit 部分作句首已确定上下文参与整句解码（§1.4.2 的 context 入口不变，只是来源从手动列表换成链自动组装）；整句 commit 的各段归入当前链，句末标点上屏即触发句完判定。
- 手动 context 优先：query 同时带显式 `context` 数组与 `chainId` 时，以显式数组为准（客户端明确指定时不自动组装），chainId 仅登记链延续。
- 周围文本兜底/增强：声明 `surroundingText` 的前端可在组合开始时带 `surroundingBefore`（光标前至多 N 字，默认 64）——覆盖非本输入法输入的文本、粘贴内容、链断后重连等 commit 历史没有的上文；服务端将其与链内 commit 合并去重（以周围文本为地面真相、commit 历史补权重信息）。取不到周围文本时纯用 commit 历史（已有设计），功能不缺席、只是上文可能不全。

```jsonc
// commit 带链归属；query 只带 chainId，服务端自动组装未完句 context
{"type":"commit","seq":60,"commitId":"c-000130","chainId":"ch-0003","text":"今天","pinyin":"jintian"}
{"type":"query","seq":61,"code":"tq","page":0,"chainId":"ch-0003",
 "surroundingBefore":"我们决定今天"}        // 可选，声明 surroundingText 才带
{"type":"context.reset","chainId":"ch-0003","reason":"cursorMoved"}  // 只断链不清历史；reason: cursorMoved|focusChanged|bufferChanged|edited|manual
{"type":"context.clear","reason":"manual"}  // 清空最近 commit 列表并断链（§1.4.1）
```

**开关与隐私**

- config `contextAuto`（§1.5.3，默认开/关见 §7.15）：关则客户端不维护链、不带 chainId，完全回落 §1.4.1 手动联动；前端未声明 `cursorTracking` 时服务端忽略 chainId 自动组装（防误连）。
- 周围文本只取光标前 N 字（默认 64，config 可调；光标后文本默认不取，确需时另开开关），只进本地服务端内存参与当次排序，**不落库、不同步、不上行、日志不记原文**（同 §1.4.1）；链状态同口径。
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

**关联热度（bigram）**

- 学习触发：同一连续输入链（§1.4.3）内相邻两次 commit，或整句组合（§1.4.2）内相邻两段，
  构成一条关联 `(prev, next)`；每次出现热度增加一个增量（参数见 §7.17）。
  例：假设词库里没有「手动同步」这个整词，先后 commit「手动」「同步」
  → 关联 `(shoudong 手动 → tongbu 同步)` 热度 +增量。
  这里**不单独学习「手动同步」这个新词、不造新词条**，只记关联。
- 排序使用：下次再输入「手动同步」的拼音，query 的拼音组合能切分为
  「前词 + 后词」且 context/链内上一词命中 `prev` 时，
  `next` 候选按关联热度加分、匹配度被拉高；热度越高组合候选排名越靠前。
  这是 §1.4.1 打分中 `affinity(context_i, candidate)` 的**本地实现之一**
  （共现/搭配表的一种），后续接语言模型时接口不变、权重可调。
- 跨句不学：句末标点（§1.4.3 句子边界）两侧的相邻词不建关联（推荐默认，见 §7.18）；
  断链（移光标/切 buffer 等）同样不学，避免把无关相邻词学成搭配。
- 热度衰减与上限：占位——可按时间衰减、设上限防单条关联压死排序，
  具体增量/衰减/上限参数见 §7.17，属服务端排序策略、不进协议。

```sql
CREATE TABLE associations(            -- 关联热度（bigram），用户层数据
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
| 用户自造词（user 来源） | 从 `user_words` 删除（墓碑 `deleted=1` 传播同步，§2.4），并清除以它为 prev/next 的全部关联 |

- 黑名单词的复活：用户**再次手工造词**（`word.add` 或自造上屏同词）时，
  自动移出黑名单并写入用户词库，此后按用户词参与排序。
- 同词多音：删除/黑名单/造词都以 `(text, pinyin)` 为身份，只影响该读音条目。

**黑名单过滤（决定：查询时过滤）**

```sql
CREATE TABLE blacklist(               -- 用户层数据，随用户层同步（§7.19）
  text TEXT NOT NULL, pinyin TEXT NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  device_id TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(text, pinyin));
```

- 时机：候选生成后**第一时间过滤**——query/整句解码从词库取出候选后、
  排序分页前，剔除命中黑名单的 `(text, pinyin)`；联想预测同样过滤。
- 理由：不改预置词库，预置同步更新（§2.3）不会把已删词「复活」；
  黑名单是用户层数据，随用户层同步与备份（§2.4、§2.7），换设备一致。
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
    删除该用户词（墓碑传播同 §1.4.4 删用户词）。
  - 关联热度（§1.4.4）减去本次增量：含 `prev → 本词` 一条；
    若后续 commit 已建 `本词 → next` 且未被一并 undo，该条一并回滚
    （本词已不在文本中，关联不成立）；热度归 0 的关联行删除。
  - 为能精确回滚，服务端在会话内存中为近期 commit 保存学习增量快照
    （频次增量、关联增量、是否新建词），至少保留到 undo 窗口过期；
    快照不落库、不进同步（同 commit 历史口径）。
  - 若回滚前用户层已手动同步到远程，回滚写新 `updated_at` 版本，
    下次同步按 LWW 传播，不需特殊通道（2 秒内恰好同步是小概率事件）。
- **历史与上下文失效**：该 commitId 从会话 commit 历史移除，
  后续 context/链自动组装不再引用它（§1.4.1、§1.4.3）；
  客户端同时从本地联动集合移除。链本身不断（用户还在原地改字），
  但被删词不再作上文；重打的新词 commit 后按正常链延续。
- **不负责删宿主文本**：undo 发出时词已在宿主里被删掉，
  服务端只撤学习与历史，不回发任何删字指令，也不要求前端恢复文本。
- **窗口**：默认上屏后 **2000ms** 内删除才触发，config `commitUndoWindowMs`
  可调（§1.5.3，口径见 §7.23），0 = 关闭自动 undo。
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
- **部分删除/改字不触发**（推荐默认，§7.24）：只删掉词的一部分、或在词中间改字，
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

#### 1.5.1 编码方案（架构支持全拼/双拼/五笔；实现排期靠后）

本节定义的是协议与服务端架构需预留的完整方案空间，不代表各方案同时交付：当前已实现微软双拼；全拼、其他双拼方案与五笔先在 config 方案字段、解码分派和数据表（codes 表）层面支持，实现顺序另定、非第一时间交付。双拼的形码辅助码明确不做（与五笔作为独立编码方案的架构支持是两回事）。

| scheme | 说明 | 服务端解码 |
|---|---|---|
| `quanpin` | 全拼（含简拼/首字母）；架构支持，实现顺序另定 | 拼音索引：全拼前缀 + initials |
| `microsoft-shuangpin` / `xiaohe` / `ziranma` / `sogou` / `abc` / `ziguang` 等 | 双拼，方案表服务端内置（声母/韵母键位映射），config 只传方案名；自定义方案可传 `shuangpinMap` 覆盖；微软双拼已实现，其他方案架构支持、实现顺序另定；不做双拼形码辅助码 | 先按方案表解码为全拼音节串，再走拼音索引（v1 微软双拼已验证此路径） |
| `wubi86` / `wubi98` / `wubi06`（新世纪） | 五笔，版本字段预留三版，默认推荐 86（§7.7）；仅架构支持，实现排期靠后、非第一时间交付 | 形码索引：codes 表按 (scheme, code) 前缀查（§2.5），不经拼音 |

- 排序差异（五笔实现时适用）：拼音类按 freq + 用户词加权 + 单字母规则；五笔按**编码长度升序（简码优先）→ freq 降序**，全码精确命中排最前，`z` 键拼音反查（临时 scheme=quanpin 覆盖）为五笔惯例预留。
- 混输预留：`mixed:["wubi86","quanpin"]` 双路合并去重，v2 再做，字段先占位。

#### 1.5.2 连接时同步与变更

hello 携带完整 client config 一次性同步，服务端按**会话**保存，后续 query/commit 不再重复传输设置；hello.ok 回合并后的生效 config。

```jsonc
{"type":"hello", /* ...鉴权字段... */, "config":{
  "schemaVersion":1,
  "scheme":"microsoft-shuangpin", "pageSize":5,
  "keybindings":{"next":"C-f","prev":"C-b","pageNext":"C-n","pagePrev":"C-p",
                 "select":"SPC","cancel":"C-g","toggleChinese":"C-\\"},
  "fuzzy":false, "traditional":false, "punctuation":"fullwidth"
  /* 开放对象，未知字段保留透传，见 §1.5.3 */
}}
// 变更：增量更新，persist 决定落库同步还是仅本会话
{"type":"config.update","seq":44,"persist":true,"config":{"scheme":"wubi86"}}
// 服务端广播生效 config 给同用户其它前端（仅 persist=true 时；会话级不广播）
{"type":"config","config":{ /* 合并后全量 */ }}
```

- **两层设置**：持久层（settings 表用户层，随同步走）+ 会话层（hello/config.update persist=false，只活在本连接）。生效 = 会话层覆盖持久层覆盖默认值。
- **多前端互不干扰**：每连接独立会话 config（Emacs 用微软双拼、普通窗口用五笔可并存）；persist=true 的变更落库并广播，其它前端收到后更新其持久层基线，但不覆盖其会话层显式设置。
- **多设备**：持久层以最后同步为准（settings LWW，§2.4）；会话层永不同步、永不冲突。
- 键位以**动作名**为键，默认 Ctrl+F/B/N/P；Vim 风格 C-h/l/j/k（必须带控制键，裸字母归编码——已确认）。只捕获已绑定键，其余透传宿主。
- 前端离线兜底：连不上时用本地缓存的最后生效 config 做英文直通/本地降级，连上后以 hello.ok 回包为准。

#### 1.5.3 开放可扩展与预留配置清单

config 是开放 JSON 对象 + `schemaVersion`：服务端对未知字段**保留透传**（存会话、persist 时原样落库、广播带回），不校验不丢弃，前端可先行实验新设置、服务端后补语义。已知字段服务端校验类型，非法值回 `error{bad_request}` 并指出字段。

预留清单（默认值 / 生效侧）：

| 字段 | 默认 | 生效侧 | 说明 |
|---|---|---|---|
| `scheme` / `shuangpinMap` | microsoft-shuangpin / null | 服务端解码 | 编码方案与自定义双拼映射 |
| `fuzzy` + `fuzzyRules` | false / [] | 服务端解码 | 模糊音（zh/z、n/l、en/eng 等逐项） |
| `traditional` | false | 服务端展示 | 简繁转换（OpenCC 显示层） |
| `candidateSort` | "freq" | 服务端排序 | freq / recent / fixed（固定首选） |
| `userWordWeight` | 1.0 | 服务端排序 | 用户词加权系数 |
| `sentenceMode` / `llm` | false / false | 服务端 | 整句组合会话开关（§1.4.2，默认关 §7.13）、LLM 重排开关（v2） |
| `punctuation` + `punctuationMap` | fullwidth / 内置表 | 前端 | 标点全半角与映射表下发 |
| `keybindings` | Ctrl+F/B/N/P… | 前端 | 快捷键全表（动作→键） |
| `toggleChineseMode` | "key" | 前端 | 中英切换方式（键/Shift 单击等） |
| `tempEnglish` / `capsLockBehavior` | true / "english" | 前端 | 临时英文（回车上屏编码）、大写锁定行为 |
| `skin` | null | 前端展示 | 皮肤/候选条样式下发（普通窗口前端用） |
| `pageSize` / `candidateLayout` | 5 / "horizontal" | 前端+分页 | 每页数、横竖排 |
| `mixed` | null | 服务端解码 | 混输方案组合（v2） |
| `contextHistory` | `{enabled:true,maxItems:50,maxChars:512,idleClearMs:60000}` | 服务端 | commit 历史保存开关、上限与空闲清空时长（§1.4/§1.4.1）；关闭即清空。原 `ttlMs`（30 分钟）已由 `idleClearMs`（60 秒无 query/composition 活动）替代 |
| `contextDefaultCount` | 3 | 前端 | query 默认联动最近 commit 条数（§1.4.1 客户端策略） |
| `contextAuto` | true（§7.15） | 前端+服务端 | 连续输入链自动 context 开关（§1.4.3）；关则回落手动联动 |
| `contextKeepSentences` | 0 | 服务端 | 句完后保留几句降权联动（§1.4.3，§7.16）；0=新句清空 |
| `sentenceBoundary` | "。？！…；\n" | 服务端 | 句完标点集（§1.4.3）；逗号顿号冒号默认不完句 |
| `surroundingBeforeMax` | 64 | 前端 | 光标前文本最多取字数（§1.4.3）；0=不取 |
| `englishCompletion` | true | 服务端+前端 | 英文模式英文词库前缀补全开关（§1.2.1） |
| `appStateTracking` | true | 前端+服务端 | 记录每 App 策略与上次中英状态（§1.2.1）；关则不记录、按全局默认 |
| `appDefaultPolicy` | "english" | 服务端 | 新 App 默认策略：english / chinese / remember（§1.2.1，口径见 §7.20） |
| `commitUndoWindowMs` | 2000 | 前端+服务端 | 上屏后删词触发 `commit.undo` 的窗口（§1.4.5，口径见 §7.23）；0=关闭自动 undo |
| `commitUndoPartialDelete` | "ignore" | 前端 | 部分删除/改字处理（§1.4.5，§7.24）：ignore=不触发 undo、仅失效 context 引用；recommit=占位 |

### 1.6 心跳与重连

- 应用层心跳：前端每 25 秒发 `{"type":"ping","seq":n}`，服务端回 `{"type":"pong","seq":n}`；60 秒无 pong 视为断连。WebSocket 协议层 ping/pong 可并行，应用层为准（Emacs websocket.el 对协议层支持不一）。
- 断连行为：前端立即英文直通（打字不能断），后台指数退避重连（1s→2s→5s→上限 30s），重连走 token；重连成功后若组合串还在，自动重发 query 恢复候选。
- 服务端重启：token 表落库则重连无感；落库与否见开放问题 3。

### 1.7 错误

```jsonc
{"type":"error","seq":42,"code":"unauthorized","message":"未鉴权"}
```

错误码词表（定稿，`message` 给人看、`code` 给程序判断）：

| code | 含义 | 前端动作 |
|---|---|---|
| `unauthorized` | 未 hello 或 token/密码无效 | 重新 hello（token 失效则要密码） |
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
| `sync.trigger` / `sync.status` | 前端触发手动同步、看同步进度（同步本体在服务端，§2） |
| `word.add` / `word.delete` | 手动加词/删词，语义见 §1.4.4（关联断开/黑名单/用户词删除） |

`commit.undo`、`word.add`/`word.delete` 已分别提升为 §1.4.5、§1.4.4 的正式定义，不再是 v2 预留。能力声明对应加 `rerank`、`sentence`、`correction`、`composition`（§1.4.2 整句组合会话，sentenceMode 开且声明才启用）；旧前端不声明，服务端不发。

### 1.9 多客户端并发

- 每连接独立会话（鉴权状态、client 信息、基线能力、当前 App 与实际能力、commit 历史）；`seq`、`commitId` 各连接独立计数/命名空间，互不影响、不可跨会话引用（跨会话用 text 直传兜底）。
- 学习/config 变更对所有连接生效；config 广播、候选不广播、commit 历史不广播；App 策略变更对所有连接生效，但当前 App 状态不跨会话共享。
- 同一 deviceId 多连接（如 Emacs 两个 frame）允许，不互踢。

## 2. 同步规格

### 2.1 原则（Lenic 设计，原文见方案 §10.1）

- 手动触发，不用实时。
- 预置词库与用户词是两条独立通道。
- 远程多级，每级可有上级。
- 备份只备业务信息，恢复全量覆盖。

以下数据是本地会话内存数据，**不进任何同步通道、不上行、不备份**：

- commit 历史
- query context（§1.4.1）
- 整句组合状态（§1.4.2）
- 连续输入链状态与周围文本（§1.4.3）

### 2.2 拓扑与角色

```
上级远程（官方/公司级） ──预置版本链──▶ 下级远程（部门/个人级） ──▶ 本地 Node 服务端 ──WS──▶ 前端
        ▲                                    ▲                              │
        └────── 用户词（接收开关控制）────────┴──────── 用户词上行 ───────────┘
```

- 每一级远程既是上级的客户端（拉预置、按开关传用户词），又是下级的服务端。协议同一套 HTTP API（§2.6）。
- 本地服务端是叶子：只连一级远程（可配置地址+密码），不对外提供同步服务（Chrome 插件连的是本地 WS，不是同步 API）。
- 公司派发词进预置通道下行到每个人；个人用户词只在自己的用户词空间，互不影响、不污染预置。

### 2.3 预置词库：SVN 式版本增量

- 版本号单调递增，每次发布 +1；`meta.preset_version` 是本地已应用版本，`meta.reset_version` 是最近一次移除历史的重置版本。
- 每条变更记录：`(version, op, text, pinyin, freq, layer)`，`op ∈ {add, modify, delete}`；delete 是墓碑记录，整表物化时删行。词条拼音词条身份 = `(text, pinyin)`（多音字同词不同音是不同词条）；形码条目身份 = `(scheme, code, text)`，同一版本链增量（§2.5 codes 表）。
- 同步流程：本地报 `preset_version` → 远程比对：相同=无更新；本地 ≥ `reset_version` → 返回 `(本地版本, 最新版本]` 全部变更，本地**单事务**按 version 升序应用，成功后 `preset_version=最新`，失败回滚保持旧版下次重来；本地 < `reset_version` → 增量链已断，返回全量整表，本地整表覆盖后 `preset_version=最新、reset_version=远程 reset_version`。
- 热词更新 = 发一个新版本（加/改/删一批），无特殊通道。
- 移除历史（远程管理操作）：把当前整表物化为基线、清空变更记录、`reset_version = preset_version`（版本号继续往上，不回退，避免客户端误判无更新）。之后新变更从 `preset_version+1` 继续。
- 下级远程拉上级同理：应用到自己的整表+变更链后，再分发给下级；下级本地新增的预置词（公司自有术语）作为本级新版本发布——与上级版本链如何合并见开放问题 1。

### 2.4 用户词：记录级增量 + last-write-wins

- 每条用户词：`(text, pinyin, freq, updated_at, device_id, deleted)`，身份 `(text,pinyin)`，删除靠墓碑 `deleted=1` 传播（不物理删，至少保留到所有设备都同步过之后，v1 不做墓碑回收）。
- 手动同步时双向增量：本地把 `updated_at > last_sync_at` 的记录推给远程，远程把其水位后变更拉回；冲突按 `updated_at` last-write-wins，相同比 `device_id` 字典序保证确定性。频次冲突不做合并相加（LWW 整条胜出，简单可预期；代价见开放问题 2）。
- **接收开关**：远程可配置 `acceptUserWords: true/false`。关 = 只下行派发、不收上行（本地 push 被拒回 `403 user_words_not_accepted`，本地不报错给用户打字路径、只在同步结果里提示）。默认建议：个人级开、公司级关。
- 设置（用户层 config）同通道同步：`(key, value, updated_at, device_id)`，LWW；设备层设置不同步。
- App 状态（`app_states`，§1.2.1）默认只存本地、不同步远程（App 列表属使用习惯，且标识跨设备未必对应）；是否同步见 §7.22。
- 关联热度（`associations`）与黑名单（`blacklist`，§1.4.4）同属用户层，随本通道增量同步、LWW；黑名单删除（手工造词移出）靠 `deleted=1` 墓碑传播。关联热度冲突先 LWW 整条胜出（同开放问题 2 口径）。

### 2.5 本地 SQLite 表结构（定稿）

单文件 `ime.db`（WAL），取代 v1 的 dict.db+user.db 双文件（迁移见 §3）：

```sql
CREATE TABLE preset_words(            -- 预置整表（物化结果）
  text TEXT NOT NULL, pinyin TEXT NOT NULL, pinyin_seg TEXT, initials TEXT,
  freq REAL NOT NULL, layer TEXT NOT NULL,   -- char/base/ext/domain/en/emoji
  version INTEGER NOT NULL,                  -- 最后修改它的版本
  PRIMARY KEY(text, pinyin));
CREATE INDEX idx_preset_pinyin ON preset_words(pinyin);
CREATE INDEX idx_preset_initials ON preset_words(initials);

CREATE TABLE preset_changes(          -- 仅远程服务端需要；本地可不建
  version INTEGER NOT NULL, op TEXT NOT NULL,  -- add/modify/delete
  text TEXT NOT NULL, pinyin TEXT NOT NULL, freq REAL, layer TEXT,
  PRIMARY KEY(version, text, pinyin));

CREATE TABLE codes(                   -- 形码索引（五笔等）：词条与编码多对多
  scheme TEXT NOT NULL,               -- wubi86/wubi98/wubi06
  code TEXT NOT NULL,                 -- 编码（简码与全码各一行，is_short 区分）
  text TEXT NOT NULL, pinyin TEXT,    -- pinyin 可空（反查/学习用，有则填）
  freq REAL NOT NULL DEFAULT 0, is_short INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1, -- 随预置版本链增量（op 同 preset_changes，身份=(scheme,code,text)）
  PRIMARY KEY(scheme, code, text));
CREATE INDEX idx_codes_lookup ON codes(scheme, code);
-- 设计说明：不给 preset_words 加 scheme/code 列——一词多码（简码/全码/多版本）会撑爆主键；
-- 独立 codes 表与 preset_words 以 text 关联，拼音词库与形码码表可独立发布版本、独立备份。
-- 用户自造词五笔编码：commit 带 code 时写入 user_words 并在 codes 记 source='user' 行（列预留）。

CREATE TABLE user_words(
  text TEXT NOT NULL, pinyin TEXT NOT NULL, freq REAL NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL, device_id TEXT NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(text, pinyin));
CREATE INDEX idx_user_pinyin ON user_words(pinyin);

CREATE TABLE associations(            -- 见 §1.4.4
  prev_text TEXT NOT NULL, prev_pinyin TEXT NOT NULL,
  next_text TEXT NOT NULL, next_pinyin TEXT NOT NULL,
  heat REAL NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL, device_id TEXT NOT NULL,
  PRIMARY KEY(prev_text, prev_pinyin, next_text, next_pinyin));
CREATE INDEX idx_assoc_prev ON associations(prev_pinyin, prev_text);

CREATE TABLE blacklist(               -- 见 §1.4.4
  text TEXT NOT NULL, pinyin TEXT NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  device_id TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(text, pinyin));

CREATE TABLE app_states(              -- 见 §1.2.1；默认只存本地，不同步远程
  app_id TEXT PRIMARY KEY,            -- 带命名空间：macos:<bundleId> / chrome:<域名> / emacs:<major-mode>
  display_name TEXT,
  policy TEXT NOT NULL DEFAULT 'english',  -- english / chinese / remember
  last_mode TEXT,                     -- zh / en；remember 策略恢复用，首次为空按中文
  updated_at INTEGER NOT NULL, device_id TEXT, deleted INTEGER NOT NULL DEFAULT 0);

CREATE TABLE settings(                -- 用户层，随同步；scope='device' 为设备层不同步
  key TEXT NOT NULL, scope TEXT NOT NULL DEFAULT 'user',
  value TEXT NOT NULL, updated_at INTEGER NOT NULL, device_id TEXT NOT NULL,
  PRIMARY KEY(key, scope));

CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT);
-- meta 键：preset_version、reset_version、last_sync_at、device_id、
--        password_hash、remote_url、schema_version
CREATE TABLE tokens(token_hash TEXT PRIMARY KEY, device_id TEXT, expires_at INTEGER);
```

### 2.6 同步 HTTP API

基址为远程服务端地址；JSON；鉴权 `Authorization: Bearer <同步密码或 token>`（与本地 WS 同一套单密码体系，远程独立设密码）。大响应（全量整表）支持 gzip。

| 接口 | 说明 |
|---|---|
| `GET /sync/meta` | `{presetVersion, resetVersion, acceptUserWords, serverTime}`，同步第一步先探 |
| `GET /sync/preset?since=<本地版本>` | 增量：`{fromVersion,toVersion,resetVersion,changes:[{version,op,text,pinyin,freq,layer}]}`；需全量时回 `{full:true,toVersion,resetVersion,words:[...]}` |
| `GET /sync/user?since=<水位ms>` | 拉用户词+用户层设置增量：`{words:[...],settings:[...],serverTime}` |
| `POST /sync/user` | 推用户词+设置增量，body 同上；接收开关关时 `403 {code:"user_words_not_accepted"}`；回 `{applied,conflicts,serverTime}` |
| `GET /backup/preset` / `GET /backup/user` | 备份下载：只含业务信息（text/pinyin/freq/layer；用户词含 freq/deleted，另含关联热度与黑名单；App 状态默认不进备份，§1.2.1），**不含版本号/变更历史** |
| `POST /backup/preset` / `POST /backup/user` | 恢复：整表全量覆盖，不比新旧；预置恢复后等价一次移除历史（`reset_version=preset_version` 重新起算，客户端下次同步全量拉） |
| `POST /admin/preset/publish` | 管理：提交一批 add/modify/delete，服务端生成新版本 +1（热词/公司词派发入口） |
| `POST /admin/preset/compact` | 管理：移除历史（§2.3） |

- 同步一次的完整时序（本地手动触发）：`GET /sync/meta` → 比版本 → `GET /sync/preset?since=` 应用 → `GET /sync/user?since=` 拉 → `POST /sync/user` 推 → 更新 `last_sync_at`（用远程 `serverTime` 校准，避免本机时钟偏差污染水位；`updated_at` 仍用本机时间，LWW 跨设备时钟偏差是已知代价，见开放问题 2）。
- 任一步失败：已应用的预置事务不回滚（版本已推进是事实），用户词水位不推进，下次同步重跑幂等（增量应用与 LWW 都是幂等的）。
- 上级拉取：下级远程用同一套 API 对上级做客户端；触发方式手动或定时（远程侧可定时，本地永远手动）。

### 2.7 备份与恢复

- 两类备份独立：预置备份、用户词备份；格式 JSON Lines（一行一条）或 SQLite 导出，字段只含业务信息。
- 恢复只有全量覆盖一种语义，不考虑备份比现行数据古老的问题（Lenic 原文）。恢复是管理操作，需二次确认，恢复前自动留一份当前数据快照防手滑（工程兜底，不改语义）。

## 3. 与 v1 现状差异清单

### 3.1 已实现且符合规格

- WebSocket + JSON 一帧一条；hello 单密码鉴权、scrypt 哈希存储；query/candidates 带 `seq`、分页、`hasMore`；commit 学习；ping/pong；多连接并发（每连接独立 authed 状态）；单字母规则；断连英文直通（Emacs 前端）。

### 3.2 要改的（按优先级）

| # | 现状 | 规格 | 改动量 |
|---|---|---|---|
| 1 | hello 只带 password，回 `version:1` | 带 protocol/client/capabilities，hello.ok 带 token 过期、能力集、preset/reset 版本 | 服务端+前端各一处 |
| 2 | token 发了但不存不校验，重连仍要密码 | tokens 表存哈希+过期，重连用 token，改密码吊销 | 服务端小改，前端存 token |
| 3 | 候选字段 `word/layer` | `text/source/type/freq`（过渡期双发 `word`+`text`，前端切完删 `word`） | 服务端映射一处，前端读字段 |
| 4 | config 写死在服务端代码，键位名 `left/right/down/up` 且 left=C-f 与语义反着 | config 入 settings 表、动作名 `next/prev/pageNext/pagePrev`、支持 config.set 广播 | 服务端中改，前端按 config 绑键（现写死 C-f/b/n/p） |
| 5 | error 只有 message | 加 `code` 词表 | 小改 |
| 6 | 无心跳定时、无自动重连（断开只提示） | 25s ping、退避重连、组合恢复 | 前端小改 |
| 7 | dict.db（只读）+ user.db 双文件，user_words 无 device_id、settings 无 scope/updated_at | 合并 ime.db + §2.5 表结构 | 迁移脚本 |
| 8 | 无同步 | §2 全套（远程服务端为独立进程，复用同一代码加 `--role=remote`） | 新模块，最大块 |
| 9 | query 不带 scheme/context，commit 不带 code/source/commitId | 补字段；context 联动见 #13 | 小改 |
| 10 | 鉴权失败无限速 | 5 次锁定退避 | 服务端小改 |
| 11 | 只支持微软双拼，scheme 写死 | 架构上预留全拼/双拼方案表/五笔三版按会话 config 分派解码（config 字段、解码分派接口、codes 表）；各方案实现排期靠后、顺序另定，非第一时间交付 | 先做解码分派骨架 + codes 表；全拼/其他双拼/五笔码表导入与解码实现后续分批 |
| 12 | config 写死服务端、hello 不带设置 | hello 同步完整 config、config.update 增量、开放字段透传 | 服务端会话层 + 前端 hello 带 config |
| 13 | commit 无 id、服务端不存历史、query 无 context（旧占位 prevText 作废） | commitId（客户端生成）+ 会话 commit 历史（上限 50 条/512 字、清空规则、config 开关）+ query context 联动排序与空 code 联想（§1.4.1） | 服务端历史存储+排序加分，前端维护联动集合；可分两步：先存历史+id 引用解析（排序暂不加分），再接共现/LM 打分 |
| 14 | 无整句组合，只有单段 query | 整句组合会话 composition.*（§1.4.2）：服务端维护 rawCode/segments/locked/光标段，select 锁定触发未锁定段重解码，部分上屏保留尾部；sentenceMode 默认关、能力声明 composition 才启用 | 服务端新模块（切分+解码+状态机，最大块之一）；前端两层候选条+段光标。可分步：先整句预览+整句上屏，再段锁定重解码，最后部分上屏 |
| 15 | 无链概念，context 只能手动逐条指定 | 连续输入链 chainId + 断链判定 + 句末标点句子边界 + 未完句自动 context + 周围文本兜底（§1.4.3）；能力声明 cursorTracking/surroundingText 分前端降级 | 前端监视光标/焦点（Emacs 先行、Chrome 次之、macOS 推断型最后且需逐 App 实测周围文本）；服务端链状态+自动组装。可分步：先 Emacs 链+自动 context，再周围文本，最后 macOS/Chrome |
| 16 | commit 只给单字/单词频次 +1，无关联学习、无删词/黑名单 | 关联热度 bigram（链内相邻 commit/整句相邻段学习、排序加分）+ 删词三语义 + 黑名单查询时过滤 + word.add/delete（§1.4.4） | 服务端学习/排序/过滤 + 两张新表；前端删词入口。可分步：先黑名单+删词，再关联学习 |
| 17 | capabilities 连接时定死、无 App 概念、英文模式无补全 | hello 基线能力 + capabilities.update 按 App/焦点上报实际能力与标识（收到即清空 commit 历史并断链，§1.4.1）、每 App 中英策略（默认英文/固定中文/记录上次）+ 服务端管理页面 + 英文词库补全（§1.2.1） | 服务端 app_states 表+策略解析+管理页面；前端焦点监视与模式切换。Emacs 先行、Chrome 次之、macOS 标识获取需逐 App 实测 |
| 18 | 无 commit.undo，误选上屏即学习、无法撤回 | **必做**（17:20 提前）：上屏后 2 秒内删词发 `commit.undo`，服务端回滚本次频次/关联增量并失效历史；能力分级 `commitUndo: full/partial/none` 随 hello/capabilities.update 上报（§1.4.5） | 服务端学习增量快照+回滚（小改）；前端记录上屏范围并监视删除。Emacs full 先行、Chrome 普通控件 full、macOS partial 只做退格推断且需逐 App 实测 |

### 3.3 迁移步骤

1. 服务端先行双发：candidates 同时给 `text` 与 `word`、hello 兼容旧格式（无 protocol 视为 1、无 capabilities 视为只有 candidates），旧 Emacs 前端不断。
2. 前端升级到新 hello/config/字段/重连后，服务端删双发与旧兼容。
3. 数据迁移脚本：dict.db → preset_words（version=1、meta.preset_version=1、reset_version=1），user.db → user_words/settings（device_id 填本机、updated_at 缺失填迁移时刻），生成 ime.db 后切换，旧文件留备份。
4. 同步模块最后上：先本地手动同步对一个自托管远程跑通预置增量+用户词双向，再谈多级。

## 4. 非目标（本规格不管）

本规格不管以下事项：

- 词库选型细节（五笔来源见 §7.7）
- 全拼/其他双拼/五笔的具体实现排期
- 排序权重
- 整句/纠错/模型实现
- macOS 薄壳与 Chrome 插件实现细节
- 皮肤

协议与架构只给它们留位（§1.8、§1.5.1），不要求第一时间实现。

## 5. 安全小结

- 本地默认只绑回环；远程监听/同步一律 TLS。
- 密码只存 scrypt 哈希，token 只存哈希。
- 日志默认关（内容是打的字）。
- 以下数据只存本地内存、不落库、不上行、日志不记原文，可 config 关闭
  （§1.4.1/§1.4.2/§1.4.3）：
  - commit 历史、context
  - 整句组合状态
  - 链状态、周围文本
- App 列表（`app_states`）只存本地、默认不同步远程，管理页面需鉴权，不记窗口标题/完整 URL/buffer 名（§1.2.1）。
- 用户词上行受接收开关控制，是否再加密见开放问题 4。

## 6. 验收方式

### 协议

- 用脚本模拟三类前端，各跑 hello→query→commit→config.set→断连重连，
  断言字段与错误码；旧前端连新服务端不断（迁移期）。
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
- 连续输入链：同链未完句 commit 自动进 context、句号后新句清空、
  断链（移光标/切 buffer）后不自动联动、显式 context 覆盖自动组装、
  surroundingBefore 兜底与去重、contextAuto 关时完全回落手动，
  各断言 `contextUsed` 与候选排序。
- App 级能力与状态：切换 App 后 capabilities.update 上报实际能力且服务端按子集裁剪、
  新 App 默认英文、remember 首次中文且切回恢复上次、固定策略激活时重置、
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

增量应用、低于 reset 全量、接收开关拒绝、备份恢复全量、双设备 LWW 冲突，
各留可重复脚本（方案 §11 已有此要求）。

## 7. 待 Lenic 拍板的开放问题（附推荐默认）

1. **多级预置版本链合并**：下级有自有预置词（公司术语）时，上级新版本与本级版本如何共存？
   - 推荐默认：本级维护独立版本链，上级变更作为「上游批次」整体应用为本级一个新版本（op 冲突时本级词优先），下级客户端只认本级版本号——简单，且符合「每级是下级的服务端」。
2. **用户词频次冲突**：LWW 整条胜出会丢另一台设备的学习频次。
   - 推荐默认：先 LWW（简单可预期），真出现多设备高频使用再改「freq 取 max、updated_at 取新」的合并规则。
3. **token 落库与有效期**：推荐默认：落库、30 天、改密码全吊销；服务端重启重连无感。
4. **用户词上行加密**：远程存明文还是密文（密钥只在本地）？
   - 推荐默认：v1 明文但只连自托管远程、接收开关默认关公司级；加密等真要上第三方托管再做（密钥保管成本高）。
5. **同步触发入口**：只在本地服务端命令/设置页触发，还是 Emacs 前端加 `M-x ime-sync`（走 v2 `sync.trigger` 提前实现）？
   - 推荐默认：前端加命令提前做，手动同步顺手最重要，协议已预留。
6. **远程服务端形态**：同一 Node 代码 `--role=remote` 自托管，还是上 Cloudflare？
   - 推荐默认：同代码自托管先行（与本地共用表结构/API 实现，多级天然成立），Cloudflare 等需要公网常驻再评估。
7. **五笔词库来源与默认版本**（五笔实现排期靠后，本项可在实现前再拍板）：调研（2026-12-16）——86 版 rime-wubi（官方 LGPL-3.0，极点五笔血统）或极点系 rime-wubi86-jidian（Apache-2.0）；98 版 rime-wubi98（GPL-3.0）；新世纪 wubi06_rime（GPL-3.0）。个人自用无分发义务，分发产品需按各码表许可。
   - 推荐默认：版本默认 **86**，码表先用极点系（Apache-2.0 最宽松），98/新世纪字段预留后补。
8. **config 持久层默认**：hello 同步的设置默认 persist 落库，还是默认仅会话、显式保存才落库？
   - 推荐默认：hello 只建会话层（不落库，防某前端临时设置污染全局），config.update 默认 persist=true（用户主动改设置即保存广播）。
9. **commitId 谁生成**（§1.4）：推荐默认：**客户端生成**（会话内单调序号或 UUID），上屏即可引用、无往返等待；服务端仅在客户端未带时兜底生成并回 commit.ok。
10. **commit 历史保留上限与清空规则**（§1.4/§1.4.1）：推荐默认按 Lenic 17:11 想法——每会话最近 **50 条 / 总字数 512 字**，只存内存；
    收到 `capabilities.update` 清空、**60 秒无 query/composition 活动**自动清空（滑动计时）、
    句末标点 commit 清空当前句、客户端 `context.clear` 显式清空、断连/关历史清空；
    上限与 `idleClearMs` 可 config 调整。
11. **query 默认联动条数**（§1.4.1）：推荐默认：前端组合开始时带最近 **3 个** commit、跨句号/换行断开、逗号降权保留；条数与衰减权重均可 config 调（`contextDefaultCount`）。
12. **整句状态放服务端还是前端**（§1.4.2）：推荐默认：**服务端**——切分/候选/锁定/重解码都在服务端，前端只渲染发操作，多前端手感一致、算法升级不动前端；代价是每键一往返（本地 WS 实测亚毫秒级，可接受）与断连丢锁定状态（rawCode 前端保留可恢复）。
13. **默认是否开整句模式**（§1.4.2）：推荐默认：config `sentenceMode` 可选、**默认关**，前端声明 composition 能力且用户开启才用；先在 Emacs 前端试手感，稳了再考虑默认开或普通窗口前端跟进。
14. **部分上屏规则**（§1.4.2）：空格确认当前段推进、末段空格整句上屏，还是空格只锁定推进、回车才上屏（XP 微软拼音式整句确认）？
   - 推荐默认：**空格推进、末段空格整句上屏、回车随时整句上屏**，另支持 composition.commit uptoIndex 显式部分上屏（标点键触发：打句号先上屏已确认部分再上屏标点）；规则走 config 可调。
15. **连续输入链自动 context 默认开还是关**（§1.4.3）：推荐默认：**开**（`contextAuto:true`），但仅对声明 `cursorTracking` 的前端生效（Emacs/Chrome 先行，macOS 推断型实测可靠后再开）；手动显式 context 永远优先。理由：链的价值正是免手动指定，误断代价低、误连由能力声明+宁可误断原则兜底。
16. **句完后保留几句 context**（§1.4.3）：推荐默认：**0 句**（新句清空、独立判断，最可预期）；写长文话题延续需求出现后，再开 `contextKeepSentences:1` 降权保留上一句，config 可调不改协议。
17. **关联热度增量/衰减/上限参数**（§1.4.4）：每次相邻 commit 加多少、是否随时间衰减、热度上限多少？
   - 推荐默认：增量 1、按天衰减（如半衰期 30 天）、上限封顶防压死排序；先上线看手感再调，参数走服务端配置不进协议。
18. **关联是否跨句学习**（§1.4.4）：句末标点两侧的相邻词建不建关联？
   - 推荐默认：**不跨句**（句号/问号/换行断开，断链同样不学），只学句内搭配，避免学到无关相邻词。
19. **黑名单与关联热度是否同步到远程**（§1.4.4）：随用户层同步，还是只存本地？
   - 推荐默认：**随用户层同步**（与用户词同通道、受接收开关控制），换设备删词/学习一致；公司级接收开关关时只下行不收上行，口径同用户词。
20. **新 App 默认策略与首次状态口径**（§1.2.1）：默认切换过去就是英文，与「记录上次状态（第一次使用中文）」如何并存？
   - 推荐默认：新 App 默认策略 `english`；页面改成 `remember` 后，首次（无 last_mode）为中文，之后恢复上次离开状态。全局默认可在管理页面改（`appDefaultPolicy`）。
21. **App 标识粒度**（§1.2.1）：macOS 按 bundleId、Chrome 按域名、Emacs 按 major mode，是否够细？要不要细到输入框/buffer/路径？
   - 推荐默认：就按上述粒度（稳定且不记隐私细节）；同一 App 内中英需求差异大的场景（如终端 vs 编辑器已是不同 bundleId）基本覆盖，细粒度需求出现再加子标识字段，不改协议形状。
22. **App 状态是否同步到远程**（§1.2.1）：策略与 last_mode 随用户层同步，还是只存本地？
   - 推荐默认：**只存本地**（App 列表反映使用习惯，标识跨设备未必对应，同步收益低）；将来多设备同 App 策略一致需求明确，再只同步 policy、不传 last_mode 与使用时间。
23. **commit.undo 窗口时长**（§1.4.5）：上屏后多久内删词算误选撤回？
   - 推荐默认：**2000ms**（Lenic 17:20 想法），config `commitUndoWindowMs` 可调、0 关闭；
     太短漏撤（反应+选中操作耗时）、太长易把正常改字误判为误选。
24. **部分删除/改字如何处理**（§1.4.5）：只删词的一部分或词中改字，触发 undo 吗？
   - 推荐默认：**不触发**（`commitUndoPartialDelete:"ignore"`），不回滚学习、
     仅把该 commitId 移出 context 联动；按剩余文本重新 commit 的占位默认不开，
     避免把残缺片段学进词库。

## 8. 服务端实现建议（2026-12-16 Lenic 确认）

**核心输入管道用 RxJS 控制流程。** Lenic 2026-12-16 14:33 确认：服务端核心是事件流（按键编码、query、commit、上下文链、配置变更、心跳），用 RxJS 表达。每会话一个 Subject 进、候选流出：

- **query 竞态**：`switchMap` 取消旧请求、只认最新结果；协议层 seq 保留作保险，服务端内部不再手写过期丢弃。
- **整句组合状态**（§1.4.2）：编码追加、段锁定、光标移动、重解码用 `scan` 归约成状态流。
- **上下文链与句子边界**（§1.4.3）：commit 流按 chainId `groupBy`、句末标点 `bufferWhen` 切分、断链重置；60 秒无活动清空用活动流 `debounceTime`/`timeout` 触发（§1.4.1），capabilities.update / context.clear 作为清空事件并入同一流。
- **配置下发**（§1.5）：config 用 `BehaviorSubject`，新连接订阅即得当前值，config.update 推送后自动广播所有前端。
- **LLM rerank 回填**（§1.8 预留）：词典候选流与模型结果流 `merge`，模型超时降级只出词典候选。
- **commit.undo 回滚**（§1.4.5）：undo 作为事件并入会话流，按 commitId 查学习增量快照回滚；窗口过期清理同活动流计时。

**不套流的部分**：同步、备份、词库发布等请求响应式 CRUD 保持 async/await 命令式，硬套流反而绕。

**调试约定**：每会话一条主管道、操作符分段命名、关键节点留日志，报错能定位到哪一段（日志口径仍守 §5：默认关、不记原文）。
