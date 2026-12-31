// 浏览器里按域名定中英（docs/architecture.md 1.2）：焦点现在在哪。怎么读出来的在 macOS 客户端的 PageFinder.swift。

/// 焦点在浏览器的哪里。
public enum PageFocus: Equatable, Sendable {
    /// 网页，带域名（小写，去掉开头的 www.）
    case site(String)
    case addressBar
    /// 没有域名的页面：新标签页、本机文件、浏览器自己的页面
    case noSite
    /// 浏览器界面上别的地方（比如 Firefox 的查找栏），看不出是哪个网站
    case elsewhere
    /// 没有辅助功能权限
    case denied
    /// 浏览器没回应，或者刚好在换页面
    case noAnswer
}
