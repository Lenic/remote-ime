// 候选条面板连真的服务端（tools/test/macos.test.ts 起的小样本服务端）：加载 server/web/bar.html，
// 交一份候选进去，看页面画出来的候选、高亮和回报的大小。没有 REMOTE_IME_TEST_URL 时跳过。
// 面板在屏幕上的位置、和应用里光标的对齐，只能在真的 Mac 上看。

import Cocoa
import XCTest
@testable import RemoteImeCore
@testable import RemoteImeUI

final class CandidatePanelTests: XCTestCase {
    func wait(_ what: String, _ seconds: TimeInterval = 10, until cond: () -> Bool) {
        let end = Date().addingTimeInterval(seconds)
        while !cond() && Date() < end {
            RunLoop.main.run(until: Date().addingTimeInterval(0.01))
        }
        XCTAssertTrue(cond(), "等不到：\(what)")
    }

    /// 候选条外框现在用的样式。
    func style(_ panel: CandidatePanel, _ name: String) -> String? {
        var value: String?
        panel.evaluate("getComputedStyle(document.querySelector('.box')).getPropertyValue('\(name)')") { r, _ in value = r as? String }
        wait("取样式 \(name)") { value != nil }
        return value
    }

    func testRendersCandidatesFromServerPage() throws {
        guard let ws = ProcessInfo.processInfo.environment["REMOTE_IME_TEST_URL"].flatMap(URL.init(string:)) else {
            throw XCTSkip("没有 REMOTE_IME_TEST_URL")
        }
        _ = NSApplication.shared
        let page = try XCTUnwrap(Display.barPageURL(webSocket: ws))
        let panel = CandidatePanel()
        // 等的是页面回报大小（画完、量好）；shown 靠 requestAnimationFrame，CI 的机器上没有显示器时不一定来
        var sizes: [[String: Any]] = []
        panel.onMessage = { type, m in
            if type == "size" { sizes.append(m) }
        }
        XCTAssertNil(panel.occupied, "没在显示：不用避开")
        panel.load(page)
        wait("页面加载好") { panel.ready }

        var state = SegmentState(units: [], cursor: 0, lang: .zh,
                                 candidates: CandidateBar(items: [CandidateItem(text: "你好"), CandidateItem(text: "<你>"),
                                                                  CandidateItem(text: "尼")], page: 1, pages: 3, highlight: 1),
                                 text: "")
        let payload = try XCTUnwrap(Display.barPayload(state, config: Config()))
        panel.show(payload: payload, below: NSRect(x: 200, y: 400, width: 2, height: 18))
        wait("画完") { sizes.count >= 1 }
        wait("露出来") { panel.visible }
        let w = (sizes.last?["w"] as? NSNumber)?.doubleValue ?? 0
        let h = (sizes.last?["h"] as? NSNumber)?.doubleValue ?? 0
        XCTAssertGreaterThan(w, 40)
        XCTAssertGreaterThan(h, 10)
        XCTAssertEqual(panel.occupied?.size, NSSize(width: w, height: h))

        var snap: [String: Any]?
        panel.evaluate("remoteIme.snapshot()") { r, _ in snap = r as? [String: Any] }
        wait("取画面") { snap != nil }
        XCTAssertEqual(snap?["items"] as? [String], ["你好", "<你>", "尼"])
        XCTAssertEqual((snap?["highlight"] as? NSNumber)?.intValue, 1)
        var pager: String?
        panel.evaluate("document.querySelector('.page')?.textContent ?? ''") { r, _ in pager = r as? String }
        wait("取页码") { pager != nil }
        XCTAssertEqual(pager, "2/3")

        // 竖排
        var config = Config()
        config.barOrientation = "vertical"
        panel.show(payload: try XCTUnwrap(Display.barPayload(state, config: config)), below: NSRect(x: 200, y: 400, width: 2, height: 18))
        wait("竖排画完") { sizes.count >= 2 }
        var vertical: Bool?
        panel.evaluate("document.querySelector('.bar').classList.contains('vertical')") { r, _ in vertical = r as? Bool }
        wait("取方向") { vertical != nil }
        XCTAssertEqual(vertical, true)

        // 皮肤：四边留了画阴影的空白，对齐光标的、要避让的仍是候选条本身
        XCTAssertEqual(panel.frame, panel.occupied, "没给皮肤（旧服务端）：不留空白")
        config.barSkin = "macos"
        panel.show(payload: try XCTUnwrap(Display.barPayload(state, config: config)), below: NSRect(x: 200, y: 400, width: 2, height: 18))
        wait("换皮肤后画完") { sizes.count >= 3 }
        let margin = try XCTUnwrap((sizes.last?["margin"] as? NSNumber)?.doubleValue)
        XCTAssertGreaterThan(margin, 0)
        let bar = try XCTUnwrap(panel.occupied)
        XCTAssertEqual(bar.minX, 200)
        XCTAssertEqual(bar.maxY, 398)
        XCTAssertEqual(panel.frame, bar.insetBy(dx: -margin, dy: -margin))
        // 样式真的用上了：macOS 皮肤是胶囊，简洁是小圆角；候选条不能是光秃秃的字
        XCTAssertEqual(style(panel, "border-top-left-radius"), "15px")
        XCTAssertNotEqual(style(panel, "background-color"), "rgba(0, 0, 0, 0)")
        config.barSkin = "plain"
        panel.show(payload: try XCTUnwrap(Display.barPayload(state, config: config)), below: NSRect(x: 200, y: 400, width: 2, height: 18))
        wait("换回简洁") { sizes.count >= 4 }
        XCTAssertEqual(style(panel, "border-top-left-radius"), "8px")

        // 服务端换了新页面（地址里的版本变了）：正显示着时不动，收起以后再加载，加载好照样能画
        let newPage = try XCTUnwrap(Display.barPageURL(webSocket: ws, version: "new"))
        panel.load(newPage)
        XCTAssertTrue(panel.ready, "正显示着：先不换")
        panel.hide()
        panel.load(newPage)
        XCTAssertFalse(panel.ready)
        panel.show(payload: try XCTUnwrap(Display.barPayload(state, config: config)), below: NSRect(x: 200, y: 400, width: 2, height: 18))
        wait("新页面画完") { sizes.count >= 5 && panel.visible }
        panel.hide()
        panel.load(newPage)
        XCTAssertTrue(panel.ready, "同一版：不重新加载")

        // 服务端没有这个页面：不会一直卡在“正在加载”，以后还能再加载
        panel.load(try XCTUnwrap(URL(string: "/web/nope.html", relativeTo: page)).absoluteURL)
        XCTAssertFalse(panel.ready)
        wait("放弃这一次") { !panel.loading }
        XCTAssertFalse(panel.ready)
        panel.load(newPage)
        wait("恢复") { panel.ready }

        // 没有候选时收起
        panel.hide()
        XCTAssertFalse(panel.visible)
        // 收起以后再出：页面回报了大小、画好了才露出来；还没露出来又收起，就不会再冒出来
        panel.show(payload: payload, below: NSRect(x: 300, y: 500, width: 2, height: 18))
        XCTAssertFalse(panel.visible)
        wait("再露出来") { panel.visible }
        panel.hide()
        panel.show(payload: payload, below: NSRect(x: 300, y: 500, width: 2, height: 18))
        panel.hide()
        RunLoop.main.run(until: Date().addingTimeInterval(0.3))
        XCTAssertFalse(panel.visible)
        state.candidates = nil
        XCTAssertNil(Display.barPayload(state, config: Config()))
    }
}

