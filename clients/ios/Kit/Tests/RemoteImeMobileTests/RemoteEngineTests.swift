// 远程引擎：没连上时按的键先排着、不当英文放出去；连上按顺序发；没有段时的键直接进输入框。

import RemoteImeCore
import RemoteImeTesting
import XCTest
@testable import RemoteImeMobile

final class FakeDocument: TextDocument {
    var text = ""
    func insert(_ s: String) { text += s }
    func deleteBackward() { _ = text.popLast() }
    var moved = 0
    func moveCursor(_ by: Int) { moved += by }
    var place: Place { Place(before: text.isEmpty ? nil : text, hasText: !text.isEmpty) }
    func mark(_ s: String, cursor: Int) { XCTFail("普通模式不放带标记的字") }
    func unmark() { XCTFail("普通模式不放带标记的字") }
}

final class RemoteEngineTests: XCTestCase {
    private var clock: ManualScheduler!
    private var transports: [FakeTransport] = []
    private var engine: RemoteEngine!
    private let doc = FakeDocument()
    private var server: FakeTransport { transports.last! }

    override func setUp() {
        clock = ManualScheduler()
        transports = []
        engine = RemoteEngine(transport: { [unowned self] in
            self.transports.append(FakeTransport())
            return self.server
        }, password: { "pw" }, device: { RemoteDevice(id: "id-1", name: "测试手机", fallback: "iPhone") }, scheduler: clock)
        engine.document = doc
        engine.start()
    }

    private func login() {
        server.open()
        server.reply(["type": "hello.ok", "seq": server.lastSeq, "version": 2, "server": ["name": "x", "version": "1"], "config": [:]])
        clock.advance(0)
    }

    private func type(_ s: String) { for c in s { engine.press(c == " " ? .space : .letter(String(c))) } }
    private func reply(_ units: [[String: Any]], tail: [String]? = nil) { server.reply(stateMsg(server.lastSeq, "s1", units, tail: tail)) }
    private var keys: [String] { server.sent.compactMap { ($0["keys"] ?? $0["key"] ?? $0["op"]) as? String } }

    func testKeysBeforeConnectingWaitAndGoInOrder() {
        type("ni")
        XCTAssertEqual(doc.text, "", "不能当英文放出去")
        XCTAssertEqual(engine.snapshot.waiting, "ni")
        XCTAssertEqual(engine.status, .connecting)
        clock.advance(0.1)
        login()
        XCTAssertEqual(engine.status, .ready)
        XCTAssertEqual(engine.connectTime!, 0.1, accuracy: 0.001)
        XCTAssertEqual(engine.snapshot.waiting, "ni", "发出去了也接着显示，等结果来换")
        XCTAssertEqual(server.last["keys"] as? String, "n")
        type("h") // 后面按的排在后面
        reply([["kind": "pending", "text": "n"]])
        XCTAssertEqual(server.last["key"] as? String, "i")
        reply([hz("你", "ni")])
        XCTAssertEqual(server.last["key"] as? String, "h")
        reply([hz("你", "ni"), ["kind": "pending", "text": "h"]])
        XCTAssertEqual(engine.snapshot.parts.map(\.text), ["你", "h"])
        XCTAssertEqual(doc.text, "")
        XCTAssertEqual(engine.roundTrips.summary.count, 3)
    }

    func testSemicolonKeyFollowsTheScheme() {
        XCTAssertTrue(engine.snapshot.semicolonKey, "还不知道：先放着")
        engine.semicolonKey = false // 上次存下的
        XCTAssertFalse(engine.snapshot.semicolonKey, "没连上时照上次的")
        login()
        XCTAssertTrue(engine.snapshot.semicolonKey, "旧服务端不说：放着")
        server.reply(["type": "config", "config": [:], "semicolonKey": false])
        XCTAssertFalse(engine.snapshot.semicolonKey)
        // 正打着时换方案：这一段还按原来的转，打完再换
        type("n")
        reply([["kind": "pending", "text": "n"]])
        server.reply(["type": "config", "config": [:], "semicolonKey": true])
        XCTAssertFalse(engine.snapshot.semicolonKey)
        engine.press(.commit)
        server.reply(["type": "seg.committed", "seq": server.lastSeq, "segId": "s1", "text": "n"])
        XCTAssertEqual(doc.text, "n")
        XCTAssertTrue(engine.snapshot.semicolonKey)
        // 重连时跟着新的走
        engine.stop()
        engine.start()
        server.open()
        server.reply(["type": "hello.ok", "seq": server.lastSeq, "version": 2, "server": ["name": "x", "version": "1"], "config": [:], "semicolonKey": false])
        XCTAssertFalse(engine.snapshot.semicolonKey)
    }

