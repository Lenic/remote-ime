import XCTest
@testable import RemoteImeCore

final class ImeClientTests: XCTestCase {
    var clock: ManualScheduler!
    var transports: [FakeTransport] = []
    var pw: String? = "pw"
    var client: ImeClient!
    var owner: FakeOwner!

    var t: FakeTransport { transports.last! }

    override func setUp() {
        clock = ManualScheduler()
        transports = []
        pw = "pw"
        client = ImeClient(transport: { [unowned self] in
            let t = FakeTransport()
            self.transports.append(t)
            return t
        }, password: { [unowned self] in self.pw }, scheduler: clock)
        owner = FakeOwner()
    }

    /// 连上并登录。
    func connect() {
        client.reconnect()
        t.open()
        XCTAssertEqual(t.last["type"] as? String, "hello")
        XCTAssertEqual(t.last["password"] as? String, "pw")
        t.reply(["type": "hello.ok", "seq": t.lastSeq, "version": 2, "server": ["name": "remote-ime", "version": "0.2.0"],
                 "config": ["perPage": 5]])
        XCTAssertEqual(client.link, .online)
    }

    @discardableResult
    func press(_ name: String) -> Bool {
        client.handle(key(name), owner: owner)
    }

    func testTypeAndCommit() {
        connect()
        XCTAssertTrue(press("n"))
        XCTAssertEqual(t.last["type"] as? String, "seg.start")
        XCTAssertEqual(t.last["keys"] as? String, "n")
        XCTAssertEqual(t.last["context"] as? String, "说：")
        XCTAssertNil(t.last["lang"])
        // 回复回来之前后面的键排着
        XCTAssertTrue(press("i"))
        XCTAssertEqual(t.sent.count, 2)
        t.reply(stateMsg(t.lastSeq, "s1", [["kind": "pending", "text": "n"]]))
        XCTAssertEqual(owner.marked, "n")
        XCTAssertEqual(t.last["type"] as? String, "seg.key")
        XCTAssertEqual(t.last["key"] as? String, "i")
        t.reply(stateMsg(t.lastSeq, "s1", [hz("你", "ni")]))
        XCTAssertEqual(owner.marked, "你")
        XCTAssertTrue(press("RET"))
        XCTAssertEqual(t.last["type"] as? String, "seg.op")
        XCTAssertEqual(t.last["op"] as? String, "commit")
        t.reply(["type": "seg.committed", "seq": t.lastSeq, "segId": "s1", "text": "你"])
        XCTAssertEqual(owner.doc, "你")
        XCTAssertFalse(client.hasSegment)
        XCTAssertTrue(client.idle)
        // 没有段时回车给应用
        XCTAssertFalse(press("RET"))
    }

    func testWhatStartsASegment() {
        connect()
        XCTAssertFalse(press("A"), "大写字母给应用")
        XCTAssertFalse(press("1"))
        XCTAssertFalse(press("SPC"))
        XCTAssertFalse(press("C-a"))
        XCTAssertTrue(press("`"), "反引号开英文段")
        XCTAssertEqual(t.last["type"] as? String, "seg.start")
        XCTAssertEqual(t.last["lang"] as? String, "en")
        XCTAssertNil(t.last["keys"])
        t.reply(stateMsg(t.lastSeq, "s1", [], lang: "en"))
        XCTAssertTrue(press("A"), "有段时什么键都截下")
        XCTAssertEqual(t.last["key"] as? String, "A")
        t.reply(stateMsg(t.lastSeq, "s1", [["kind": "en", "text": "A"]], lang: "en"))
        XCTAssertTrue(press("TAB"), "Tab 截下但不起作用")
        XCTAssertTrue(client.idle)
        XCTAssertEqual(t.sent.count, 3)

        client.mode = .en
        XCTAssertTrue(press("RET"))
        t.reply(["type": "seg.committed", "seq": t.lastSeq, "segId": "s1", "text": "A"])
        XCTAssertFalse(press("n"), "英文状态下字母给应用")
    }

