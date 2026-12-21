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
        panel.load(page)
        wait("页面加载好") { panel.ready }

        var state = SegmentState(units: [], cursor: 0, lang: .zh,
                                 candidates: CandidateBar(items: [CandidateItem(text: "你好"), CandidateItem(text: "<你>"),
                                                                  CandidateItem(text: "尼")], page: 1, pages: 3, highlight: 1),
                                 text: "")
        let payload = try XCTUnwrap(Display.barPayload(state, config: Config()))
        panel.show(payload: payload, below: NSRect(x: 200, y: 400, width: 2, height: 18))
        wait("画完") { sizes.count >= 1 }
        XCTAssertTrue(panel.visible)
        let w = (sizes.last?["w"] as? NSNumber)?.doubleValue ?? 0
        let h = (sizes.last?["h"] as? NSNumber)?.doubleValue ?? 0
        XCTAssertGreaterThan(w, 40)
        XCTAssertGreaterThan(h, 10)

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

        // 没有候选时收起
        panel.hide()
        XCTAssertFalse(panel.visible)
        state.candidates = nil
        XCTAssertNil(Display.barPayload(state, config: Config()))
    }
}
