// 应用报的位置能不能用，给不出时面板放哪里。各个应用实际报什么，只能在真的 Mac 上看。

import Cocoa
import XCTest
@testable import RemoteImeUI

final class LineRectTests: XCTestCase {
    /// 主屏幕，和它左边的一块副屏（坐标是负的）
    let screens = [NSRect(x: 0, y: 0, width: 1440, height: 900), NSRect(x: -1920, y: 0, width: 1920, height: 1080)]
    let good = NSRect(x: 200, y: 400, width: 8, height: 18)

    func testUsable() {
        func ok(_ r: NSRect) -> Bool { LineRect.usable(r, screens: screens) }
        XCTAssertTrue(ok(good))
        XCTAssertTrue(ok(NSRect(x: 200, y: 400, width: 0, height: 18)), "光标可以没有宽度")
        XCTAssertTrue(ok(NSRect(x: -100, y: 400, width: 8, height: 18)), "副屏的坐标是负的")
        XCTAssertFalse(ok(.zero))
        XCTAssertFalse(ok(NSRect(x: 0, y: 0, width: 0, height: 18)), "屏幕左下角")
        XCTAssertFalse(ok(NSRect(x: 0, y: 900, width: 0, height: 0)), "零大小")
        XCTAssertFalse(ok(NSRect(x: 5000, y: 400, width: 8, height: 18)), "不在任何屏幕里")
        XCTAssertFalse(ok(NSRect(x: CGFloat.infinity, y: 0, width: 8, height: 18)))
        XCTAssertFalse(ok(NSRect(x: CGFloat.nan, y: 400, width: 8, height: 18)))
        XCTAssertFalse(LineRect.usable(good, screens: []))
    }

    func testFirstUsableAndAsksOnce() {
        var asked: [Int] = []
        let r = LineRect.first(of: [5, 5, 4, 0], screens: screens) { i in
            asked.append(i)
            return i == 4 ? self.good : .zero
        }
        XCTAssertEqual(r, good)
        XCTAssertEqual(asked, [5, 4], "重复的不再问，找到就停")
        XCTAssertNil(LineRect.first(of: [1, 0], screens: screens) { _ in .zero })
    }

    /// 应用给不出位置：正显示着就留在原处，刚要显示就放在鼠标旁边，不跑到屏幕左下角。
    func testCandidatePanelWithoutPosition() throws {
        _ = NSApplication.shared
        let vf = try XCTUnwrap(NSScreen.main?.visibleFrame)
        let panel = CandidatePanel()
        var mouse = NSPoint(x: vf.midX, y: vf.midY)
        panel.mouseLocation = { mouse }
        panel.show(payload: "{}", below: .zero)
        let first = try XCTUnwrap(panel.occupied)
        XCTAssertEqual(first.minX, LineRect.beside(mouse: mouse).minX)
        XCTAssertLessThan(first.maxY, mouse.y)
        // 接着打字时鼠标挪开了，候选条不跟着跑
        mouse.x -= 100
        panel.show(payload: "{}", below: .zero)
        XCTAssertEqual(panel.occupied, first)
        // 应用又给得出了：跟过去；再给不出就留在那里
        let line = NSRect(x: vf.minX + 20, y: vf.midY, width: 0, height: 18)
        panel.show(payload: "{}", below: line)
        XCTAssertEqual(panel.occupied?.minX, line.minX)
        panel.show(payload: "{}", below: .zero)
        XCTAssertEqual(panel.occupied?.minX, line.minX)
        // 收起后再出：重新看鼠标
        panel.hide()
        panel.show(payload: "{}", below: .zero)
        XCTAssertEqual(panel.occupied?.minX, LineRect.beside(mouse: mouse).minX)
    }
}