    func testKeymapOps() {
        connect()
        press("n")
        t.reply(stateMsg(t.lastSeq, "s1", [["kind": "pending", "text": "n"]]))
        let cases: [(String, String)] = [("M-f", "right"), ("M-b", "left"), ("<left>", "left"), ("C-a", "start"),
                                         ("C-f", "candNext"), ("M-n", "pageNext"), ("SPC", "space"), ("DEL", "deleteLeft"),
                                         ("C-d", "deleteRight")]
        for (k, op) in cases {
            press(k)
            XCTAssertEqual(t.last["op"] as? String, op, k)
            t.reply(stateMsg(t.lastSeq, "s1", [["kind": "pending", "text": "n"]]))
        }
        // ⌥⇧D 删词
        XCTAssertTrue(client.handle(KeyInput(keyCode: 2, characters: "Î", mods: [.option, .shift]), owner: owner))
        XCTAssertEqual(t.last["op"] as? String, "deleteWord")
        t.reply(stateMsg(t.lastSeq, "s1", [["kind": "pending", "text": "n"]]))
        // 数字原样发，服务端出候选条时当选择
        press("2")
        XCTAssertEqual(t.last["type"] as? String, "seg.key")
        XCTAssertEqual(t.last["key"] as? String, "2")
    }

    func testDoubleCancel() {
        connect()
        press("n")
        t.reply(stateMsg(t.lastSeq, "s1", [["kind": "pending", "text": "n"]]))
        press("C-g")
        XCTAssertEqual(t.last["op"] as? String, "undoLock")
        t.reply(stateMsg(t.lastSeq, "s1", [["kind": "pending", "text": "n"]]))
        clock.advance(0.6)
        press("<escape>")
        XCTAssertEqual(t.last["op"] as? String, "undoLock", "隔了 0.6 秒，不算连按")
        clock.advance(0.3)
        // 回复还没回来就按第二次：按截下那一刻算时间
        press("C-g")
        t.reply(stateMsg(t.lastSeq, "s1", [["kind": "pending", "text": "n"]]))
        XCTAssertEqual(t.last["op"] as? String, "cancel")
        t.reply(["type": "seg.cancelled", "seq": t.lastSeq, "segId": "s1"])
        XCTAssertFalse(client.hasSegment)
        XCTAssertEqual(owner.events.last, "clear")
    }

    func testOfflineRules() {
        // 没连上：键都给应用
        XCTAssertFalse(press("n"))
        connect()
        press("w"); t.reply(stateMsg(t.lastSeq, "s1", [["kind": "pending", "text": "w"]]))
        press("o"); t.reply(stateMsg(t.lastSeq, "s1", [hz("我", "wo")]))
        press("x"); t.reply(stateMsg(t.lastSeq, "s1", [hz("我", "wo"), ["kind": "pending", "text": "x"]]))
        t.drop()
        XCTAssertEqual(client.link, .offline)
        XCTAssertTrue(client.hasSegment, "断线时段留着")
        XCTAssertTrue(press("i"), "有段时还是截下，但不起作用")
        XCTAssertTrue(press("RET"))
        XCTAssertEqual(owner.doc, "我x", "回车按显示的上屏")
        XCTAssertFalse(press("n"), "断线时没有段，字母给应用")

        // 重连后再开一段，断线时单按 C-g 丢掉
        clock.advance(0.5)
        XCTAssertEqual(transports.count, 2)
        t.open()
        t.reply(["type": "hello.ok", "seq": t.lastSeq, "version": 2, "server": ["name": "x", "version": "1"], "config": [String: Any]()])
        press("n"); t.reply(stateMsg(t.lastSeq, "s2", [["kind": "pending", "text": "n"]]))
        t.drop()
        press("C-g")
        XCTAssertFalse(client.hasSegment)
        XCTAssertEqual(owner.events.last, "clear")
    }

    func testReconnectResumes() {
        connect()
        press("n"); t.reply(stateMsg(t.lastSeq, "s1", [["kind": "pending", "text": "n"]]))
        press("i"); t.reply(stateMsg(t.lastSeq, "s1", [hz("你", "ni", lock: 1)]))
        // 按了键 1 秒没回复：判定断开
        press("h")
        clock.advance(1.3)
        XCTAssertEqual(client.link, .offline)
        XCTAssertTrue(transports[0].closed)
        // 0.5 秒后重连，登录后先用副本重建
        clock.advance(0.5)
        t.open()
        t.reply(["type": "hello.ok", "seq": t.lastSeq, "version": 2, "server": ["name": "x", "version": "1"], "config": [String: Any]()])
        XCTAssertEqual(t.last["type"] as? String, "seg.resume")
        XCTAssertEqual(t.last["segId"] as? String, "s1")
        XCTAssertEqual(t.last["context"] as? String, "说：")
        XCTAssertEqual((t.last["units"] as? [[String: Any]])?.first?["lockId"] as? Int, 1)
        press("k") // 重建时排着
        XCTAssertEqual(t.last["type"] as? String, "seg.resume")
        t.reply(stateMsg(t.lastSeq, "s1", [hz("你", "ni", lock: 1)]))
        XCTAssertEqual(t.last["type"] as? String, "seg.key")
        XCTAssertEqual(t.last["key"] as? String, "k")
    }

