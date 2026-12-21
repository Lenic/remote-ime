# server/web

候选条和设置页的网页放在这里，由服务端用同一个端口提供，和服务端共用一套协议类型（见 [架构方案](../../docs/architecture.md) 第 1、3 节）。

- **候选条**（`bar.html`、`bar-render.js`）：macOS 客户端在浮动面板的 WKWebView 里加载一次后常驻，外壳把 `seg.state` 里的候选交给页面的 `remoteIme.render` 画，页面自己不连服务端。地址是 `http://127.0.0.1:17321/web/bar.html`，服务端只提供 `server/src/net/web.ts` 白名单里的文件。画法在 `bar-render.js`（纯函数，测试在 `server/test/net/web.test.ts`）；`bar-render.d.ts` 是给测试用的类型。
- **设置页**：用户词库列表、每个应用的中英设置、配置、备份、导出导入。第 4 步（设置页和运维）时加。
