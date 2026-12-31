// 屏幕上的键（手机）：直接说是哪个操作，点候选按看到的字选。

import RemoteImeTesting
import XCTest
@testable import RemoteImeCore

final class ScreenKeyTests: XCTestCase {
    private var transport: FakeTransport!
    private var clock: ManualScheduler!
    private var client: ImeClient!
    private let owner = FakeOwner()
    private var times: [TimeInterval] = []

    override func setUp() {
        clock = ManualScheduler()
        transport = FakeTransport()
        times = []
        var options = ImeClient.Options()
        options.name = "ios"
        options.version = "0.1.0"
        client = ImeClient(transport: { [unowned self] in self.transport }, password: { "pw" }, scheduler: clock, options: options)
        client.onKeyReply = { [unowned self] in self.times.append($0) }
        client.reconnect()
        transport.open()
    }

    /// keymap 是服务端下发的键位表里改过的
    private func login(keymap: [String: [String]] = [:]) {
        transport.reply(["type": "hello.ok", "seq": transport.lastSeq, "version": 2,
                         "server": ["name": "remote-ime", "version": "1"], "config": ["keymap": keymap]])
    }

    private func letter(_ c: String) { _ = client.handle(KeyPress(mods: [], base: c, printable: c), owner: owner) }

    func testSaysWhichClientItIs() {
        XCTAssertEqual(transport.last["client"] as? [String: String], ["name": "ios", "version": "0.1.0"])
    }

    func testOpDoesNotFollowTheKeymap() {
        login(keymap: ["deleteLeft": ["C-h"], "commit": ["C-m"]])
        letter("n")
        transport.reply(stateMsg(transport.lastSeq, "s1", [hz("你", "ni")]))
        _ = client.handle(KeyPress(mods: [], base: "DEL", op: "deleteLeft"), owner: owner)
        XCTAssertEqual(transport.last["op"] as? String, "deleteLeft")
        transport.reply(stateMsg(transport.lastSeq, "s1", [hz("你", "ni")]))
        _ = client.handle(KeyPress(mods: [], base: "RET", op: "commit"), owner: owner)
        XCTAssertEqual(transport.last["op"] as? String, "commit")
    }

    func testPickSendsTheIndex() {
        login()
        letter("n")
        transport.reply(stateMsg(transport.lastSeq, "s1", [hz("你", "ni")], tail: ["你", "呢"]))
        XCTAssertTrue(client.handle(.pick(2, text: "呢"), owner: owner))
        XCTAssertEqual(transport.last["op"] as? String, "pick")
        XCTAssertEqual(transport.last["index"] as? Int, 2)
    }

    /// 点的时候前面还有一个键没回来：回来以后候选换了，按字找；找不到就不选
    func testPickFollowsTheTextWhenTheListChanged() {
        login()
        letter("n")
        transport.reply(stateMsg(transport.lastSeq, "s1", [hz("你", "ni")], tail: ["你", "呢"]))
        letter("h")
        _ = client.handle(.pick(2, text: "呢"), owner: owner)
        XCTAssertEqual(transport.last["type"] as? String, "seg.key", "还在等上一个键")
        transport.reply(stateMsg(transport.lastSeq, "s1", [hz("你", "ni")], tail: ["呢", "尼"]))
        XCTAssertEqual(transport.last["index"] as? Int, 1)
        transport.reply(stateMsg(transport.lastSeq, "s1", [hz("你", "ni")], tail: ["呢", "尼"]))
        let n = transport.sent.count
        _ = client.handle(.pick(2, text: "拟"), owner: owner)
        XCTAssertEqual(transport.sent.count, n)
        XCTAssertTrue(client.idle)
    }

    func testReportsHowLongAKeyTook() {
        login()
        letter("n")
        clock.advance(0.02)
        transport.reply(stateMsg(transport.lastSeq, "s1", [hz("你", "ni")]))
        XCTAssertEqual(times.count, 1)
        XCTAssertEqual(times[0], 0.02, accuracy: 0.001)
    }
}