    func testStillWaitsWhenTheFirstTryFails() {
        type("n")
        server.drop("连不上")
        XCTAssertEqual(engine.status, .connecting, "刚开始连，先不说连不上")
        type("i")
        XCTAssertEqual(doc.text, "")
        clock.advance(0.6)
        XCTAssertEqual(transports.count, 2)
        login()
        XCTAssertEqual(server.last["keys"] as? String, "n")
    }

    func testDeleteAndCommitWhileWaiting() {
        doc.text = "啊"
        type("nih")
        engine.press(.delete)
        XCTAssertEqual(engine.snapshot.waiting, "ni")
        XCTAssertEqual(doc.text, "啊")
        engine.press(.commit) // 自己点了上屏，就照看到的放
        XCTAssertEqual(doc.text, "啊ni")
        XCTAssertTrue(engine.snapshot.isEmpty)
        engine.press(.delete)
        XCTAssertEqual(doc.text, "啊n", "没有排着的了，删输入框里的")
        engine.press(.commit)
        engine.press(.space)
        XCTAssertEqual(doc.text, "啊n\n ")
        login()
        XCTAssertEqual(keys, [], "上过屏的不再发")
    }

    func testDoesNotKeepKeysForever() {
        type(String(repeating: "a", count: 300))
        XCTAssertEqual(engine.snapshot.waiting.count, RemoteEngine.maxHeld)
    }

    /// 键盘收起来再弹出来：段还在，重连时先把段发回去，再发这期间按的键
    func testSegmentSurvivesHidingAndResumesBeforeHeldKeys() {
        login()
        type("n")
        reply([hz("你", "ni")])
        engine.stop()
        engine.start()
        XCTAssertEqual(engine.snapshot.parts.map(\.text), ["你"])
        type("h")
        XCTAssertEqual(engine.snapshot.waiting, "h")
        engine.press(.pick(0, "你")) // 连上以前不起作用
        login()
        XCTAssertEqual(server.types, ["hello", "seg.resume"])
        reply([hz("你", "ni")])
        XCTAssertEqual(server.last["key"] as? String, "h")
        // 又断了，点上屏：段和排着的一起
        reply([hz("你", "ni"), ["kind": "pending", "text": "h"]])
        engine.stop()
        engine.start()
        type("k")
        engine.press(.commit)
        XCTAssertEqual(doc.text, "你hk")
        XCTAssertTrue(engine.snapshot.isEmpty)
    }

    func testCandidatesSpaceAndCommit() {
        login()
        type("n")
        reply([hz("你", "ni")], tail: ["你", "呢"])
        XCTAssertEqual(engine.snapshot.candidates, ["你", "呢"])
        XCTAssertNil(engine.snapshot.highlight)
        XCTAssertTrue(engine.snapshot.hasNext)
        XCTAssertFalse(engine.snapshot.hasPrevious)
        engine.press(.pick(1, "呢"))
        XCTAssertEqual(server.last["op"] as? String, "pick")
        XCTAssertEqual(server.last["index"] as? Int, 2)
        reply([hz("呢", "ne", lock: 1)])
        XCTAssertTrue(engine.snapshot.parts[0].locked)
        engine.press(.space)
        XCTAssertEqual(server.last["op"] as? String, "space")
        reply([hz("呢", "ne", lock: 1), ["kind": "en", "text": " "]])
        engine.press(.commit)
        XCTAssertEqual(server.last["op"] as? String, "commit")
        server.reply(["type": "seg.committed", "seq": server.lastSeq, "segId": "s1", "text": "呢 "])
        XCTAssertEqual(doc.text, "呢 ")
        XCTAssertTrue(engine.snapshot.isEmpty)
        engine.press(.commit)
        XCTAssertEqual(doc.text, "呢 \n", "没有段：换行")
    }

