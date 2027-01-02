// 内嵌：没上屏的字带着标记放在输入框里，怎么上屏、留下、挪走，都不丢字、不重复。

import RemoteImeCore
import RemoteImeTesting
import XCTest
@testable import RemoteImeMobile

/// 照模拟器里量过的真输入框做的（docs/architecture.md 1.4 第 36 条）：去掉标记以后，同一轮里不能再改。
private final class Box: TextDocument {
    var left = "", marked = "", right = ""
    var cursor = 0
    private let clock: ManualScheduler
    private var sealed = false

    init(_ clock: ManualScheduler, _ text: String = "") {
        self.clock = clock
        left = text
    }

    var text: String { left + marked + right }
    /// 看到的样子：带标记的用括号，光标写成 |
    var look: String {
        guard !marked.isEmpty else { return left + "|" + right }
        let m = marked as NSString
        return left + "(" + m.substring(to: cursor) + "|" + m.substring(from: cursor) + ")" + right
    }

    private func touch() { XCTAssertFalse(sealed, "同一轮里去掉标记以后又改了") }

    func insert(_ s: String) {
        touch()
        left += s
        marked = ""
    }
    func deleteBackward() {
        touch()
        if marked.isEmpty { _ = left.popLast() } else { _ = marked.popLast() }
    }
    func moveCursor(_ by: Int) { touch() }
    let id = UUID()
    /// 刚放进去，读到的还是以前的
    var stale = false
    var place: Place { Place(before: left.isEmpty ? nil : left, after: right.isEmpty ? nil : right, hasText: !stale && !text.isEmpty, box: id) }
    /// 放过的带标记的字
    var marks: [String] = []
    func mark(_ s: String, cursor: Int) {
        touch()
        marks.append(s)
        XCTAssertLessThanOrEqual(cursor, s.utf16.count)
        marked = s
        self.cursor = cursor
    }
    func unmark() {
        touch()
        left += marked
        marked = ""
        sealed = true
        _ = clock.after(0) { [weak self] in self?.sealed = false }
    }
    /// 换到别的框：标记没了，字留下
    func leave() {
        left += marked
        marked = ""
    }
    /// 人点了一下输入框：带标记的字整个消失，也不通知键盘
    func tap() { marked = "" }
}

final class InlineTests: XCTestCase {
    private var clock: ManualScheduler!
    private var transports: [FakeTransport] = []
    private var engine: RemoteEngine!
    private var box: Box!
    private var server: FakeTransport { transports.last! }

    override func setUp() {
        clock = ManualScheduler()
        transports = []
        engine = RemoteEngine(transport: { [unowned self] in
            self.transports.append(FakeTransport())
            return self.server
        }, password: { "pw" }, device: { RemoteDevice(id: "id-1", name: "测试手机", fallback: "iPhone") }, scheduler: clock)
        box = Box(clock, "前文")
        engine.document = box
        engine.inline = true
        engine.start()
    }

    private func login() {
        server.open()
        server.reply(["type": "hello.ok", "seq": server.lastSeq, "version": 2, "server": ["name": "x", "version": "1"], "config": [:]])
        clock.advance(0)
    }

    private func type(_ s: String) { for c in s { engine.press(c == " " ? .space : .letter(String(c))) } }
    private func reply(_ units: [[String: Any]], cursor: Int? = nil, seg: String = "s1") {
        server.reply(stateMsg(server.lastSeq, seg, units, cursor: cursor))
    }
    private func committed(_ text: String, _ seg: String = "s1") {
        server.reply(["type": "seg.committed", "seq": server.lastSeq, "segId": seg, "text": text])
    }
    /// 打出“你好”，还没上屏
    private func typeHello() {
        login()
        type("n")
        reply([hz("你", "ni"), hz("好", "hk")])
    }

    func testTypingAndCommitting() {
        XCTAssertTrue(engine.snapshot.inline)
        login()
        type("n")
        XCTAssertEqual(server.last["context"] as? String, "前文")
        reply([["kind": "pending", "text": "n"]])
        XCTAssertEqual(box.look, "前文(n|)")
        type("i")
        reply([hz("你", "ni", lock: 1), ["kind": "en", "text": "a", "sep": true]])
        XCTAssertEqual(box.look, "前文(你a|)", "锁定的词不括起来")
        engine.press(.commit)
        committed("你a")
        XCTAssertEqual(box.look, "前文你a|")
        clock.advance(0)
        XCTAssertEqual(box.look, "前文你a|")
        XCTAssertTrue(engine.snapshot.isEmpty)
        engine.press(.commit)
        clock.advance(0)
        XCTAssertEqual(box.text, "前文你a\n", "没有段：换行")
    }

