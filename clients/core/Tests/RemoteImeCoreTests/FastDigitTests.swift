// 候选马上显示；紧接着上一个键按的数字带 unseen，服务端照打不选（需求 5.3）。

import RemoteImeTesting
import XCTest
@testable import RemoteImeCore

final class FastDigitTests: XCTestCase {
    var clock: ManualScheduler!
    var t: FakeTransport!
    var client: ImeClient!
    var owner: FakeOwner!

    let ni: [[String: Any]] = [hz("你", "ni")]

    override func setUp() {
        clock = ManualScheduler()
        client = ImeClient(transport: { [unowned self] in
            self.t = FakeTransport()
            return self.t
        }, password: { "pw" }, scheduler: clock)
        owner = FakeOwner()
        client.reconnect()
        t.open()
        t.reply(["type": "hello.ok", "seq": t.lastSeq, "version": 2, "server": ["name": "remote-ime", "version": "0.2.0"],
                 "config": ["keymap": ["accept": ["TAB"]]] as [String: Any]])
    }

    func press(_ name: String) { XCTAssertTrue(client.handle(key(name), owner: owner)) }
    func reply(_ units: [[String: Any]], tail: [String]? = nil, highlight: Int = -1) {
        t.reply(stateMsg(t.lastSeq, "s1", units, highlight: highlight, tail: tail))
    }
    var unseen: Bool { t.last["unseen"] as? Bool ?? false }

    /// 打“ni”，服务端给出候选。
    func typeNi() {
        press("n")
        reply([["kind": "pending", "text": "n"]])
        press("i")
        reply(ni, tail: ["你好", "尼"])
    }

    func testCandidatesShowAtOnce() {
        typeNi()
        XCTAssertEqual(owner.bar, ["你好", "尼"])
        press("TAB")
        XCTAssertEqual(t.last["op"] as? String, "accept")
        XCTAssertFalse(unseen)
    }

    func testDigitRightAfterTyping() {
        typeNi()
        clock.advance(0.25)
        press("1")
        XCTAssertTrue(unseen)
        reply(ni + [["kind": "en", "text": "1"]])
        // 从上一个键算起，数字自己也算
        clock.advance(0.25)
        press("2")
        XCTAssertTrue(unseen)
        reply(ni, tail: ["你好"])
        clock.advance(0.35)
        press("1")
        XCTAssertFalse(unseen, "停了一下再按就是选")
        reply(ni, tail: ["你好"])
        press("w")
        XCTAssertFalse(unseen, "只有数字带")
    }

    /// 段的第一个键后面也一样。
    func testDigitRightAfterFirstKey() {
        press("n")
        reply([["kind": "pending", "text": "n"]])
        press("1")
        XCTAssertTrue(unseen)
    }

    /// 按按下那一刻算，排着队也不变。
    func testDecidedWhenPressed() {
        typeNi()
        clock.advance(1)
        press("h")
        press("1") // h 的回复还没回来
        clock.advance(0.9)
        reply(ni + [["kind": "pending", "text": "h"]], tail: ["你好"])
        XCTAssertEqual(t.last["key"] as? String, "1")
        XCTAssertTrue(unseen)
    }

    /// 翻看候选的键后面，马上按数字也是选。
    func testDigitAfterBrowsingPicks() {
        for name in ["M-n", "C-n"] {
            typeNi()
            press(name)
            reply(ni, tail: ["你好", "尼"])
            press("2")
            XCTAssertEqual(t.last["key"] as? String, "2")
            XCTAssertFalse(unseen, name)
            reply(ni)
        }
    }
}