    /// 回得慢时先显示字母，结果到了再换；回得快时不闪
    func testShowsLettersWhenTheAnswerIsLate() {
        login()
        var redrawn = 0
        engine.onChange = { redrawn += 1 }
        type("n")
        XCTAssertEqual(engine.snapshot.waiting, "")
        clock.advance(0.03)
        reply([["kind": "pending", "text": "n"]])
        type("i")
        redrawn = 0
        clock.advance(0.04)
        XCTAssertEqual(engine.snapshot.waiting, "")
        XCTAssertEqual(redrawn, 0)
        type("h")
        clock.advance(0.02)
        XCTAssertEqual(redrawn, 2, "h 按下时一次，i 等够了一次")
        XCTAssertEqual(engine.snapshot.waiting, "i")
        clock.advance(0.05)
        XCTAssertEqual(engine.snapshot.waiting, "ih")
        reply([hz("你", "ni")])
        XCTAssertEqual(engine.snapshot.waiting, "h")
        reply([hz("你", "ni"), ["kind": "pending", "text": "h"]])
        XCTAssertEqual(engine.snapshot.waiting, "")
    }

    func testWordsChangesAndUndo() {
        login()
        type("n")
        var m = stateMsg(server.lastSeq, "s1", [hz("你", "ni"), hz("好", "hk"), hz("我", "wo")], cursor: 0, candidates: ["你好"])
        var state = m["state"] as! [String: Any]
        var units = state["units"] as! [[String: Any]]
        units[2]["sep"] = true
        state["units"] = units
        state["changes"] = [["digit": 6, "text": "你好→拟好", "applied": true]]
        m["state"] = state
        func again() {
            m["seq"] = server.lastSeq
            server.reply(m)
        }
        again()
        XCTAssertEqual(engine.snapshot.pickedWord, 0..<2)
        XCTAssertEqual(engine.snapshot.changes, [.init("你好→拟好", applied: true, digit: 6)])
        for (key, op, index) in [(KeyAction.word(2), "toWord", 3), (.change(0, "你好→拟好"), "toggleChange", 1), (.end, "end", nil), (.undo, "undoLock", nil),
                                 (.undo, "undoLock", nil), (.cancel, "cancel", nil)] as [(KeyAction, String, Int?)] {
            engine.press(key)
            XCTAssertEqual(server.last["op"] as? String, op)
            XCTAssertEqual(server.last["index"] as? Int, index)
            if op != "cancel" { again() }
        }
        server.reply(["type": "seg.cancelled", "seq": server.lastSeq, "segId": "s1"])
        XCTAssertTrue(engine.snapshot.isEmpty)
        let n = server.sent.count
        for key in [KeyAction.word(0), .end, .undo, .cancel, .change(0, "x"), .pageNext] { engine.press(key) } // 没有段：什么都不做
        XCTAssertEqual(server.sent.count, n)
        XCTAssertEqual(doc.text, "")
    }

    /// 按住空格左右滑：有段时一个字一个字地挪，到头不再发；没有段时挪输入框的光标
    func testMovingTheCursor() {
        engine.press(.move(-2)) // 还没连上，也没有段
        XCTAssertEqual(doc.moved, -2)
        login()
        engine.press(.move(3))
        XCTAssertEqual(doc.moved, 1)
        XCTAssertEqual(keys, [])
        type("n")
        let units = [hz("你", "ni"), hz("好", "hk")]
        reply(units)
        let sent = server.sent.count
        engine.press(.move(1)) // 已经在段尾
        XCTAssertEqual(server.sent.count, sent)
        engine.press(.move(-2))
        XCTAssertEqual(server.last["op"] as? String, "left")
        XCTAssertEqual(server.sent.count, sent + 1, "等一个再发下一个")
        reply(units)
        XCTAssertEqual(server.sent.count, sent + 2)
        reply(units)
        type("a") // 挪完再打的排在后面
        XCTAssertEqual(server.last["key"] as? String, "a")
        XCTAssertEqual(doc.moved, 1)
        engine.stop()
        engine.start()
        engine.press(.move(-1)) // 段还在、没连上：不动，也不挪输入框的
        XCTAssertEqual(doc.moved, 1)
        login()
        XCTAssertFalse(keys.suffix(1).contains("left"))
    }

