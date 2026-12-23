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
