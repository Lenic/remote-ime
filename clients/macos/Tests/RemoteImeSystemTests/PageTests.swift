// 浏览器里现在在哪个网站上：怎么认（PageFinder）、什么时候读（PageTracker）、中英状态怎么跟着变（ImeClient）。

import XCTest
import RemoteImeCore
import RemoteImeTesting
@testable import RemoteImeSystem

/// 假的辅助功能元素。
private final class FakeNode: AXNode {
    var attributes: [String: AXAttribute]
    var error: AXReadError?
    /// 被问了几次
    var reads = 0
    init(_ role: String, _ more: [String: AXAttribute] = [:], in parent: FakeNode? = nil) {
        attributes = more
        attributes["AXRole"] = .text(role)
        if let p = parent { attributes["AXParent"] = .node(p) }
    }
    func read(_ names: [String]) throws -> [String: AXAttribute] {
        reads += 1
        if let e = error { throw e }
        return attributes.filter { names.contains($0.key) }
    }
}

final class PageFinderTests: XCTestCase {
    private func app(focused: FakeNode?, window: FakeNode?) -> FakeNode {
        let a = FakeNode("AXApplication")
        if let f = focused { a.attributes["AXFocusedUIElement"] = .node(f) }
        if let w = window { a.attributes["AXFocusedWindow"] = .node(w) }
        return a
    }

    func testHost() {
        let cases: [(String, String?)] = [
            ("https://www.zhihu.com/question/1?x=2#a", "zhihu.com"), ("https://zhuanlan.zhihu.com", "zhuanlan.zhihu.com"),
            ("HTTP://GitHub.com./Lenic", "github.com"), ("http://localhost:3000/", "localhost"),
            ("https://www.com/", "www.com"), ("https://a:b@mail.google.com:443/", "mail.google.com"),
            ("about:blank", nil), ("chrome://newtab/", nil), ("file:///Users/x/a.html", nil), ("", nil), ("不是网址", nil),
        ]
        for (url, host) in cases { XCTAssertEqual(PageFinder.host(ofURL: url), host, url) }
    }

    func testFocusInsidePage() {
        let window = FakeNode("AXWindow", ["AXDocument": .text("https://old.example/")])
        let page = FakeNode("AXWebArea", ["AXURL": .text("https://zhihu.com/")], in: FakeNode("AXGroup", in: window))
        let iframe = FakeNode("AXWebArea", ["AXURL": .text("https://ads.example/")], in: FakeNode("AXGroup", in: page))
        let field = FakeNode("AXTextArea", in: iframe)
        XCTAssertEqual(PageFinder.find(app: app(focused: field, window: window)), .site("zhihu.com"),
                       "取最外层的网页，不是里面嵌的；网页自己说的比窗口上写的新")
        // Vivaldi：窗口的界面自己也是网页
        page.attributes["AXParent"] = .node(FakeNode("AXWebArea", ["AXURL": .text("chrome-extension://ui/")], in: window))
        XCTAssertEqual(PageFinder.find(app: app(focused: field, window: window)), .site("zhihu.com"))
    }

    func testAddressBar() {
        let window = FakeNode("AXWindow", ["AXDocument": .text("https://zhihu.com/")])
        let marks: [[String: AXAttribute]] = [
            ["AXIdentifier": .text("WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD")], ["AXIdentifier": .text("commandBarTextField")],
            ["AXDOMIdentifier": .text("urlbar-input")], ["AXDOMClassList": .texts(["OmniboxViewViews"])],
            ["AXDOMClassList": .texts(["AddressTextfieldView"])], ["AXDOMClassList": .texts(["UrlBar-UrlField", "vivaldi-addressfield"])],
        ]
        for m in marks {
            XCTAssertEqual(PageFinder.find(app: app(focused: FakeNode("AXTextField", m, in: window), window: window)), .addressBar)
        }
    }

    func testWindowDocument() {
        // Chrome 没把网页交出来：窗口上写着网址
        let window = FakeNode("AXWindow", ["AXDocument": .text("https://github.com/Lenic")])
        XCTAssertEqual(PageFinder.find(app: app(focused: FakeNode("AXGroup", in: window), window: window)), .site("github.com"))
        XCTAssertEqual(PageFinder.find(app: app(focused: nil, window: window)), .site("github.com"))
        window.attributes["AXDocument"] = .text("chrome://newtab/")
        XCTAssertEqual(PageFinder.find(app: app(focused: nil, window: window)), .noSite)
        window.attributes["AXDocument"] = nil
        XCTAssertEqual(PageFinder.find(app: app(focused: nil, window: window)), .elsewhere)
        let blank = FakeNode("AXWebArea", ["AXURL": .text("about:blank")], in: window)
        XCTAssertEqual(PageFinder.find(app: app(focused: blank, window: window)), .noSite)
    }