final class GlassPanelTests: XCTestCase {
    /// 液态玻璃皮肤：系统有玻璃时垫在候选条底下，大小正好、不算阴影的空白；没有时候选条有自己的底色。
    func testGlassUnderBar() throws {
        guard let ws = ProcessInfo.processInfo.environment["REMOTE_IME_TEST_URL"].flatMap(URL.init(string:)) else {
            throw XCTSkip("没有 REMOTE_IME_TEST_URL")
        }
        _ = NSApplication.shared
        print("液态玻璃：\(BarGlass.supported ? "这个系统和 SDK 有" : "没有，只测退回去的样子")")
        // 两种面板都要能用：普通的，和让玻璃一直像有焦点那样的
        for active in [false, true] {
            let panel = CandidatePanel(activeGlass: active)
            var sizes: [[String: Any]] = []
            panel.onMessage = { type, m in if type == "size" { sizes.append(m) } }
            func wait(_ what: String, until cond: () -> Bool) {
                let end = Date().addingTimeInterval(10)
                while !cond() && Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.01)) }
                XCTAssertTrue(cond(), "等不到：\(what)")
            }
            /// 候选条自己的底色是不透明的。
            func solid() -> Bool {
                var value: String?
                panel.evaluate("getComputedStyle(document.querySelector('.box')).backgroundColor") { r, _ in value = r as? String }
                wait("取底色") { value != nil }
                return value?.hasPrefix("rgb(") == true
            }
            panel.load(try XCTUnwrap(Display.barPageURL(webSocket: ws)))
            wait("页面加载好") { panel.ready }
            func show(_ skin: String, _ words: [String]) throws {
                var config = Config()
                config.barSkin = skin
                let bar = CandidateBar(items: words.map { CandidateItem(text: $0) }, page: 0, pages: 1, highlight: 0)
                let state = SegmentState(units: [], cursor: 0, lang: .zh, candidates: bar, text: "")
                let n = sizes.count
                panel.show(payload: try XCTUnwrap(Display.barPayload(state, config: config)), below: NSRect(x: 200, y: 400, width: 2, height: 18))
                wait("画完") { sizes.count > n && panel.visible }
            }

            // “减弱透明度”开着、系统没有玻璃：不垫，有底色
            panel.glassAvailable = { false }
            try show("glass", ["你好"])
            XCTAssertNil(panel.glass)
            XCTAssertTrue(solid())
            guard BarGlass.supported else { continue }

            panel.glassAvailable = { true }
            for words in [["你好"], ["你好", "你", "尼"]] {
                try show("glass", words)
                let glass = try XCTUnwrap(panel.glass)
                XCTAssertFalse(glass.isHidden)
                XCTAssertFalse(solid(), "透得出玻璃")
                let margin = try XCTUnwrap((sizes.last?["margin"] as? NSNumber)?.doubleValue)
                XCTAssertGreaterThan(margin, 0)
                let onScreen = glass.window?.convertToScreen(glass.convert(glass.bounds, to: nil))
                XCTAssertEqual(onScreen, panel.occupied, "玻璃正好垫住候选条")
            }
            // 玻璃会按背后的内容自己换深浅：网页的字跟着换，不然会是白底白字
            func scheme() -> String? {
                var value: String?
                panel.evaluate("document.documentElement.style.colorScheme") { r, _ in value = r as? String }
                wait("取深浅") { value != nil }
                return value
            }
            for (look, want) in [(NSAppearance.Name.darkAqua, "dark"), (.aqua, "light"), (.darkAqua, "dark")] {
                panel.glassContent?.appearance = NSAppearance(named: look)
                wait("字跟着玻璃换成 \(want)") { scheme() == want }
            }
            try show("glass", ["你好"])
            XCTAssertEqual(scheme(), "dark", "重新画的时候也按玻璃现在的深浅")
            // 换成别的皮肤、正用着时打开“减弱透明度”：玻璃收起来，候选条有底色
            try show("macos", ["你好"])
            XCTAssertEqual(panel.glass?.isHidden, true)
            XCTAssertTrue(solid())
            XCTAssertEqual(scheme(), "", "没有玻璃：跟着系统")
            try show("glass", ["你好"])
            XCTAssertEqual(panel.glass?.isHidden, false)
            panel.glassAvailable = { false }
            try show("glass", ["你好"])
            XCTAssertEqual(panel.glass?.isHidden, true)
            XCTAssertTrue(solid())
            panel.hide()
        }
    }
}

