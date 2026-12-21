# clients/emacs

Emacs 客户端，第 2 步做（见 [架构方案](../../docs/architecture.md) 第 11 节）。

- 重写 `ime.el`：未确认段用 overlay 显示在光标处，提交时才插入文字；候选显示在 minibuffer。
- 网络层沿用 websocket 包，按新协议（主版本 2）改写。
- 从 v1 的 `emacs/ime.el` 搬标点表、中英判断、光标颜色、键位表、卡死兜底和 minibuffer 显示格式（架构方案第 10 节），v1 代码在 git 历史里。
- 测试用 ERT，到时候加进 CI。