    /// 锁定的词、词的分界都不标：没上屏就点 App 自己的“发送”，框里有什么就发出去什么
    func testTheBoxHoldsOnlyWhatWouldBeCommitted() {
        login()
        let units: [[String: Any]] = [hz("我", "wo"), ["kind": "hanzi", "text": "想", "keys": "xd", "sep": true], hz("你", "ni", lock: 1), hz("好", "hk", lock: 1)]
        func segment(_ id: String, cursor: Int? = nil) {
            type("n")
            reply(units, cursor: cursor, seg: id)
        }
        segment("s1", cursor: 2)
        XCTAssertEqual(box.look, "前文(我想|你好)")
        type("k") // 还没有结果的字母在光标那里
        clock.advance(0.05)
        XCTAssertEqual(box.look, "前文(我想k|你好)")
        reply(units, cursor: 4)
        XCTAssertEqual(box.look, "前文(我想你好|)")
        engine.press(.commit)
        committed("我想你好")
        clock.advance(0)
        XCTAssertEqual(box.look, "前文我想你好|", "点上屏")
        segment("s2")
        server.drop()
        type("w")
        XCTAssertEqual(box.look, "前文我想你好(我想你好w|)")
        engine.press(.commit)
        clock.advance(0)
        XCTAssertEqual(box.look, "前文我想你好我想你好w|", "断线时照看到的上屏")
        box.left = ""
        clock.advance(0.1)
        login()
        committed("我想你好w", "s2")
        segment("s3", cursor: 2)
        XCTAssertEqual(engine.snapshot.parts.map(\.separated), [false, true, false, false], "界面还是知道怎么分的词")
        XCTAssertEqual(box.look, "(我想|你好)")
        engine.stop()
        XCTAssertEqual(box.look, "我想你好|", "收起键盘")
    }

    /// 按住空格挪光标：输入框里的光标跟着走
    func testTheCursorMovesInsideTheMarkedText() {
        typeHello()
        engine.press(.move(-1))
        XCTAssertEqual(server.last["op"] as? String, "left")
        reply([hz("你", "ni"), hz("好", "hk")], cursor: 1)
        XCTAssertEqual(box.look, "前文(你|好)")
        // emoji 按 UTF-16 数
        engine.press(.letter("x"))
        reply([hz("你", "ni"), ["kind": "emoji", "text": "👋🏻"], hz("好", "hk")], cursor: 2)
        XCTAssertEqual(box.look, "前文(你👋🏻|好)")
        // 等久了的字母出在光标那里
        type("k")
        clock.advance(0.05)
        XCTAssertEqual(box.look, "前文(你👋🏻k|好)")
    }

    /// 上屏的回复后面马上又有新的一段：上文里有刚上屏的，没有带标记的；一轮只改一次
    func testTypingOnRightAfterACommit() {
        typeHello()
        type(".w")
        committed("你好。")
        XCTAssertEqual(box.text, "前文你好。")
        XCTAssertEqual(server.last["type"] as? String, "seg.start")
        XCTAssertEqual(server.last["context"] as? String, "前文你好。")
        reply([["kind": "pending", "text": "w"]], seg: "s2")
        clock.advance(0)
        XCTAssertEqual(box.look, "前文你好。(w|)")
    }

    func testDeletingTheLastLetter() {
        login()
        type("n")
        reply([["kind": "pending", "text": "n"]])
        engine.press(.delete)
        server.reply(["type": "seg.cancelled", "seq": server.lastSeq, "segId": "s1"])
        clock.advance(0)
        XCTAssertEqual(box.look, "前文|")
        clock.advance(0)
        engine.press(.delete)
        XCTAssertEqual(box.look, "前|")
    }

    /// 断线：字留在框里带着标记，接着打的字母也显示在里面；连上以后接着转。没连上时点上屏，一次放进去
    func testDropping() {
        typeHello()
        type("w")
        server.drop()
        XCTAssertEqual(box.look, "前文(你好w|)")
        type("o")
        XCTAssertEqual(box.look, "前文(你好wo|)")
        clock.advance(0.1)
        login()
        XCTAssertEqual(server.last["type"] as? String, "seg.resume")
        XCTAssertEqual(server.last["context"] as? String, "前文")
        reply([hz("你", "ni"), hz("好", "hk")])
        XCTAssertEqual(server.last["key"] as? String, "w")
        server.drop()
        engine.press(.commit)
        XCTAssertEqual(box.look, "前文你好wo|")
        clock.advance(0)
        XCTAssertEqual(box.look, "前文你好wo|")
        XCTAssertTrue(engine.snapshot.isEmpty)
    }

