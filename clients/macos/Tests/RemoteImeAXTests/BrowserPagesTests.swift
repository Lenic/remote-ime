// 开真的浏览器，看读不读得到现在在哪个网站上、换标签页和进地址栏时有没有收到通知。
//
// 由 tools/test/macos-browsers.test.ts 在 CI 上跑：它起两个网页（localhost 和 127.0.0.1，当两个网站），把地址用
// 环境变量交过来。会开浏览器、按键盘，所以平时不跑。没有辅助功能权限时跳过。
//
// 这里试的是“读得对不对”，不试快慢。CI 的 Mac 刚开机，系统自己的后台任务占满了 CPU（4 个核，负载 20 多），
// 浏览器回一个问题要 20 到 300 ms，走到 Firefox 的网页要问二十来个，平时那 0.6 秒常常不够，每次都从头再来，
// 连着 10 秒读不完。所以这里把限时放宽到读得完；平时的限时下读得怎么样，只记下来，不算失败。

import AppKit
import XCTest
import RemoteImeCore
@testable import RemoteImeAX

final class BrowserPagesTests: XCTestCase {
    private struct Browser {
        let name: String
        let id: String
        /// 全新的配置，不出欢迎页
        var args: [String] = []
    }

    private var port = ""

    /// 放宽的限时（秒）：每问一次、读一次总共。浏览器真的不回话时还是会停
    private static let callTimeout: Float = 3
    private static let totalTimeout: TimeInterval = 10

    override func setUpWithError() throws {
        guard let p = ProcessInfo.processInfo.environment["REMOTE_IME_PAGES_PORT"] else {
            throw XCTSkip("没有给网页的端口")
        }
        port = p
    }

    private func temp(_ name: String) -> String {
        let dir = NSTemporaryDirectory() + "remote-ime-\(name)-\(UUID().uuidString)"
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        return dir
    }

    func testSafari() throws { try run(Browser(name: "Safari", id: "com.apple.Safari")) }

    func testChrome() throws {
        try run(Browser(name: "Google Chrome", id: "com.google.Chrome",
                        args: ["--no-first-run", "--no-default-browser-check", "--user-data-dir=\(temp("chrome"))"]))
    }

    func testEdge() throws {
        try run(Browser(name: "Microsoft Edge", id: "com.microsoft.edgemac",
                        args: ["--no-first-run", "--no-default-browser-check", "--user-data-dir=\(temp("edge"))"]))
    }

    func testFirefox() throws {
        // 不自己更新：开了半分钟左右它会去下载新版本、换掉自己的文件，占满 CPU，之后开的标签页只剩“需要重启”
        // （CI 上看到过）。更新的开关不在配置文件里，要用企业策略关
        let policy = UserDefaults(suiteName: "org.mozilla.firefox")
        let keys = ["EnterprisePoliciesEnabled", "DisableAppUpdate"]
        for k in keys { policy?.set(true, forKey: k) }
        policy?.synchronize()
        defer { for k in keys { policy?.removeObject(forKey: k) } }

        let profile = temp("firefox")
        // 不出第一次打开的欢迎框，它是模态的，挡住网页
        try """
        user_pref("browser.aboutwelcome.enabled", false);
        user_pref("browser.preonboarding.enabled", false);
        user_pref("browser.shell.checkDefaultBrowser", false);
        user_pref("browser.startup.homepage_override.mstone", "ignore");
        user_pref("datareporting.policy.dataSubmissionPolicyBypassNotification", true);
        user_pref("termsofuse.bypassNotification", true);
        """.write(toFile: profile + "/user.js", atomically: true, encoding: .utf8)
        try run(Browser(name: "Firefox", id: "org.mozilla.firefox", args: ["-no-remote", "-profile", profile]))
    }

    /// swift test 要等跑完才把输出放出来，卡住时什么也看不到，所以写进文件
    private func log(_ line: String) {
        guard let path = ProcessInfo.processInfo.environment["REMOTE_IME_PAGES_LOG"], let f = FileHandle(forWritingAtPath: path) else { return }
        f.seekToEndOfFile()
        f.write(Data((line + "\n").utf8))
        f.closeFile()
    }

