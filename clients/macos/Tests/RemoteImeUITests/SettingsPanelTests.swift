// “设置服务端…”窗口：输入框有宽度、能打字和粘贴、保存时检查地址。
// 真机上以前的对话框把输入框压成了零宽，点哪儿都打不了字；这里量一量真的窗口。

import Cocoa
import XCTest
@testable import RemoteImeUI

final class SettingsPanelTests: XCTestCase {
    let defaultURL = "ws://127.0.0.1:17321"

    private func spin(_ seconds: TimeInterval = 0.1) {
        RunLoop.main.run(until: Date().addingTimeInterval(seconds))
    }

    func testFieldsAreVisibleAndEditable() {
        _ = NSApplication.shared
        let p = SettingsPanel(defaultURL: defaultURL)
        p.show(url: defaultURL, hasPassword: false, status: "没连上 \(defaultURL)：还没设密码")
        spin()
        XCTAssertTrue(p.window.isVisible)
        for f in [p.urlField, p.passwordField as NSTextField] {
            XCTAssertGreaterThanOrEqual(f.frame.width, 200, "输入框有宽度")
            XCTAssertGreaterThanOrEqual(f.frame.height, 20)
            XCTAssertTrue(f.isEditable)
            XCTAssertTrue(p.window.contentView!.bounds.contains(f.frame), "在窗口里面")
        }
        XCTAssertTrue(p.window.canBecomeKey, "不激活进程也能当键盘窗口")
        XCTAssertTrue(p.window.styleMask.contains(.nonactivatingPanel))
        XCTAssertEqual(p.urlField.stringValue, defaultURL)
        XCTAssertTrue(p.messageLabel.stringValue.contains("还没设密码"), "窗口上写着为什么没连上")

        // 点进地址框能打字
        XCTAssertTrue(p.window.makeFirstResponder(p.urlField))
        let editor = p.window.fieldEditor(false, for: p.urlField) as? NSTextView
        XCTAssertNotNil(editor)
        XCTAssertEqual(editor?.inputContext?.allowedInputSourceLocales, [NSAllRomanInputSourcesLocaleIdentifier],
                       "地址框用罗马字母键盘，不在自己的窗口里开段")
        editor?.selectAll(nil)
        editor?.insertText("ws://10.0.0.2:17321", replacementRange: editor!.selectedRange())
        XCTAssertEqual(p.enteredURL, "ws://10.0.0.2:17321")
        p.close()
    }

    func testPasteWithCommandV() {
        _ = NSApplication.shared
        let p = SettingsPanel(defaultURL: defaultURL)
        p.show(url: "", hasPassword: false, status: "")
        spin()
        XCTAssertTrue(p.window.makeFirstResponder(p.urlField))
        let pb = NSPasteboard.general
        pb.clearContents()
        pb.setString("ws://127.0.0.1:9999", forType: .string)
        let ev = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: .command, timestamp: 0,
                                  windowNumber: p.window.windowNumber, context: nil, characters: "v",
                                  charactersIgnoringModifiers: "v", isARepeat: false, keyCode: 9)!
        XCTAssertTrue(p.window.performKeyEquivalent(with: ev), "没有主菜单也接 ⌘V")
        XCTAssertEqual(p.enteredURL, "ws://127.0.0.1:9999")
        p.close()
    }

    func testSave() {
        _ = NSApplication.shared
        let p = SettingsPanel(defaultURL: defaultURL)
        var saved: (String, String?)?
        p.onSave = { saved = ($0, $1) }

        // 地址留空：用默认地址；密码没填：不改
        p.show(url: "", hasPassword: true, status: "")
        p.urlField.stringValue = "  "
        p.saveClicked(nil)
        XCTAssertEqual(saved?.0, defaultURL)
        XCTAssertNil(saved?.1)
        XCTAssertFalse(p.window.isVisible, "保存后关掉")

        // 填了密码
        saved = nil
        p.show(url: defaultURL, hasPassword: false, status: "")
        p.passwordField.stringValue = "secret123"
        p.saveClicked(nil)
        XCTAssertEqual(saved?.0, defaultURL)
        XCTAssertEqual(saved?.1, "secret123")

        // 地址不对：不保存，窗口留着，写明要什么样的地址
        saved = nil
        p.show(url: "http://127.0.0.1:17321", hasPassword: true, status: "")
        p.saveClicked(nil)
        XCTAssertNil(saved)
        XCTAssertTrue(p.window.isVisible)
        XCTAssertTrue(p.messageLabel.stringValue.contains("ws://"))
        p.cancelClicked(nil)
        XCTAssertFalse(p.window.isVisible)
    }
}
