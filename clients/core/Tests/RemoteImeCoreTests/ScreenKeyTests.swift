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
    private var serverTimes: [TimeInterval?] = []
    private var chars: [Bool] = []

    override func setUp() {
        clock = ManualScheduler()
        transport = FakeTransport()
        times = []
        serverTimes = []
        chars = []
        var options = ImeClient.Options()
        options.name = "ios"
        options.version = "0.1.0"
        client = ImeClient(transport: { [unowned self] in self.transport }, password: { "pw" }, scheduler: clock, options: options)
        client.onKeyReply = { [unowned self] in
            self.times.append($0)
            self.serverTimes.append($1)
            self.chars.append($2)
        }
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
        XCTAssertEqual(serverTimes, [nil], "旧服务端不说算了多久")
        letter("h")
        var m = stateMsg(transport.lastSeq, "s1", [hz("你", "ni")])
        m["ms"] = 12.5
        transport.reply(m)
        XCTAssertEqual(serverTimes, [nil, 0.0125])
        XCTAssertEqual(chars.last, true, "这一下打完了一个字")
        letter("k")
        transport.reply(stateMsg(transport.lastSeq, "s1", [hz("你", "ni"), ["kind": "pending", "text": "k"]]))
        XCTAssertEqual(chars.last, false)
    }

    private func change(_ text: String) -> [String: Any] { ["digit": 6, "text": text] }

    func testTapsOnWordsAndChanges() {
        login()
        letter("n")
        var m = stateMsg(transport.lastSeq, "s1", [hz("你", "ni"), hz("好", "hk")])
        var state = m["state"] as! [String: Any]
        state["changes"] = [change("你→尼"), change("好→号")]
        m["state"] = state
        transport.reply(m)
        let good = client.segmentState!.units[1]
        letter("h")
        _ = client.handle(.toWord(2, unit: good), owner: owner)
        _ = client.handle(.toggleChange(2, text: "好→号"), owner: owner)
        // 轮到时“好”变成了“号”，还是那两个键；改法换了位置
        state["units"] = [hz("你", "ni"), hz("号", "hk"), ["kind": "pending", "text": "h"]]
        state["changes"] = [change("好→号")]
        m["state"] = state
        func reply() {
            m["seq"] = transport.lastSeq
            transport.reply(m)
        }
        reply()
        XCTAssertEqual(transport.last["op"] as? String, "toWord")
        XCTAssertEqual(transport.last["index"] as? Int, 2)
        reply()
        XCTAssertEqual(transport.last["op"] as? String, "toggleChange")
        XCTAssertEqual(transport.last["index"] as? Int, 1)
        reply()
        // 编码刚被纠正过的，按的键没变，还是它
        let wrong = Unit(kind: "hanzi", text: "跨", keys: "kw")
        letter("x")
        _ = client.handle(.toWord(1, unit: wrong), owner: owner)
        var fixed = hz("可", "ke")
        fixed["typed"] = "kw"
        state["units"] = [fixed, hz("号", "hk"), ["kind": "pending", "text": "x"]]
        m["state"] = state
        reply()
        XCTAssertEqual(transport.last["op"] as? String, "toWord")
        XCTAssertEqual(transport.last["index"] as? Int, 1)
        reply()
        let n = transport.sent.count
        _ = client.handle(.toWord(1, unit: good), owner: owner) // 那里已经不是它了
        _ = client.handle(.toggleChange(1, text: "没有→这个"), owner: owner)
        XCTAssertEqual(transport.sent.count, n)
    }

    /// 连点两下“撤销”是撤两步，不会取消整段；没连上时“取消”把段丢掉
    func testUndoTwiceIsNotCancel() {
        login()
        letter("n")
        transport.reply(stateMsg(transport.lastSeq, "s1", [hz("你", "ni", lock: 1)]))
        for _ in 0..<2 {
            _ = client.handle(KeyPress(mods: [], base: "C-g", op: "undoLock"), owner: owner)
            XCTAssertEqual(transport.last["op"] as? String, "undoLock")
            transport.reply(stateMsg(transport.lastSeq, "s1", [hz("你", "ni")]))
        }
        transport.drop()
        _ = client.handle(KeyPress(mods: [], base: "<cancel>", op: "cancel"), owner: owner)
        XCTAssertFalse(client.hasSegment)
        XCTAssertEqual(owner.doc, "")
    }

    func testLiteralKeysAndNearbyKeys() {
        login()
        var slash = KeyPress(mods: [], base: "/", printable: "/")
        slash.literal = true
        XCTAssertFalse(client.handle(slash, owner: owner), "没有段：直接进输入框，不开段")
        var n = KeyPress(mods: [], base: "n", printable: "n")
        n.also = [AlsoKey(key: "b", cost: 0.25)]
        XCTAssertTrue(client.handle(n, owner: owner))
        XCTAssertEqual(transport.last["type"] as? String, "seg.start")
        XCTAssertEqual((transport.last["also"] as? [[String: Any]])?.first?["key"] as? String, "b")
        transport.reply(stateMsg(transport.lastSeq, "s1", [["kind": "pending", "text": "n"]]))
        XCTAssertTrue(client.handle(slash, owner: owner))
        XCTAssertEqual(transport.last["literal"] as? Bool, true)
        XCTAssertNil(transport.last["also"])
        transport.reply(stateMsg(transport.lastSeq, "s1", [["kind": "pending", "text": "n"]]))
        _ = client.handle(n, owner: owner)
        XCTAssertEqual((transport.last["also"] as? [[String: Any]])?.first?["cost"] as? Double, 0.25)
        XCTAssertNil(transport.last["literal"])
    }

    func testUnansweredKeys() {
        login()
        letter("n")
        clock.advance(0.01)
        letter("i")
        _ = client.handle(KeyPress(mods: [], base: "SPC", printable: " ", op: "space"), owner: owner)
        XCTAssertEqual(client.unanswered.map(\.text), ["n", "i"])
        XCTAssertEqual(client.unanswered[1].at - client.unanswered[0].at, 0.01, accuracy: 0.001)
        transport.reply(stateMsg(transport.lastSeq, "s1", [["kind": "pending", "text": "n"]]))
        XCTAssertEqual(client.unanswered.map(\.text), ["i"])
        transport.reply(stateMsg(transport.lastSeq, "s1", [hz("你", "ni")]))
        XCTAssertEqual(client.unanswered.count, 0)
    }

    /// 断了：路上的和排着的键按先后还给外壳，自己不留；只有这几个键的段也收回
    func testHandsBackUnsentKeys() {
        var back: [String?] = []
        client.onUnsent = { back = $0.map { $0.press.op ?? $0.press.printable } }
        login()
        letter("n")
        clock.advance(0.01)
        letter("i")
        _ = client.handle(KeyPress(mods: [], base: "RET", op: "commit"), owner: owner)
        XCTAssertEqual(client.waitingSince, clock.now() - 0.01)
        transport.drop("连接断了")
        XCTAssertEqual(back, ["n", "i", "commit"])
        XCTAssertFalse(client.hasSegment)
        XCTAssertTrue(client.idle)
        XCTAssertNil(client.waitingSince)
        XCTAssertEqual(client.failure, "连接断了")
        XCTAssertTrue(client.retrying)
        client.retryNow()
        XCTAssertEqual(client.link, .connecting)
        XCTAssertEqual(client.failure, "连接断了", "连上以前原因还在")
        transport.open()
        login()
        XCTAssertEqual(client.failure, "")
    }

    /// 网址、邮箱的框从英文开始，在里面切了不影响别的框
    func testFieldsThatStartInEnglish() {
        login()
        XCTAssertEqual(client.shownLang, .zh)
        client.enterField(english: true)
        XCTAssertEqual(client.shownLang, .en)
        client.toggleLang()
        XCTAssertEqual(client.shownLang, .zh)
        client.enterField(english: true)
        XCTAssertEqual(client.shownLang, .en)
        client.enterField(english: false)
        XCTAssertEqual(client.shownLang, .zh)
        client.toggleLang()
        client.enterField(english: true)
        client.enterField(english: false)
        XCTAssertEqual(client.shownLang, .en)
    }
}