    private func pump(_ seconds: TimeInterval) { RunLoop.main.run(until: Date(timeIntervalSinceNow: seconds)) }

    private func open(_ b: Browser, _ url: String, args: [String] = []) {
        let p = Process()
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        if args.isEmpty {
            p.executableURL = URL(fileURLWithPath: "/usr/bin/open")
            p.arguments = ["-b", b.id, url]
        } else {
            // 直接运行程序：open -n --args 在 CI 上会卡住
            let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: b.id)!
            p.executableURL = Bundle(url: app)?.executableURL
            p.arguments = args + [url]
        }
        try? p.run()
        if args.isEmpty { p.waitUntilExit() }
    }

    private func key(_ code: CGKeyCode, _ flags: CGEventFlags, _ pid: pid_t) {
        for down in [true, false] {
            let e = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down)
            e?.flags = flags
            e?.postToPid(pid)
        }
    }

    /// 机器有多忙：最近 1 分钟的负载。比核数大很多就是 CPU 不够分
    private var load: String {
        var a = [0.0]
        getloadavg(&a, 1)
        return String(format: "负载 %.1f（%d 个核）", a[0], ProcessInfo.processInfo.activeProcessorCount)
    }

    /// 反复读，直到读到想要的；写一行用了多久。
    private func wait(_ b: Browser, _ pages: BrowserPages, _ pid: pid_t, _ what: String, for want: PageFocus, _ timeout: TimeInterval = 30) {
        let start = Date()
        var last: PageFocus?
        var seen: [String] = []
        while Date().timeIntervalSince(start) < timeout {
            let t0 = Date()
            if last == nil { log("  读：\(what)") }
            var got: PageFocus?
            pages.read(pid: pid) { got = $0 }
            while got == nil { pump(0.002) }
            let ms = Date().timeIntervalSince(t0) * 1000
            last = got
            seen.append("\(got!) \(Int(ms))ms")
            if got == want {
                log("\(b.name)：\(what) → \(want)，等了 \(Int(Date().timeIntervalSince(start) * 1000)) ms，读了 \(seen.count) 次，最后一次 \(String(format: "%.1f", ms)) ms，\(load)")
                return
            }
            pump(0.1)
        }
        log("\(b.name)：\(what) 没读到 \(want)，\(load)；每次读到的：\(seen.joined(separator: "、"))\n\(dump(pid))")
        XCTFail("\(b.name)：\(what) 没读到 \(want)，最后是 \(String(describing: last))")
    }

    /// 等到收到过通知。机器忙的时候通知会晚一点，所以不是等一个固定的时间
    private func waitForChange(_ b: Browser, _ what: String, _ count: () -> Int) {
        let limit = Date(timeIntervalSinceNow: 10)
        while count() == 0, Date() < limit { pump(0.05) }
        log("\(b.name)：\(what)收到 \(count()) 个通知")
        XCTAssertGreaterThan(count(), 0, "\(b.name)：\(what)没有通知")
    }

    /// 从有焦点的元素往上写出来，查问题用。
    private func dump(_ pid: pid_t) -> String {
        func get(_ e: AXUIElement, _ name: String) -> AnyObject? {
            var v: CFTypeRef?
            return AXUIElementCopyAttributeValue(e, name as CFString, &v) == .success ? v : nil
        }
        let app = AXUIElementCreateApplication(pid)
        var lines = ["前台：\(NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "?")"]
        if let w = get(app, "AXFocusedWindow") {
            lines.append("窗口：\(get(w as! AXUIElement, "AXTitle") ?? "?" as AnyObject) AXDocument=\(String(describing: get(w as! AXUIElement, "AXDocument")))")
        }
        var e = get(app, "AXFocusedUIElement")
        for _ in 0..<40 {
            guard let x = e, CFGetTypeID(x) == AXUIElementGetTypeID() else { break }
            let el = x as! AXUIElement
            lines.append("  " + ["AXRole", "AXSubrole", "AXIdentifier", "AXDOMIdentifier", "AXDOMClassList", "AXURL"].compactMap { n in
                get(el, n).map { "\(n)=\($0)" }
            }.joined(separator: " "))
            e = get(el, "AXParent")
        }
        return lines.joined(separator: "\n")
    }

    private func run(_ b: Browser) throws {
        guard NSWorkspace.shared.urlForApplication(withBundleIdentifier: b.id) != nil else { throw XCTSkip("没装 \(b.name)") }
        guard AXIsProcessTrusted() else { throw XCTSkip("没有辅助功能权限") }
        log("\(b.name)：打开")
        open(b, "http://localhost:\(port)/", args: b.args)
        log("\(b.name)：等它起来")
        var app: NSRunningApplication?
        let limit = Date(timeIntervalSinceNow: 30)
        while app == nil, Date() < limit {
            pump(0.2)
            app = NSRunningApplication.runningApplications(withBundleIdentifier: b.id).first { $0.isFinishedLaunching }
        }
        log("\(b.name)：\(app.map { "起来了 \($0.processIdentifier)" } ?? "没起来")")
        guard let app = app else { return XCTFail("\(b.name) 没起来") }
        defer { app.forceTerminate() }
        let version = Bundle(url: app.bundleURL!)?.infoDictionary?["CFBundleShortVersionString"] ?? "?"
        log("\(b.name) \(version)")
        app.activate(options: [])
        let pid = app.processIdentifier
        let pages = BrowserPages(callTimeout: Self.callTimeout, totalTimeout: Self.totalTimeout)
        var notified = 0
        pages.onChange = { notified += 1 }

        wait(b, pages, pid, "打开第一个网站", for: .site("localhost"), 60)
        open(b, "http://127.0.0.1:\(port)/")
        wait(b, pages, pid, "在新标签页打开第二个网站", for: .site("127.0.0.1"))
        pump(1)
        notified = 0
        key(48, .maskControl, pid) // ⌃Tab
        wait(b, pages, pid, "⌃Tab 换标签页", for: .site("localhost"))
        waitForChange(b, "换标签页") { notified }
        // 平时读一次要多久，有几次超过平时的限时
        var times: [Double] = []
        for _ in 0..<15 {
            let t0 = Date()
            var got = false
            pages.read(pid: pid) { _ in got = true }
            while !got { pump(0.002) }
            times.append(Date().timeIntervalSince(t0) * 1000)
            pump(0.05)
        }
        times.sort()
        let slow = times.filter { $0 > BrowserPages.totalTimeout * 1000 }.count
        log(String(format: "%@：连着读 15 次，中位 %.1f ms，最慢 %.1f ms，%d 次超过平时的限时，%@", b.name, times[7], times[14], slow, load))

        // 放在最后：Chrome 每个标签页记着自己的焦点，先进了地址栏，换回来时还在地址栏里
        notified = 0
        key(37, .maskCommand, pid) // ⌘L
        wait(b, pages, pid, "⌘L", for: .addressBar)
        waitForChange(b, "进地址栏") { notified }

        // 远程打字的框：不能编辑的元素也问得到它在哪、多大
        XCTAssertNil(BrowserPages.findBox(pid: pid, id: "typing-box"))
        open(b, "http://localhost:\(port)/box")
        var rect: CGRect?
        let until = Date(timeIntervalSinceNow: 30)
        while rect == nil, Date() < until {
            pages.box(pid: pid, id: "typing-box") { rect = $0 }
            pump(0.3)
        }
        log("\(b.name)：框在 \(String(describing: rect))")
        XCTAssertEqual(rect.map { [$0.width.rounded(), $0.height.rounded()] }, [300, 40], "\(b.name)\n\(dump(pid))")
        pages.stop()
    }
}