    func testErrorsAndLimits() {
        let a = app(focused: nil, window: nil)
        a.error = .denied
        XCTAssertEqual(PageFinder.find(app: a), .denied)
        a.error = .noAnswer
        XCTAssertEqual(PageFinder.find(app: a), .noAnswer)
        // 走到一半没回应：不能拿走到一半的结果当真
        let stuck = FakeNode("AXGroup")
        stuck.error = .noAnswer
        let inner = FakeNode("AXWebArea", ["AXURL": .text("https://iframe.example/")], in: stuck)
        XCTAssertEqual(PageFinder.find(app: app(focused: inner, window: nil)), .noAnswer)
        // 绕圈的树：到头就停
        let loop = FakeNode("AXGroup")
        loop.attributes["AXParent"] = .node(loop)
        XCTAssertEqual(PageFinder.find(app: app(focused: loop, window: nil)), .elsewhere)
        XCTAssertLessThanOrEqual(loop.reads, PageFinder.maxDepth + 1)
        XCTAssertEqual(PageFinder.find(app: app(focused: loop, window: nil), giveUp: { true }), .noAnswer)
    }
}

final class PageTrackerTests: XCTestCase {
    private var clock: ManualScheduler!
    private var tracker: PageTracker!
    /// 发出去还没回的读
    private var waiting: [(app: String, done: (PageFocus) -> Void)] = []
    private var count = 0
    private var results: [String] = []

    override func setUp() {
        clock = ManualScheduler()
        waiting = []
        count = 0
        results = []
        tracker = PageTracker(scheduler: clock) { [unowned self] app, _, done in
            self.count += 1
            self.waiting.append((app, done))
        }
        tracker.onResult = { [unowned self] app, focus in self.results.append("\(app) \(focus)") }
    }

    private func answer(_ f: PageFocus) { waiting.removeFirst().done(f) }

    func testReadsOneAtATimeAndRechecks() {
        tracker.activate(app: "b", pid: 1)
        XCTAssertEqual(count, 1)
        tracker.changed()
        tracker.changed()
        XCTAssertEqual(count, 1, "上一回没读完，不再发")
        answer(.site("a.com"))
        XCTAssertEqual(count, 1, "隔一会儿再读")
        clock.advance(0.06)
        XCTAssertEqual(count, 2, "读的时候又变了，读完再读一回")
        answer(.site("b.com"))
        XCTAssertEqual(results.count, 2)
        clock.advance(10)
        XCTAssertEqual(count, 3, "过一会儿再看一次")
        answer(.site("b.com"))
        clock.advance(10)
        XCTAssertLessThanOrEqual(count, 4, "之后不再读")
    }

    func testBusyPageIsThrottled() {
        tracker.activate(app: "b", pid: 1)
        answer(.site("a.com"))
        let before = count
        for _ in 0..<100 {
            clock.advance(0.01)
            tracker.changed()
            if !waiting.isEmpty { answer(.site("a.com")) }
        }
        XCTAssertLessThanOrEqual(count - before, 21, "标题一直变时，一秒最多二十回")
        XCTAssertGreaterThan(count - before, 5)
    }

    func testLateAnswerFromPreviousApp() {
        tracker.activate(app: "b1", pid: 1)
        tracker.activate(app: "b2", pid: 2)
        XCTAssertEqual(count, 2)
        answer(.site("late.com"))
        XCTAssertEqual(results, [], "上一个浏览器的结果来晚了，丢掉")
        answer(.site("b.com"))
        XCTAssertEqual(results.count, 1)
        tracker.leave()
        clock.advance(10)
        tracker.changed()
        tracker.keyPressed()
        XCTAssertEqual(count, 2)
    }

    func testDeniedStops() {
        tracker.activate(app: "b", pid: 1)
        answer(.denied)
        clock.advance(10)
        XCTAssertEqual(count, 1, "没权限，不反复读")
        tracker.activate(app: "b", pid: 1)
        XCTAssertEqual(count, 2, "再激活时再试")
    }

    func testKeyPressRefreshesStaleReading() {
        tracker.activate(app: "b", pid: 1)
        answer(.site("a.com"))
        clock.advance(0.6); answer(.site("a.com"))
        clock.advance(2); answer(.site("a.com"))
        let n = count
        tracker.keyPressed()
        XCTAssertEqual(count, n, "刚读过")
        clock.advance(2)
        tracker.keyPressed()
        tracker.keyPressed()
        XCTAssertEqual(count, n + 1)
        // 输入法停用后不读，再激活才读
        answer(.site("a.com"))
        tracker.deactivate()
        clock.advance(5)
        tracker.changed()
        tracker.keyPressed()
        XCTAssertEqual(count, n + 1)
    }
}