    func testSymbolsAreWhatTheKeySays() {
        for c in ["3", "，"] { engine.press(.symbol(c)) }
        XCTAssertEqual(doc.text, "3，", "没有段：直接进输入框，没连上也一样")
        login()
        for c in ["1", "/", "。", "——"] { engine.press(.symbol(c)) }
        XCTAssertEqual(doc.text, "3，1/。——")
        type("n")
        reply([hz("你", "ni")], tail: ["你"])
        engine.press(.symbol("1"))
        XCTAssertEqual(server.last["key"] as? String, "1")
        XCTAssertEqual(server.last["literal"] as? Bool, true)
        reply([hz("你", "ni")])
        engine.press(.letter("h", also: [AlsoKey(key: "j", cost: 0.1)]))
        XCTAssertEqual((server.last["also"] as? [[String: Any]])?.first?["key"] as? String, "j")
    }

    func testCancelWhileOffline() {
        login()
        type("n")
        reply([hz("你", "ni")])
        engine.stop()
        engine.start()
        type("hk")
        engine.press(.undo)
        XCTAssertEqual(engine.snapshot.waiting, "h")
        engine.press(.cancel)
        XCTAssertTrue(engine.snapshot.isEmpty)
        XCTAssertEqual(doc.text, "")
    }

    func testAddressFieldsStartInEnglish() {
        engine.enterField(english: true)
        XCTAssertTrue(engine.snapshot.english)
        type("a")
        XCTAssertEqual(doc.text, "a")
        engine.enterField(english: false)
        XCTAssertFalse(engine.snapshot.english)
    }

    func testEnglishGoesStraightIn() {
        login()
        engine.press(.toggleLang)
        XCTAssertTrue(engine.snapshot.english)
        type("a b")
        XCTAssertEqual(doc.text, "a b")
        engine.stop()
        engine.start()
        type("c")
        XCTAssertEqual(doc.text, "a bc", "英文不用服务端，没连上也照打")
    }

    func testWrongPasswordSaysWhereToFix() {
        server.open()
        server.reply(["type": "hello.err", "code": "bad_password", "message": "密码不对"])
        XCTAssertEqual(engine.status, .unavailable("密码不对：打开 remote-ime 这个 App 填"))
        XCTAssertEqual(engine.snapshot.freshness, .offline, "要人来改的，不等那一秒")
        type("n")
        XCTAssertEqual(doc.text, "n", "没连上就照英文出")
    }

    /// 一直连不上：头一秒按的排着，过了一秒没有在打的字就照英文出；连上以后又是中文
    func testLettersGoInAsEnglishOnceItIsClearlyOffline() {
        server.drop("连不上")
        XCTAssertEqual(engine.snapshot.freshness, .latest)
        clock.advance(0.5)
        XCTAssertEqual(engine.snapshot.freshness, .waiting)
        server.drop("连不上")
        var redrawn = 0
        engine.onChange = { redrawn += 1 }
        clock.advance(0.5)
        XCTAssertGreaterThan(redrawn, 0, "到时间自己换掉状态点")
        XCTAssertEqual(engine.status, .unavailable("连不上"))
        XCTAssertEqual(engine.snapshot.freshness, .offline)
        type("ab")
        XCTAssertEqual(doc.text, "ab")
        XCTAssertTrue(engine.snapshot.isEmpty)
        XCTAssertEqual(engine.status, .unavailable("连不上"), "正在重连时原因还在，不闪")
        login()
        XCTAssertEqual(engine.snapshot.freshness, .latest)
        type("n")
        XCTAssertEqual(doc.text, "ab")
        XCTAssertEqual(server.last["keys"] as? String, "n")
    }

    /// 排着的字母还在时，过了一秒也接着排：不能一段里前半是排着的、后半已经进了输入框
    func testKeepsWaitingWhenSomethingIsWaiting() {
        type("n")
        clock.advance(2)
        XCTAssertEqual(engine.snapshot.freshness, .offline)
        type("i")
        XCTAssertEqual(engine.snapshot.waiting, "ni")
        XCTAssertEqual(doc.text, "")
    }

    func testTypingWhileOfflineTriesAgainAtOnce() {
        for _ in 0..<5 {
            server.drop("连不上")
            clock.advance(4)
        }
        server.drop("连不上")
        let before = transports.count
        type("a")
        XCTAssertEqual(transports.count, before + 1)
        server.drop("连不上")
        type("b")
        XCTAssertEqual(transports.count, before + 1, "一秒最多一次")
        engine.networkIsBack()
        XCTAssertEqual(transports.count, before + 2)
        engine.networkIsBack()
        XCTAssertEqual(transports.count, before + 2, "正在连的不打断")
    }

