// 接收别的电脑转来的按键：报上自己是谁、键怎么认、时刻怎么换算、断线算结束。

import RemoteImeTesting
import XCTest
@testable import RemoteImeCore

final class RemoteKeyTests: XCTestCase {
    private let clock = ManualScheduler()
    private var transports: [FakeTransport] = []
    private var t: FakeTransport { transports.last! }
    private let owner = FakeOwner()
    private var phone = "甲"
    private var stops = 0
    /// 段不要、轮到时段已经没了的键
    private var passed: [String] = [], late: [String] = []

    private func connected() -> ImeClient {
        var o = ImeClient.Options()
        o.device = { [unowned self] in RemoteDevice(id: "id-1", name: phone, fallback: "iPhone") }
        let c = ImeClient(transport: { [unowned self] in
            transports.append(FakeTransport())
            return t
        }, password: { "pw" }, scheduler: clock, options: o)
        c.onRemoteKey = { [unowned self, unowned c] in if !c.handle($0, owner: owner, at: $1) { passed.append($0.name) } }
        c.onRemoteStop = { [unowned self] in stops += 1 }
        c.onLateRemoteKey = { [unowned self] in late.append($0.name) }
        c.reconnect()
        login()
        return c
    }

    private func login() {
        t.open()
        t.reply(["type": "hello.ok", "seq": t.lastSeq, "version": 2, "server": ["name": "x", "version": "1"], "config": [String: Any]()])
    }

    private func key(_ k: String, _ at: Double) { t.reply(["type": "remote.key", "key": k, "at": at]) }
    private func answer(_ id: String = "s1", candidates: [String]? = nil) {
        t.reply(stateMsg(t.lastSeq, id, [hz("你", "ni")], candidates: candidates))
    }

    func testSaysWhoItIsEachTimeItConnects() {
        let c = connected()
        func client() -> [String: Any]? { t.sent[0]["client"] as? [String: Any] }
        XCTAssertEqual(client()?["id"] as? String, "id-1")
        XCTAssertEqual(client()?["device"] as? String, "甲")
        XCTAssertEqual(client()?["receive"] as? Bool, true)
        phone = "乙"
        c.reconnect()
        login()
        XCTAssertEqual(client()?["device"] as? String, "乙")
        let plain = ClientMessage.hello(password: "", clientVersion: "1").object(seq: 1)["client"] as? [String: Any]
        XCTAssertEqual(plain.map { Set($0.keys) }, ["name", "version"], "不会接收的不说")
    }

    /// 服务端不收的名字会让整个登录失败
    func testNamesTheServerAccepts() {
        func clean(_ s: String) -> String { RemoteDevice(id: "x", name: s, fallback: "iPhone").name }
        XCTAssertEqual(clean(" 我的\n手机 "), "我的手机")
        XCTAssertEqual(clean("👩\u{200D}💻的手机"), "👩💻的手机", "看不见的连接符")
        XCTAssertEqual(clean(" \u{200B} "), "iPhone")
        XCTAssertEqual(clean(String(repeating: "长", count: 200)).utf16.count, 128)
        XCTAssertLessThanOrEqual(clean(String(repeating: "😀", count: 100)).utf16.count, 128)
    }

    func testKeyNames() {
        func press(_ k: String) -> [String?] {
            let p = KeyName.remote(k)
            XCTAssertTrue(p.remote)
            return [String(p.mods.sorted()), p.base, p.printable]
        }
        XCTAssertEqual(press("a"), ["", "a", "a"])
        XCTAssertEqual(press("A"), ["S", "a", "A"])
        XCTAssertEqual(press("，"), ["", "，", "，"])
        XCTAssertEqual(press("-"), ["", "-", "-"])
        XCTAssertEqual(press("SPC"), ["", "SPC", " "])
        XCTAssertEqual(press("RET"), ["", "RET", nil])
        XCTAssertEqual(press("M-S-d"), ["MS", "d", nil])
        XCTAssertEqual(KeyName.remote("C-\\").name, KeyName.toggle)
    }

