// 候选条（docs/architecture.md 第 1 节、1.2 节）：浮动面板里放一个 WKWebView，页面是服务端提供的
// server/web/bar.html，加载一次后常驻。外壳把 seg.state 里的候选（Display.barPayload）交给页面的
// remoteIme.render，页面画完回报大小，外壳据此调面板大小、放到光标那一行下面。
//
// 收起着的面板要等页面画好这一次的内容（回报 shown）、面板也放到了新位置，才露出来：
// 先露出来的话，会在新位置闪一下上次的候选。
//
// 面板一直留在屏幕上，收起时只把透明度设成 0（第 0 步：省掉每次重新显示窗口的耗时）；
// 不接收鼠标、不抢焦点。页面加载失败（服务端没开）时，连上服务端后再加载一次。
//
// 液态玻璃皮肤：玻璃是系统的控件，垫在透明的网页底下（BarGlass.swift）。每次画都告诉页面现在能不能用玻璃，
// 用不用由页面按皮肤定，回报大小时带上圆角。

import Cocoa
import WebKit

public final class CandidatePanel: NSObject, WKNavigationDelegate {
    /// 页面发来的消息（ready / size / shown），测试和调试用。
    public var onMessage: ((String, [String: Any]) -> Void)?
    /// 页面加载好了、可以画了。
    public private(set) var ready = false
    /// 正在显示（透明度不是 0）。
    public private(set) var visible = false

    /// 等 shown 最多等这么久（秒）：显示器不刷新时页面的动画帧不来
    private static let revealWait: TimeInterval = 0.05
    /// 页面加载完以后，等 ready 最多等这么久（秒）
    private static let readyWait: TimeInterval = 1

    /// 鼠标在哪（测试里换成固定的）
    var mouseLocation: () -> NSPoint = { NSEvent.mouseLocation }

    private let panel: NSPanel
    private let web: WKWebView
    /// 垫在网页底下的玻璃，第一次要用时才建
    private(set) var glass: NSView?
    /// 玻璃里面的空视图，它的外观就是玻璃现在的深浅
    private(set) var glassContent: NSView?
    private var glassLook: NSKeyValueObservation?
    private var pageURL: URL?
    /// 正在加载，还没说可以画
    private(set) var loading = false
    /// 正在进行的那次加载，被它取代的上一次报的失败不管
    private var navigation: WKNavigation?
    /// 还没加载好时要画的内容，加载好了马上画
    private var pendingPayload: String?
    /// 最近一次要画的是第几次（页面回报大小时带回来，过期的不管）
    private var renderId = 0
    private var wantVisible = false
    private var lineRect = NSRect.zero
    /// 页面最近一次回报的大小；还没回报过时先按一行候选估
    private var size = NSSize(width: 300, height: 36)
    /// 页面四边留给阴影的空白，算在 size 里；对齐光标、避让时只算里面的候选条
    private var margin: CGFloat = 0

    /// 液态玻璃现在能不能用。
    public static var glassAvailableNow: Bool { BarGlass.available }

    /// 能不能用玻璃（测试里换成固定的）
    var glassAvailable: () -> Bool = { BarGlass.available }

