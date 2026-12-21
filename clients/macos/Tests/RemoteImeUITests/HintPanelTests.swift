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
}