    /// 连着打字时断了：路上的和排着的都收回来，连上从断的地方接着，不丢也不重复
    func testKeysOnTheWayComeBackWhenTheConnectionDrops() {
        login()
        type("n")
        reply([["kind": "pending", "text": "n"]])
        type("ihk")
        XCTAssertEqual(server.last["key"] as? String, "i")
        server.drop("连接断了")
        XCTAssertEqual(engine.snapshot.parts.map(\.text), ["n"])
        XCTAssertEqual(engine.snapshot.waiting, "ihk")
        clock.advance(0.1)
        login()
        XCTAssertEqual(server.types, ["hello", "seg.resume"])
        reply([["kind": "pending", "text": "n"]])
        XCTAssertEqual(server.last["key"] as? String, "i")
        reply([hz("你", "ni")])
        XCTAssertEqual(server.last["key"] as? String, "h")
        reply([hz("你", "ni"), ["kind": "pending", "text": "h"]])
        XCTAssertEqual(server.last["key"] as? String, "k")
        XCTAssertEqual(doc.text, "")
    }

    /// 第一个字母的回复还没到就断了：段重新开，字母不重复
    func testDropBeforeTheFirstAnswer() {
        login()
        type("ni")
        server.drop("连接断了")
        XCTAssertEqual(engine.snapshot.waiting, "ni")
        clock.advance(0.1)
        login()
        XCTAssertEqual(server.types, ["hello", "seg.start"])
        XCTAssertEqual(server.last["keys"] as? String, "n")
        server.reply(stateMsg(server.lastSeq, "s2", [["kind": "pending", "text": "n"]]))
        XCTAssertEqual(server.last["key"] as? String, "i")
        XCTAssertEqual(doc.text, "")
    }

    /// 上屏的回复没到就断了：照看到的上屏，只上一次；后面打的接着排
    func testDropWhileCommitting() {
        login()
        type("n")
        reply([hz("你", "ni")])
        engine.press(.commit)
        type("h")
        server.drop("连接断了")
        XCTAssertEqual(doc.text, "你")
        XCTAssertEqual(engine.snapshot.waiting, "h")
        clock.advance(0.1)
        login()
        XCTAssertEqual(server.last["keys"] as? String, "h")
        XCTAssertEqual(doc.text, "你")
    }

    /// 键盘收起来时还没有结果的键：留着，下次弹出来接着；这时不往输入框里放字
    func testHidingKeepsKeysOnTheWay() {
        login()
        type("n")
        reply([hz("你", "ni")])
        type("hk")
        engine.press(.commit)
        engine.stop()
        XCTAssertEqual(doc.text, "")
        XCTAssertEqual(engine.snapshot.parts.map(\.text), ["你"])
        XCTAssertEqual(engine.snapshot.waiting, "hk")
        engine.start()
        login()
        XCTAssertEqual(server.types, ["hello", "seg.resume"])
        reply([hz("你", "ni")])
        XCTAssertEqual(server.last["key"] as? String, "h")
    }

    // MARK: - 接收别的电脑转来的按键

    private func remote(_ keys: String...) { for k in keys { server.reply(["type": "remote.key", "key": k, "at": clock.now() * 1000]) } }
    private func remoteStart() { server.reply(["type": "remote.start", "from": "公司的 Mac"]) }
    private func committed(_ text: String, _ id: String = "s1") {
        XCTAssertEqual(server.last["op"] as? String, "commit")
        server.reply(["type": "seg.committed", "seq": server.lastSeq, "segId": id, "text": text])
    }

    func testRemoteKeysTypeLikeOurOwn() {
        login()
        XCTAssertFalse(engine.snapshot.receiving)
        remoteStart()
        XCTAssertTrue(engine.snapshot.receiving)
        remote("n", "i")
        reply([["kind": "pending", "text": "n"]])
        XCTAssertEqual(server.last["key"] as? String, "i")
        reply([hz("你", "ni")], tail: ["你", "呢"])
        remote("SPC")
        clock.advance(0.1)
        XCTAssertEqual(engine.snapshot.waiting, "", "空格是选候选，不当成字显示")
        reply([hz("你", "ni")])
        remote("RET", "RET", ",")
        committed("你")
        XCTAssertEqual(doc.text, "你\n", "第二个回车换行")
        XCTAssertEqual(server.last["type"] as? String, "seg.start", "标点出全角")
        XCTAssertEqual(server.types.filter { $0 == "seg.start" }.count, 2)
    }

