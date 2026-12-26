// 看样子：真的 NSTextView 里放一段没上屏的字，下面是真的候选条，截一张屏幕，内嵌和普通两种模式各两张
// （刚打完、可能转错的第一处改上去）。设了 REMOTE_IME_SCREENSHOT_DIR 才跑，图存在那里（CI 上传成 macos-icons）。
// 段的状态是真词库的服务端给的（打 wzuumzzgjwyiwz，再 toggleChange），原样抄在这里：CI 上的服务端用的是小样本词库。
// 和装好的输入法差在：文字是测试放进去的，不经过系统的输入法那一层；别的（文字怎么画、候选条怎么摆）是同一份代码。

import Cocoa
import XCTest
@testable import RemoteImeCore
@testable import RemoteImeUI

final class LookTests: XCTestCase {
    /// 刚打完：尾数没增加一位（应该是“位数每增加一位”）。
    static let typed = #"{"units":[{"kind":"hanzi","text":"尾","keys":"wz"},{"kind":"hanzi","text":"数","keys":"uu"},{"kind":"hanzi","text":"没","keys":"mz","sep":true},{"kind":"hanzi","text":"增","keys":"zg"},{"kind":"hanzi","text":"加","keys":"jw"},{"kind":"hanzi","text":"一","keys":"yi","sep":true},{"kind":"hanzi","text":"位","keys":"wz"}],"cursor":7,"lang":"zh","candidates":{"items":[{"text":"以为","kind":"word"},{"text":"一味","kind":"word"},{"text":"一为","kind":"word"},{"text":"为","kind":"char"},{"text":"味","kind":"char"}],"page":0,"pages":92,"highlight":-1},"changes":[{"text":"没→每"},{"text":"尾数→位数"}],"text":"尾数没增加一位"}"#
    /// 第一处改上去了：尾数每增加一位。
    static let changed = #"{"units":[{"kind":"hanzi","text":"尾","keys":"wz"},{"kind":"hanzi","text":"数","keys":"uu"},{"kind":"hanzi","text":"每","keys":"mz","sep":true},{"kind":"hanzi","text":"增","keys":"zg","sep":true},{"kind":"hanzi","text":"加","keys":"jw"},{"kind":"hanzi","text":"一","keys":"yi","sep":true},{"kind":"hanzi","text":"位","keys":"wz"}],"cursor":7,"lang":"zh","candidates":{"items":[{"text":"以为","kind":"word"},{"text":"一味","kind":"word"},{"text":"一为","kind":"word"},{"text":"为","kind":"char"},{"text":"味","kind":"char"}],"page":0,"pages":92,"highlight":-1,"dismiss":true},"changes":[{"text":"没→每","applied":true},{"text":"尾数→位数"}],"text":"尾数每增加一位"}"#

    private func wait(_ what: String, _ seconds: TimeInterval = 10, until cond: () -> Bool) {
        let end = Date().addingTimeInterval(seconds)
        while !cond() && Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.01)) }
        XCTAssertTrue(cond(), "等不到：\(what)")
    }

    func testInlineAndPanelMode() throws {
        let env = ProcessInfo.processInfo.environment
        guard let dir = env["REMOTE_IME_SCREENSHOT_DIR"], let ws = env["REMOTE_IME_TEST_URL"].flatMap(URL.init(string:)) else {
            throw XCTSkip("没有 REMOTE_IME_SCREENSHOT_DIR 或 REMOTE_IME_TEST_URL")
        }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        let screen = try XCTUnwrap(NSScreen.main).frame

        let window = NSWindow(contentRect: NSRect(x: 120, y: screen.height - 420, width: 620, height: 190),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.title = "未命名"
        let view = NSTextView(frame: window.contentLayoutRect)
        view.font = NSFont.systemFont(ofSize: 18)
        view.textContainerInset = NSSize(width: 14, height: 14)
        window.contentView = view
        window.makeKeyAndOrderFront(nil)
        app.activate(ignoringOtherApps: true)
        window.makeFirstResponder(view)
        defer { window.close() }

        var sizes = 0
        let panel = CandidatePanel()
        panel.onMessage = { type, _ in if type == "size" { sizes += 1 } }
        panel.load(try XCTUnwrap(Display.barPageURL(webSocket: ws)))
        wait("页面加载好") { panel.ready }
        var config = Config()
        config.barSkin = "macos"

        for (name, json) in [("1", Self.typed), ("2", Self.changed)] {
            let state = try JSONDecoder().decode(SegmentState.self, from: Data(json.utf8))
            for panelMode in [false, true] {
                view.string = "1. " // 前面没有汉字，和取状态时一样
                view.setSelectedRange(NSRange(location: (view.string as NSString).length, length: 0))
                let m = panelMode ? nil : Display.marked(state, config: config)
                // 和 Controller.swift 的 show、hold 一样：整段一条细线；普通模式只放占位
                let text = NSAttributedString(string: m?.text ?? Display.panelPlaceholder,
                                              attributes: [.underlineStyle: NSUnderlineStyle.single.rawValue])
                view.setMarkedText(text, selectedRange: NSRange(location: m?.cursor ?? 0, length: 0),
                                   replacementRange: NSRange(location: NSNotFound, length: 0))
                XCTAssertTrue(view.hasMarkedText())
                let at = view.markedRange().location + (m?.barIndex ?? 0)
                let line = view.firstRect(forCharacterRange: NSRange(location: at, length: 1), actualRange: nil)
                let before = sizes
                panel.show(payload: try XCTUnwrap(Display.barPayload(state, config: config, withSegment: panelMode)), below: line)
                wait("画完") { sizes > before && panel.visible }
                RunLoop.main.run(until: Date().addingTimeInterval(1)) // 等候选条露出来、挪好
                let bar = try XCTUnwrap(panel.occupied)
                XCTAssertLessThanOrEqual(bar.maxY, line.minY, "候选条在字的下面")
                XCTAssertEqual(bar.minX, line.minX, accuracy: 12, "对着正在打的词")

                let shot = window.frame.insetBy(dx: -24, dy: -24)
                let file = "\(dir)/look-\(panelMode ? "panel" : "inline")-\(name).png"
                let p = Process()
                p.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
                p.arguments = ["-x", "-R", "\(Int(shot.minX)),\(Int(screen.height - shot.maxY)),\(Int(shot.width)),\(Int(shot.height))", file]
                try p.run()
                p.waitUntilExit()
                panel.hide()
                view.unmarkText()
            }
        }
    }
}
