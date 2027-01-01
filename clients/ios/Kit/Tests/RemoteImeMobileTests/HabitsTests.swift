// “按一遍”：照着打时怎么算、每个键平均偏多少、存下来的样子。

import Foundation
import XCTest
@testable import RemoteImeMobile

final class HabitsTests: XCTestCase {
    private let layout = KeyLayout(width: 390, globe: false)

    private func center(_ key: String, in layout: KeyLayout) -> CGPoint {
        let f = layout.keys.first { $0.kind == .letter(key) }!.frame
        return CGPoint(x: f.midX, y: f.midY)
    }

    private func practice(_ keys: String...) -> Practice {
        Practice(Practice.Script(scheme: "微软", semicolon: true, sentences: keys.map { .init(text: String(repeating: "字", count: $0.count / 2), keys: $0) }))
    }

    /// 和电脑上评测用的 tools/test/touch.test.ts 是同一组数
    func testShifts() {
        var hold = TouchHabits.Hold()
        XCTAssertTrue(hold.shifts(layout).allSatisfy { $0 == .zero })
        hold.spots = ["w": .init(n: 2, x: -12, y: 3), "e": .init(n: 1, x: -9), "o": .init(n: 3, x: 14)]
        let shifts = hold.shifts(layout)
        for (key, x, y) in [("w", -6.323, 1.477), ("e", -4.154, 0.346), ("a", -2.538, 0.462), ("o", 8.615, 0), ("l", 3.231, 0)] {
            let d = shifts[layout.keys.firstIndex { $0.kind == .letter(key) }!]
            XCTAssertEqual(d.dx, x, accuracy: 0.001, key)
            XCTAssertEqual(d.dy, y, accuracy: 0.001, key)
        }
        let cases: [(CGFloat, CGFloat, [(String, Double)])] = [
            (78, 27.5, [("e", -0.86), ("q", 3.5)]),
            (345, 60, [(";", 1.67), ("o", 1.68), ("k", 3.5), ("p", 3.74)]),
        ]
        for (x, y, want) in cases {
            let p = CGPoint(x: x, y: y), got = layout.also(p, pressed: layout.nearest(p), habits: hold)
            XCTAssertEqual(got.map(\.key), want.map(\.0))
            for (g, w) in zip(got, want) { XCTAssertEqual(g.cost, w.1, accuracy: 0.011, g.key) }
        }
    }

    /// 没有分号键时第二行挪了半个键，那几个键的另外记，没按过就用那只手的平均；别的行接着用。横屏不挪
    func testSecondRowMoves() {
        let nine = KeyLayout(width: 390, globe: false, semicolon: false)
        XCTAssertEqual(layout.spot(.letter("a")), "a")
        XCTAssertEqual(nine.spot(.letter("a")), "a'")
        XCTAssertEqual(nine.spot(.letter("q")), "q")
        XCTAssertNil(nine.spot(.space))
        XCTAssertEqual(KeyLayout(width: 724, globe: false, semicolon: false).spot(.letter("a")), "a")
        var hold = TouchHabits.Hold()
        hold.spots = ["a": .init(n: 90, x: -10), "q": .init(n: 90, x: 10)]
        let shifts = hold.shifts(nine)
        func dx(_ key: String) -> CGFloat { shifts[nine.keys.firstIndex { $0.kind == .letter(key) }!].dx }
        XCTAssertEqual(dx("a"), 0, accuracy: 0.001)
        XCTAssertGreaterThan(dx("q"), 9)
        XCTAssertEqual(hold.leanings(nine).map(\.key), ["q"], "没按过的不说它偏")
        XCTAssertEqual(hold.points(nine).map(\.key), ["q"])
    }

