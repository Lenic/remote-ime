# clients/emacs

remote-ime 的 Emacs 客户端：连服务端，截键、在光标处显示未确认的段、上屏。输入逻辑全在服务端（见[架构方案](../../docs/architecture.md)第 1、2 节和 1.1 节）。

## 文档状态

| 项目 | 内容 |
| --- | --- |
| 状态 | 第 2 步的 4 个 PR 都已做完，等真机试用 |
| 本文职责 | 怎么装、怎么用、怎么跑测试 |

### 修订记录

| 日期 | 修订 |
| --- | --- |
| 2026-12-21 | 第 2 步的第 1 个 PR：重写 `ime.el`，写明安装、用法和测试 |
| 2026-12-21 | 第 2 个 PR：minibuffer 候选 |
| 2026-12-21 | 第 3 个 PR：中英文状态、光标颜色、M-j |
| 2026-12-21 | 第 4 个 PR：上屏后退格撤回学习、出错兜底、换 buffer 时提交段 |

## 目录

- [1. 安装](#1-安装)
- [2. 用法](#2-用法)
- [3. 现在能做什么](#3-现在能做什么)
- [4. 测试](#4-测试)

## 1. 安装

需要 Emacs 29.1 以上和 [websocket](https://github.com/ahyatt/emacs-websocket) 包（GNU ELPA 里有，`M-x package-install RET websocket`）。先按根目录 README 第 3.1、3.3 节准备数据、启动服务端（`pnpm server`）。

```elisp
(add-to-list 'load-path "/path/to/remote-ime/clients/emacs")
(require 'ime)
(setq default-input-method "remote-ime")  ; C-\ 在没开输入法的 buffer 里打开它
(global-set-key (kbd "M-j") #'ime-convert-at-point)  ; 没开输入法的 buffer 也能用 M-j
;; 可选：
;; (setq ime-server-url "ws://127.0.0.1:17321")  ; 默认值
;; (setq ime-password "...")                      ; 不设就在第一次连接时问，只记在内存里
```

## 2. 用法

- **开关**：在没开输入法的 buffer 里按 `M-j` 或 `C-\`（`toggle-input-method`）打开，只对当前 buffer 生效，打开时自动连服务端并登录。打开以后 `C-\` 用来切中英，关掉用 `M-x ime-mode`。
- **中英文**：整个 Emacs 一个状态，`C-\` 切换（代替单按 Shift，`ime-toggle-lang-key` 可以改）。中文状态下光标在汉字后面（跳过数字）才接着输入中文，行首和其余地方是英文：先打字母，再按 `M-j` 把光标前的字母转成一段（英文状态下也行）。
- **光标颜色**：现在打字母会开中文段是绿色，英文是蓝色，没连上服务端是红色；关掉输入法后还原。
- **连接**：`M-x ime-connect` 重新连接，`M-x ime-disconnect` 断开、不再自动重连。断线后按 0.5、1、2、4、8 秒的间隔自动重连。
- **打字**：中文时打字母开始一段，段显示在光标处（没锁定的字细下划线，锁定的字粗下划线，词间有中点）；空格在段尾、回车随时提交。反引号开一个英文段。
- **段内按键**：照服务端下发的键位表（需求 5.2）：`M-f`/`M-b`、`C-a`/`C-e`、`C-f`/`C-b`、`M-n`/`M-p`、退格、`C-d`、`M-S-d`、`C-g`（0.5 秒内连按两次取消整段）、回车；数字键交给服务端。段里别的键都不起作用。
- **候选**：光标左移后 minibuffer 里显示 `[编码]  1.候选 2.候选 …  页码`，编码里的 `|` 是光标，高亮的候选反色；回到段尾就消失。`C-f`/`C-b` 移高亮，`M-n`/`M-p` 翻页，空格或数字选。
- **撤回学习**：上屏后 2 秒内连按退格（每按一次重新计时），服务端就当你只打了剩下那些字，撤掉删掉部分的学习。
- **换 buffer**：选中的窗口换成别的 buffer 时，按现在显示的文字提交段；关掉段所在的 buffer 时丢掉段。
- **出了毛病**：`M-x ime-reset` 丢掉没上屏的段、重新连接。
- **断线时**：没有段时字母照常输入英文；有段时段留着，回车按显示的文字上屏，按一次 `C-g` 丢掉，别的键不起作用；重连后接着编辑。

## 3. 现在能做什么

第 2 步分 4 个 PR，都已做完：

| PR | 内容 |
| --- | --- |
| 1（已合并） | 连接、密码登录、心跳和按键超时、断线重连；截键、段的显示、段内按键、上屏；断线时的回车和 `C-g`；重连后接着编辑 |
| 2 | minibuffer 里显示编码和候选 |
| 3 | 中英文状态：光标颜色（中文绿、英文蓝、断开红）、汉字后面自动中文、`M-j`、单按 Shift 的替代键 |
| 4 | 上屏后 2 秒内退格撤回学习、出错兜底、切换 buffer 时怎么处理段 |

## 4. 测试

跟着根目录的 `pnpm test` 一起跑（`tools/test/emacs.test.ts`）：

- **字节编译**：`ime.el` 编译时不能有警告。
- **单元测试**：`test/ime-test.el`，连接换成假的，只需要 Emacs。也可以单独跑：

  ```sh
  emacs -Q --batch -L clients/emacs -l clients/emacs/test/ime-test.el -f ert-run-tests-batch-and-exit
  ```

- **端到端**：起一个用小样本数据的服务端，再起一个 Emacs 跑 `test/ime-e2e-test.el`（打字上屏、候选、中英文和 `M-j`、连按两次 `C-g`、断线重连接着编辑、断线时回车上屏），还需要 websocket 包。

本机没有 Emacs 或 websocket 包时跳过对应的测试；CI 装了 Emacs 和 websocket（Ubuntu 的 `emacs-nox`、`elpa-websocket`），缺了算失败。