final class SegmentInPanelTests: XCTestCase {
    /// 终端里段画在悬浮条里：没有候选时也画，锁定的字粗线、光标在分隔符右边。
    func testSegmentRow() throws {
        guard let ws = ProcessInfo.processInfo.environment["REMOTE_IME_TEST_URL"].flatMap(URL.init(string:)) else {
            throw XCTSkip("没有 REMOTE_IME_TEST_URL")
        }
        _ = NSApplication.shared
        let panel = CandidatePanel()
        var sizes = 0
        panel.onMessage = { type, _ in if type == "size" { sizes += 1 } }
        panel.load(try XCTUnwrap(Display.barPageURL(webSocket: ws)))
        let end = Date().addingTimeInterval(10)
        while !panel.ready && Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.01)) }
        XCTAssertTrue(panel.ready)
        let state = SegmentState(units: [Unit(kind: "hanzi", text: "你", keys: "ni", lockId: 1, lockStart: true),
                                         Unit(kind: "hanzi", text: "好", keys: "hk", sep: true)],
                                 cursor: 1, lang: .zh, candidates: nil, text: "你好")
        panel.show(payload: try XCTUnwrap(Display.barPayload(state, config: Config(), withSegment: true)),
                   below: NSRect(x: 200, y: 400, width: 2, height: 18))
        while sizes < 1 && Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.01)) }
        while !panel.visible && Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.01)) }
        XCTAssertTrue(panel.visible)
        var html: String?
        panel.evaluate("document.querySelector('.seg').innerHTML") { r, _ in html = r as? String }
        while html == nil && Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.01)) }
        XCTAssertEqual(html, #"<span class="lk">你</span><span class="ul sep">ˌ</span><span class="caret"></span><span class="ul">好</span>"#)
    }
}
