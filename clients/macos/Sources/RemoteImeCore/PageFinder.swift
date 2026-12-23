// 在浏览器里按域名定中英（docs/requirements.md 第 8 节、architecture.md 1.2）：焦点现在在哪个网站上。
//
// 用辅助功能接口（AX）读，不碰系统接口的部分都在这里，方便测；真的接口在 RemoteImeAX。三步，读到就停：
//   1. 有焦点的元素是地址栏：地址栏
//   2. 从有焦点的元素往上走到窗口，路上最外层的网页（AXWebArea）的网址。这是正在打字的那个网页，
//      分屏、侧边栏里也对；取最外层的，因为网页里可能嵌着别的网站（iframe）
//   3. 窗口的 AXDocument：Chrome 刚被问到时还没把网页交给辅助功能接口，第 2 步走不到网页，
//      但窗口上写着当前标签页的网址
//
// 每一次读都是问浏览器，浏览器卡住时会等，所以只能在后台线程调（PageTracker）。

import Foundation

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

public enum AXReadError: Error, Equatable {
    case denied, noAnswer
}

/// 一个属性的值；用不到的类型不管。
public enum AXAttribute {
    case text(String)
    case texts([String])
    case node(AXNode)
}

/// 辅助功能接口里的一个元素。每问一个属性都要等浏览器回，所以只问用得到的。
public protocol AXNode {
    /// 没有的属性不在结果里；没权限、没回应时抛 AXReadError
    func read(_ names: [String]) throws -> [String: AXAttribute]
}

public enum PageFinder {
    /// 往上走最多几层：网页套得再深也够，又不会没完没了
    static let maxDepth = 300

    /// app 是浏览器这个应用的元素。giveUp 返回 true 时不再往下读（总时间到了）。
    public static func find(app: AXNode, giveUp: () -> Bool = { false }) -> PageFocus {
        do {
            return try locate(app, giveUp)
        } catch AXReadError.denied {
            return .denied
        } catch {
            return .noAnswer
        }
    }

    private static func locate(_ app: AXNode, _ giveUp: () -> Bool) throws -> PageFocus {
        // 先问应用的 AXRole：Chrome 和 Firefox 平时关着辅助功能，有人问这个才打开（两家的源码都是这样），
        // 不用像别的工具那样设 AXEnhancedUserInterface，那会让 Chrome 把整个网页都交出来，变慢
        let top = try app.read(["AXRole", "AXFocusedUIElement", "AXFocusedWindow"])
        var sawPage = false
        if let focused = top.node("AXFocusedUIElement") {
            if isAddressBar(try focused.read(["AXIdentifier", "AXDOMIdentifier", "AXDOMClassList"])) { return .addressBar }
            var site: String?
            var next: AXNode? = focused
            for _ in 0..<maxDepth {
                guard let node = next else { break }
                if giveUp() { throw AXReadError.noAnswer }
                let a = try node.read(["AXRole", "AXParent"])
                let role = a.text("AXRole")
                if role == "AXWindow" { break }
                if role == "AXWebArea" {
                    sawPage = true
                    // 浏览器自己的界面也可能是网页（Vivaldi 整个窗口都是），那一层没有域名，不能盖掉里面的
                    if let h = try node.read(["AXURL"]).text("AXURL").flatMap(host(ofURL:)) { site = h }
                }
                next = a.node("AXParent")
            }
            if let site = site { return .site(site) }
        }
        if let doc = try top.node("AXFocusedWindow")?.read(["AXDocument"]).text("AXDocument"), !doc.isEmpty {
            return host(ofURL: doc).map { .site($0) } ?? .noSite
        }
        return sawPage ? .noSite : .elsewhere
    }

    /// 网址里的域名：只认 http 和 https；小写，去掉开头的 www. 和末尾的点。端口不管。
    /// 子域名分开算：mail.google.com 和 docs.google.com、zh 和 en 的维基百科要的常常不一样。
    public static func host(ofURL url: String) -> String? {
        guard let c = URLComponents(string: url), let scheme = c.scheme?.lowercased(), ["http", "https"].contains(scheme),
              var host = c.host?.lowercased() else { return nil }
        while host.hasSuffix(".") { host.removeLast() }
        if host.hasPrefix("www."), host.dropFirst(4).contains(".") { host.removeFirst(4) }
        return host.isEmpty || host.count > 253 ? nil : host
    }

    /// 是不是地址栏。各家的记号不一样，但不会撞，所以不分浏览器，一起认。
    private static func isAddressBar(_ a: [String: AXAttribute]) -> Bool {
        // Safari；Arc 和 Dia（按 ⌘T、⌘L 弹出来的那条）
        if ["WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD", "commandBarTextField"].contains(a.text("AXIdentifier")) { return true }
        // Firefox
        if a.text("AXDOMIdentifier") == "urlbar-input" { return true }
        // Chrome、Edge、Brave 等；Opera；Vivaldi
        let classes = a.texts("AXDOMClassList")
        return classes.contains("OmniboxViewViews") || classes.contains("AddressTextfieldView") || classes.contains("UrlBar-UrlField")
    }

    /// 按域名定中英的浏览器（bundle id）。装成应用的网页（PWA）不在里面：它自己就是一个应用，按应用记。
    public static let browsers: Set<String> = [
        "com.apple.Safari", "com.apple.SafariTechnologyPreview",
        "com.google.Chrome", "com.google.Chrome.beta", "com.google.Chrome.dev", "com.google.Chrome.canary", "org.chromium.Chromium",
        "com.microsoft.edgemac", "com.microsoft.edgemac.Beta", "com.microsoft.edgemac.Dev", "com.microsoft.edgemac.Canary",
        "com.brave.Browser", "com.brave.Browser.beta", "com.brave.Browser.nightly",
        "company.thebrowser.Browser", "company.thebrowser.dia",
        "com.vivaldi.Vivaldi", "com.operasoftware.Opera",
        "org.mozilla.firefox", "org.mozilla.firefoxdeveloperedition", "org.mozilla.nightly", "app.zen-browser.zen",
    ]

    /// 输入法菜单里的一行：认出来的是哪个网站。
    public static func menuLine(_ focus: PageFocus) -> String {
        switch focus {
        case let .site(host): return "网站：\(host)"
        case .addressBar: return "网站：在地址栏里，默认英文"
        case .noSite: return "网站：这个页面没有域名，默认英文"
        case .elsewhere: return "网站：不在网页里，中英状态不变"
        case .denied: return "网站：没有辅助功能权限，读不到网址，默认英文"
        case .noAnswer: return "网站：浏览器没回应，中英状态不变"
        }
    }
}

extension Dictionary where Key == String, Value == AXAttribute {
    func text(_ name: String) -> String? {
        if case let .text(s)? = self[name] { return s }
        return nil
    }
    func texts(_ name: String) -> [String] {
        if case let .texts(s)? = self[name] { return s }
        return []
    }
    func node(_ name: String) -> AXNode? {
        if case let .node(n)? = self[name] { return n }
        return nil
    }
}