    /// 连按两次 C-g 看的是那边隔了多久：网络慢了一下，挤在一起到的不算连按
    func testCountsTimeOnTheOtherSide() {
        let c = connected()
        key("a", 1)
        XCTAssertEqual(passed, [], "没说开始的不收")
        XCTAssertNil(t.sent.first { $0["type"] as? String == "seg.start" })
        t.reply(["type": "remote.start", "from": "公司的 Mac"])
        XCTAssertEqual(c.receivingFrom, "公司的 Mac")
        c.mode = .zh
        key("n", 50_000)
        answer()
        key("C-g", 51_000)
        XCTAssertEqual(t.last["op"] as? String, "undoLock")
        answer()
        key("C-g", 52_000) // 那边隔了一秒，这里同时到
        XCTAssertEqual(t.last["op"] as? String, "undoLock")
        answer()
        clock.advance(0.9)
        key("C-g", 52_100) // 那边是连按，这里隔了很久
        XCTAssertEqual(t.last["op"] as? String, "cancel")
    }

    /// 打着打着换成 macOS 客户端截键，它数的时刻和网页的不一样
    func testClockChangesMidway() {
        let c = connected()
        t.reply(["type": "remote.start", "from": "x"])
        key("n", 3_000)
        answer(candidates: ["你", "呢"])
        clock.advance(1)
        key("h", 900_000_000)
        XCTAssertEqual(c.waitingSince!, clock.now(), accuracy: 0.001)
        answer(candidates: ["你", "呢"])
        key("1", 900_000_100)
        XCTAssertEqual(t.last["unseen"] as? Bool, true)
        answer(candidates: ["你", "呢"])
        key("1", 900_002_000)
        XCTAssertNil(t.last["unseen"])
        XCTAssertEqual(c.unanswered.map(\.text), [], "是选候选的，不当成打的字显示")
    }

    /// 回车后面马上跟着的键：轮到时段已经没了，外壳自己做，不丢
    func testKeysRightAfterCommitting() {
        let c = connected()
        t.reply(["type": "remote.start", "from": "x"])
        key("DEL", 0)
        XCTAssertEqual(passed, ["DEL"])
        for (i, k) in ["n", "RET", "RET", "DEL", "1", "h"].enumerated() { key(k, Double(i) * 1000) }
        answer()
        XCTAssertEqual(t.last["op"] as? String, "commit")
        t.reply(["type": "seg.committed", "seq": t.lastSeq, "segId": "s1", "text": "你"])
        XCTAssertEqual(late, ["RET", "DEL"])
        XCTAssertEqual(owner.doc, "你1")
        // 手机上按的没有这一步，照旧
        XCTAssertTrue(c.hasSegment)
        t.reply(stateMsg(t.lastSeq, "s2", [hz("好", "hk")]))
        for op in ["commit", "deleteLeft"] { _ = c.handle(KeyPress(mods: [], base: "x", op: op), owner: owner) }
        t.reply(["type": "seg.committed", "seq": t.lastSeq, "segId": "s2", "text": "好"])
        XCTAssertEqual(late.count, 2)
    }

    /// 回车后面马上切中英：段还没上屏完，切的是没有段时的状态，后面的字母跟着变
    func testToggleRightAfterCommitting() {
        let c = connected()
        t.reply(["type": "remote.start", "from": "x"])
        for k in ["n", "RET"] { key(k, 0) }
        c.toggleLang()
        key("a", 100)
        answer()
        XCTAssertEqual(c.mode, .zh)
        t.reply(["type": "seg.committed", "seq": t.lastSeq, "segId": "s1", "text": "你"])
        XCTAssertEqual(c.mode, .en)
        XCTAssertEqual(owner.doc, "你a")
        XCTAssertFalse(c.hasSegment)
    }

    func testStopAndDisconnect() {
        let c = connected()
        t.reply(["type": "remote.start", "from": "x"])
        t.reply(["type": "remote.stop"])
        XCTAssertEqual(stops, 1)
        XCTAssertNil(c.receivingFrom)
        t.reply(["type": "remote.start", "from": "x"])
        t.drop()
        XCTAssertNil(c.receivingFrom)
        XCTAssertEqual(stops, 1, "断线不算不打了")
    }
}