    func testHeartbeat() {
        connect()
        clock.advance(5)
        XCTAssertEqual(t.last["type"] as? String, "ping")
        t.reply(["type": "pong", "seq": t.lastSeq])
        clock.advance(5)
        clock.advance(5)
        XCTAssertEqual(client.link, .online, "漏一次还不算")
        clock.advance(5)
        XCTAssertEqual(client.link, .offline, "连续 2 次没回")
        // 重连间隔翻倍：0.5、1
        clock.advance(0.5)
        XCTAssertEqual(transports.count, 2)
        t.drop()
        clock.advance(0.9)
        XCTAssertEqual(transports.count, 2)
        clock.advance(0.2)
        XCTAssertEqual(transports.count, 3)
    }

    func testNoSegmentResumesOnceThenCommitsShown() {
        connect()
        press("n"); t.reply(stateMsg(t.lastSeq, "s1", [["kind": "pending", "text": "n"]]))
        press("i"); t.reply(stateMsg(t.lastSeq, "s1", [hz("你", "ni")]))
        press("h")
        press("k") // 排着，出错后丢掉
        t.reply(["type": "error", "seq": t.lastSeq, "segId": "s1", "code": "no_segment", "message": "没有这一段"])
        XCTAssertEqual(t.last["type"] as? String, "seg.resume")
        t.reply(["type": "error", "seq": t.lastSeq, "segId": "s1", "code": "no_segment", "message": "还是没有"])
        XCTAssertEqual(owner.doc, "你")
        XCTAssertFalse(client.hasSegment)
        XCTAssertTrue(client.idle)
        XCTAssertEqual(t.types.filter { $0 == "seg.key" }.count, 2, "k 没发")
    }

    func testCommitCompositionOnFocusLoss() {
        connect()
        press("n"); t.reply(stateMsg(t.lastSeq, "s1", [["kind": "pending", "text": "n"]]))
        press("i"); t.reply(stateMsg(t.lastSeq, "s1", [hz("你", "ni")]))
        press("h") // 在路上
        press("k") // 排着
        client.commitComposition(owner: owner)
        XCTAssertEqual(owner.doc, "你", "马上按显示的上屏")
        XCTAssertFalse(client.hasSegment)
        // h 的回复回来：不再画
        t.reply(stateMsg(t.lastSeq, "s1", [hz("你", "ni"), ["kind": "pending", "text": "h"]]))
        XCTAssertEqual(owner.marked, nil)
        // 然后让服务端提交（学习），回的文字不用
        XCTAssertEqual(t.last["op"] as? String, "commit")
        t.reply(["type": "seg.committed", "seq": t.lastSeq, "segId": "s1", "text": "你h"])
        XCTAssertEqual(owner.doc, "你")
        XCTAssertTrue(client.idle)
        XCTAssertEqual(t.types.filter { $0 == "seg.key" }.count, 2, "k 没发")
    }

    func testKeysTypedRightAfterCommit() {
        connect()
        press("n"); t.reply(stateMsg(t.lastSeq, "s1", [["kind": "pending", "text": "n"]]))
        press("i"); t.reply(stateMsg(t.lastSeq, "s1", [hz("你", "ni")]))
        // 回车还在路上就接着打：h 开新的一段，逗号原样补给应用
        press("RET")
        XCTAssertTrue(press(","))
        XCTAssertTrue(press("h"))
        XCTAssertTrue(press("k"))
        t.reply(["type": "seg.committed", "seq": t.lastSeq, "segId": "s1", "text": "你"])
        XCTAssertEqual(owner.doc, "你,")
        XCTAssertEqual(t.last["type"] as? String, "seg.start")
        XCTAssertEqual(t.last["segId"] as? String, "s2")
        XCTAssertEqual(t.last["keys"] as? String, "h")
        t.reply(stateMsg(t.lastSeq, "s2", [["kind": "pending", "text": "h"]]))
        XCTAssertEqual(t.last["segId"] as? String, "s2")
        XCTAssertEqual(t.last["key"] as? String, "k")
    }

