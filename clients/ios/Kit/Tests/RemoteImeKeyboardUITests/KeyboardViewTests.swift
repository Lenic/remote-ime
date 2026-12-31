// 键盘的界面：触摸对应哪个键、显示什么，再连真的服务端从按键打到上屏。只在 iOS 模拟器里跑。

#if os(iOS)
import RemoteImeMobile
import UIKit
import XCTest
@testable import RemoteImeKeyboardUI

private final class Finger {}

final class KeyboardViewTests: XCTestCase {
    private var view: KeyboardView!
    private var pressed: [KeyAction] = []
    private var fingers: [Finger] = []

    override func setUp() {
        pressed = []
        view = KeyboardView(showsGlobe: false)
        view.frame = CGRect(x: 0, y: 0, width: 393, height: KeyboardView.height)
        view.layoutIfNeeded()
        view.onKey = { [unowned self] in self.pressed.append($0) }
    }

    private func center(_ kind: KeyLayout.Key.Kind) -> CGPoint {
        let f = KeyLayout(width: 393, globe: false).keys.first { $0.kind == kind }!.frame
        return CGPoint(x: f.midX, y: f.midY + KeyboardView.keysTop)
    }

    private func center(_ kind: KeyLayout.Key.Kind, _ page: KeyLayout.Page, english: Bool = false) -> CGPoint {
        let f = KeyLayout(width: 393, globe: false, page: page, english: english).keys.first { $0.kind == kind }!.frame
        return CGPoint(x: f.midX, y: f.midY + KeyboardView.keysTop)
    }

    private func tap(_ kind: KeyLayout.Key.Kind, on page: KeyLayout.Page) {
        let f = finger()
        view.down(f, at: center(kind, page))
        view.up(f)
    }

    private var letters: [String] { pressed.compactMap { if case let .letter(c, _) = $0 { return c } else { return nil } } }

    func testSymbolPages() {
        tap(.page(.numbers))
        for c in ["1", "2", "-"] { tap(.symbol(c), on: .numbers) } // 数字点完留着
        tap(.symbol("，"), on: .numbers) // 标点点完回到字母页
        tap(.letter("n"))
        tap(.page(.numbers))
        tap(.page(.symbols), on: .numbers)
        tap(.symbol("……"), on: .symbols)
        tap(.space, on: .symbols) // 空格也回去
        tap(.letter("i"))
        tap(.page(.numbers))
        tap(.page(.letters), on: .numbers)
        tap(.letter("q"))
        XCTAssertEqual(pressed, [.symbol("1"), .symbol("2"), .symbol("-"), .symbol("，"), .letter("n"), .symbol("……"), .space, .letter("i"), .letter("q")])
    }

    /// 按住 123 滑到符号上松手：打出来，回到字母页；滑回来松手、滑到别的键上都不打
    func testSlideFromThePageKey() {
        let a = finger()
        view.down(a, at: center(.page(.numbers)))
        view.move(a, to: center(.symbol("5"), .numbers))
        view.up(a)
        tap(.letter("n"))
        XCTAssertEqual(pressed, [.symbol("5"), .letter("n")])
        let b = finger()
        view.down(b, at: center(.page(.numbers)))
        view.move(b, to: center(.symbol("5"), .numbers))
        view.move(b, to: center(.space, .numbers))
        view.up(b)
        XCTAssertEqual(pressed.count, 2)
        tap(.symbol("6"), on: .numbers)
        XCTAssertEqual(pressed.last, .symbol("6"))
    }

    func testShift() {
        tap(.shift)
        for c in "ab" { tap(.letter(String(c))) }
        XCTAssertEqual(letters, ["A", "b"])
        tap(.shift)
        tap(.shift) // 连按两下锁住
        XCTAssertEqual(view.shift, .locked)
        for c in "ab;" { tap(.letter(String(c))) }
        XCTAssertEqual(letters.suffix(3), ["A", "B", ";"])
        tap(.shift)
        XCTAssertEqual(view.shift, .off)
        let held = finger() // 按着时打的都是大写，松手回到小写
        view.down(held, at: center(.shift))
        for c in "cd" { tap(.letter(String(c))) }
        view.up(held)
        tap(.letter("e"))
        XCTAssertEqual(letters.suffix(3), ["C", "D", "e"])
    }