    func testLeanings() {
        var hold = TouchHabits.Hold()
        hold.spots = ["p": .init(n: 50, x: -12), "e": .init(n: 50, x: 1), "x": .init(n: 50, y: 20)]
        XCTAssertEqual(hold.leanings(layout).map(\.key), ["x", "p"])
        XCTAssertEqual(hold.count, 150)
        var more = TouchHabits.Hold()
        more.spots = ["p": .init(n: 50, x: 12), "q": .init(n: 5, x: 1)]
        hold.add(more)
        XCTAssertEqual(hold.spots["p"], .init(n: 100, x: 0))
        XCTAssertEqual(hold.spots["q"], .init(n: 5, x: 1))
    }

    func testPractice() {
        var p = practice("qwop", "qq")
        XCTAssertEqual(p.next, "q")
        func at(_ key: String, _ dx: CGFloat = 0, _ dy: CGFloat = 0) -> CGPoint {
            let c = center(key, in: layout)
            return CGPoint(x: c.x + dx, y: c.y + dy)
        }
        XCTAssertFalse(p.tap(at("p"), layout), "离得远的不算")
        XCTAssertFalse(p.tap(at("a"), layout), "下面一行的不算")
        XCTAssertEqual(p.next, "q")
        XCTAssertTrue(p.tap(at("q", -6), layout))
        XCTAssertTrue(p.tap(at("e"), layout), "按到隔壁也算，是按偏了")
        p.back()
        XCTAssertEqual(p.next, "w")
        XCTAssertTrue(p.tap(at("w", 3, 2), layout))
        XCTAssertTrue(p.tap(at("o"), layout))
        XCTAssertEqual(p.place.sentence, 0)
        XCTAssertEqual(p.place.keys, 3)
        XCTAssertTrue(p.tap(at("p"), layout))
        XCTAssertEqual(p.place.sentence, 1)
        XCTAssertTrue(p.tap(at("q", -8), layout))
        XCTAssertFalse(p.isDone)
        XCTAssertTrue(p.tap(at("w"), layout))
        XCTAssertTrue(p.isDone)
        XCTAssertNil(p.next)
        XCTAssertEqual(p.progress, 1)
        XCTAssertFalse(p.tap(at("q"), layout))
        // 最后一下正按在 w 上，和另外两下差得远，不算进 q 的平均
        XCTAssertEqual(p.result.spots.mapValues(\.n), ["q": 2, "w": 1, "o": 1, "p": 1])
        XCTAssertEqual(p.result.spots["q"]!.x, -7, accuracy: 0.001)
        XCTAssertEqual(p.result.spots["w"]!.y, 2, accuracy: 0.001)
    }

    func testStore() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = SharedStore(directory: dir)
        XCTAssertTrue(store.habits.isEmpty)
        try store.save(TouchHabits()) // 本来就没有，清掉不出错
        var h = TouchHabits()
        h[split: true].spots["q"] = .init(n: 3, x: 1, y: -2)
        try store.save(h)
        XCTAssertEqual(store.habits, h)
        XCTAssertTrue(store.habits.upright.isEmpty)
        try store.save(TouchHabits())
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: dir.path), [], "清掉就是删掉文件")
    }

    /// 打好的脚本在 JavaScriptCore 里跑得起来。没做过 Engine/build.mjs 的跳过
    func testScript() throws {
        let js = URL(fileURLWithPath: #filePath).appendingPathComponent("../../../../App/Local/practice.js").standardized
        guard FileManager.default.fileExists(atPath: js.path) else { throw XCTSkip("没有 App/Local/practice.js") }
        let mspy = try XCTUnwrap(Practice.Script.load(js, computer: "", scheme: ""))
        XCTAssertEqual(mspy.scheme, "微软")
        XCTAssertTrue(mspy.semicolon)
        XCTAssertTrue(mspy.sentences.allSatisfy { $0.keys.count == $0.text.count * 2 })
        let flypy = try XCTUnwrap(Practice.Script.load(js, computer: #"{"config":{"shuangpin":"flypy"}}"#, scheme: ""))
        XCTAssertFalse(flypy.semicolon)
        XCTAssertNil(Practice.Script.load(js, computer: "不是 JSON", scheme: ""))
    }
}
