// 光标旁的中英提示：显示一会儿后淡出。屏幕上的位置和样子只能在真的 Mac 上看。

import Cocoa
import XCTest
@testable import RemoteImeUI

final class HintPanelTests: XCTestCase {
    func testShowsThenFades() {
        _ = NSApplication.shared
        let hint = HintPanel()
        hint.duration = 0.2
        hint.show("中", near: NSRect(x: 100, y: 300, width: 2, height: 18))
        XCTAssertTrue(hint.visible)
        XCTAssertEqual(hint.text, "中")
        // 还没淡完就再提示一次：重新计时，不被上一次的淡出关掉
        hint.show("英 断开", near: .zero)
        XCTAssertEqual(hint.text, "英 断开")
        let end = Date().addingTimeInterval(3)
        while hint.visible && Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.02)) }
        XCTAssertFalse(hint.visible, "一会儿后淡出")
    }

    /// 远程打字的提示：一直亮着，放在框的下面，隔开一点，放不下就放上面。
    func testPinStaysBelowBox() {
        _ = NSApplication.shared
        let hint = HintPanel()
        hint.duration = 0.05
        hint.show("中", near: NSRect(x: 100, y: 300, width: 2, height: 18))
        hint.pin("正在 断桥 上打字", below: NSRect(x: 100, y: 300, width: 300, height: 40))
        RunLoop.main.run(until: Date().addingTimeInterval(0.4))
        XCTAssertTrue(hint.visible, "前一个提示的计时不能把它关掉")
        XCTAssertEqual(hint.text, "正在 断桥 上打字")
        hint.hide()
        XCTAssertFalse(hint.visible)

        let size = NSSize(width: 150, height: 24)
        let screen = NSRect(x: 0, y: 0, width: 1000, height: 800)
        func place(_ box: NSRect) -> NSPoint {
            HintPanel.origin(size: size, anchor: box, above: false, avoiding: nil, visible: screen, gap: HintPanel.pinGap)
        }
        XCTAssertEqual(place(NSRect(x: 100, y: 400, width: 300, height: 40)), NSPoint(x: 100, y: 366))
        XCTAssertEqual(place(NSRect(x: 100, y: 20, width: 300, height: 40)), NSPoint(x: 100, y: 70), "屏幕底部放上面")
    }

    /// 有段时放在光标那一行上面，不挡下面的候选条；候选条翻到上面时再往上让开。
    func testPlacementAvoidsCandidateBar() {
        let size = NSSize(width: 30, height: 24)
        let screen = NSRect(x: 0, y: 0, width: 1000, height: 800)
        let line = NSRect(x: 200, y: 400, width: 2, height: 18)
        func place(_ anchor: NSRect, above: Bool, avoiding: NSRect? = nil) -> NSRect {
            NSRect(origin: HintPanel.origin(size: size, anchor: anchor, above: above, avoiding: avoiding, visible: screen), size: size)
        }
        // 没有段：照旧在下面，屏幕底部放上面
        XCTAssertEqual(place(line, above: false).maxY, line.minY - 4)
        let bottom = NSRect(x: 200, y: 10, width: 2, height: 18)
        XCTAssertEqual(place(bottom, above: false).minY, bottom.maxY + 4)
        // 有段：上面；屏幕顶部放不下就放下面，但不压住候选条
        let bar = NSRect(x: 200, y: 362, width: 300, height: 36)
        XCTAssertEqual(place(line, above: true, avoiding: bar).minY, line.maxY + 4)
        let top = NSRect(x: 200, y: 775, width: 2, height: 18)
        let topBar = NSRect(x: 200, y: 737, width: 300, height: 36)
        let p = place(top, above: true, avoiding: topBar)
        XCTAssertFalse(p.intersects(topBar))
        XCTAssertTrue(screen.contains(p))
        // 屏幕底部：候选条翻到上面，提示放在它上面
        let upBar = NSRect(x: 200, y: bottom.maxY + 2, width: 300, height: 36)
        let q = place(bottom, above: true, avoiding: upBar)
        XCTAssertFalse(q.intersects(upBar))
        XCTAssertTrue(screen.contains(q))
        // 靠右边时不出屏幕
        XCTAssertEqual(place(NSRect(x: 995, y: 400, width: 2, height: 18), above: true).maxX, screen.maxX)
    }
}
