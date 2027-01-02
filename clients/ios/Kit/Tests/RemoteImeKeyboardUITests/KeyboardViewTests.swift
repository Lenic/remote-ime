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
        view.frame = CGRect(x: 0, y: 0, width: 393, height: fullHeight)
        view.layoutIfNeeded()
        view.onKey = { [unowned self] in self.pressed.append($0) }
        view.corrects = false // 只有测落点的那条带上旁边的键，别的只看按了什么
    }

    /// 普通模式、按键都在时多高
    private let fullHeight = KeyboardView.threeRows + KeyLayout.height(width: 393)

    private func center(_ kind: KeyLayout.Key.Kind) -> CGPoint {
        let f = KeyLayout(width: view.bounds.width, globe: false).keys.first { $0.kind == kind }!.frame
        return CGPoint(x: f.midX, y: f.midY + view.keysTop)
    }

    private func center(_ kind: KeyLayout.Key.Kind, _ page: KeyLayout.Page, english: Bool = false) -> CGPoint {
        let f = KeyLayout(width: view.bounds.width, globe: false, page: page, english: english).keys.first { $0.kind == kind }!.frame
        return CGPoint(x: f.midX, y: f.midY + view.keysTop)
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

    /// 大写比小写小几号，底边对齐，和自带键盘一样；分号不跟着变小
    func testCapitalsAreSmallerOnTheSameLine() {
        for small in [false, true] {
            func look(_ c: String, _ shift: KeyboardView.Shift) -> (size: CGFloat, bottom: CGFloat) {
                let cap = KeyCap(.letter(c), small: small)
                cap.frame = CGRect(x: 0, y: 0, width: 38, height: 45)
                cap.setShift(shift)
                cap.layoutIfNeeded()
                let l = cap.subviews.compactMap { $0 as? UILabel }.first { $0.text?.isEmpty == false }!
                return (l.font.pointSize, l.frame.midY + (l.font.ascender + l.font.descender) / 2)
            }
            let (lower, upper) = (look("m", .off), look("m", .once))
            XCTAssertEqual(lower.size, small ? 22 : 25)
            XCTAssertEqual(upper.size, small ? 19 : 22)
            XCTAssertEqual(upper.bottom, lower.bottom, accuracy: 0.01)
            XCTAssertEqual(look(";", .locked).size, lower.size)
        }
    }

    /// 按下去看得出来，深色浅色都是
    func testPressedKeysLookDifferent() {
        let cap = KeyCap(.letter("m"))
        for style in [UIUserInterfaceStyle.light, .dark] {
            let traits = UITraitCollection(userInterfaceStyle: style)
            func white() -> CGFloat {
                var (w, a): (CGFloat, CGFloat) = (0, 0)
                cap.backgroundColor!.resolvedColor(with: traits).getWhite(&w, alpha: &a)
                return style == .dark ? a : w
            }
            cap.isDown = false
            let up = white()
            cap.isDown = true
            XCTAssertGreaterThan(abs(white() - up), 0.15)
        }
    }

    /// 落点偏了，旁边的键一起报上去；滑过去的是看准了的，不报
    func testReportsNearbyKey() {
        view.corrects = true
        let n = center(.letter("n")), m = center(.letter("m"))
        let a = finger()
        view.down(a, at: CGPoint(x: n.x + (m.x - n.x) * 0.45, y: n.y))
        view.up(a)
        guard case let .letter("n", also) = pressed[0], let first = also.first else { return XCTFail("\(pressed)") }
        XCTAssertEqual(first.key, "m")
        XCTAssertTrue(first.cost > 0 && first.cost < 1, "\(first)")
        // 关掉了就不带
        view.corrects = false
        let c = finger()
        view.down(c, at: CGPoint(x: n.x + (m.x - n.x) * 0.45, y: n.y))
        view.up(c)
        XCTAssertEqual(pressed.removeLast(), .letter("n"))
        view.corrects = true
        let b = finger()
        view.down(b, at: CGPoint(x: n.x + (m.x - n.x) * 0.45, y: n.y))
        view.move(b, to: m)
        view.up(b)
        XCTAssertEqual(pressed[1], .letter("m"))
    }

    /// “按一遍”要的落点：键的坐标里的；滑过去的没有，别的键不报。量好的习惯会改变差多少
    func testLanding() {
        var landings: [CGPoint] = []
        view.onLanding = { p, l in
            XCTAssertEqual(l.keys.count, KeyLayout(width: 393, globe: false).keys.count)
            landings.append(p)
        }
        let n = center(.letter("n")), m = center(.letter("m")), at = CGPoint(x: n.x + 5, y: n.y - 3)
        let a = finger()
        view.down(a, at: at)
        view.up(a)
        let b = finger()
        view.down(b, at: n)
        view.move(b, to: m)
        view.up(b)
        tap(.delete)
        XCTAssertEqual(landings, [CGPoint(x: at.x, y: at.y - view.keysTop)])
        XCTAssertEqual(letters, ["n", "m"])
        view.corrects = true
        view.habits.upright.spots["m"] = TouchHabits.Mean(n: 100, x: -25, y: 0)
        let c = finger()
        view.down(c, at: CGPoint(x: n.x + (m.x - n.x) * 0.45, y: n.y))
        view.up(c)
        guard case let .letter("n", also) = pressed.last, let first = also.first else { return XCTFail("\(pressed)") }
        XCTAssertEqual(first.key, "m")
        XCTAssertLessThan(first.cost, 0)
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

    /// 手指拨着看时，光标跟着留在看得见的地方；手指停了才告诉引擎
    func testTheCursorFollowsTheScroll() {
        let row = SegmentRow()
        row.frame = CGRect(x: 0, y: 0, width: 393, height: 34)
        var told: [KeyAction] = []
        row.onTap = { told.append($0) }
        var s = SegmentSnapshot()
        s.parts = (0..<60).map { .init("长", separated: $0 > 0 && $0 % 2 == 0) } // 两个字一个词
        s.cursor = 60
        row.show(s)
        /// 拨到这里
        func drag(_ x: CGFloat) {
            row.contentOffset.x = x
            row.layoutIfNeeded()
            row.follow()
            row.layoutIfNeeded()
        }
        func seen() -> ClosedRange<CGFloat> { row.contentOffset.x...row.contentOffset.x + row.bounds.width }

        let end = row.contentOffset.x
        drag(end - 10)
        XCTAssertNil(row.followed, "光标还看得见，不动")
        drag(300)
        let right = row.followed!
        XCTAssertEqual(right % 2, 0, "停在词的前面")
        XCTAssertTrue(seen().contains(row.caret.frame.minX))
        XCTAssertLessThanOrEqual(row.caret.frame.minX + 19 * 2, seen().upperBound - SegmentRow.fadeTo + 2, "右边那个词整个看得见")
        XCTAssertGreaterThan(row.caret.frame.minX + 19 * 4.5, seen().upperBound - SegmentRow.fadeTo, "是最右边的一个")
        drag(200)
        XCTAssertLessThan(row.followed!, right)
        XCTAssertEqual(told, [], "还在拨，不告诉引擎")
        row.tell()
        let at = row.followed!
        XCTAssertEqual(told, [.word(at)])
        row.tell()
        XCTAssertEqual(told.count, 1, "只说一次")
        s.cursor = at
        s.picking = true
        s.candidates = ["长"]
        row.show(s)
        XCTAssertNil(row.followed)
        XCTAssertEqual(row.contentOffset.x, 200, "停在拨到的地方")
        XCTAssertTrue(seen().contains(row.caret.frame.minX))

        drag(0)
        let first = row.followed ?? at
        drag(-120)
        XCTAssertEqual(row.followed ?? at, first, "到头了还拉，弹回去那一下不带走光标")

        drag(600) // 看右边的：停在左边第一个完整的词前面
        let left = row.followed!
        XCTAssertGreaterThan(left, at)
        XCTAssertEqual(left % 2, 0)
        XCTAssertLessThan(row.caret.frame.minX, seen().lowerBound + SegmentRow.fadeTo + 19 * 2 + 2)
        XCTAssertGreaterThanOrEqual(row.caret.frame.minX, seen().lowerBound + SegmentRow.fadeTo - 2)

        // 滑到底：到段尾，右边空着半屏
        drag(row.contentSize.width - row.bounds.width)
        XCTAssertEqual(row.followed, 60)
        XCTAssertEqual(row.caret.frame.midX - row.contentOffset.x, row.bounds.width / 2, accuracy: 3)
        row.tell()
        XCTAssertEqual(told.last, .end)
        s.cursor = 60
        s.picking = false
        row.show(s)
        // 接着打字：往空白里填，到右边了才滚
        let stay = row.contentOffset.x
        for n in 1...20 {
            s.parts.append(.init("新"))
            s.cursor += 1
            row.show(s)
            if n <= 7 { XCTAssertEqual(row.contentOffset.x, stay, "第 \(n) 个字") }
            XCTAssertTrue(seen().contains(row.caret.frame.maxX))
        }
        XCTAssertGreaterThan(row.contentOffset.x, stay)
    }

    /// 拨着看的时候又打了字：以打的字为准；要按键了，先让引擎知道光标在哪
    func testTypingWhileTheCursorFollows() {
        let row = SegmentRow()
        row.frame = CGRect(x: 0, y: 0, width: 393, height: 34)
        var told: [KeyAction] = []
        row.onTap = { told.append($0) }
        var s = SegmentSnapshot()
        s.parts = Array(repeating: .init("长", separated: true), count: 60)
        s.cursor = 60
        row.show(s)
        row.contentOffset.x = 100
        row.follow()
        row.settle()
        XCTAssertEqual(told, [.word(row.followed!)])
        row.contentOffset.x = 0
        row.follow()
        s.parts.append(.init("短"))
        s.cursor = 61
        row.show(s)
        XCTAssertNil(row.followed)
        row.tell()
        XCTAssertEqual(told.count, 1, "不再把光标带走")
        XCTAssertGreaterThan(row.contentOffset.x, 300, "回到光标那里")
        // 还有字母没结果：不动
        s.waiting = "n"
        row.show(s)
        row.contentOffset.x = 0
        row.follow()
        XCTAssertNil(row.followed)
        // 一行放得下：没有空白，也不动
        s.parts = [.init("短"), .init("句")]
        s.cursor = 0
        s.waiting = ""
        row.show(s)
        row.follow()
        XCTAssertNil(row.followed)
        XCTAssertLessThanOrEqual(row.contentSize.width, row.bounds.width)
    }

    /// 键盘上面两个角是圆的（半径约 27）：什么时候都不往圆角里画东西
    func testNothingInTheRoundedCorners() {
        func check(_ what: String) {
            view.backgroundColor = .clear
            view.layoutIfNeeded()
            let w = Int(view.bounds.width), h = Int(view.keysTop), r: CGFloat = 27
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            let image = UIGraphicsImageRenderer(size: CGSize(width: w, height: h), format: format).image { view.layer.render(in: $0.cgContext) }.cgImage!
            var px = [UInt8](repeating: 0, count: w * h * 4)
            let c = CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                              space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
            c.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
            func ink(_ x: Int, _ y: Int) -> Bool { px[(y * w + x) * 4 + 3] > 8 }
            var corner = 0
            for y in 0..<Int(r) { for x in 0..<Int(r) where hypot(r - CGFloat(x), r - CGFloat(y)) > r {
                if ink(x, y) || ink(w - 1 - x, y) { corner += 1 }
            } }
            XCTAssertEqual(corner, 0, what)
            XCTAssertTrue((Int(r)..<h).contains { y in (0..<w).contains { ink($0, y) } }, "\(what)：下面总有字")
        }
        var s = SegmentSnapshot()
        s.parts = Array(repeating: .init("长"), count: 60)
        s.candidates = ["长", "常"]
        s.changes = (0..<8).map { .init("再说\($0)→在说") }
        for cursor in [60, 30, 0] {
            s.cursor = cursor
            view.show(s, status: .ready)
            check("光标在 \(cursor)")
        }
        view.show(s, status: .unavailable("连不上"))
        check("断了")
        s.changes = []
        view.show(s, status: .ready)
        s.receiving = true
        s.changes = (0..<4).map { .init("再说\($0)→在说", digit: $0 + 6) }
        view.show(s, status: .ready)
        check("接收，按键放出来")
        s.keysHidden = true
        for cursor in [60, 30, 0] {
            s.cursor = cursor
            view.show(s, status: .ready)
            check("接收，光标在 \(cursor)")
        }
        view.show(s, status: .unavailable("连不上"))
        check("接收，断了")
        view.message(String(repeating: "还没设好", count: 20))
        check("还没设好")
        s.receiving = false
        s.keysHidden = false
        s.inline = true
        s.highlight = 0 // 高亮的底色也不能进去
        s.changes = (0..<8).map { .init("再说\($0)→在说") }
        view.show(s, status: .ready)
        check("内嵌")
        view.message(String(repeating: "还没设好", count: 20), inline: true)
        check("内嵌，还没设好")
    }

    /// 改法放不下时自己左右滑，不出这一行、不碰状态点
    func testChangesScrollOnTheirOwn() {
        var s = SegmentSnapshot()
        s.parts = [.init("再")]
        s.cursor = 1
        s.changes = (0..<8).map { .init("再说\($0)→在说") }
        view.show(s, status: .ready)
        view.layoutIfNeeded()
        let row = view.subviews.compactMap { $0 as? ChangesRow }[0]
        row.layoutIfNeeded()
        XCTAssertGreaterThan(row.contentSize.width, row.bounds.width)
        XCTAssertLessThan(row.frame.maxX, dot.frame.minX)
        XCTAssertGreaterThanOrEqual(row.frame.minX, 27)
        row.contentOffset.x = 60
        s.changes[2].applied = true
        view.show(s, status: .ready)
        XCTAssertEqual(row.contentOffset.x, 60, "点了一处，停在滑到的地方")
        s.changes = [.init("时间→事件")]
        view.show(s, status: .ready)
        XCTAssertEqual(row.contentOffset.x, 0)
    }

    /// 滑一下翻一页；长的词不缩小，一页分成几屏
    func testPaging() {
        let row = CandidateRow()
        row.frame = CGRect(x: 0, y: 0, width: 393, height: KeyboardView.candidateHeight)
        row.onTap = { [unowned self] in self.pressed.append($0) }
        func seen() -> [String] {
            row.layoutIfNeeded()
            return buttons(row).compactMap { $0.title(for: .normal) }
        }
        var s = SegmentSnapshot()
        s.parts = [.init("i")]
        s.candidates = ["时间", "实践", "事件", "时", "是"]
        s.hasNext = true
        row.show(s)
        XCTAssertEqual(seen(), s.candidates, "平常一页一屏")
        row.turn(next: false)
        XCTAssertEqual(pressed, [], "已经在最前面")
        row.turn(next: true)
        XCTAssertEqual(pressed, [.pageNext])
        s.candidates = ["internationalization", "international", "internet", "internal"]
        s.hasPrevious = true
        row.show(s)
        XCTAssertEqual(seen(), ["internationalization", "international"].filter { seen().contains($0) })
        XCTAssertGreaterThan(row.screens.count, 1)
        for b in buttons(row) { // 看得见的都是完整的
            guard let t = b.title(for: .normal) else { continue }
            XCTAssertGreaterThanOrEqual(b.frame.width, (t as NSString).size(withAttributes: [.font: UIFont.systemFont(ofSize: CandidateRow.fontSize)]).width, t)
            XCTAssertLessThanOrEqual(b.frame.maxX, 393 - 44)
        }
        var all = seen()
        while row.screen + 1 < row.screens.count {
            row.turn(next: true)
            all += seen()
        }
        XCTAssertEqual(all, s.candidates, "滑完这一页，一个不少")
        XCTAssertEqual(pressed, [.pageNext], "这一页里的不用问服务端")
        row.turn(next: true)
        XCTAssertEqual(pressed, [.pageNext, .pageNext])
        row.turn(next: false)
        XCTAssertEqual(row.screen, row.screens.count - 2)
        s.highlight = 3 // 高亮的要看得见
        row.show(s)
        XCTAssertTrue(seen().contains("internal"))
        s.highlight = nil
        s.candidates = ["一个太长太长太长太长太长太长太长太长太长太长太长的词"]
        row.show(s)
        XCTAssertEqual(seen().count, 1)
        XCTAssertLessThanOrEqual(buttons(row)[0].frame.maxX, 393 - 44)
    }

    /// 往前翻到分了几屏的一页，从最后一屏看起
    func testPagingBack() {
        let row = CandidateRow()
        row.frame = CGRect(x: 0, y: 0, width: 393, height: KeyboardView.candidateHeight)
        var s = SegmentSnapshot()
        s.candidates = ["一"]
        s.hasPrevious = true
        row.show(s)
        row.layoutIfNeeded()
        row.turn(next: false)
        s.candidates = ["internationalization", "international", "internet", "internal"]
        row.show(s)
        XCTAssertEqual(row.screen, row.screens.count - 1)
        s.candidates = ["internationalisation", "international", "internet", "internal"] // 接着打字换的，从头看
        row.show(s)
        XCTAssertEqual(row.screen, 0)
    }

    func testStatusDotColors() {
        let view = StatusDot()
        var seen: Set<UIColor> = []
        for f in [SegmentSnapshot.Freshness.latest, .phone, .waiting, .offline, .unset] {
            view.show(f)
            XCTAssertEqual(view.accessibilityLabel, StatusDot.look(f).label)
            seen.insert(StatusDot.look(f).color)
        }
        XCTAssertEqual(seen.count, 5)
        self.view.message("还没连过电脑")
        XCTAssertEqual(dot.accessibilityLabel, "还没设好")
    }

    /// 空格右下角写着方案，转屏、切英文重排了按键也还在；按住空格挪光标时和别的字一起藏起来
    func testSchemeOnTheSpaceKey() {
        var s = SegmentSnapshot()
        s.scheme = "小鹤"
        view.show(s, status: .ready)
        XCTAssertTrue(texts(view).contains("小鹤"))
        s.english = true
        view.show(s, status: .ready)
        view.frame.size.width = 800
        view.layoutIfNeeded()
        XCTAssertTrue(texts(view).contains("小鹤"))
        s.scheme = "微软"
        view.show(s, status: .ready)
        XCTAssertFalse(texts(view).contains("小鹤"))
        XCTAssertTrue(texts(view).contains("微软"))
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
        view.down(finger(), at: CGPoint(x: 100, y: view.keysTop - 5))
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

    // MARK: 长按符号

    private var variants: VariantsView { view.subviews.compactMap { $0 as? VariantsView }.first! }
    private var chosen: String? { variants.isHidden ? nil : variants.texts[variants.selected] }
    private func hold() { pass(KeyboardView.holdDelay + 0.1) }
    private func number(_ c: String) -> CGPoint { center(.symbol(c), .numbers) }

    func testLongPressPicksAVariant() {
        tap(.page(.numbers))
        let a = finger(), c = number("。")
        view.down(a, at: c)
        pass(0.2)
        XCTAssertNil(chosen, "还没停够")
        hold()
        XCTAssertEqual(variants.texts, ["。", "……", "…"])
        XCTAssertEqual(chosen, "。", "刚出来时是键上写的")
        XCTAssertTrue(view.subviews.first { $0 is KeyPopup }!.isHidden, "放大的那个收起来")
        view.move(a, to: CGPoint(x: c.x + 40, y: c.y - 60)) // 往右上
        XCTAssertEqual(chosen, "……")
        view.move(a, to: CGPoint(x: c.x + 300, y: c.y))
        XCTAssertEqual(chosen, "…", "滑过头停在最后一个")
        view.up(a)
        XCTAssertNil(chosen)
        XCTAssertEqual(pressed, [.symbol("…")])
        tap(.letter("n")) // 句号点完回字母页，选它的二级符号也一样
        XCTAssertEqual(pressed.last, .letter("n"))
        // 数字的留在 123 页；不选就是键上写的
        tap(.page(.numbers))
        for (dx, want) in [(CGFloat(0), "4"), (-40, "肆"), (40, "四")] {
            let f = finger()
            view.down(f, at: number("4"))
            hold()
            view.move(f, to: CGPoint(x: number("4").x + dx, y: number("4").y))
            view.up(f)
            XCTAssertEqual(pressed.last, .symbol(want))
        }
    }

    /// 从 123 滑到句号停住：出来；往下滑离开：收起，回到出来以前，接着照平常的滑
    func testLongPressAfterSlidingFromThePageKey() {
        let a = finger(), stop = number("。"), away = CGPoint(x: stop.x, y: stop.y + 50)
        view.down(a, at: center(.page(.numbers)))
        hold()
        XCTAssertNil(chosen, "停在 123 上不出")
        view.move(a, to: number("，"))
        view.move(a, to: stop)
        hold()
        XCTAssertEqual(chosen, "。")
        view.move(a, to: CGPoint(x: stop.x + 40, y: stop.y))
        XCTAssertEqual(chosen, "……")
        view.move(a, to: away)
        XCTAssertNil(chosen)
        hold()
        XCTAssertNil(chosen, "停在空格上不出")
        // 滑回来再停住，又从键上写的开始
        view.move(a, to: stop)
        XCTAssertNil(chosen)
        hold()
        XCTAssertEqual(chosen, "。")
        view.move(a, to: away)
        // 接着滑到别的符号，停住出那个的
        view.move(a, to: number("？"))
        hold()
        XCTAssertEqual(variants.texts, ["？", "?"])
        view.move(a, to: CGPoint(x: number("？").x + 40, y: number("？").y))
        view.up(a)
        XCTAssertEqual(pressed, [.symbol("?")])
        tap(.letter("n"))
        XCTAssertEqual(pressed.last, .letter("n"), "滑出来的打完回字母页")
        // 收起以后在空格上松手：和没出来过一样，什么都不打
        let b = finger()
        view.down(b, at: center(.page(.numbers)))
        view.move(b, to: stop)
        hold()
        view.move(b, to: away)
        view.up(b)
        XCTAssertEqual(pressed.count, 2)
    }

    /// 直接按着的：往下离开收起来；上面几行离开就滑到下一行的键上，停住再出那个的
    func testLeavingDownwardsAfterADirectPress() {
        tap(.page(.numbers))
        let a = finger()
        view.down(a, at: number("3"))
        hold()
        XCTAssertEqual(chosen, "3")
        view.move(a, to: number("："))
        XCTAssertNil(chosen)
        hold()
        XCTAssertEqual(variants.texts, ["：", ":"])
        view.move(a, to: CGPoint(x: number("：").x, y: number("：").y - 100))
        XCTAssertEqual(chosen, "：", "往上不算离开")
        view.up(a)
        XCTAssertEqual(pressed, [.symbol("：")])
    }

    func testWhatDoesNotCountAsHolding() {
        tap(.page(.numbers))
        // 一直在动
        let a = finger(), c = number("。")
        view.down(a, at: c)
        for i in 0..<8 {
            view.move(a, to: CGPoint(x: c.x + (i % 2 == 0 ? 12 : -6), y: c.y))
            pass(0.1)
        }
        XCTAssertNil(chosen)
        view.up(a)
        pass(0.6)
        XCTAssertNil(chosen, "松手以后不出")
        // 没有二级符号的
        tap(.page(.numbers))
        let b = finger()
        view.down(b, at: number("、"))
        hold()
        XCTAssertNil(chosen)
        view.up(b)
        XCTAssertEqual(pressed, [.symbol("。"), .symbol("、")])
        // 字母没有
        let d = finger()
        view.down(d, at: center(.letter("n")))
        hold()
        XCTAssertNil(chosen)
        view.up(d)
    }

    /// 选着的时候另一根手指按下别的键：先打出选的，再算新的
    func testAnotherFingerWhileChoosing() {
        tap(.page(.numbers))
        let a = finger(), b = finger(), c = number("4")
        view.down(a, at: c)
        hold()
        view.move(a, to: CGPoint(x: c.x + 40, y: c.y))
        view.down(b, at: number("5"))
        XCTAssertNil(chosen)
        view.move(a, to: CGPoint(x: c.x - 40, y: c.y))
        view.up(b)
        view.up(a)
        XCTAssertEqual(pressed, [.symbol("四"), .symbol("5")])
        // 选着的时候键盘收起来：什么都不打
        let e = finger()
        view.down(e, at: number("7"))
        hold()
        XCTAssertEqual(chosen, "7")
        view.cancelTouches()
        XCTAssertNil(chosen)
        view.up(e)
        XCTAssertEqual(pressed.count, 2)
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

    func testSemicolonKeyComesAndGoes() {
        func has() -> Bool { view.subviews.contains { ($0 as? KeyCap)?.text == ";" } }
        var s = SegmentSnapshot()
        view.show(s, status: .ready)
        XCTAssertTrue(has())
        s.semicolonKey = false
        let f = finger()
        view.down(f, at: center(.letter("l")))
        view.show(s, status: .ready)
        XCTAssertTrue(has(), "按着时不换")
        view.up(f)
        view.show(s, status: .ready)
        XCTAssertFalse(has())
        let edge = finger() // 原来分号在的地方现在归 l
        view.down(edge, at: center(.letter(";")))
        view.up(edge)
        XCTAssertEqual(letters, ["l", "l"])
        s.semicolonKey = true
        view.show(s, status: .ready)
        XCTAssertTrue(has())
    }

    func testPreviewCanBeTurnedOff() {
        let popup = view.subviews.first { $0 is KeyPopup }!
        for on in [true, false] {
            view.showsPreview = on
            let a = finger()
            view.down(a, at: center(.letter("g")))
            XCTAssertEqual(popup.isHidden, !on)
            view.up(a)
            XCTAssertEqual(popup.isHidden, !on, "松手以后再留一下，和自带的一样")
            pass(KeyPopup.linger + 0.03)
            XCTAssertTrue(popup.isHidden)
        }
        XCTAssertEqual(letters, ["g", "g"])
    }

    /// 留着的时候又按了别的键：马上换成新的，不会被上一个的时间到了收走；键盘收起来就不留
    func testPreviewOfTheNextLetterIsNotCutShort() {
        let popup = view.subviews.first { $0 is KeyPopup }!
        tap(.letter("g"))
        XCTAssertFalse(popup.isHidden)
        let a = finger()
        view.down(a, at: center(.letter("k")))
        let at = popup.frame
        pass(KeyPopup.linger + 0.03)
        XCTAssertFalse(popup.isHidden)
        XCTAssertEqual(popup.frame, at)
        view.up(a)
        view.cancelTouches()
        XCTAssertTrue(popup.isHidden)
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
        XCTAssertEqual(Set(titles), ["再说", "在说", "再说→在说", "时间→事件"])
        for b in buttons(view) where ["时间→事件", nil].contains(b.title(for: .normal)) { b.sendActions(for: .touchUpInside) }
        XCTAssertEqual(Set(pressed.map { "\($0)" }), Set([KeyAction.change(1, "时间→事件"), .undo].map { "\($0)" }))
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

    // MARK: 接收电脑的按键

    /// 正在接收、按键收起来的样子
    private func received(_ change: (inout SegmentSnapshot) -> Void = { _ in }) -> SegmentSnapshot {
        var s = SegmentSnapshot()
        s.receiving = true
        s.keysHidden = true
        change(&s)
        return s
    }

    /// 照外壳那样，高度变了就改
    private func resizeLikeTheShell() {
        view.onResize = { [unowned self] in self.view.frame.size.height = self.view.height(width: self.view.bounds.width) }
    }

    private func texts(_ v: UIView) -> [String] {
        guard !v.isHidden else { return [] }
        let own = (v as? UILabel)?.text
        return (own.map { [$0] } ?? []) + v.subviews.flatMap { texts($0) }
    }
    /// 按钮上看到的字，带数字
    private func faces(_ v: UIView) -> [String] { buttons(v).compactMap { $0.attributedTitle(for: .normal)?.string } }
    private func row(_ id: String) -> UIView { view.subviews.first { $0.accessibilityIdentifier == id }! }

    func testReceivingHidesTheKeys() {
        resizeLikeTheShell()
        view.show(received(), status: .ready)
        view.layoutIfNeeded()
        XCTAssertEqual(view.bounds.height, KeyboardView.receivingHeight)
        XCTAssertLessThan(KeyboardView.receivingHeight, fullHeight / 2)
        XCTAssertTrue(view.subviews.allSatisfy { !($0 is KeyCap) || $0.isHidden })
        XCTAssertFalse(texts(view).contains { $0.contains("正在接收") })
        XCTAssertEqual(Set(titles), ["键盘", "上屏"], "没有段时只有这两个")
        for y in stride(from: CGFloat(2), to: fullHeight, by: 10) { // 原来有键的地方按不出东西
            let f = finger()
            view.down(f, at: CGPoint(x: 100, y: y))
            view.up(f)
        }
        XCTAssertEqual(pressed, [])
        for b in [view.keysButton, view.commitButton] { b.sendActions(for: .touchUpInside) }
        XCTAssertEqual(pressed, [.showKeys, .commit])

        // 有没有字、候选、改法，都一样高；先后照 macOS 的悬浮条：段、候选、改法
        view.show(received {
            $0.parts = [.init("再"), .init("说")]
            $0.cursor = 2
            $0.candidates = ["再说", "在说"]
            $0.changes = [.init("再说→在说", digit: 6)]
        }, status: .ready)
        view.layoutIfNeeded()
        XCTAssertEqual(view.bounds.height, KeyboardView.receivingHeight)
        let bar = view.subviews.first { $0 is CandidateRow }!
        XCTAssertLessThanOrEqual(row("segment").frame.maxY, bar.frame.minY)
        XCTAssertLessThanOrEqual(bar.frame.maxY, row("changes").frame.minY)
        for v in [row("segment"), bar, row("changes"), dot, view.keysButton, view.commitButton] {
            XCTAssertTrue(view.bounds.contains(v.frame), "\(v.frame)")
        }
        XCTAssertLessThanOrEqual(max(bar.frame.maxX, row("changes").frame.maxX, dot.frame.maxX), view.keysButton.frame.minX)
        XCTAssertFalse(row("segment").frame.intersects(dot.frame))

        // 不接收了：按键回来，数字没了
        view.show(SegmentSnapshot(), status: .ready)
        view.layoutIfNeeded()
        XCTAssertEqual(view.bounds.height, fullHeight)
        XCTAssertTrue(view.subviews.allSatisfy { !($0 is KeyCap) || !$0.isHidden })
        XCTAssertEqual(buttons(view).count, 0)
        pressed = []
        tap(.letter("n"))
        XCTAssertEqual(pressed, [.letter("n")])
    }

    /// 数字和电脑上按的一样：候选是这一页的第几个，改法是服务端说的那个。手指点也还能选
    func testDigitsWhileReceiving() {
        func fill(_ s: inout SegmentSnapshot) {
            s.parts = [.init("再"), .init("说")]
            s.cursor = 2
            s.candidates = ["时间", "实践", "事件", "时", "是"]
            s.page = "2/9"
            s.changes = [.init("再说→在说", digit: 6), .init("时间→事件", applied: true, digit: 7)]
        }
        view.show(received(fill), status: .ready)
        XCTAssertEqual(Set(faces(view)), ["1时间", "2实践", "3事件", "4时", "5是", "6再说→在说", "7时间→事件"])
        XCTAssertTrue(texts(view).contains("2/9"))
        XCTAssertFalse(buttons(view).contains { $0.accessibilityLabel?.hasPrefix("撤销") == true })
        for b in buttons(view) where ["实践", "时间→事件"].contains(b.title(for: .normal)) { b.sendActions(for: .touchUpInside) }
        XCTAssertEqual(Set(pressed.map { "\($0)" }), Set([KeyAction.pick(1, "实践"), .change(1, "时间→事件")].map { "\($0)" }))

        // 点了“键盘”：按键回来了，电脑还在打，数字留着；右上角能收回去
        var s = received(fill)
        s.keysHidden = false
        view.show(s, status: .ready)
        view.layoutIfNeeded()
        XCTAssertTrue(view.commitButton.isHidden)
        XCTAssertFalse(view.keysButton.isHidden)
        XCTAssertFalse(view.keysButton.frame.intersects(row("changes").frame))
        XCTAssertFalse(view.keysButton.frame.intersects(dot.frame))
        XCTAssertEqual(faces(view).filter { "12345".contains($0.prefix(1)) }.count, 5)

        // 自己打字时没有数字
        s.receiving = false
        view.show(s, status: .ready)
        XCTAssertEqual(faces(view), [])
        XCTAssertFalse(texts(view).contains("2/9"))
        XCTAssertEqual(Set(titles), ["时间", "实践", "事件", "时", "是", "再说→在说", "时间→事件"])
    }

    /// 手在电脑上滑不了：一页的候选一屏看全，放不下先缩小字，再缩短最长的几个
    func testAWholePageFitsWhileReceiving() {
        let row = CandidateRow()
        row.frame = CGRect(x: 0, y: 0, width: 317, height: KeyboardView.candidateHeight) // 393 宽的屏幕上
        func show(_ words: [String]) {
            row.show(received {
                $0.parts = [.init("i")]
                $0.candidates = words
                $0.page = "1/9"
            })
            row.layoutIfNeeded()
            XCTAssertEqual(buttons(row).count, words.count, "\(words)")
            XCTAssertEqual(row.screens.count, 1, "\(words)")
            for b in buttons(row) { XCTAssertLessThanOrEqual(b.frame.maxX, row.page.frame.minX + 0.5, "\(words)") }
        }
        show(["时间", "实践", "事件", "时", "是"])
        XCTAssertEqual(row.size, CandidateRow.fontSize, "平常的不缩小")
        show(["时间", "实践", "事件", "十件", "石剑"])
        XCTAssertLessThan(row.size, CandidateRow.fontSize)
        for (w, t) in zip(row.widths, ["时间", "实践", "事件", "十件", "石剑"]) {
            XCTAssertGreaterThan(w, (t as NSString).size(withAttributes: [.font: UIFont.systemFont(ofSize: row.size)]).width + 8, "没有缩短")
        }
        show(["internationalization", "international", "internet", "in", "是"])
        XCTAssertEqual(row.widths[0], row.widths[1], accuracy: 0.5, "最长的缩到一样长")
        XCTAssertGreaterThan(row.widths[0], row.widths[3])
    }

    func testCap() {
        XCTAssertEqual(CandidateRow.cap([10, 20], room: 30), .infinity)
        XCTAssertEqual(CandidateRow.cap([10, 40, 50], room: 70), 30)
        XCTAssertEqual(CandidateRow.cap([50, 50], room: 60), 30)
        XCTAssertEqual(CandidateRow.cap([], room: 60), .infinity)
    }

    /// 接收时断了：原因照样写，不提手机上的按键；按着键时按键收起来，不算按
    func testReceivingEdges() {
        resizeLikeTheShell()
        let f = finger()
        view.down(f, at: center(.letter("n")))
        view.show(received(), status: .ready)
        view.up(f)
        XCTAssertEqual(pressed, [])
        view.show(received(), status: .unavailable("连不上"))
        XCTAssertTrue(texts(view).contains("连不上"))
        XCTAssertFalse(texts(view).contains { $0.contains("直接打成英文") })
        view.message("还没连过电脑")
        XCTAssertEqual(view.bounds.height, fullHeight)
        XCTAssertTrue(view.keysButton.isHidden)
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
        XCTAssertEqual(dot.accessibilityLabel, "正在等结果")
        XCTAssertTrue(shown().contains("呢"), "候选回来了")
        XCTAssertFalse(labels(view).contains { $0.contains("照看到的") })
    }

    /// 点状态点重连：紫的、红的能点，旁边空着的也算；有字时不占改法和撤销的地方。键盘三种样子都试
    func testTapTheDot() {
        var s = SegmentSnapshot()
        s.freshness = .phone
        func hits(_ p: CGPoint) -> Bool { view.hitTest(p, with: nil) === dot }
        for (inline, width) in [(false, 393), (true, 393), (false, 724)] as [(Bool, CGFloat)] {
            s.inline = inline
            s.parts = []
            view.frame.size.width = width
            view.show(s, status: .ready)
            view.layoutIfNeeded()
            let f = dot.frame, area = view.dotArea
            XCTAssertTrue(hits(CGPoint(x: f.midX, y: f.midY)))
            XCTAssertTrue(hits(CGPoint(x: f.minX - 20, y: f.maxY + 6)), "旁边空着的也算")
            let keys = KeyLayout(width: width, globe: false).keys.map { $0.frame.offsetBy(dx: 0, dy: view.keysTop) }
            XCTAssertFalse(keys.contains { $0.intersects(area) }, "不挡按键")
            s.parts = [.init("你")]
            view.show(s, status: .ready)
            view.layoutIfNeeded()
            XCTAssertTrue(hits(CGPoint(x: f.midX, y: f.midY)))
            XCTAssertFalse(hits(CGPoint(x: f.minX - 20, y: f.midY)), "让给改法")
            XCTAssertFalse(hits(CGPoint(x: f.midX, y: f.maxY + 6)), "让给下面一行")
        }
        XCTAssertTrue(dot.accessibilityActivate())
        XCTAssertEqual(pressed, [.callComputer])
        for other in [.latest, .waiting, .unset] as [SegmentSnapshot.Freshness] {
            s.freshness = other
            view.show(s, status: .ready)
            XCTAssertFalse(dot.accessibilityActivate())
        }
        XCTAssertEqual(pressed, [.callComputer], "别的颜色点了没事")
    }

    /// 点了以后：正在连时说得出来；没连上，原因写在改法那一行，写完改法回来
    func testCallingAndNotice() {
        var s = SegmentSnapshot()
        s.freshness = .phone
        s.calling = true
        view.show(s, status: .ready)
        XCTAssertEqual(dot.accessibilityLabel, "手机自己转换，正在连电脑")
        s.calling = false
        s.notice = "电脑没有回应"
        s.parts = [.init("玩"), .init("到")]
        s.changes = [.init("晚到")]
        view.show(s, status: .ready)
        XCTAssertEqual(dot.accessibilityLabel, "手机自己转换")
        XCTAssertTrue(texts(view).contains("电脑没有回应"))
        XCTAssertFalse(texts(view).contains("晚到"))
        s.notice = ""
        view.show(s, status: .ready)
        view.layoutIfNeeded() // 按钮上的字排版时才写上
        XCTAssertFalse(texts(view).contains("电脑没有回应"))
        XCTAssertTrue(texts(view).contains("晚到"))
    }

    /// 内嵌：没上屏的字在输入框里，键盘少一行。候选和改法还在，按键跟着往上挪，字不进圆角
    func testInlineHasNoSegmentRow() {
        resizeLikeTheShell()
        var s = SegmentSnapshot()
        s.inline = true
        s.parts = [.init("再"), .init("说")]
        s.cursor = 2
        s.candidates = ["再说", "在说"]
        s.changes = [.init("再说→在说")]
        view.show(s, status: .ready)
        view.layoutIfNeeded()
        XCTAssertEqual(view.bounds.height, fullHeight - KeyboardView.segmentHeight)
        XCTAssertTrue(row("segment").isHidden)
        let bar = view.subviews.first { $0 is CandidateRow }!
        XCTAssertEqual(bar.frame.minY, row("changes").frame.maxY)
        XCTAssertEqual(bar.frame.maxY, view.keysTop)
        XCTAssertEqual(Set(titles), ["再说", "在说", "再说→在说"])
        for c in "qp" { tap(.letter(String(c))) }
        tap(.space)
        XCTAssertEqual(pressed, [.letter("q"), .letter("p"), .space], "点的还是看到的那个键")
        // 第一行的键上面放大的、长按出来的，都不超出键盘的上边
        tap(.page(.numbers))
        view.down(finger(), at: number("4"))
        hold()
        let variants = view.subviews.first { $0 is VariantsView }!
        XCTAssertFalse(variants.isHidden)
        XCTAssertGreaterThanOrEqual(variants.frame.minY, 0)
        XCTAssertEqual(variants.frame.maxY, view.keysTop + KeyLayout(width: 393, globe: false).keys[0].frame.minY - 5, "还是贴在键的上面")
        for l in variants.subviews.compactMap({ $0 as? UILabel }) where l.font.pointSize > 10 {
            XCTAssertGreaterThanOrEqual(l.frame.height, l.font.lineHeight)
        }
        view.cancelTouches()
        view.down(finger(), at: center(.letter("t")))
        let popup = view.subviews.first { $0 is KeyPopup }!
        XCTAssertFalse(popup.isHidden)
        XCTAssertGreaterThanOrEqual(popup.frame.minY, 0)
        view.cancelTouches()

        // 接收电脑的按键时总是普通：三行都在；停下以后又少一行
        view.show(received(), status: .ready)
        XCTAssertEqual(view.bounds.height, KeyboardView.receivingHeight)
        XCTAssertFalse(row("segment").isHidden)
        view.show(s, status: .ready)
        XCTAssertEqual(view.bounds.height, fullHeight - KeyboardView.segmentHeight)
        s.inline = false
        view.show(s, status: .ready)
        view.layoutIfNeeded()
        XCTAssertEqual(view.bounds.height, fullHeight)
        XCTAssertTrue(texts(row("segment")).contains("再说"))
    }

    /// 露在外面的字，框都够高
    private func checkFits(_ what: String) {
        view.layoutIfNeeded()
        var labels: [UILabel] = []
        func collect(_ v: UIView) {
            if v is KeyCap || v.isHidden { return }
            if let l = v as? UILabel, l.text?.isEmpty == false { labels.append(l) }
            v.subviews.forEach(collect)
        }
        collect(view)
        XCTAssertFalse(labels.isEmpty, what)
        for l in labels {
            let needs = l.numberOfLines == 1 ? l.intrinsicContentSize.height : CGFloat(l.numberOfLines) * l.font.lineHeight
            XCTAssertGreaterThanOrEqual(l.frame.height, needs, "\(what)：\(l.text!)")
        }
    }

    /// 三行压矮了：字都放得下，两行的说明也是
    func testTextFitsTheRows() {
        resizeLikeTheShell()
        let why = String(repeating: "还没设好", count: 20)
        for inline in [true, false] {
            for receiving in inline ? [false] : [false, true] {
                var s = SegmentSnapshot()
                (s.inline, s.receiving, s.keysHidden) = (inline, receiving, receiving)
                s.parts = [.init("再", locked: true), .init("说")]
                s.cursor = 2
                s.candidates = ["再说", "在说"]
                s.highlight = 0
                s.changes = [.init("再说→在说", digit: receiving ? 6 : 0)]
                view.show(s, status: .ready)
                checkFits("内嵌 \(inline)，接收 \(receiving)")
                view.show(s, status: .unavailable(why))
                checkFits("断了，内嵌 \(inline)，接收 \(receiving)")
            }
            view.message(why, inline: inline)
            checkFits("还没设好，内嵌 \(inline)")
        }
    }

    /// 内嵌时没有字的那一行：没连上的原因写在候选那一行，要怎么办写在最上面
    func testInlineMessages() {
        var s = SegmentSnapshot()
        s.inline = true
        s.freshness = .offline
        view.show(s, status: .unavailable("连不上"))
        XCTAssertTrue(texts(view).contains("连不上"))
        XCTAssertTrue(texts(row("changes")).contains { $0.contains("直接打成英文") })
        s.parts = [.init("你")]
        view.show(s, status: .unavailable("连不上"))
        XCTAssertFalse(texts(view).contains { $0.contains("直接打成英文") })
        XCTAssertTrue(texts(view).contains { $0.contains("照看到的") })
        s.freshness = .latest
        view.show(s, status: .ready)
        XCTAssertFalse(texts(view).contains { $0.contains("连不上") })
        view.message("还没连过电脑", inline: true)
        XCTAssertTrue(texts(view).contains("还没连过电脑"))
        XCTAssertEqual(view.keysTop, KeyboardView.keysTop(inline: true))
    }

    // MARK: 横屏

    private func turn(width: CGFloat) {
        view.frame = CGRect(x: 0, y: 0, width: width, height: view.height(width: width))
        view.layoutIfNeeded()
    }

    /// 横屏：键在两边，三行在中间，一行对一排字母；没有内嵌
    func testLandscape() {
        resizeLikeTheShell()
        var s = SegmentSnapshot()
        s.inline = true // 转过来那一刻，引擎还没换
        s.parts = [.init("再", locked: true), .init("说")]
        s.cursor = 2
        s.candidates = ["再说", "在说"]
        s.highlight = 0
        s.changes = [.init("再说→在说")]
        view.show(s, status: .ready)
        for width in [CGFloat(667), 724, 806] {
            turn(width: width)
            XCTAssertEqual(view.bounds.height, KeyLayout.height(width: width), "上面不另外占地方")
            let middle = KeyLayout.middle(width: width)!, bar = view.subviews.first { $0 is CandidateRow }!
            XCTAssertFalse(row("segment").isHidden)
            XCTAssertEqual(row("segment").frame.minY, row("changes").frame.maxY)
            XCTAssertEqual(bar.frame.minY, row("segment").frame.maxY)
            for r in [row("changes"), row("segment"), bar, dot] { XCTAssertTrue(middle.insetBy(dx: -0.01, dy: -0.01).contains(r.frame), "\(width) \(r.frame)") }
            XCTAssertEqual(row("segment").frame.midY, center(.letter("a")).y, accuracy: 0.6)
            XCTAssertEqual(Set(titles), ["再说", "在说", "再说→在说"])
            checkFits("横屏 \(width)")
            view.show(s, status: .unavailable(String(repeating: "还没设好", count: 20)))
            checkFits("横屏 \(width)，断了")
            view.show(s, status: .ready)

            pressed = []
            for c in "tygh;b" { tap(.letter(String(c))) }
            tap(.space)
            tap(.commit)
            XCTAssertEqual(pressed, "tygh;b".map { .letter(String($0)) } + [.space, .commit])
            let f = finger()
            view.down(f, at: CGPoint(x: middle.midX, y: 5)) // 中间的空白不算键
            view.up(f)
            XCTAssertEqual(pressed.count, 8)

            let popup = view.subviews.first { $0 is KeyPopup }!
            for c in "qtypaz;bm" {
                view.down(finger(), at: center(.letter(String(c))))
                XCTAssertFalse(popup.isHidden)
                XCTAssertTrue(view.bounds.contains(popup.frame), "\(c)")
                XCTAssertFalse(popup.frame.contains(center(.letter(String(c)))), "手指挡不到")
                view.cancelTouches()
            }
            for c in ["4", "0", "。"] {
                tap(.page(.numbers))
                view.down(finger(), at: number(c))
                hold()
                XCTAssertFalse(variants.isHidden, c)
                XCTAssertTrue(view.bounds.contains(variants.frame), "\(c) \(variants.frame)")
                XCTAssertGreaterThanOrEqual(variants.frame.height, 40)
                view.cancelTouches()
            }
            view.cancelTouches()
        }

        // 接收电脑的按键：一样收起来；转回去又是内嵌的两行
        view.show(received(), status: .ready)
        XCTAssertEqual(view.bounds.height, KeyboardView.receivingHeight)
        checkFits("横屏，接收")
        view.show(s, status: .ready)
        turn(width: 393)
        XCTAssertEqual(view.bounds.height, fullHeight - KeyboardView.segmentHeight)
        XCTAssertTrue(row("segment").isHidden)
        pressed = []
        tap(.letter("p"))
        XCTAssertEqual(pressed, [.letter("p")])
    }

    /// 按着键时屏幕转了：不算，也不卡住
    func testTurningWhileHoldingAKey() {
        let f = finger()
        view.down(f, at: center(.letter("p")))
        turn(width: 724)
        view.up(f)
        XCTAssertEqual(pressed, [])
        tap(.letter("p"))
        XCTAssertEqual(pressed, [.letter("p")])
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
        var inline = picking, inlineLost = lost // 没上屏的字在输入框里
        inline.inline = true
        inlineLost.inline = true
        var stuck = s
        stuck.freshness = .offline
        stuck.waiting = "ni"
        var long = SegmentSnapshot() // 英文长词、改法多
        long.parts = "我们下周讨论inter".map { .init(String($0)) }
        long.cursor = 11
        long.candidates = ["international", "internet", "internal", "interest", "interview"]
        long.changes = [.init("再说→在说"), .init("时间→事件", applied: true), .init("以后→一会"), .init("做到→坐到"), .init("他们→她们")]
        long.freshness = .waiting
        var receiving = picking // 接收电脑的按键
        receiving.receiving = true
        receiving.keysHidden = true
        receiving.page = "1/9"
        receiving.changes = [.init("再说→在说", digit: 6), .init("我们→我门", applied: true, digit: 7)]
        var receivingKeys = receiving
        receivingKeys.keysHidden = false
        var receivingLong = receiving
        receivingLong.parts = "我们换个时间再说这件事情应该怎么安排才比较好".enumerated().map { .init(String($1), separated: $0 > 0 && $0 % 2 == 0) }
        receivingLong.cursor = receivingLong.parts.count
        receivingLong.picking = false
        receivingLong.highlight = nil
        receivingLong.candidates = ["international", "internet", "internal", "interest", "interview"]
        receivingLong.changes = ["再说→在说", "时间→事件", "以后→一会", "做到→坐到"].enumerated().map { .init($1, digit: $0 + 6) }
        var receivingNothing = SegmentSnapshot()
        receivingNothing.receiving = true
        receivingNothing.keysHidden = true
        resizeLikeTheShell()
        let why = "连不上 192.168.1.5:17323：服务端没在跑？先在终端里 pnpm server --remote"
        var english = SegmentSnapshot()
        english.english = true
        func makeWindow(_ style: UIUserInterfaceStyle) -> UIWindow {
            let window = UIWindow(frame: view.frame)
            window.overrideUserInterfaceStyle = style
            window.backgroundColor = style == .dark ? UIColor(white: 0.17, alpha: 1) : UIColor(red: 0.82, green: 0.83, blue: 0.86, alpha: 1)
            window.addSubview(view)
            window.isHidden = false
            return window
        }
        func save(_ window: UIWindow, _ name: String) throws {
            let format = UIGraphicsImageRendererFormat()
            format.scale = 3
            let png = UIGraphicsImageRenderer(bounds: window.bounds, format: format).pngData { window.layer.render(in: $0.cgContext) }
            try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("keyboard-\(name).png"))
            view.cancelTouches()
        }
        var calling = SegmentSnapshot() // 点了紫点：正在连；没连上
        (calling.inline, calling.freshness, calling.calling) = (true, .phone, true)
        var notice = calling
        (notice.calling, notice.notice) = (false, "电脑没有回应")
        for (name, style) in [("light", UIUserInterfaceStyle.light), ("dark", .dark)] {
            for (what, snapshot, status) in [("typing", s, EngineStatus.ready), ("picking", picking, .ready), ("moving", picking, .ready), ("numbers", picking, .ready), ("symbols", s, .ready), ("english", english, .ready), ("variants", picking, .ready), ("variants-row3", s, .ready), ("long", long, .ready), ("offline", lost, .unavailable(why)), ("stuck", stuck, .unavailable(why)),
                                             ("calling", calling, .ready), ("notice", notice, .ready), ("inline", inline, .ready), ("inline-variants", inline, .ready), ("inline-offline", inlineLost, .unavailable(why)),
                                             ("receiving", receiving, .ready), ("receiving-nothing", receivingNothing, .ready), ("receiving-long", receivingLong, .ready),
                                             ("receiving-offline", receivingNothing, .unavailable(why)), ("receiving-keys", receivingKeys, .ready)] {
                view.show(snapshot, status: status) // 先定下多高
                let window = makeWindow(style)
                view.show(snapshot, status: status)
                window.layoutIfNeeded()
                if ["numbers", "symbols", "english", "variants", "variants-row3", "inline-variants"].contains(what) { tap(.page(.numbers)) }
                if what == "symbols" { tap(.page(.symbols), on: .numbers) }
                window.layoutIfNeeded()
                if what == "typing" { view.down(finger(), at: center(.letter("g"))) }
                if what.contains("variants") {
                    view.down(finger(), at: number(what == "variants-row3" ? "。" : "4"))
                    hold()
                }
                if what == "moving" {
                    view.down(finger(), at: center(.space))
                    pass(KeyboardView.slideDelay + 0.1)
                }
                try save(window, "\(what)-\(name)")
            }
            for (what, width, snapshot, status) in [("typing", CGFloat(724), s, EngineStatus.ready), ("picking", 724, picking, .ready), ("numbers", 724, picking, .ready),
                                                    ("offline", 724, stuck, .unavailable(why)), ("small", 667, picking, .ready)] {
                view.show(snapshot, status: status)
                turn(width: width)
                let window = makeWindow(style)
                window.layoutIfNeeded()
                if what == "numbers" { tap(.page(.numbers)) }
                if what == "typing" { view.down(finger(), at: center(.letter("g"))) }
                window.layoutIfNeeded()
                try save(window, "landscape-\(what)-\(name)")
            }
            turn(width: 393)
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
            var place: Place { Place(before: text.isEmpty ? nil : text, hasText: !text.isEmpty) }
            func mark(_ s: String, cursor: Int) {}
            func unmark() {}
        }
        func wait(_ what: String, until cond: () -> Bool) {
            let end = Date().addingTimeInterval(8)
            while !cond() && Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.01)) }
            XCTAssertTrue(cond(), "等不到：\(what)")
        }
        for kind in NetworkKind.allCases {
            let computer = Computer(address: address, fingerprint: fingerprint)
            let url = try XCTUnwrap(computer.url)
            let engine = RemoteEngine(transport: { computer.transport(url, kind) }, password: { password })
            let doc = Document()
            engine.document = doc
            engine.onChange = { [unowned self] in self.view.show(engine.snapshot, status: engine.status) }
            view.corrects = true
            view.onKey = { engine.press($0) }
            engine.start()
            for c in "ni" { tap(.letter(String(c))) }
            // 段中间点一个数字，不会选候选
            wait("\(kind) 你") { engine.snapshot.parts.count == 1 && engine.snapshot.waiting.isEmpty }
            tap(.page(.numbers))
            tap(.symbol("1"), on: .numbers)
            wait("\(kind) 你1") { engine.snapshot.parts.map(\.text).joined() == "你1" }
            tap(.delete, on: .numbers)
            let f = finger(), four = number("4") // 长按 4，选“四”
            view.down(f, at: four)
            hold()
            view.move(f, to: CGPoint(x: four.x + 40, y: four.y))
            view.up(f)
            wait("\(kind) 你四") { engine.snapshot.parts.map(\.text).joined() == "你四" }
            tap(.delete, on: .numbers)
            wait("\(kind) 删掉四") { engine.snapshot.parts.count == 1 }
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
