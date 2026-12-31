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

    private func finger() -> ObjectIdentifier {
        fingers.append(Finger())
        return ObjectIdentifier(fingers.last!)
    }

    private func tap(_ kind: KeyLayout.Key.Kind) {
        let f = finger()
        view.down(f, at: center(kind))
        view.up(f)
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

    private func buttons(_ v: UIView) -> [UIButton] {
        v.subviews.flatMap { ($0 as? UIButton).map { [$0] } ?? buttons($0) }.filter { !$0.isHidden && $0 !== view.globe }
    }

    func testShowsSegmentAndCandidates() {
        var s = SegmentSnapshot()
        s.parts = [.init("我"), .init("时间", locked: true, separated: true), .init("s")]
        s.cursor = 3
        s.candidates = ["是", "时", "事"]
        s.highlight = 0
        view.show(s, status: .ready)
        XCTAssertEqual(KeyboardView.text(s).string, "我ˌ时间s|")
        XCTAssertEqual(buttons(view).map { $0.title(for: .normal) }, ["是", "时", "事"])
        buttons(view)[1].sendActions(for: .touchUpInside)
        XCTAssertEqual(pressed, [.pick(1, "时")])
        s.candidates = ["好"]
        s.waiting = "ni"
        view.show(s, status: .connecting)
        XCTAssertEqual(buttons(view).count, 1)
        XCTAssertEqual(KeyboardView.text(s).string, "我ˌ时间sni|")
    }

    /// 截图给人看：打字时、没连上时，浅色深色各一张（CI 的 Artifacts 里下载 ios-screenshots）
    func testScreenshots() throws {
        guard let dir = ProcessInfo.processInfo.environment["REMOTE_IME_SCREENSHOT_DIR"], !dir.isEmpty else { throw XCTSkip("没有 REMOTE_IME_SCREENSHOT_DIR") }
        var s = SegmentSnapshot()
        s.parts = "我可能晚到".enumerated().map { .init(String($1), locked: $0 == 0, separated: $0 == 1 || $0 == 3) }
        s.cursor = 5
        s.candidates = ["晚到", "玩到", "万", "晚", "完"]
        for (name, style) in [("light", UIUserInterfaceStyle.light), ("dark", .dark)] {
            for (what, snapshot, status) in [("typing", s, EngineStatus.ready), ("offline", .init(), .unavailable("连不上 192.168.1.5:17323：服务端没在跑？先在终端里 pnpm server --remote"))] {
                let window = UIWindow(frame: view.frame)
                window.overrideUserInterfaceStyle = style
                window.backgroundColor = style == .dark ? UIColor(white: 0.17, alpha: 1) : UIColor(red: 0.82, green: 0.83, blue: 0.86, alpha: 1)
                window.addSubview(view)
                window.isHidden = false
                view.show(snapshot, status: status)
                window.layoutIfNeeded()
                if what == "typing" { view.down(finger(), at: center(.letter("g"))) }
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