    func testRemoteKeysWithoutASegment() {
        login()
        remoteStart()
        remote("C-\\")
        XCTAssertTrue(engine.snapshot.english)
        remote("H", "i", "SPC", "1", "RET", "x", "DEL", "<left>", "<left>", "<right>", "<up>", "TAB", "C-g", "M-f")
        XCTAssertEqual(doc.text, "Hi 1\n")
        XCTAssertEqual(doc.moved, -1)
        remote("C-\\")
        XCTAssertFalse(engine.snapshot.english)
    }

    /// 那边不打了：排在已经收到的键后面，照显示的上屏；手机上自己打的不动
    func testRemoteStopCommitsWhatWasTyped() {
        login()
        remoteStart()
        remote("n", "i")
        server.reply(["type": "remote.stop"])
        reply([["kind": "pending", "text": "n"]])
        XCTAssertEqual(server.last["key"] as? String, "i")
        reply([hz("你", "ni")])
        committed("你")
        XCTAssertEqual(doc.text, "你")

        type("h")
        server.reply(stateMsg(server.lastSeq, "s2", [hz("好", "hk")]))
        remoteStart()
        server.reply(["type": "remote.stop"])
        XCTAssertEqual(server.last["type"] as? String, "seg.start", "手机上打的留着")
        XCTAssertFalse(engine.snapshot.isEmpty)
    }

    /// 锁屏、断线：段和路上的键都留着，连上接着，回车、C-g 这些也不丢
    func testRemoteKeysSurviveADrop() {
        login()
        remoteStart()
        remote("n")
        reply([["kind": "pending", "text": "n"]])
        remote("i", "RET", "h")
        server.drop("连接断了")
        XCTAssertEqual(doc.text, "")
        XCTAssertEqual(engine.snapshot.waiting, "ih")
        clock.advance(0.1)
        login()
        remoteStart()
        remote("k") // 刚连上就来了：排在收回来的后面
        XCTAssertEqual(server.types, ["hello", "seg.resume"])
        reply([["kind": "pending", "text": "n"]])
        XCTAssertEqual(server.last["key"] as? String, "i")
        reply([hz("你", "ni")])
        committed("你")
        XCTAssertEqual(doc.text, "你")
        XCTAssertEqual(server.last["keys"] as? String, "h")
        server.reply(stateMsg(server.lastSeq, "s2", [["kind": "pending", "text": "h"]]))
        XCTAssertEqual(server.last["key"] as? String, "k")
    }

    private var look: [Bool] { [engine.snapshot.receiving, engine.snapshot.keysHidden] }

    /// 接收时按键收起来；停下、断开过一会儿才放出来，马上又接着的不动
    func testKeysHideWhileReceiving() {
        login()
        XCTAssertEqual(look, [false, false])
        remoteStart()
        XCTAssertEqual(look, [true, true])
        server.reply(["type": "remote.stop"])
        clock.advance(2.9)
        XCTAssertEqual(look, [true, true], "切去看一眼别的窗口，键盘不跟着动")
        remoteStart()
        clock.advance(3.1)
        XCTAssertEqual(look, [true, true], "又接着了，前一次的时间到了不算")
        server.drop("连接断了")
        clock.advance(0.1)
        login()
        remoteStart()
        clock.advance(3.1)
        XCTAssertEqual(look, [true, true], "断一下又连上")
        // 收起键盘、马上又弹出来（换了一个输入框）
        engine.stop()
        engine.start()
        XCTAssertEqual(look, [true, true])
        login()
        remoteStart()
        var changed = 0
        engine.onChange = { changed += 1 }
        server.reply(["type": "remote.stop"])
        clock.advance(2.9)
        changed = 0
        clock.advance(0.2)
        XCTAssertEqual(look, [false, false])
        XCTAssertGreaterThan(changed, 0, "没有别的事也要告诉界面")
    }

    /// 连不上了：按键要回来，才看得到原因、换得了键盘
    func testKeysComeBackWhenTheConnectionIsGone() {
        login()
        remoteStart()
        server.drop("连接断了")
        clock.advance(3.1)
        XCTAssertEqual(look, [false, false])
    }