    /// 落点偏了，旁边的键一起报上去；滑过去的是看准了的，不报
    func testReportsNearbyKey() {
        let n = center(.letter("n")), m = center(.letter("m"))
        let a = finger()
        view.down(a, at: CGPoint(x: n.x + (m.x - n.x) * 0.45, y: n.y))
        view.up(a)
        guard case let .letter("n", near?) = pressed[0] else { return XCTFail("\(pressed)") }
        XCTAssertEqual(near.key, "m")
        XCTAssertEqual(near.gap, 0.1, accuracy: 0.011)
        let b = finger()
        view.down(b, at: CGPoint(x: n.x + (m.x - n.x) * 0.45, y: n.y))
        view.move(b, to: m)
        view.up(b)
        XCTAssertEqual(pressed[1], .letter("m"))
    }

    /// 画出来的字，光标写成 |
    private func text(_ s: SegmentSnapshot) -> String {
        let d = SegmentRow.draw(s)
        return (d.text.string as NSString).replacingCharacters(in: NSRange(location: d.caret, length: 0), with: "|")
    }

    /// 光标贴着前面的字；前面有空格就明显离开一段，在段尾也一样
    func testSpaceBeforeTheCursorShows() {
        func caret(_ parts: [String], _ cursor: Int) -> CGFloat {
            let row = SegmentRow()
            row.frame = CGRect(x: 0, y: 0, width: 393, height: 34)
            var s = SegmentSnapshot()
            s.parts = parts.map { .init($0) }
            s.cursor = cursor
            row.show(s)
            XCTAssertFalse(row.caret.isHidden)
            XCTAssertLessThanOrEqual(row.caret.frame.maxX, row.contentSize.width)
            return row.caret.frame.minX
        }
        let none = caret(["你", "好"], 2)
        XCTAssertEqual(caret(["你", "好", " "], 2), none, accuracy: 0.5, "空格在光标后面，光标不动")
        XCTAssertGreaterThan(caret(["你", "好", " "], 3), none + 8)
        XCTAssertGreaterThan(caret(["你", "好", " ", " "], 4), none + 16)
        let row = SegmentRow()
        row.show(SegmentSnapshot())
        row.layoutIfNeeded()
        XCTAssertTrue(row.caret.isHidden, "没有段时没有光标")
    }

    func testTapsOnTheSegment() {
        let row = SegmentRow()
        row.frame = CGRect(x: 0, y: 0, width: 393, height: 34)
        var s = SegmentSnapshot()
        s.parts = "我们换个时间".enumerated().map { .init(String($1), separated: $0 == 2 || $0 == 4) }
        s.cursor = 4
        s.picking = true
        row.show(s)
        XCTAssertEqual(s.pickedWord, 4..<6)
        XCTAssertEqual(text(s), "我们ˌ换个ˌ|时间")
        XCTAssertEqual(row.action(at: 2), .word(0))
        XCTAssertEqual(row.action(at: 19 * 1.5), .word(1))
        XCTAssertEqual(row.action(at: 300), .end)
        s.parts = Array(repeating: .init("长"), count: 60) // 放不下：滚到光标那里
        s.cursor = 60
        s.picking = false
        row.show(s)
        XCTAssertGreaterThan(row.contentOffset.x, 300)
        row.contentOffset.x = 50 // 用手拨到前面
        s.candidates = ["长"]
        row.show(s)
        XCTAssertEqual(row.contentOffset.x, 50, "只是候选变了，停在拨到的地方")
        s.parts.append(.init("短"))
        s.cursor = 61
        row.show(s)
        XCTAssertGreaterThan(row.contentOffset.x, 300, "接着打字，回到光标那里")
        row.message("一句话")
        XCTAssertNil(row.action(at: 5))
        XCTAssertEqual(row.contentOffset.x, 0)
    }