    func testOtherTextField() {
        connect()
        press("n"); t.reply(stateMsg(t.lastSeq, "s1", [["kind": "pending", "text": "n"]]))
        let other = FakeOwner()
        // 段还在 owner 里，另一个文本框来了键：先把那段按显示的提交
        XCTAssertTrue(client.handle(key("h"), owner: other))
        XCTAssertEqual(owner.doc, "n")
        XCTAssertEqual(t.last["op"] as? String, "commit")
        t.reply(["type": "seg.committed", "seq": t.lastSeq, "segId": "s1", "text": "n"])
        XCTAssertEqual(t.last["type"] as? String, "seg.start")
        XCTAssertEqual(t.last["segId"] as? String, "s2")
        t.reply(stateMsg(t.lastSeq, "s2", [["kind": "pending", "text": "h"]]))
        XCTAssertEqual(other.marked, "h")
    }

    func testLoginFailures() {
        pw = nil
        client.reconnect()
        XCTAssertEqual(client.link, .offline)
        XCTAssertTrue(transports.isEmpty)
        XCTAssertTrue(client.notice.contains("还没设密码"))

        pw = "bad"
        client.reconnect()
        t.open()
        t.reply(["type": "hello.err", "code": "bad_password", "message": "密码不对"])
        XCTAssertEqual(client.link, .offline)
        XCTAssertTrue(client.notice.contains("密码不对"))
        clock.advance(30)
        XCTAssertEqual(transports.count, 1, "密码错不自动重连")
    }

    func testConfigPushRestartsTimers() {
        connect()
        t.reply(["type": "config", "config": ["heartbeatMs": 2000]])
        XCTAssertEqual(client.config.heartbeatMs, 2000)
        clock.advance(2)
        XCTAssertEqual(t.last["type"] as? String, "ping")
    }
}

final class InterceptedKeyTests: XCTestCase {
    func testCommandIsMetaWhenTapRuns() {
        let clock = ManualScheduler()
        var t: FakeTransport!
        let client = ImeClient(transport: { t = FakeTransport(); return t }, password: { "pw" }, scheduler: clock)
        let owner = FakeOwner()
        client.reconnect()
        t.open()
        t.reply(["type": "hello.ok", "seq": t.lastSeq, "version": 2, "server": ["name": "x", "version": "1"], "config": [String: Any]()])
        // 拦截没开（默认）：M- 是 ⌥
        XCTAssertEqual(client.meta, .option)
        // 没有段时截下的键不吃
        XCTAssertFalse(client.handleIntercepted(KeyInput(keyCode: 3, characters: "f", mods: [.command])))

        XCTAssertTrue(client.handle(key("n"), owner: owner))
        t.reply(stateMsg(t.lastSeq, "s1", [["kind": "pending", "text": "n"]]))
        // 拦截开着：M- 按配置 macosMeta，默认 ⌘
        client.metaOverride = nil
        XCTAssertEqual(client.meta, .command)
        XCTAssertTrue(client.handleIntercepted(KeyInput(keyCode: 11, characters: "b", mods: [.command])))
        XCTAssertEqual(t.last["op"] as? String, "left")
        t.reply(stateMsg(t.lastSeq, "s1", [["kind": "pending", "text": "n"]]))
        // ⌘ 是 M- 时 ⌥ 组合键段里不起作用，但还是吃掉
        let sent = t.sent.count
        XCTAssertTrue(client.handleIntercepted(KeyInput(keyCode: 11, characters: "∫", mods: [.option])))
        XCTAssertEqual(t.sent.count, sent)
        // ⌘⇧D 删词
        XCTAssertTrue(client.handleIntercepted(KeyInput(keyCode: 2, characters: "d", mods: [.command, .shift])))
        XCTAssertEqual(t.last["op"] as? String, "deleteWord")
        t.reply(stateMsg(t.lastSeq, "s1", [["kind": "pending", "text": "n"]]))
        // 服务端配置改成 option：M- 是 ⌥
        t.reply(["type": "config", "config": ["macosMeta": "option"]])
        XCTAssertEqual(client.meta, .option)
    }
}

final class LangTests: XCTestCase {
    var clock: ManualScheduler!
    var t: FakeTransport!
    var client: ImeClient!
    var owner: FakeOwner!
    var hints: [String] = []