    /// 只有还没转的字母时断了：收回来重新排，字母不闪、不重复
    func testDropBeforeTheFirstAnswer() {
        login()
        type("ni")
        clock.advance(0.05)
        XCTAssertEqual(box.look, "前文(ni|)")
        server.drop()
        clock.advance(0)
        XCTAssertEqual(box.look, "前文(ni|)")
    }

    /// 收起键盘：照看到的留在输入框里，就是上屏了；再弹出来是空的，不会又放一遍
    func testHidingLeavesTheText() {
        typeHello()
        type("w")
        engine.stop()
        XCTAssertEqual(box.look, "前文你好w|")
        XCTAssertTrue(engine.snapshot.isEmpty)
        engine.start()
        login()
        XCTAssertEqual(server.last["op"] as? String, "commit", "连上以后让服务端也提交，照样学")
        committed("你好w")
        clock.advance(1)
        XCTAssertEqual(box.look, "前文你好w|")
        XCTAssertTrue(engine.snapshot.isEmpty)
        // 没有在路上的键时，当场就让服务端提交
        type("n")
        reply([hz("你", "ni")], seg: "s2")
        engine.stop()
        XCTAssertEqual(server.last["op"] as? String, "commit")
        XCTAssertEqual(box.look, "前文你好w你|")
    }

    /// 键盘没收起就换了一个框：原来的框里留着字，新的框里什么都没有
    func testSwitchingBoxes() {
        typeHello()
        box.leave()
        let other = Box(clock, "别的")
        engine.document = other
        clock.advance(1)
        XCTAssertEqual(box.look, "前文你好|")
        XCTAssertEqual(other.look, "别的|")
        XCTAssertTrue(engine.snapshot.isEmpty)
    }

    /// 同一个框里键盘重建了一次：带标记的字还在框里，留下，不会被下一段换掉
    func testTheKeyboardIsRebuiltInTheSameBox() {
        final class Proxy: TextDocument {
            let box: Box
            init(_ box: Box) { self.box = box }
            var place: Place { box.place }
            func insert(_ s: String) { box.insert(s) }
            func deleteBackward() { box.deleteBackward() }
            func moveCursor(_ by: Int) { box.moveCursor(by) }
            func mark(_ s: String, cursor: Int) { box.mark(s, cursor: cursor) }
            func unmark() { box.unmark() }
        }
        var proxy: Proxy? = Proxy(box)
        engine.document = proxy
        typeHello()
        proxy = nil // 旧的键盘已经没了，才接上新的
        let next = Proxy(box)
        engine.document = next
        clock.advance(0)
        XCTAssertEqual(box.look, "前文你好|")
        committed("你好")
        type("n")
        XCTAssertEqual(server.last["context"] as? String, "前文你好")
        reply([hz("你", "ni")], seg: "s2")
        XCTAssertEqual(box.look, "前文你好(你|)")
        withExtendedLifetime(next) {}
    }

    /// 点一下输入框，没上屏的字会消失：再按一个键就全部回来，上屏也是全的
    func testTappingTheBox() {
        typeHello()
        box.tap()
        XCTAssertEqual(box.look, "前文|")
        type("w")
        reply([hz("你", "ni"), hz("好", "hk"), ["kind": "pending", "text": "w"]])
        XCTAssertEqual(box.look, "前文(你好w|)")
        box.tap()
        engine.press(.commit)
        committed("你好w")
        XCTAssertEqual(box.look, "前文你好w|")
        // 消失以后马上收起键盘，也不丢
        clock.advance(0)
        type("n")
        reply([hz("你", "ni")], seg: "s2")
        box.tap()
        engine.stop()
        XCTAssertEqual(box.look, "前文你好w你|")
    }

