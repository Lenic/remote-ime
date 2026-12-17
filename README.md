# 输入法 v1（Node 服务端 + Emacs 前端，微软双拼）

第一版范围：

- 只做微软双拼、Emacs 前端、本地服务端。
- 词库 MVP 约 10 万条：雾凇单字 + base 前 7 万 + 英文 + emoji。
- 词库数据为 GPL-3.0，个人自用，不随仓库分发（见文末许可证说明）。

## 启动服务端

版本固化：Node 由 fnm 按 `.node-version` 管理，pnpm 由 corepack 按根目录 `package.json` 的 `packageManager` 字段管理。

```bash
fnm use              # 按 .node-version 切 Node（首次需 fnm install）
corepack enable      # 启用 corepack，按 packageManager 字段提供 pnpm
pnpm install         # 只依赖 ws；SQLite 用 Node 内置 node:sqlite，需 Node >= 22.5
IME_PASSWORD=你的密码 pnpm start   # 首次启动设密码（哈希存 server/user.db）
pnpm start                         # 之后直接启动，默认端口 17321
```

词库 `dict.db`（102,114 条，8.05MB）不进 git 仓库（雾凇 GPL-3.0 数据，个人自用；zip 包里有现成的）。clone 后按下面生成：

```bash
git clone --depth 1 https://github.com/iDvel/rime-ice.git
node tools/build-dict.js ./rime-ice server/dict.db
```

## Emacs 前端

依赖 websocket.el（MELPA）。在配置里：

```elisp
(add-to-list 'load-path "/path/to/ime/emacs")  ; 改成你 clone 的路径
(require 'ime)
(setq ime-password "你的密码")   ; 不设则连接时询问（本次会话内记住）
;; (setq ime-server-url "ws://127.0.0.1:17321")  ; 默认值
(setq default-input-method "ime")                              ; C-\ 切换，同 pyim
(global-set-key (kbd "M-j") #'ime-convert-string-at-point)     ; 不论是否开着 ime 都能转换
;; (setq ime-sentence-mode t)                                  ; 整句模式（见下文）
```