    /// 键盘上面两个角是圆的：滚到边上的字不能画在圆角上
    func testLongSegmentStaysInsideTheRoundedCorners() {
        let row = SegmentRow()
        row.frame = CGRect(x: 0, y: 0, width: 440, height: 34)
        /// 离左、右边 10 点以内有没有画东西
        func inked() -> (left: Bool, right: Bool) {
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            let image = UIGraphicsImageRenderer(size: row.bounds.size, format: format).image { c in
                c.cgContext.translateBy(x: -row.bounds.minX, y: 0)
                row.layer.render(in: c.cgContext)
            }.cgImage!
            var px = [UInt8](repeating: 0, count: 440 * 34 * 4)
            let c = CGContext(data: &px, width: 440, height: 34, bitsPerComponent: 8, bytesPerRow: 440 * 4,
                              space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
            c.draw(image, in: CGRect(x: 0, y: 0, width: 440, height: 34))
            func any(_ xs: Range<Int>) -> Bool { xs.contains { x in (0..<34).contains { px[($0 * 440 + x) * 4 + 3] > 8 } } }
            XCTAssertTrue(any(40..<400), "中间总有字")
            return (any(0..<10), any(430..<440))
        }
        var s = SegmentSnapshot()
        s.parts = Array(repeating: .init("长"), count: 60)
        for cursor in [60, 30, 0] {
            s.cursor = cursor
            row.show(s)
            row.layoutIfNeeded()
            XCTAssertTrue(row.more == (cursor > 0, cursor < 60), "光标在 \(cursor)")
            XCTAssertTrue(inked() == (false, false), "光标在 \(cursor)")
        }
    }

    private func finger() -> ObjectIdentifier {
        fingers.append(Finger())
        return ObjectIdentifier(fingers.last!)
    }

    private func tap(_ kind: KeyLayout.Key.Kind) {
        let f = finger()
        view.down(f, at: center(kind))
        view.up(f)
    }

    /// 完全透明的地方，系统不把触摸交给键盘扩展
    func testGapsAreNotFullyTransparent() {
        XCTAssertGreaterThan(view.backgroundColor!.cgColor.alpha, 0)
    }

    func testTaps() {
        for k in [KeyLayout.Key.Kind.letter("q"), .letter(";"), .space, .delete, .lang, .commit] { tap(k) }
        XCTAssertEqual(pressed, [.letter("q"), .letter(";"), .space, .delete, .toggleLang, .commit])
        // 点在候选那一行不算按键
        view.down(finger(), at: CGPoint(x: 100, y: KeyboardView.keysTop - 5))
        XCTAssertEqual(pressed.count, 6)
    }

    /// 两个拇指交替：第一个还没松，第二个按下，第一个就算打完了，不丢也不颠倒
    func testRollover() {
        let a = finger(), b = finger()
        view.down(a, at: center(.letter("n")))
        XCTAssertEqual(pressed, [])
        view.down(b, at: center(.letter("i")))
        XCTAssertEqual(pressed, [.letter("n")])
        view.up(b)
        view.up(a)
        XCTAssertEqual(pressed, [.letter("n"), .letter("i")])
    }

    private func pass(_ time: TimeInterval) { RunLoop.main.run(until: Date().addingTimeInterval(time)) }

    /// 按住空格：左右滑挪光标，松手不打出空格；停在屏幕边上一直挪
    func testHoldingSpaceMovesTheCursor() {
        let a = finger(), c = center(.space), step = KeyboardView.slideStep
        view.down(a, at: c)
        view.move(a, to: CGPoint(x: c.x + 4, y: c.y))
        XCTAssertEqual(pressed, [], "还没按够时间")
        pass(KeyboardView.slideDelay + 0.1)
        view.move(a, to: CGPoint(x: c.x + 4 - step * 3, y: c.y - 60)) // 手指往上飘也算
        view.move(a, to: CGPoint(x: c.x + 4 - step * 2, y: c.y))
        view.down(finger(), at: center(.letter("n"))) // 别的手指碰到的不算
        XCTAssertEqual(pressed, [.move(-3), .move(1)])
        view.move(a, to: CGPoint(x: 390, y: c.y))
        let n = pressed.count
        pass(0.4)
        XCTAssertGreaterThan(pressed.count, n + 2, "停在边上接着挪")
        XCTAssertEqual(pressed.last, .move(1))
        view.move(a, to: CGPoint(x: 300, y: c.y))
        let still = pressed.count
        pass(0.2)
        XCTAssertEqual(pressed.count, still, "离开边上就停")
        view.up(a)
        XCTAssertEqual(pressed.count, still)
        tap(.space)
        XCTAssertEqual(pressed.last, .space, "点一下还是空格")
        // 收起键盘时正停在边上
        let b = finger()
        view.down(b, at: c)
        pass(KeyboardView.slideDelay + 0.1)
        view.move(b, to: CGPoint(x: 2, y: c.y))
        view.cancelTouches()
        let end = pressed.count
        pass(0.2)
        XCTAssertEqual(pressed.count, end)
    }

    /// 打字快时空格还没松就按下一个键：空格照样打出来，不会变成挪光标
    func testSpaceThenLetterWithoutLifting() {
        let a = finger(), b = finger()
        view.down(a, at: center(.space))
        view.down(b, at: center(.letter("n")))
        pass(KeyboardView.slideDelay + 0.1)
        view.move(a, to: CGPoint(x: 300, y: center(.space).y))
        view.up(b)
        view.up(a)
        XCTAssertEqual(pressed, [.space, .letter("n")])
    }

    func testPreviewCanBeTurnedOff() {
        let popup = view.subviews.first { $0 is KeyPopup }!
        for on in [true, false] {
            view.showsPreview = on
            let a = finger()
            view.down(a, at: center(.letter("g")))
            XCTAssertEqual(popup.isHidden, !on)
            view.up(a)
            XCTAssertTrue(popup.isHidden)
        }
        XCTAssertEqual(letters, ["g", "g"])
    }

    func testSlideToAnotherLetter() {
        let a = finger()
        view.down(a, at: center(.letter("n")))
        view.move(a, to: center(.letter("m")))
        view.up(a)
        XCTAssertEqual(pressed, [.letter("m")])
    }

    func testHoldingDeleteRepeatsUntilReleased() {
        let a = finger()
        view.down(a, at: center(.delete))
        RunLoop.main.run(until: Date().addingTimeInterval(1))
        view.up(a)
        let n = pressed.count
        XCTAssertGreaterThan(n, 2)
        RunLoop.main.run(until: Date().addingTimeInterval(0.4))
        XCTAssertEqual(pressed.count, n)
        view.down(finger(), at: center(.delete))
        view.cancelTouches() // 键盘收起来
        RunLoop.main.run(until: Date().addingTimeInterval(0.8))
        XCTAssertEqual(pressed.count, n + 1)
    }

    /// 候选那一行看得见的按钮，从左到右；最右边是撤销
    private func buttons(_ v: UIView) -> [UIButton] {
        v.layoutIfNeeded()
        return v.subviews.flatMap { ($0 as? UIButton).map { [$0] } ?? buttons($0) }.filter { !$0.isHidden && $0 !== view.globe }.sorted { $0.frame.minX < $1.frame.minX }
    }

    private var titles: [String] { buttons(view).compactMap { $0.title(for: .normal) } }

    func testChangesAndUndo() {
        var s = SegmentSnapshot()
        view.show(s, status: .ready)
        XCTAssertEqual(buttons(view).count, 0, "没有段时没有撤销")
        s.parts = [.init("再"), .init("说")]
        s.cursor = 2
        s.candidates = ["再说", "在说"]
        s.changes = [.init("再说→在说"), .init("时间→事件", applied: true)]
        view.show(s, status: .ready)
        view.layoutIfNeeded()
        XCTAssertEqual(titles, ["再说", "在说", "再说→在说", "时间→事件"])
        for b in buttons(view) where ["时间→事件", nil].contains(b.title(for: .normal)) { b.sendActions(for: .touchUpInside) }
        XCTAssertEqual(Set(pressed.map { "\($0)" }), Set([KeyAction.change(1, "时间→事件"), .undo].map { "\($0)" }))
        // 挤不下时改法至少留一处，都在 ✕ 左边
        s.candidates = ["一二三四", "一二三五", "一二三六", "一二三七", "一二三八"]
        view.show(s, status: .ready)
        view.layoutIfNeeded()
        XCTAssertEqual(titles.count, 6)
        for b in buttons(view) where b.title(for: .normal) != nil { XCTAssertLessThanOrEqual(b.frame.maxX, 393 - 44) }
    }

    func testShowsSegmentAndCandidates() {
        var s = SegmentSnapshot()
        s.parts = [.init("我"), .init("时间", locked: true, separated: true), .init("s")]
        s.cursor = 3
        s.candidates = ["是", "时", "事"]
        s.highlight = 0
        view.show(s, status: .ready)
        XCTAssertEqual(text(s), "我ˌ时间s|")
        XCTAssertEqual(titles, ["是", "时", "事"])
        buttons(view)[1].sendActions(for: .touchUpInside)
        XCTAssertEqual(pressed, [.pick(1, "时")])
        s.candidates = ["好"]
        s.waiting = "ni"
        view.show(s, status: .connecting)
        XCTAssertEqual(titles, ["好"])
        XCTAssertEqual(text(s), "我ˌ时间sni|")
        s.cursor = 1
        XCTAssertEqual(text(s), "我ˌni|时间s", "还没有结果的字母在光标那里")
    }

    /// 没连上：没有段时说明白会打成英文；有段时原因占候选的位置，段和 ✕ 还在
    func testOffline() {
        func labels(_ v: UIView) -> [String] { ((v as? UILabel)?.text.map { [$0] } ?? []) + v.subviews.filter { !$0.isHidden }.flatMap(labels) }
        func shown() -> [String?] { buttons(view).filter { !$0.isHidden }.map { $0.title(for: .normal) } }
        var s = SegmentSnapshot()
        s.freshness = .offline
        view.show(s, status: .unavailable("连不上"))
        XCTAssertTrue(labels(view).contains("连不上"))
        XCTAssertTrue(labels(view).contains { $0.contains("直接打成英文") })
        XCTAssertEqual(dot.accessibilityLabel, "没连上")
        s.parts = [.init("你")]
        s.cursor = 1
        s.candidates = ["你", "呢"]
        view.show(s, status: .unavailable("连不上"))
        XCTAssertFalse(shown().contains("呢"))
        XCTAssertTrue(labels(view).contains { $0.contains("照看到的") })
        s.freshness = .waiting
        view.show(s, status: .connecting)
        XCTAssertEqual(dot.accessibilityLabel, "正在等电脑")
        XCTAssertTrue(shown().contains("呢"), "候选回来了")
        XCTAssertFalse(labels(view).contains { $0.contains("照看到的") })
    }

    private var dot: UIView { view.subviews.first { $0.accessibilityIdentifier == "status" }! }

    /// 截图给人看：打字时、没连上时，浅色深色各一张（CI 的 Artifacts 里下载 ios-screenshots）
    func testScreenshots() throws {
        guard let dir = ProcessInfo.processInfo.environment["REMOTE_IME_SCREENSHOT_DIR"], !dir.isEmpty else { throw XCTSkip("没有 REMOTE_IME_SCREENSHOT_DIR") }
        var s = SegmentSnapshot()
        s.parts = "我可能晚到".enumerated().map { .init(String($1), locked: $0 == 0, separated: $0 == 1 || $0 == 3) }
        s.cursor = 5
        s.candidates = ["晚到", "玩到", "万", "晚", "完"]
        var picking = SegmentSnapshot() // 方案里的那张图
        picking.parts = "我们换个时间再说".enumerated().map { .init(String($1), separated: $0 > 0 && $0 % 2 == 0) }
        picking.cursor = 4
        picking.picking = true
        picking.candidates = ["时间", "实践", "事件", "时", "是"]
        picking.highlight = 0
        picking.changes = [.init("再说→在说")]
        var lost = SegmentSnapshot()
        lost.freshness = .offline
        var stuck = s
        stuck.freshness = .offline
        stuck.waiting = "ni"
        let why = "连不上 192.168.1.5:17323：服务端没在跑？先在终端里 pnpm server --remote"
        var english = SegmentSnapshot()
        english.english = true
        for (name, style) in [("light", UIUserInterfaceStyle.light), ("dark", .dark)] {
            for (what, snapshot, status) in [("typing", s, EngineStatus.ready), ("picking", picking, .ready), ("moving", picking, .ready), ("numbers", picking, .ready), ("symbols", s, .ready), ("english", english, .ready), ("offline", lost, .unavailable(why)), ("stuck", stuck, .unavailable(why))] {
                let window = UIWindow(frame: view.frame)
                window.overrideUserInterfaceStyle = style
                window.backgroundColor = style == .dark ? UIColor(white: 0.17, alpha: 1) : UIColor(red: 0.82, green: 0.83, blue: 0.86, alpha: 1)
                window.addSubview(view)
                window.isHidden = false
                view.show(snapshot, status: status)
                window.layoutIfNeeded()
                if what == "numbers" || what == "symbols" || what == "english" { tap(.page(.numbers)) }
                if what == "symbols" { tap(.page(.symbols), on: .numbers) }
                window.layoutIfNeeded()
                if what == "typing" { view.down(finger(), at: center(.letter("g"))) }
                if what == "moving" {
                    view.down(finger(), at: center(.space))
                    pass(KeyboardView.slideDelay + 0.1)
                }
                let format = UIGraphicsImageRendererFormat()
                format.scale = 3
                let png = UIGraphicsImageRenderer(bounds: window.bounds, format: format).pngData { window.layer.render(in: $0.cgContext) }
                try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("keyboard-\(what)-\(name).png"))
                view.cancelTouches()
            }
        }
    }

