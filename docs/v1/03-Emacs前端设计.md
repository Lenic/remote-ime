# 输入法 v1 Emacs 前端设计

## 文档状态

| 项目 | 内容 |
|---|---|
| 状态 | v1 定稿（2026-12-17 决断后拆分） |
| 本文职责 | Emacs 前端实现细节 |
| 接口定义 | [01-协议接口](01-协议接口.md) |
| 当前实现 | [05-实现现状](05-实现现状.md)：本文是目标设计，代码实际行为与尚未实现的部分见 05 |

### 修订记录

| 日期 | 修订 |
|---|---|
| 2026-12-17 | 由长规格前端相关章节与 v1 实现方案拆分 |
| 2026-12-17 | 中英文切换改为与 pyim 一致（动态英文探针 + M-j 转换），标点表对齐 pyim 默认值；光标处预览、M-b/M-f 按音节移动与逐词确认；已选结果留在预览、确认完才插入；注册为 Emacs 输入法；实现细节移到 05 |
| 2026-12-17 | 逐词/整句两种模式的移动规则分开写；组合中忽略 M-n/M-p |
| 2026-12-17 | 组合中只认输入法自己的键位、其余全部屏蔽；高亮改 C-n/C-p、翻页改 M-n/M-p；整句模式 C-f/C-b 按字、C-a/C-e、C-d/C-k |
| 2026-12-18 | 整句/普通自学习统一：两模式 commit 同一判断，总长 2–8 字且含单字段记自造词、无单字记关联；推翻整句只关联旧口径，2 秒删字回滚含自动造词 |
| 2026-12-18 | 普通（逐词）模式造词入口：命令 `addWord` 默认 C-t；整句模式不造词、只用关联（整句不造词口径已推翻） |
| 2026-12-18 | 普通模式造词改 commit 自动判断，不用快捷键（`addWord` 默认不绑键保留兜底） |
| 2026-12-18 | commit.undo full 删除感知实现：上屏记录范围，2 秒内删字按累计字数发 undo |
| 2026-12-18 | Lenic 定：Emacs 不做 config 运行时更新、永远支持全部功能；同步是服务端职责、客户端不做入口；无 App 状态/每 App 策略，只有光标指示中英 |
| 2026-12-18 | 断连/重连失败期间光标红色（`ime-cursor-color-disconnected`），只能英文直通；退避 1/2/5/30 秒不变，重连成功恢复中/英文色 |
| 2026-12-18 | 审查后修订（Lenic 定）：卡死兜底——C-g 永远能退出组合、断连/服务端无响应/连接超时/出错都退出组合（§5.1）；`;` 落在音节首键时是标点（§4）；`autoCoin` 显式发送；删单字提示「已降权」；撤回记录过期释放 marker |
| 2026-12-18 | 文档整理：先整体后细节重排（总览/目录）；修正 hello 能力声明与状态指示节矛盾；上下文联动标注完整版在独立分支 `feat/context-linkage`、未进本 PR，本 PR 只有最小版；英文补全补编程 symbol 分段（v2）；自造词工具标注 Node 端网页 + 类型转换（不在 Emacs） |
| 2026-12-18 | 二次审查修订（§5.1 对账）：本地退出后迟到的上屏回包对账（一致保留学习、不一致撤销学习）并通知服务端放弃组合；超时时标点等后续动作照常执行；插入失败放 kill-ring；看门狗先校验 seq 与组合 id，旧 error 不清看门狗不降级，internal error 立即退出 |
| 2026-12-18 | 三审修订：internal error 按 seq 精确匹配在等的组合操作；迟到对账核对正文是否已删改；本地退出记录挤出时释放 marker |
| 2026-12-18 | 冒烟修复：鉴权前只发 hello；只有 hello 的鉴权失败才停止自动重连（原先任何「未鉴权」报错都会关掉重连，连接建立后从此断线不重连，§3） |
| 2026-12-19 | §7 区域镜像追踪（v2 §10.2 定稿，待实现）：两个 marker 标区域，区域内任何修改照实报 `context.edit`、query 自带区域偏移与哈希、裁剪报 `context.trim`、跨边界（按修改前边界判定）、区域变空即 `context.drop`；取代按命令分类的光标/删除推断（PR #12 两轮审查后修订） |