`C-\` 开启后自动连接，断连自动退避重连。操作对齐 pyim（含 Lenic 的 pyim 补丁）：
微软双拼、每页 5 候选、单行候选；中文后面接着打才是中文，英文后面、行首是英文；
光标处显示首选并带下划线；光标色主题色/中文绿/英文蓝。

### 操作

| 按键 | 作用 |
|---|---|
| 打双拼 | 出候选，光标处显示首选（长串给整句首选 + 逐词候选） |
| 数字 / 空格 | 选词 / 选当前高亮；多步选词时选好的词留在预览里，整串确认完才上屏 |
| `M-j` | 把光标前的英文串转成编码并进入待确认；光标前是标点时全/半角互换 |
| `M-b` / `M-f` | 组合中按音节移动光标，只转换光标前那段；整句模式下按词移动 |
| `C-b` / `C-f` | 整句模式下按字移动光标（可停在词中间改字）；逐词模式同 `M-b`/`M-f` |
| `C-a` / `C-e` | 组合光标到开头 / 末尾 |
| `C-d` / `C-k` | 删光标处的字 / 删光标处到末尾 |
| `C-n` / `C-p` | 移动候选高亮 |
| 造词 | 普通（逐词）模式不用快捷键：上屏时自动判断，总长 2–8 字且含单字段（如空+隙）记新词，多词连接只记关联；整句模式只用关联 |
| 删词 | `M-x ime-delete-word` 删当前高亮候选（只给命令、默认不绑键，可在 `ime-keybindings` 里绑 `deleteWord`）：关联组合断关联、自造词删除、预置词进黑名单不再出现 |
| `M-n` / `M-p` | 翻页 |
| `C-\` | 组合中：先把屏幕上的内容上屏，再切换输入法 |
| 其他按键 | 组合中全部屏蔽（含 `C-x`、`M-x`、鼠标、实体方向键/Home/End/Delete）；前缀键只屏蔽第一下，后续字母按拼音输入（如 `C-x o` 的 o 进组合）。以上键位都只在组合中生效，无组合时照常；键位可在 `ime-keybindings` 本地改（服务端只认命令，不下发键位） |
| 退格 | 删光标前的编码键 |
| 回车 | 已选结果 + 原样编码上屏；整句模式（`ime-sentence-mode`）开时整句上屏转换结果 |
| `C-g` | 取消组合（丢弃已选结果）；整句模式开时分层：退候选选择 → 撤销最近一次锁定 → 取消整句 |
| `M-x ime-toggle-chinese` | 手动切英文/恢复自动判断 |
| `M-x ime-disconnect` | 断开并停止自动重连 |

- 标点同 pyim 默认表：中文环境出全角，英文环境、行首或紧跟半角标点时出半角。
- 单字母规则：每页前 3/5 单字、其余词，第二页次级，第三页起只单字。
- 词库里没有的自造词排在同编码词库词之前；选过的词库词只在原排序上小幅前移（不跨档）；连续上屏的词记搭配，整句越用越准。
- 整句只有最终确认上屏后才记搭配关联；上屏后 2 秒内删字，会按删除字数撤回涉及的关联学习。

**整句模式**（`(setq ime-sentence-mode t)`）：微软拼音式整句输入。一直打字整句跟着变；
`M-b`/`M-f` 按词、`C-b`/`C-f` 按字移到任意位置，候选条给出从这里开始的各种长度的词（选更短的可拆段），
空格/数字选中即锁定（加粗），在词中间选字时同一个词里左边的字按原样一起锁住，其余部分重新解码；回车整句上屏。状态都在服务端，前端只发操作、按回包显示。

详细行为见 `docs/v1/05-实现现状.md`。

### 测试

```bash
pnpm --filter ime-server test   # 服务端引擎 + 协议（需要本地 dict.db；协议测试会起临时服务端）
emacs --batch -Q -L <websocket.el 目录> -L emacs -l emacs/test/ime-test.el -f ert-run-tests-batch-and-exit
```

## 协议

WebSocket，JSON 一帧一条。核心消息：

- `hello{protocol,client,capabilities,config,password|token}` → `hello.ok{token,capabilities,config,…}`
- `query{seq,code,page,pageSize}` → `candidates{seq,items,hasMore}`（逐词模式）
- `commit{commitId,text,pinyin}`：学习用户词与搭配
- `context.clear` / `context.reset`：句子结束 / 断链
- `composition.*` → `composition.state` / `composition.committed`：整句组合会话（整句模式）
- 出错返回 `error{code,message}`

目标协议见 `docs/v1/01-协议接口.md`；当前实际字段与扩展见 `docs/v1/05-实现现状.md` §2。

注：Emacs 前端为独立实现（不挂载 pyim），MVP 先验证手感，理由见实现方案文档。

## 文档

先读拆分后的短文档（2026-12-17 拆分）：

- `docs/v1/00-大纲.md`：v1 范围、架构、模块、数据流、决断摘要（只大纲）
- `docs/v1/01-协议接口.md`：TypeScript 接口定义与属性说明
- `docs/v1/02-服务端设计.md`：本地服务端实现细节
- `docs/v1/03-Emacs前端设计.md`：Emacs 前端实现细节
- `docs/v1/04-同步与远程.md`：本地拉取、备份/导入、形态边界、表结构
- `docs/v1/05-实现现状.md`：代码当前实际行为、实际协议、与 v1 规格对照、测试
- `docs/v2/后续规划.md`：微软拼音式整句的设计与落地（前三步已实现）、其他前端、全拼/其他双拼、远程实现、模型等后续

拆分来源原文（保留备查）：

- `docs/tech-proposal-v0.md`：长期技术方案（双前端、WebSocket、多级同步与词库分发）
- `docs/protocol-sync-spec-v1.md`：协议与同步规格（含决断记录）
- `docs/v1-implementation-plan.md`：v1 实现方案

## 许可证说明

本仓库代码以 MIT 协议发布（见 LICENSE）。

词库数据不在本仓库内分发：

- `dict.db` 由构建脚本从雾凇拼音（rime-ice，GPL-3.0）下载生成，仅供本地使用。
- 若分发包含雾凇词库数据的成品（安装包、预构建词库等），须遵守 GPL-3.0
  （提供源码、保留版权与协议声明等）。
- 如需以 MIT 分发完整产品，应改用协议兼容的词库来源
  （如 CC-BY-4.0 的万象）或自建词库。