    /// 从手指按键到上屏，连真的服务端
    func testTypingAgainstRealServer() throws {
        let env = ProcessInfo.processInfo.environment
        guard let address = env["REMOTE_IME_TEST_WSS"], let password = env["REMOTE_IME_TEST_PASSWORD"], let fingerprint = env["REMOTE_IME_TEST_FINGERPRINT"] else {
            throw XCTSkip("没有 REMOTE_IME_TEST_WSS 等环境变量")
        }
        final class Document: TextDocument {
            var text = ""
            func insert(_ s: String) { text += s }
            func deleteBackward() { _ = text.popLast() }
            func moveCursor(_ by: Int) {}
            var before: String? { text }
        }
        func wait(_ what: String, until cond: () -> Bool) {
            let end = Date().addingTimeInterval(8)
            while !cond() && Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.01)) }
            XCTAssertTrue(cond(), "等不到：\(what)")
        }
        for kind in NetworkKind.allCases {
            var s = ServerSettings()
            s.address = address
            s.fingerprint = fingerprint
            s.network = kind
            let url = try XCTUnwrap(s.url)
            let engine = RemoteEngine(transport: { s.transport(url) }, password: { password })
            let doc = Document()
            engine.document = doc
            engine.onChange = { [unowned self] in self.view.show(engine.snapshot, status: engine.status) }
            view.onKey = { engine.press($0) }
            engine.start()
            for c in "ni" { tap(.letter(String(c))) }
            // 段中间点一个数字，不会选候选
            wait("\(kind) 你") { engine.snapshot.parts.count == 1 && engine.snapshot.waiting.isEmpty }
            tap(.page(.numbers))
            tap(.symbol("1"), on: .numbers)
            wait("\(kind) 你1") { engine.snapshot.parts.map(\.text).joined() == "你1" }
            tap(.delete, on: .numbers)
            tap(.page(.letters), on: .numbers)
            engine.press(.word(0)) // 点“你”：光标到它前面，出它的候选
            wait("\(kind) 点词") { engine.snapshot.pickedWord == 0..<1 && !engine.snapshot.candidates.isEmpty }
            engine.press(.end)
            wait("\(kind) 段尾") { !engine.snapshot.picking && engine.snapshot.cursor == 1 }
            engine.press(.cancel)
            wait("\(kind) 取消") { engine.snapshot.isEmpty }
            for c in "ni" { tap(.letter(String(c))) }
            wait("\(kind) 候选") { engine.snapshot.waiting.isEmpty && self.buttons(self.view).first?.title(for: .normal) == "你好" } // 往后猜的词
            let first = try XCTUnwrap(buttons(view).first)
            let title = first.title(for: .normal)!
            first.sendActions(for: .touchUpInside)
            wait("\(kind) 选中") { engine.snapshot.parts.map(\.text).joined() == "你好" }
            tap(.commit)
            wait("\(kind) 上屏") { !doc.text.isEmpty }
            XCTAssertTrue(doc.text.hasSuffix(title), "\(doc.text) \(title)")
            engine.stop()
        }
    }
}
#endif