    /// 点“键盘”放出按键，再点收回去；接收不断，按键不发给服务端。中间断一下不会又收起来，下一次接收重新收
    func testShowingKeysWhileReceiving() {
        engine.press(.showKeys)
        XCTAssertEqual(look, [false, false], "没在接收时不起作用")
        login()
        remoteStart()
        let sent = server.sent.count
        engine.press(.showKeys)
        XCTAssertEqual(look, [true, false])
        XCTAssertEqual(server.sent.count, sent)
        remote("n")
        XCTAssertEqual(server.last["keys"] as? String, "n", "照样收")
        reply([["kind": "pending", "text": "n"]])
        engine.press(.showKeys)
        XCTAssertEqual(look, [true, true])
        engine.press(.showKeys)
        server.reply(["type": "remote.stop"])
        clock.advance(1)
        remoteStart()
        XCTAssertEqual(look, [true, false], "还是同一次，人正在手机上打")
        server.reply(["type": "remote.stop"])
        clock.advance(3.1)
        remoteStart()
        XCTAssertEqual(look, [true, true])
    }

    /// 改法按哪个数字照服务端说的，不自己算
    func testDigitsAndPagesComeFromTheServer() {
        login()
        type("n")
        var m = stateMsg(server.lastSeq, "s1", [hz("你", "ni")], tail: ["你", "呢"])
        var state = m["state"] as! [String: Any]
        state["changes"] = [["digit": 8, "text": "你→拟"], ["digit": 9, "text": "好→号", "applied": true]]
        var bar = state["candidates"] as! [String: Any]
        XCTAssertEqual(engine.snapshot.page, "")
        bar["page"] = 1
        bar["pages"] = 9
        state["candidates"] = bar
        m["state"] = state
        server.reply(m)
        XCTAssertEqual(engine.snapshot.changes.map(\.digit), [8, 9])
        XCTAssertEqual(engine.snapshot.page, "2/9")
    }

    /// 刚连上，手机上按的还没发：电脑的键排在后面
    func testRemoteKeysComeAfterHeldOnes() {
        type("n")
        server.open()
        server.reply(["type": "hello.ok", "seq": server.lastSeq, "version": 2, "server": ["name": "x", "version": "1"], "config": [:]])
        remoteStart()
        remote("i")
        XCTAssertEqual(server.last["keys"] as? String, "n")
        reply([["kind": "pending", "text": "n"]])
        XCTAssertEqual(server.last["key"] as? String, "i")
    }

    /// 等结果等久了转圈，一秒没有回复就是没连上
    func testStatusDotWhileWaitingForAnAnswer() {
        login()
        type("n")
        reply([hz("你", "ni")])
        engine.press(.end)
        XCTAssertEqual(engine.snapshot.freshness, .latest)
        clock.advance(0.4)
        XCTAssertEqual(engine.snapshot.freshness, .latest, "慢一点不闪")
        clock.advance(0.1)
        XCTAssertEqual(engine.snapshot.freshness, .waiting)
        reply([hz("你", "ni")])
        XCTAssertEqual(engine.snapshot.freshness, .latest)
        type("h")
        clock.advance(1.4) // 断开以后已经在重连了
        XCTAssertEqual(engine.snapshot.freshness, .offline)
        XCTAssertEqual(engine.snapshot.waiting, "h")
        login()
        XCTAssertEqual(engine.snapshot.waiting, "h", "先把段发回去")
        XCTAssertEqual(engine.snapshot.freshness, .latest)
    }

    /// 打字时发小包，停手一会儿就停；开关关着时不发
    func testKeepsTheWiFiAwakeOnlyWhileTyping() {
        func pings() -> Int { server.types.filter { $0 == "ping" }.count }
        login()
        type("n")
        reply([hz("你", "ni")])
        clock.advance(1)
        XCTAssertEqual(pings(), 0)
        engine.keepAwake = true
        type("h")
        reply([hz("你", "ni")])
        clock.advance(1)
        XCTAssertEqual(Double(pings()), 25, accuracy: 2)
        clock.advance(1)
        let stopped = pings()
        XCTAssertLessThan(stopped, 40)
        clock.advance(2)
        XCTAssertLessThanOrEqual(pings(), stopped + 1, "只剩平常的心跳")
        XCTAssertEqual(engine.roundTrips.summary.count, 2, "小包不算按键")
    }
}
