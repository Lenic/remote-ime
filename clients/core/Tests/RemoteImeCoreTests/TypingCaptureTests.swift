// 远程打字时替网页收键：哪些键截下、写成什么，什么时候截，和服务端怎么说。

import RemoteImeTesting
import XCTest
@testable import RemoteImeCore

final class TypingCaptureTests: XCTestCase {
    private let keymap = Config.defaultKeymap.merging(["paste": ["C-v", "C-y", "M-v"], "wordRight": ["M-f"]]) { $1 }

    private func name(_ code: UInt16, _ chars: String?, _ mods: KeyMods = []) -> String? {
        KeyName.typing(KeyInput(keyCode: code, characters: chars, mods: mods), keymap: keymap)
    }

    func testKeyNames() {
        // 不带修饰键的都送
        XCTAssertEqual(name(45, "n"), "n")
        XCTAssertEqual(name(45, "N", .shift), "N")
        XCTAssertEqual(name(43, "，"), "，")
        XCTAssertEqual(name(49, " "), "SPC")
        XCTAssertEqual(name(36, "\r", .shift), "RET")
        XCTAssertEqual(name(123, "\u{F702}"), "<left>")
        XCTAssertEqual(name(48, "\t"), "TAB")
        XCTAssertNil(name(48, "\t", .shift), "Shift+Tab 用来离开框")
        XCTAssertNil(name(122, "\u{F704}"), "F1")
        XCTAssertNil(name(45, ""), "死键")
        // 键位表里有的：⌘ 和 ⌥ 都当 M-
        XCTAssertEqual(name(45, "n", .command), "M-n")
        XCTAssertEqual(name(45, "˜", .option), "M-n")
        XCTAssertEqual(name(2, "D", [.command, .shift]), "M-S-d")
        XCTAssertEqual(name(5, "\u{07}", .control), "C-g")
        XCTAssertEqual(name(42, "\u{1C}", .control), "C-\\")
        // 别的归浏览器和系统
        XCTAssertNil(name(15, "r", .command), "⌘R")
        XCTAssertNil(name(45, "N", [.command, .shift]), "⇧⌘N")
        XCTAssertNil(name(45, "n", [.command, .option]))
        XCTAssertNil(name(48, "\t", .command), "⌘Tab")
        XCTAssertNil(name(123, "\u{F702}", .command), "⌘← 由网页拦下")
        XCTAssertNil(name(9, "v", .command), "粘贴由网页写提示")
    }

    func testOnlyWhenEverythingHolds() {
        let n = KeyInput(keyCode: 45, characters: "n", mods: .command)
        var c = TypingCapture()
        XCTAssertNil(c.key(n, keymap: keymap))
        c.to = "手机"
        c.tapWorking = true
        XCTAssertNil(c.key(n, keymap: keymap), "前台不是浏览器")
        c.inBrowser = true
        XCTAssertEqual(c.key(n, keymap: keymap), "M-n")
        c.tapWorking = false
        XCTAssertNil(c.key(n, keymap: keymap))
        c.tapWorking = true
        c.to = nil
        XCTAssertNil(c.key(n, keymap: keymap))
    }

    func testLoneToggle() {
        var c = TypingCapture()
        var time: TimeInterval = 0
        func tap(_ toggle: ToggleKey = .shift, _ between: (inout TypingCapture) -> Void = { _ in }) -> String? {
            let (mod, code): (KeyMods, UInt16) = toggle == .rightCommand ? (.command, 54) : (.shift, 56)
            time += 10
            XCTAssertNil(c.flagsChanged(mod, keyCode: code, at: time, toggle: toggle))
            between(&c)
            return c.flagsChanged([], keyCode: code, at: time + 1, toggle: toggle)
        }
        XCTAssertNil(tap(), "没在打")
        c.to = "手机"
        c.tapWorking = true
        c.inBrowser = true
        XCTAssertEqual(tap(), "C-\\")
        XCTAssertNil(tap { XCTAssertEqual($0.key(KeyInput(keyCode: 0, characters: "A", mods: .shift), keymap: [:]), "A") }, "打大写字母")
        XCTAssertNil(tap { $0.clicked(at: time + 0.5) }, "按着点鼠标")
        XCTAssertEqual(tap(.rightCommand), "C-\\")
        XCTAssertNil(tap(.rightCommand) { _ = $0.key(KeyInput(keyCode: 15, characters: "r", mods: .command), keymap: [:]) }, "⌘R")
    }

    // MARK: - 和服务端

    private let clock = ManualScheduler()
    private var transports: [FakeTransport] = []
    private var t: FakeTransport { transports.last! }

    private func connected(captures: Bool = true) -> ImeClient {
        var o = ImeClient.Options()
        o.capturesTyping = captures
        let c = ImeClient(transport: { [unowned self] in
            transports.append(FakeTransport())
            return t
        }, password: { "pw" }, scheduler: clock, options: o)
        c.reconnect()
        login()
        return c
    }

    private func login() {
        t.open()
        t.reply(["type": "hello.ok", "seq": t.lastSeq, "version": 2, "server": ["name": "remote-ime", "version": "0.14.0"],
                 "config": [String: Any]()])
    }

    func testTalksToServer() {
        let c = connected()
        XCTAssertEqual((t.last["client"] as? [String: Any])?["capture"] as? Bool, true)
        var seen: [String?] = []
        c.onTyping = { seen.append($0) }
        t.reply(["type": "typing.start", "to": "甲"])
        t.reply(["type": "typing.start", "to": "乙"])
        c.captureTyping(true)
        XCTAssertEqual(t.last["on"] as? Bool, true)
        c.sendTyping("M-n", at: 12.3456)
        XCTAssertEqual(t.last["type"] as? String, "typing.key")
        XCTAssertEqual(t.last["key"] as? String, "M-n")
        XCTAssertEqual(t.last["at"] as? Double, 12346)
        t.reply(["type": "config", "config": ["heartbeatMs": 3000]])
        XCTAssertEqual(c.typingTo, "乙", "改配置不影响")
        t.reply(["type": "ack", "seq": t.lastSeq])
        clock.advance(1.5)
        XCTAssertEqual(c.link, .online, "回过话了")
        t.reply(["type": "typing.stop"])
        XCTAssertEqual(seen, ["甲", "乙", nil])
        _ = connected(captures: false)
        XCTAssertNil((t.last["client"] as? [String: Any])?["capture"])
    }

    func testLetsGoWhenServerIsGone() {
        let c = connected()
        t.reply(["type": "typing.start", "to": "甲"])
        c.sendTyping("a", at: 1)
        c.sendTyping("b", at: 1)
        clock.advance(1.5) // 键没有人收：当成断了，把键盘还回去
        XCTAssertNotEqual(c.link, .online)
        XCTAssertNil(c.typingTo)
        clock.advance(1)
        login()
        t.reply(["type": "typing.start", "to": "甲"])
        t.drop()
        XCTAssertNil(c.typingTo)
        c.reconnect()
        login()
        t.reply(["type": "typing.start", "to": "甲"])
        c.stop()
        XCTAssertNil(c.typingTo)
    }
}