    /// 输入框自己变了：点了“发送”被清空，或者光标换了地方。字已经归它了，键盘这边放手，不再放一遍
    func testTheBoxChangesByItself() {
        typeHello()
        engine.boxChanged()
        XCTAssertEqual(box.look, "前文(你好|)", "看不出变了，先等一会儿")
        box.left = "" // App 拿走了，清空
        box.marked = ""
        engine.boxChanged()
        XCTAssertTrue(engine.snapshot.isEmpty)
        clock.advance(1)
        XCTAssertEqual(box.look, "|")
        committed("你好")
        type("n")
        reply([hz("你", "ni")], seg: "s2")
        clock.advance(0)
        XCTAssertEqual(server.last["context"] as? String, "", "空的框：知道前面什么都没有")
        engine.boxChanged()
        XCTAssertEqual(box.look, "(你|)", "什么都没变")
        box.marked = "" // 原来就是空的框，也看得出被拿走了
        engine.boxChanged()
        clock.advance(1)
        XCTAssertEqual(box.look, "|")
        XCTAssertTrue(engine.snapshot.isEmpty)
        committed("你", "s2")
        type("n")
        reply([hz("你", "ni")], seg: "s3")
        box.right = "后文" // 带标记的还在：去掉标记，留着
        engine.boxChanged()
        clock.advance(0)
        XCTAssertEqual(box.look, "你|后文")
        XCTAssertTrue(engine.snapshot.isEmpty)
    }

    /// 点了“发送”，系统没告诉键盘：下一次按键时看出来，不再放一遍
    func testSentWithoutNotice() {
        box.left = ""
        login()
        let keys: [KeyAction] = [.commit, .space, .delete, .cancel, .pick(0, "你好"), .end]
        for (i, key) in keys.enumerated() {
            type("n")
            reply([hz("你", "ni"), hz("好", "hk")], seg: "s\(i + 1)")
            XCTAssertEqual(box.look, "(你好|)")
            box.marked = ""
            engine.press(key)
            XCTAssertEqual(server.last["op"] as? String, "commit", "照样学：\(key)")
            committed("你好", "s\(i + 1)")
            clock.advance(1)
            XCTAssertEqual(box.look, "|", "\(key)")
            XCTAssertTrue(engine.snapshot.isEmpty, "\(key)")
        }
        // 接着打的是新的一段，不带着发出去的
        type("n")
        reply([hz("你", "ni"), hz("好", "hk")], seg: "s7")
        box.marked = ""
        type("w")
        committed("你好", "s7")
        clock.advance(0)
        reply([hz("我", "wo")], seg: "s8")
        clock.advance(0)
        XCTAssertEqual(box.look, "(我|)")
    }

    /// “信息”里点了“发送”，字发出去了，系统却把带标记的又留在框里：通知来两次，读到的和没发时一样。清掉，不留在框里，照样学
    func testSentButTheMarkedTextStays() {
        box.left = ""
        login()
        func typeHello(_ seg: String) {
            type("n")
            reply([hz("你", "ni"), hz("好", "hk")], seg: seg)
            clock.advance(0)
            XCTAssertEqual(box.marked, "你好")
        }
        typeHello("s1")
        engine.boxChanged()
        clock.advance(0.05)
        engine.boxChanged()
        XCTAssertEqual(box.look, "(你好|)", "等 App 做完")
        XCTAssertTrue(engine.snapshot.isEmpty, "键盘上的马上收起来")
        clock.advance(RemoteEngine.sentAfter)
        XCTAssertEqual(box.look, "|")
        XCTAssertFalse(box.marks.contains(""), "不能直接换成空的：“信息”里还记着原来的字，下一条会发错")
        XCTAssertTrue(engine.snapshot.isEmpty)
        XCTAssertEqual(server.last["op"] as? String, "commit")
        committed("你好")
        // 前面有上了屏的字：一起发出去了，留下的只有带标记的
        box.left = "前文"
        typeHello("s2")
        engine.boxChanged()
        box.left = ""
        engine.boxChanged()
        clock.advance(RemoteEngine.sentAfter)
        XCTAssertEqual(box.look, "|")
        XCTAssertTrue(engine.snapshot.isEmpty)
        committed("你好", "s2")
        // 第二次通知时框空了：马上放手，后面不再动框
        typeHello("s3")
        engine.boxChanged()
        box.marked = ""
        engine.boxChanged()
        XCTAssertTrue(engine.snapshot.isEmpty)
        committed("你好", "s3")
        typeHello("s4")
        clock.advance(1)
        XCTAssertEqual(box.look, "(你好|)", "新的一段不受影响")
    }

