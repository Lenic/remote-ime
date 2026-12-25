// 候选条放在哪、什么时候马上跟过去。真的挪起来的样子在 CandidatePanelTests 的 BarFollowTests 里。

import Cocoa
import XCTest
@testable import RemoteImeUI

final class BarPlaceTests: XCTestCase {
    let screen = NSRect(x: 0, y: 50, width: 1440, height: 820)
    let size = NSSize(width: 600, height: 30)

    func place(_ x: CGFloat, _ y: CGFloat, _ size: NSSize? = nil) -> NSRect {
        BarPlace.frame(size ?? self.size, line: NSRect(x: x, y: y, width: 2, height: 18), visible: screen)
    }

    func testPlace() {
        XCTAssertEqual(place(200, 400).origin, NSPoint(x: 200, y: 368), "从光标开始，在下面")
        XCTAssertEqual(place(1000, 400).maxX, 1432, "右边放不下：往左让，留出空")
        XCTAssertEqual(place(2, 400).minX, 8, "左边也留")
        XCTAssertEqual(place(200, 80).minY, 100, "下面放不下：放上面")
        XCTAssertEqual(place(200, 400, NSSize(width: 2000, height: 30)).minX, 8, "比屏幕还宽：保住左边")
        let left = NSRect(x: -1920, y: 0, width: 1920, height: 1080)
        XCTAssertEqual(BarPlace.frame(size, line: NSRect(x: -100, y: 400, width: 2, height: 18), visible: left).maxX, -8, "副屏")
        XCTAssertEqual(BarPlace.frame(size, line: NSRect(x: -100, y: 400, width: 2, height: 18), visible: nil).minX, -100)
    }

    func testWhenToJump() {
        func line(_ x: CGFloat, _ y: CGFloat = 400, h: CGFloat = 18) -> NSRect { NSRect(x: x, y: y, width: 2, height: h) }
        XCTAssertFalse(BarPlace.jumps(shown: line(200), last: line(200), to: line(260)))
        XCTAssertFalse(BarPlace.jumps(shown: line(200), last: line(200), to: line(260, 398, h: 22)), "同一行里高矮不一的字")
        XCTAssertTrue(BarPlace.jumps(shown: line(200), last: line(200), to: line(210, 380)), "换行")
        XCTAssertTrue(BarPlace.jumps(shown: line(200), last: line(200), to: line(900)))
        XCTAssertFalse(BarPlace.jumps(shown: line(200), last: line(880), to: line(900)), "连着打字慢慢走远的：等停稳")
        XCTAssertFalse(BarPlace.glides(from: NSPoint(x: 200, y: 0), to: NSPoint(x: 900, y: 0)), "停稳时太远：直接到")
        XCTAssertFalse(BarPlace.glides(from: .zero, to: .zero))
        XCTAssertTrue(BarPlace.glides(from: .zero, to: NSPoint(x: 100, y: 0)))
    }

    func testBetween() {
        let a = NSPoint(x: 100, y: 10), b = NSPoint(x: 200, y: 20)
        XCTAssertEqual(BarPlace.between(a, b, at: 0), a)
        XCTAssertEqual(BarPlace.between(a, b, at: 1), b)
        XCTAssertEqual(BarPlace.between(a, b, at: 2), b)
        XCTAssertGreaterThan(BarPlace.between(a, b, at: 0.3).x, 150, "开始快")
    }
}
