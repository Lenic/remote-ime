// 看样子：真的 NSTextView 里放一段没上屏的字，下面是真的候选条，截一张屏幕，内嵌和普通两种模式各三张
// （刚打完、两处都改上去、四处改法圈一处）。设了 REMOTE_IME_SCREENSHOT_DIR 才跑，图存在那里（CI 上传成 macos-icons）。
// 段的状态是真词库的服务端给的（打编码，再按数字），原样抄在这里：CI 上的服务端用的是小样本词库。
// 和装好的输入法差在：文字是测试放进去的，不经过系统的输入法那一层；别的（文字怎么画、候选条怎么摆）是同一份代码。

import Cocoa
import XCTest
@testable import RemoteImeCore
@testable import RemoteImeUI

final class LookTests: XCTestCase {
    /// 刚打完：一句：尾数没增加一位（应该是“一句：位数每增加一位”），开头的词选过，是锁定的。
    static let typed = #"{"units":[{"kind":"hanzi","text":"一","keys":"yi","lockId":1,"lockStart":true},{"kind":"hanzi","text":"句","keys":"ju","lockId":1},{"kind":"punct","text":"："},{"kind":"hanzi","text":"尾","keys":"wz"},{"kind":"hanzi","text":"数","keys":"uu"},{"kind":"hanzi","text":"没","keys":"mz","sep":true},{"kind":"hanzi","text":"增","keys":"zg"},{"kind":"hanzi","text":"加","keys":"jw"},{"kind":"hanzi","text":"一","keys":"yi","sep":true},{"kind":"hanzi","text":"位","keys":"wz"}],"cursor":10,"lang":"zh","candidates":{"items":[{"text":"以为","kind":"word"},{"text":"一味","kind":"word"},{"text":"一为","kind":"word"},{"text":"为","kind":"char"},{"text":"味","kind":"char"}],"page":0,"pages":92,"highlight":-1},"changes":[{"digit":6,"text":"没→每"},{"digit":7,"text":"尾数→位数"}],"text":"一句：尾数没增加一位"}"#
    /// 两处都改上去了：一句：位数每增加一位。
    static let changed = #"{"units":[{"kind":"hanzi","text":"一","keys":"yi","lockId":1,"lockStart":true},{"kind":"hanzi","text":"句","keys":"ju","lockId":1},{"kind":"punct","text":"："},{"kind":"hanzi","text":"位","keys":"wz"},{"kind":"hanzi","text":"数","keys":"uu"},{"kind":"hanzi","text":"每","keys":"mz","sep":true},{"kind":"hanzi","text":"增","keys":"zg","sep":true},{"kind":"hanzi","text":"加","keys":"jw"},{"kind":"hanzi","text":"一","keys":"yi","sep":true},{"kind":"hanzi","text":"位","keys":"wz"}],"cursor":10,"lang":"zh","candidates":{"items":[{"text":"以为","kind":"word"},{"text":"一味","kind":"word"},{"text":"一为","kind":"word"},{"text":"为","kind":"char"},{"text":"味","kind":"char"}],"page":0,"pages":92,"highlight":-1,"dismiss":true},"changes":[{"digit":6,"text":"没→每","applied":true},{"digit":7,"text":"尾数→位数","applied":true}],"text":"一句：位数每增加一位"}"#
    /// 四处改法，后面两处和前面的碰着同一个字；圈了第三处。
    static let four = #"{"units":[{"kind":"hanzi","text":"浙","keys":"ve"},{"kind":"hanzi","text":"江","keys":"jd"},{"kind":"hanzi","text":"台","keys":"tl"},{"kind":"hanzi","text":"州","keys":"vb"},{"kind":"hanzi","text":"的","keys":"de","sep":true},{"kind":"hanzi","text":"永","keys":"ys","sep":true},{"kind":"hanzi","text":"宁","keys":"n;"},{"kind":"hanzi","text":"塔","keys":"ta","sep":true},{"kind":"hanzi","text":"桥","keys":"qc"},{"kind":"hanzi","text":"是","keys":"ui","sep":true},{"kind":"hanzi","text":"一","keys":"yi"},{"kind":"hanzi","text":"个","keys":"ge"},{"kind":"hanzi","text":"步","keys":"bu","sep":true},{"kind":"hanzi","text":"行","keys":"x;"},{"kind":"hanzi","text":"桥","keys":"qc"}],"cursor":15,"lang":"zh","candidates":{"items":[{"text":"步行桥","kind":"word"},{"text":"姓乔","kind":"word"},{"text":"星桥","kind":"word"},{"text":"桥","kind":"char"},{"text":"乔","kind":"char"}],"page":0,"pages":37,"highlight":-1,"dismiss":true},"changes":[{"digit":6,"text":"不行→不幸"},{"digit":7,"text":"巧→桥"},{"digit":8,"text":"不行巧→步行桥","applied":true},{"digit":9,"text":"不行巧→不幸桥"}],"text":"浙江台州的永宁塔桥是一个步行桥"}"#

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

        for (name, json) in [("1", Self.typed), ("2", Self.changed), ("3", Self.four)] {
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