## 目录

- [总览](#总览)
- [1. 路线决定](#1-路线决定)
- [2. 手感参数（对齐 pyim 现状）](#2-手感参数对齐-pyim-现状)
- [3. 按键与组合](#3-按键与组合)
- [4. 标点](#4-标点)
- [5. 连接与降级](#5-连接与降级)
- [6. 状态指示与不做事项（无 App 状态）](#6-状态指示与不做事项无-app-状态)
- [7. 上下文与输入链（前端职责）](#7-上下文与输入链前端职责)
- [8. commit.undo 触发（full 等级，已实现）](#8-commitundo-触发full-等级已实现)
- [9. 造词与删词（同步不在客户端）](#9-造词与删词同步不在客户端)
- [10. 已实测](#10-已实测)
- [11. 验收要点](#11-验收要点)
- [12. 待拍板](#12-待拍板)

## 总览

Emacs 前端是全功能前端：两种输入模式共用同一条 WebSocket
连本地服务端，编码/候选/学习逻辑全在服务端，前端只做
宿主相关的事（中英判断、标点、预览显示、把文字插入 buffer）。

| 方面 | 口径 |
|---|---|
| 输入模式 | 普通（逐词）模式（默认，对齐 pyim 手感）+ 整句模式（`ime-sentence-mode`，服务端组合会话、可回头逐段修改） |
| 状态指示 | 只有光标三色：绿=中文、蓝=英文、红=断连（只能英文直通）；无 App 状态、无每 App 策略 |
| config | hello 时一次同步完整 config；不做运行时同步（不发 `config.update`、不处理广播），改设置重连生效 |
| 同步 | 不在客户端：无同步入口、不发 `sync.trigger`，预置拉取是服务端职责（04） |
| 造词/删词 | commit 自动造词（普通/整句统一）（不用快捷键）；整句/普通自学习统一；删词命令 `ime-delete-word` 不预绑键、服务端全清+统一黑名单；自造词管理工具在 Node 端网页（类型转换，v2），Emacs 不做管理界面 |
| 英文 | v1 纯直通；英文补全（编程 symbol 分段补全）放 v2 |
| 上下文联动 | 完整版已实现：句内历史、chainId、显式 context、surroundingBefore、推断事件（§7）；`ime-context-enabled` 可关 |
| 2026-12-18 | PR #10 审查修订：删除推断只认碰到链尾的删除，按链尾被删字数上报（§11） |
| 2026-12-18 | 上下文联动完整版并入：chainId、显式 context、surroundingBefore、光标/删除/buffer 事件上报；切 buffer 只发 context.event 断链、不发 capabilities.update（无 App 状态，§6） |

## 1. 路线决定

独立 minor mode 自实现，不挂载 pyim（2026-12-16 Lenic 授权自选）：

- MVP 只验证实用性与手感，独立前端协议直连服务端，路径最短。
- 挂载 pyim 需适配其内部 API，配置里已有大量 advice 补丁，耦合深。
- 手感参数按 pyim 现状对齐，验证结论可迁移。

依赖：websocket.el。

## 2. 手感参数（对齐 pyim 现状）

| 参数 | 值 |
|---|---|
| 编码方案 | 微软双拼 |
| 每页候选 | 5，单行显示 |
| 模糊音 | 关 |
| 中英文切换 | 同 pyim 动态英文探针：光标前（跳过数字）是中文才输入中文，否则英文；行首强制英文（Lenic 配置）；org 结构模板 `<s` 英文；组合中恒为中文 |
| 转换光标前英文串 | `M-j`：同 `pyim-convert-string-at-point`，把光标前一串编码字符转成组合并立即待确认；光标前是标点时全/半角互换 |
| 光标处预览 | 同 pyim：光标处显示「已选结果 + 当前高亮候选 + 剩余拼音（全拼，' 分隔）」，带下划线；用 overlay 显示，不改 buffer；候选回来才重画，避免闪烁 |
| 组合内移动 | 逐词模式：`M-b`/`M-f` 按音节移动组合光标（M-b 最多退到首个音节后），只转换光标前那段；选词后光标前没转完的留在光标前，转完则光标只后移一个词（逐词确认），同 Lenic 的 pyim 补丁。整句模式：`M-b`/`M-f` 按词、`C-b`/`C-f` 按字移动，见 05 §1.8 |
| 光标色 | 绿/蓝/红三色，见 §6（唯一状态指示） |
| 关 ime-mode | 恢复主题光标色（主题色 = 没开输入法） |

设置存客户端本地，每次 hello 一次同步给服务端；
服务端不存 config（决断 #8），运行时不做 config 同步（§6）。

## 3. 按键与组合

- 注册为 Emacs 输入法（`default-input-method` 设为 `"ime"` 后 `C-\` 切换，同 pyim），
  底层是拦截字母与 `;`（ing 键）的 minor mode；overlay 显示预览；echo area 单行候选。
- 数字/空格选词；C-n/p 移动高亮、M-n/p 翻页；
  无组合时全部透传宿主。
- 退格删光标前的编码键；回车上屏已选结果 + 原样编码；C-g 取消组合并丢弃已选结果。
- 整句模式（`ime-sentence-mode`）走服务端组合会话：前端只发操作、按回包显示，可回头逐段修改，见 [05 §1.8](05-实现现状.md) 与 [01 §12](01-协议接口.md)。
- 多步选词时选好的词先留在预览里（同 pyim outcome），整串确认完才一次性插入正文并学习。
- 组合中（有带下划线的预览时）只认输入法自己的键位，其余按键全部屏蔽（含 `C-x` 前缀、`M-x`、鼠标点击和滚轮），
  免得宿主命令在未上屏时移光标、切 buffer；窗口/frame 切换和焦点事件照常。`C-\` 先把屏幕上的组合上屏再切换输入法。
  快捷键必须带 Ctrl 等控制键，裸字母归编码。
  实体方向键/Home/End/Delete 组合中同样屏蔽（有意取舍，Ctrl 键位等价替代）；
  前缀键只屏蔽第一下，后续字母按拼音正常输入（如 `C-x o` 的 o 进组合），已知行为。
- 键位是前端本地配置：服务端只认命令（01 §3 Command），不下发键位；
  Emacs 用 `ime-keybindings`（命令→键）配置，改后 keymap 立即重建。
- 组合中候选未回来/无候选时按数字、空格只提示，
  不把字符漏进正文。
- query 带递增 seq，只认最新回复，旧回复丢弃。

## 4. 标点

- 标点表同 `pyim-punctuation-dict` 默认值（如 `-`→`－`、`^`→`…`）。
- 环境为中文（或组合中）时转全角；环境为英文时一律半角；
  行首或紧跟半角标点时半角（同 pyim 两个半角探针）。
- 引号左右交替。
- 组合中按标点：已选结果 + 当前候选 + 剩余编码原样上屏，再上屏标点。
- `;` 双角色：无组合出「；」；组合中按插入位置区分（2026-12-18 Lenic 定）——
  双拼每两键一个音节，`;`（ing）只可能是音节第二键：插入位置是奇数
  （前面落单一个声母，如 `x;`→xing）才进编码；落在音节首键（偶数位置，
  如 `wo` 之后）就是标点，先上屏组合再出「；」。整句模式的位置按服务端
  状态的 `cursor` 加还没回包的按键数算。修正句末分号总以半角原样上屏的问题。
- 句末标点（`。！？；…`）上屏后发 `context.clear`（sentenceEnd）并换新 chainId；逗号/顿号发 `context.event comma` 前文降权；其他标点只推进链尾。

## 5. 连接与降级

- hello 带密码（或 token）、能力声明、完整 config（一次同步）；
  能力声明为全功能基线：`candidates`/`config`/`commit`/
  `composition`/`wordManage`/`context`/`cursorTracking`/
  `surroundingText`，`commitUndo: "full"`。
  不声明 `appState`：Emacs 无 App 状态（§6）。
- token 存本地，常规重连优先 token；
  服务端重启后 token 失效，用本地保存的密码自动重连，
  没存则提示输入。
- 断连：立即英文直通（打字不能断）+ 光标变红 + 明确提示用户；
  组合中断连时把预览原样上屏并退出组合（§5.1）；
  后台退避重连（1s→2s→5s→30s）。刚打开就 M-j、连接还在建立时，
  编码先挂着，鉴权通过后重发。
- 鉴权完成前只发 hello，别的消息一律不发（服务端只会回「未鉴权」；
  组合与查询在鉴权通过后重发）。只有 hello 本身的鉴权失败（密码错、
  限速）才停止自动重连；鉴权前别的消息的「未鉴权」报错不算——否则
  连接照样建立，却从此断线不重连（2026-12-18 冒烟发现，daemon 刚启动、
  没有 token 时最容易踩到）。
- 心跳每 25 秒 ping。

### 5.1 卡死兜底（2026-12-18 Lenic 定）

组合中专用 keymap 屏蔽了几乎所有按键，整句模式的 C-g/回车/编辑键
又都要等服务端回包；服务端不回（断连、卡住、连不上）时用户会被困在
组合里。要求：出任何错，C-g 都必须能退出组合。

| 情形 | 处理 |
|---|---|
| 断连（连接关闭、连接出错、`ime-disconnect`） | 组合中把预览原样上屏，退出组合 |
| 没连上时按 C-g | 本地退出，把原始编码放回正文（M-j 时编码已从正文删掉，不能丢） |
| 没连上时按被屏蔽的键（如 C-x、M-x） | 先原样上屏退出组合，再按原绑定执行该键 |
| 组合操作发出后 `ime-response-timeout`（默认 1 秒）没回包 | 退出组合：C-g 发起的丢弃，其余原样上屏，并提示服务端无响应 |
| 上一次 C-g 还在等回包时 0.5 秒内再按 C-g | 本地强制丢弃（服务端正常时连按仍逐层取消） |
| 组合中且 `ime-connect-timeout`（默认 5 秒）内没连上 | 把编码放回正文并提示 |
| 处理服务端消息或 ime 命令出错 | 原样上屏退出组合（`command-error-function` 兜底）；C-g 自身出错退化成硬重置 |
| 当前组合操作回 `internal` error（seq 精确等于在等的操作；组合中发的删词等旁路命令出错不算） | 立即退出组合（C-g 发起的丢弃，其余原样上屏），不等看门狗 |

对账（2026-12-18 审查修订）：

- 本地退出整句组合（超时、连按 C-g、internal error）时，还连着就发
  `composition.cancel` 并带 `localText`（本地实际落进正文的文字，插入失败
  按空文字），服务端据此对账（快照保留 60 秒，不受 2 秒删字窗口限制）；
  同时记下组合 id、上屏文字与位置。服务端可能已在
  处理排队的 select/commit：迟到的 `composition.committed` 文字与本地上屏
  一致且正文那段还在、没被删改就保留学习（记撤回记录），不一致（预览没跟上、C-g 丢弃、已删改）就发
  `commit.undo`（`deletedChars` = 全长）整体撤销学习，正文不动。
- 回车/标点发起的上屏超时：预览上屏后照常执行后续动作（插入标点），不丢。
- 兜底插入失败（只读 buffer、只读文本、hook 报错）：文字放进 kill-ring
  并提示，可 C-y 找回；服务端上屏回包插不进去时同样处理并撤销学习。
- 看门狗只认当前回包：`composition.state` 先校验 seq 不早于在等的操作、
  compositionId 是当前组合（或组合已结束），再清看门狗；error 同样按 seq
  对账，旧操作的迟到 error 不清看门狗、不把新组合降级成逐词方式。

服务端在远程、延迟高时可调大 `ime-response-timeout`。

## 6. 状态指示与不做事项（无 App 状态）

Lenic 2026-12-18 定：Emacs 客户端没有 App 状态、没有每 App
中英策略，不发 capabilities.update / app.mode，也不接收
app.state 切换模式（协议中这些消息保留给其它前端，Emacs 不用）。

- 唯一状态指示是光标色：中文绿 `#88E098`、英文蓝 `#6CA8F0`，
  断连/重连失败期间红（`ime-cursor-color-disconnected`，默认
  `red`），此时只能英文直通；重连成功恢复中/英文色。
- 不做 config 运行时更新：不发 config.update、不处理服务端
  广播的 config；hello 声明全部能力，永远支持全部功能，
  不做功能开关同步。改本地设置重连后经 hello 生效。
- 英文补全放 v2 待设计（Lenic 2026-12-18 定，v1 不做）：
  英文状态 v1 纯直通。v2 补全对象是编程 symbol——
  小驼峰 camelCase、PascalCase、蛇形 snake_case、
  短横线 kebab-case 等按段切分、每段可独立补全，
  不只是整词前缀补全（设计见 v2 文档）。

## 7. 上下文与输入链（前端职责，已实现）

Emacs 是自动 context 的首选验证场：point、鼠标、周围文本都可感知。
开关 `ime-context-enabled`（默认开），周围文本上限
`ime-surrounding-before-max`（默认 64 字，0 不带）。

- 维护 chainId 与链尾 marker；commit 带 commitId（本地生成）与
  chainId，整批 commit 同时带 `segments`/`autoCoin`（造词判断不变）。
- 多步选词已选未插入的词以显式 `context: ContextRef[]`（text+pinyin）
  发送，优先于链自动组装；持续输入未移光标时 query/组合键带
  chainId，服务端自动组装句内历史。
- 链断（光标不在链尾/换 buffer）时 query 带 surroundingBefore
  （光标前文本）作参考，与按键推断两套逻辑不混用；整句组合第一键
  先断链换新 chainId 再发键，服务端不会把旧链尾当相邻 prev 学习，
  上屏历史归新链。组合上屏回包插入时只推进链尾、不再换链
  （学习已按组合的 chainId 在服务端完成）。
- 断链事件：切 buffer/窗口/major mode 发 `context.event
  bufferChanged` 并换新 chainId；不发 `capabilities.update`
  （无 App 状态，§6）。
- 光标移动分级上报/推断（组合中不报）：
  - 左右移动：按距链尾字数发 `moveLeftRight`，服务端推断废弃；
  - 上下/鼠标/滚轮移动：发 `moveUpDownMouse`，只降权参考，不断链；
  - 删除链尾文字：发 `context.event delete` 按字数废弃；
    刚上屏 2 秒窗口内的删除已由 commit.undo 处理，不重复上报。
  - 本条由下方「区域镜像追踪」取代（2026-12-19 定稿，待实现），实现时删除。
- 区域镜像追踪（v2 §10.2、01 §8.1，PR #12 三轮审查后修订，待实现）：
  - 区域记两个 buffer，分开写：**所属 buffer**（开区域时上屏所在的 buffer，可能是
    indirect/clone，ime-mode 是 buffer-local 的，生命周期判定认它）与 **base buffer**
    （`(or (buffer-base-buffer) (current-buffer))`，marker 绑它、修改过滤认它）。
    两个 marker：
    region-start insertion-type 为 t、region-end 为 nil——紧贴开头的插入落在区域外、
    紧贴末尾的插入不自动并入。输入法在区域开头上屏后显式把 region-start 拉回插入点，
    在末尾上屏后显式推进 region-end。区域与 chainId 一一对应。
  - 哈希：`save-restriction` + `widen` 后取 `buffer-substring-no-properties`，
    `(encode-coding-string s 'utf-8-unix t)` 再 `secure-hash 'sha1`，取前 16 位；
    含非 Unicode 字符（> U+10FFFF 的 raw byte，或 U+D800–DFFF）就在算哈希、发送前
    丢弃区域（`badText`）；待报的插入文字同样先查。窄化不影响偏移（marker 与 after-change
    都是绝对位置）。
  - query / 组合消息（start、key、commit）：组合插入点（无组合时为 point）在区域内
    （含两端）就带 `chainId` + `regionOffset` + `regionHash`（`composition.commit` 为插入前状态），
    否则不带。不另报光标移动，不看命令种类。
  - 普通模式上屏：先插入，再发 commit 带插入偏移与插入后哈希；插入点不在区域内
    就以本次上屏开新区域（`regionOpen`、新 chainId）。整句模式收到
    `composition.committed` 插入成功后发 `context.place`；插入失败不发。
  - `before-change-functions` 与 `after-change-functions` **全局**挂（不用 buffer-local），
    有区域时才挂、区域没了就摘；按 base buffer 过滤，indirect buffer 里的修改照报
    （位置与 base 一致）。分类用 before-change 捕获的**修改前**区域边界
    （after-change 时 marker 已移动，`replace-region-contents` 还会保留 marker）：
    - 先按 base buffer 过滤再记录（`sort-lines`、`upcase-region` 等会在临时 buffer 里
      产生交错的 before/after）；捕获是**每个 base buffer 一个栈**，after 与栈顶 LIFO 配对，
      不用全局单变量。
    - 捕获记 `(beg end region-start region-end buffer-chars-modified-tick)`。tick 只用来判
      「字符有没有变」，不用差值配对（一次修改 `buffer-modified-tick` 能跳好几格）。
    - after 时 chars-tick 没涨 → 只改了文本属性，不报、不判跨界，弹栈即可。
    - after-change 找不到配对的捕获（嵌套修改等）就丢弃区域；`post-command-hook`
      清掉残留捕获（修改中途出错或被 quit，before 没有配对的 after，buffer 未变，
      只清不丢区域）。
    修改在区域内、或是紧贴 region-end 的纯插入
    （先推 region-end 再报）→ `context.edit`，带完整插入文字和修改后哈希；
    跨过区域任一端、或插入超过 512 字 → `context.drop`；修改后区域为空 → 本地清标记、
    发 `context.drop`（`empty`），不复位 marker（空区域再插入两 marker 会反转）。
    输入法自己的上屏只用一个动态变量包住那一次 `insert`，不包整个命令：
    electric-pair 的闭合括号、auto-fill 换行、abbrev 展开是后续独立修改，照报。
    输入法插入的标点也走 `context.edit`，不再发 `comma`/`sentenceEnd`。
  - `post-command-hook`：光标在区域内且不在组合中时扫描句子边界，
    区域开头裁到光标所在句的前一句开头，发 `context.trim`；仍超过 512 字就丢弃区域。
  - 切到别的 buffer 是暂停，不发 `bufferChanged`、不丢区域；回来后下一条消息靠哈希确认。
    在别处上屏（开新区域）时旧区域自然丢弃。
  - 生命周期：在**所属 buffer** 里关 ime-mode 或切 major mode（`change-major-mode-hook`，
    ime-mode 会随之关掉，不能还在上报）→ `context.drop`；在别的 buffer（含同一 base 的其它
    clone）关 ime-mode 不动区域。**base buffer** 被 kill（`kill-buffer-hook`）→ `context.drop`
    （`bufferKilled`）；kill 所属的 clone 不 drop（文字还在 base 里）：base 上 ime-mode
    开着就把所属 buffer 改记为 base，没开就 drop（`disabled`）——ime-mode 是 buffer-local 的，
    clone 与 base 不共享，否则输入法已关还在上报。kill base 时 clone 的 kill-buffer-hook 先跑，判定只认 base，不能在 clone 那步 drop。
    任何哈希/偏移计算前先判 marker 还活着，死了就本地清标记。
    断线/重连清区域、换新 chainId；收到 `context.regionDropped` 只清 chainId 匹配的标记。
  - hook 里绝不抛错：哈希算不出、marker 已死、发送失败，一律本地清区域后吞掉
    （`condition-case`），不能打断用户正在执行的编辑命令。
  - 实现测试清单（Emacs 实测行为，写成 ERT）：在 before/after-change hook 内部做的修改
    不触发嵌套 hook，别的包在 hook 里改区域文字是静默的——下一条消息哈希对不上即丢弃，
    fail-closed 成立；属性修改不报 edit；临时 buffer 的交错 before/after 不污染配对；
    quit 打断后残留捕获被清；跨区域开头 `replace-region-contents` 走 crossBoundary；
    插入 `#xD800` 走 badText；kill clone 不 drop、kill base drop。
- 句末/逗号标点见 §4。

## 8. commit.undo 触发（full 等级，已实现）

- 上屏时记录 commitId、范围起点（marker）、字数、时刻：
  整句上屏一条（commitId 为组合 id），逐词上屏每段一条；
  只保留窗口内（默认 2000ms，`ime-commit-undo-window`）的记录。
- 用 after-change-functions 感知删除：退格逐字删、选中删除、
  选中覆盖都按与上屏范围的重叠字数累计，报 `deletedChars`
  发 commit.undo，服务端回滚涉及的段间关联（02 §6.4）。
- 在上屏文字中间插入新字时该记录作废（范围对不齐，
  宁可漏撤不可误撤）；超窗口删字不发。
- hello 声明 `commitUndo: "full"`。

## 9. 造词与删词（同步不在客户端）

- 造词（已实现）：普通（逐词）模式不用快捷键，上屏整批 commit
  带 `segments` + `autoCoin`，服务端判断：总长 2–8 字且含单字段
  （如已选空+隙）记新词，多词连接只记关联（02 §6.1）。
  命令 `addWord` 保留作兜底、默认不绑键，用户可在
  `ime-keybindings` 自行绑；整句/普通自学习统一
  （Lenic 2026-12-18 定）。
- 删词（已实现）：命令 `ime-delete-word`（命令名 `deleteWord`），
  只给命令不预绑快捷键（Lenic 2026-12-18 定），用户可在
  `ime-keybindings` 自行绑。删当前高亮候选（整句组合中删光标处
  高亮候选，逐词模式删当前页高亮候选），组合候选带 parts；
  服务端删净关联/自造词/预置学习记录并统一进黑名单，`word.ok.action` 提示主要语义，删后候选立即刷新：

  | 候选来源 | 删词语义 |
  |---|---|
  | 关联组合（带 parts 且段间有关联） | 断关联（清段间热度），不造/不删词条 |
  | 自造词（用户词） | 彻底删除并进黑名单 |
  | 预置词 | 进黑名单，查询时过滤 |
  | 单字 | 不删，只降权到同音单字最后；再次选中即取消 |

  黑名单词用户再次逐字拼出时移出（回到试用期），见 02 §6.3。
  `ime--learn` 显式发 `autoCoin`：有原样编码时发 false（这次没转换完，不造词）。

- 自造词管理工具不在 Emacs：Node 端网页提供，核心是类型转换
  （关联组合固化为用户词、预置/用户/黑名单互转、编码归一等），
  待设计、后续实现（v2 文档 §8）；Emacs 只有上面的造词/删词入口。
- 同步是服务端的职责（Lenic 2026-12-18 定）：Emacs 客户端
  不做同步入口，没有 `M-x ime-sync`，不发 sync.trigger；
  预置拉取由服务端自身触发（见 04）。

## 10. 已实测

- 2026-12-16：Emacs 29.3 字节编译通过，无警告；真 websocket.el + 真服务端端到端
  上屏「你好，中国。」；Lenic 本机调试通过，响应快。
- 2026-12-17 起的前端测试（ERT）、与真 pyim 的对照测试、终端渲染验证，见 [05 §5](05-实现现状.md#5-测试)。

## 11. 验收要点

- 标点全/半角、引号交替、`;` 双角色、组合中数字/空格不漏字。
- 断连英文直通 + 提示 + 自动重连；组合中断连原样上屏退出组合。
- 任何错误下 C-g 都能退出组合（§5.1 各情形）。
- 句末 `;` 出全角「；」，`x;` 仍是 xing。
- 切 buffer/移光标断链且不发 capabilities.update；上下/鼠标移动
  只降权、左右移动与删除推断废弃 commit；逗号降权、句末换链。
  删除推断只认碰到链尾的删除（before-change 记链尾被删字数），
  链尾之前别处（上面几行）的删除不报。
- 2 秒内退格/选中删除/覆盖各触发 undo，部分删除按字数回滚涉及的关联；
  超窗口不触发。

## 12. 待拍板

v1 无待拍板。以下为 v2 事项，只登记、不在 v1 决定：

- 英文补全（编程 symbol 分段）的切分/匹配/排序规则。
  推荐默认：v1 纯直通，规则在 v2 设计时定。
- 自造词网页工具与本地管理页面是否同一页面。
  推荐默认：同一管理页面、不同分区（v2 文档 §8.5）。