    override func setUp() {
        clock = ManualScheduler()
        client = ImeClient(transport: { [unowned self] in self.t = FakeTransport(); return self.t }, password: { "pw" }, scheduler: clock)
        owner = FakeOwner()
        hints = []
        client.onHint = { [unowned self] lang, link in self.hints.append("\(lang.rawValue)\(link == .online ? "" : "!")") }
    }

    func login() {
        client.reconnect()
        t.open()
        t.reply(["type": "hello.ok", "seq": t.lastSeq, "version": 2, "server": ["name": "x", "version": "1"], "config": [String: Any]()])
    }

    func testPerAppModeFromServer() {
        // 还不知道前台应用：中文
        XCTAssertEqual(client.mode, .zh)
        login()
        XCTAssertEqual(hints, ["zh"], "连上时提示一下")
        client.focus(app: "com.apple.Safari")
        XCTAssertEqual(client.mode, .en, "服务端回之前按第一次进入是英文")
        XCTAssertEqual(t.last["type"] as? String, "app.focus")
        XCTAssertEqual(t.last["app"] as? String, "com.apple.Safari")
        t.reply(["type": "app.lang", "seq": t.lastSeq, "app": "com.apple.Safari", "lang": "zh"])
        XCTAssertEqual(client.mode, .zh)
        XCTAssertEqual(hints, ["zh", "en", "zh"])
        // 同一个应用再激活不重问
        let n = t.sent.count
        client.focus(app: "com.apple.Safari")
        XCTAssertEqual(t.sent.count, n)
        // 单按 Shift：没有段时切应用的状态，告诉服务端
        client.toggleLang()
        XCTAssertEqual(client.mode, .en)
        XCTAssertEqual(t.last["type"] as? String, "app.lang")
        XCTAssertEqual(t.last["lang"] as? String, "en")
        t.reply(["type": "ack", "seq": t.lastSeq])
        XCTAssertFalse(client.handle(key("n"), owner: owner), "英文状态下字母给应用")
        // 换个应用再回来：本地记着
        client.focus(app: "com.tinyspeck.slackmacgap")
        t.reply(["type": "app.lang", "seq": t.lastSeq, "app": "com.tinyspeck.slackmacgap", "lang": "zh"])
        client.focus(app: "com.apple.Safari")
        XCTAssertEqual(client.mode, .en)
        t.reply(["type": "app.lang", "seq": t.lastSeq, "app": "com.apple.Safari", "lang": "en"])
        XCTAssertEqual(client.mode, .en)
    }

    func testReconnectRefocuses() {
        login()
        client.focus(app: "a")
        t.reply(["type": "app.lang", "seq": t.lastSeq, "app": "a", "lang": "zh"])
        t.drop()
        XCTAssertEqual(hints.last, "zh!", "断开时提示带断开标识")
        clock.advance(0.5)
        t.open()
        t.reply(["type": "hello.ok", "seq": t.lastSeq, "version": 2, "server": ["name": "x", "version": "1"], "config": [String: Any]()])
        XCTAssertEqual(t.last["type"] as? String, "app.focus", "重连后再告诉服务端前台应用")
        XCTAssertEqual(hints.last, "zh")
    }

    func testToggleInsideSegment() {
        login()
        client.focus(app: "a")
        t.reply(["type": "app.lang", "seq": t.lastSeq, "app": "a", "lang": "zh"])
        XCTAssertTrue(client.handle(key("n"), owner: owner))
        client.toggleLang() // 开段的回复还没回来：排着
        XCTAssertEqual(t.last["type"] as? String, "seg.start")
        t.reply(stateMsg(t.lastSeq, "s1", [["kind": "pending", "text": "n"]]))
        XCTAssertEqual(t.last["op"] as? String, "toggleLang")
        XCTAssertEqual(hints.last, "en")
        t.reply(stateMsg(t.lastSeq, "s1", [["kind": "pending", "text": "n"]], lang: "en"))
        XCTAssertEqual(client.shownLang, .en)
        XCTAssertEqual(client.mode, .zh, "段里切换不改应用的状态")
        press("RET")
        t.reply(["type": "seg.committed", "seq": t.lastSeq, "segId": "s1", "text": "n"])
        XCTAssertEqual(client.shownLang, .zh)
    }

    func testToggleOffline() {
        client.toggleLang()
        XCTAssertEqual(client.mode, .zh, "没连上时切换不起作用")
        XCTAssertTrue(client.notice.contains("切换中英不起作用"))
        XCTAssertEqual(hints, ["zh!"])
    }

    func press(_ name: String) {
        _ = client.handle(key(name), owner: owner)
    }
}
