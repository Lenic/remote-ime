# clients/macos

macOS 客户端，第 3 步做（见 [架构方案](../../docs/architecture.md) 第 11 节）。

- Swift 写的 IMK 输入法外壳，有段时用键盘拦截把 ⌘ 组合键交给输入法，拿不到权限时 M- 自动改用 ⌥。
- 候选条是浮动面板里的 WKWebView，页面在 `server/web`。
- 终端里段和候选都画在自己的悬浮条里；菜单栏图标、光标旁提示、按应用记中英状态。
- 第 0 步的截键测试代码在 `v2-proto` 分支的 `v2/proto/macos`，可以从那里整理过来。