    /// 上面那样，还没清掉就又按了键：等清掉再打，算新的一段，不带着发出去的；别的不做
    func testKeysRightAfterSending() {
        box.left = ""
        typeHello()
        engine.boxChanged()
        let writes = box.marks.count
        engine.press(.space)
        type("wo")
        XCTAssertEqual(box.marks.count, writes, "App 还没做完，不动框")
        clock.advance(RemoteEngine.sentAfter)
        committed("你好")
        XCTAssertEqual(server.last["type"] as? String, "seg.start")
        clock.advance(0)
        reply([["kind": "pending", "text": "w"]], seg: "s2")
        XCTAssertEqual(server.last["key"] as? String, "o")
        reply([hz("我", "wo")], seg: "s2")
        clock.advance(1)
        XCTAssertEqual(box.look, "(我|)")
        engine.boxChanged()
        engine.press(.commit)
        committed("我", "s2")
        clock.advance(1)
        XCTAssertEqual(box.look, "|")
        XCTAssertTrue(engine.snapshot.isEmpty)
    }

    /// 上面那样，最后一个键的结果在发送以后才回来：不放进框里，App 还没做完时动框，它下一条会发不出去
    func testALateAnswerAfterSending() {
        box.left = ""
        typeHello()
        type("w")
        let writes = box.marks.count
        engine.boxChanged()
        reply([hz("你", "ni"), hz("好", "hk"), hz("我", "wo")])
        XCTAssertEqual(box.marks.count, writes)
        XCTAssertTrue(engine.snapshot.isEmpty)
        clock.advance(1)
        XCTAssertEqual(box.look, "|")
    }

    /// 等着清的时候换成普通（转了横屏）：段还在，画在键盘上，不会一直藏着
    func testChangingTheSettingWhileWaiting() {
        typeHello()
        engine.boxChanged()
        engine.inline = false
        var shown: [String] = []
        engine.onChange = { [unowned self] in shown = engine.snapshot.parts.map(\.text) }
        clock.advance(1)
        XCTAssertEqual(shown, ["你", "好"])
        XCTAssertEqual(box.look, "前文|")
    }

    /// 上面那样，还没清掉就收起键盘、换了框：不留在框里，也不带过去
    func testLeavingRightAfterSending() {
        box.left = ""
        typeHello()
        engine.boxChanged()
        let other = Box(clock, "别的")
        engine.document = other
        clock.advance(1)
        XCTAssertEqual(box.look, "|")
        XCTAssertEqual(other.look, "别的|")
        committed("你好")
        type("n")
        reply([hz("你", "ni")], seg: "s2")
        engine.boxChanged()
        engine.stop()
        clock.advance(1)
        XCTAssertEqual(other.look, "别的|")
        XCTAssertTrue(engine.snapshot.isEmpty)
    }

    /// 刚放进去，读到的还是空的：不是被拿走了，接着打不能丢
    func testStaleEmptyBoxWhileTyping() {
        box.left = ""
        box.stale = true
        typeHello()
        type("w")
        reply([hz("你", "ni"), hz("好", "hk"), hz("我", "wo")])
        clock.advance(0.1)
        XCTAssertEqual(box.look, "(你好我|)")
        box.stale = false
        clock.advance(1)
        type("w")
        XCTAssertFalse(engine.snapshot.isEmpty)
    }

    /// 换成普通：带标记的字拿出来，画在键盘上；换回来再放进去
    func testChangingTheSetting() {
        typeHello()
        engine.inline = false
        clock.advance(0)
        XCTAssertEqual(box.look, "前文|")
        XCTAssertFalse(engine.snapshot.inline)
        XCTAssertEqual(engine.snapshot.parts.map(\.text), ["你", "好"])
        engine.inline = true
        clock.advance(0)
        XCTAssertEqual(box.look, "前文(你好|)")
    }

    /// 接收电脑的按键时总是普通
    func testReceivingIsNeverInline() {
        typeHello()
        server.reply(["type": "remote.start", "from": "公司的 Mac"])
        clock.advance(0)
        XCTAssertFalse(engine.snapshot.inline)
        XCTAssertEqual(box.look, "前文|")
        server.reply(["type": "remote.key", "key": "RET", "at": clock.now() * 1000])
        committed("你好")
        XCTAssertEqual(box.look, "前文你好|")
        server.reply(["type": "remote.stop"])
        clock.advance(RemoteEngine.keysBackAfter + 0.1)
        XCTAssertTrue(engine.snapshot.inline)
    }
}
