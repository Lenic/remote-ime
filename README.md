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
(setq ime-password "你的密码")   ; 不设则连接时询问
;; (setq ime-server-url "ws://127.0.0.1:17321")  ; 默认值
(global-set-key (kbd "C-\\") #'ime-mode)
```

`M-x ime-mode` 开启后自动连接。默认对齐 pyim 现有设置：
微软双拼、每页 5 候选、单行候选、光标色中文绿/英文蓝。

### 操作

| 按键 | 作用 |
|---|---|
| 打双拼 | 出候选 |
| 数字 | 选词 |
| 空格 | 选当前高亮 |
| C-f / C-b | 左右移动 |
| C-n / C-p | 翻页（无组合时透传原命令） |
| 退格 | 删编码 |
| 回车 | 上屏原始编码 |
| C-g | 取消组合 |
| `M-x ime-toggle-chinese` | 中英文切换 |

- 断连自动英文直通；关掉 ime-mode 恢复主题光标色。
- 中文状态下标点转全角（，。？！：、；“”‘’《》（）——……）；
  行首或紧跟标点时半角，同 pyim 现状。
- 组合中按标点，先上屏当前候选。
- 单字母规则：每页前 3/5 单字、其余词，第二页次级，第三页起只单字。

## 协议

WebSocket，JSON 一帧一条。核心消息：

- `hello{password}` → `hello.ok{config,token}`
- `query{seq,code,page,pageSize}` → `candidates{seq,items,hasMore}`
- `commit{word,pinyin}`：学习用户词
- 未鉴权/密码错返回 `error`

完整协议见 `docs/protocol-sync-spec-v1.md`。

注：Emacs 前端为独立实现（不挂载 pyim），MVP 先验证手感，理由见实现方案文档。

## 文档

先读拆分后的短文档（2026-12-17 拆分）：

- `docs/v1/00-大纲.md`：v1 范围、架构、模块、数据流、决断摘要（只大纲）
- `docs/v1/01-协议接口.md`：TypeScript 接口定义与属性说明
- `docs/v1/02-服务端设计.md`：本地服务端实现细节
- `docs/v1/03-Emacs前端设计.md`：Emacs 前端实现细节
- `docs/v1/04-同步与远程.md`：本地拉取、备份/导入、形态边界、表结构
- `docs/v2/后续规划.md`：整句、其他前端、全拼/其他双拼、远程实现、模型等后续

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