    /// activeGlass：玻璃画成“正在用的窗口”那样，要用未公开的接口（ActiveLookPanel），默认不用。
    public init(activeGlass: Bool = false) {
        let config = WKWebViewConfiguration()
        let ucc = WKUserContentController()
        config.userContentController = ucc
        let rect = NSRect(x: 0, y: 0, width: 10, height: 10)
        let style: NSWindow.StyleMask = [.borderless, .nonactivatingPanel]
        panel = activeGlass
            ? ActiveLookPanel(contentRect: rect, styleMask: style, backing: .buffered, defer: false)
            : NSPanel(contentRect: rect, styleMask: style, backing: .buffered, defer: false)
        panel.level = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.popUpMenuWindow)))
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.ignoresMouseEvents = true
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        panel.alphaValue = 0
        web = WKWebView(frame: panel.contentView!.bounds, configuration: config)
        web.autoresizingMask = [.width, .height]
        web.setValue(false, forKey: "drawsBackground")
        super.init()
        ucc.add(WeakHandler(self), name: "remoteIme")
        web.navigationDelegate = self
        panel.contentView!.addSubview(web)
        panel.orderFrontRegardless()
    }

    /// 加载候选条页面。连着服务端时外壳随时会调：地址变了（页面有新版本、换了服务端）或者上次没加载成功才真的加载。
    /// 正显示着时先不换，免得闪一下，收起以后再调到时换。
    public func load(_ url: URL) {
        if url == pageURL && (ready || loading) { return }
        if ready && wantVisible { return }
        pageURL = url
        ready = false
        loading = true
        navigation = web.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 5))
    }

    /// 画候选条，放在 lineRect（屏幕坐标，光标那一行）下面；下面放不下就放上面。
    /// lineRect 是零（应用给不出位置）时，正显示着就留在原处，否则放在鼠标旁边。
    public func show(payload: String, below lineRect: NSRect) {
        if lineRect != .zero {
            self.lineRect = lineRect
        } else if !wantVisible {
            self.lineRect = LineRect.beside(mouse: mouseLocation())
        }
        wantVisible = true
        if !panel.isVisible { panel.orderFrontRegardless() }
        guard ready else {
            pendingPayload = payload
            return
        }
        render(payload)
    }

    public func hide() {
        wantVisible = false
        pendingPayload = nil
        if visible {
            panel.alphaValue = 0
            visible = false
        }
    }

    /// 候选条占着（或者马上要占）的地方，光标旁的提示要避开；没在显示时是 nil。
    /// 不算四边的阴影。页面画好、量好大小要一会儿，这之前按上次的大小算。
    public var occupied: NSRect? {
        wantVisible ? place(barSize) : nil
    }

    /// 测试用：面板在屏幕上的位置，带四边的空白。
    var frame: NSRect { panel.frame }

    /// 测试用：在页面里跑一段 JS。
    public func evaluate(_ js: String, completion: @escaping (Any?, Error?) -> Void) {
        web.evaluateJavaScript(js, completionHandler: completion)
    }

    private func render(_ payload: String) {
        renderId += 1
        // payload 是 JSON，本身就是合法的 JS 表达式；id 换成这次的
        web.evaluateJavaScript("remoteIme.render(Object.assign(\(payload), {id: \(renderId), glass: \(glassAvailable()), dark: \(glassDark)}))", completionHandler: nil)
    }

    /// 按页面这次回报的圆角垫好玻璃，正好垫住候选条，不算四边的空白；页面没要就收起来。
    private func setGlass(radius: CGFloat?) {
        guard let radius = radius else {
            glass?.isHidden = true
            return
        }
        if glass == nil, let (view, content) = BarGlass.make() {
            view.autoresizingMask = [.width, .height]
            panel.contentView!.addSubview(view, positioned: .below, relativeTo: web)
            glass = view
            glassContent = content
            // 只告诉页面，不改网页视图的 appearance：换深浅的通知可能正好在系统排版的中途来，别的应用有在那时
            // 改视图外观就崩溃的报告（ardia-browser/ardia 的 issue 12446），输入法崩了打不了字，不冒这个险
            glassLook = content.observe(\.effectiveAppearance) { [weak self] _, _ in self?.tellLook() }
        }
        guard let glass = glass else { return }
        BarGlass.setRadius(radius, of: glass)
        glass.frame = panel.contentView!.bounds.insetBy(dx: margin, dy: margin)
        glass.isHidden = false
    }

    /// 玻璃现在是不是深色的；还没有玻璃时按系统的算。
    private var glassDark: Bool {
        (glassContent ?? web).effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
    }

    /// 玻璃自己换了深浅：让页面的字跟着换，不用重画候选。
    private func tellLook() {
        guard ready else { return }
        web.evaluateJavaScript("remoteIme.look(\(glassDark))", completionHandler: nil)
    }

    fileprivate func receive(_ body: Any) {
        guard let m = body as? [String: Any], let type = m["type"] as? String else { return }
        switch type {
        case "ready":
            ready = true
            loading = false
            if let p = pendingPayload, wantVisible {
                pendingPayload = nil
                render(p)
            }
        case "size":
            guard (m["id"] as? Int) == renderId, wantVisible,
                  let w = (m["w"] as? NSNumber)?.doubleValue, let h = (m["h"] as? NSNumber)?.doubleValue, w > 0, h > 0 else { break }
            size = NSSize(width: w, height: h)
            margin = CGFloat((m["margin"] as? NSNumber)?.doubleValue ?? 0)
            panel.setFrame(place(barSize).insetBy(dx: -margin, dy: -margin), display: true)
            setGlass(radius: (m["glass"] as? NSNumber).map { CGFloat($0.doubleValue) })
            if !visible {
                let id = renderId
                DispatchQueue.main.asyncAfter(deadline: .now() + CandidatePanel.revealWait) { [weak self] in self?.reveal(id) }
            }
        case "shown":
            if let id = m["id"] as? Int { reveal(id) }
        default:
            break
        }
        onMessage?(type, m)
    }

    /// 第 id 次画的内容已经在页面上了，露出面板。之后又画过、或者已经收起了就不管。
    private func reveal(_ id: Int) {
        guard id == renderId, wantVisible, !visible else { return }
        panel.alphaValue = 1
        visible = true
    }

    /// 候选条本身的大小，不算四边的空白
    private var barSize: NSSize {
        NSSize(width: size.width - margin * 2, height: size.height - margin * 2)
    }

    /// 放在光标那一行下面；下面放不下就放上面。
    private func place(_ size: NSSize) -> NSRect {
        var origin = NSPoint(x: lineRect.minX, y: lineRect.minY - size.height - 2)
        let screen = NSScreen.screens.first { $0.frame.contains(lineRect.origin) } ?? NSScreen.main
        if let vf = screen?.visibleFrame {
            if origin.y < vf.minY { origin.y = lineRect.maxY + 2 }
            origin.x = min(max(origin.x, vf.minX), vf.maxX - size.width)
        }
        return NSRect(origin: origin, size: size)
    }

    // MARK: - WKNavigationDelegate

    public func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        // 加载完了页面却没说可以画（服务端回了 404、页面的脚本没取到）：算没成功，下次再加载
        DispatchQueue.main.asyncAfter(deadline: .now() + CandidatePanel.readyWait) { [weak self] in
            guard let self = self, navigation === self.navigation, !self.ready else { return }
            self.loading = false
        }
    }

    public func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if navigation === self.navigation { loading = false }
    }

    public func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if navigation === self.navigation { loading = false }
    }

    public func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        // 网页进程崩了：下次连上服务端时重新加载
        ready = false
        loading = false
        hide()
    }
}

/// WKUserContentController 强引用消息处理者，用一个弱引用的转手免得循环引用。
private final class WeakHandler: NSObject, WKScriptMessageHandler {
    weak var target: CandidatePanel?
    init(_ target: CandidatePanel) { self.target = target }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.receive(message.body)
    }
}
