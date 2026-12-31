import RemoteImeTesting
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
    func connect(config: [String: Any] = ["perPage": 5]) {
        client.reconnect()
        t.open()
        XCTAssertEqual(t.last["type"] as? String, "hello")
        XCTAssertEqual(t.last["password"] as? String, "pw")
        t.reply(["type": "hello.ok", "seq": t.lastSeq, "version": 2, "server": ["name": "remote-ime", "version": "0.2.0"],
                 "config": config])
        XCTAssertEqual(client.link, .online)
    }

    @discardableResult
    func press(_ name: String) -> Bool {
        client.handle(key(name), owner: owner)
    }

    func testBarVersionFollowsServer() {
        connect()
        XCTAssertNil(client.barVersion, "旧服务端没有")
        client.reconnect()
        t.open()
        var seen: String?
        client.onChange = { [unowned self] in if self.client.link == .online { seen = self.client.barVersion } }
        t.reply(["type": "hello.ok", "seq": t.lastSeq, "version": 2,
                 "server": ["name": "remote-ime", "version": "0.2.0", "bar": "ab12"], "config": [String: Any]()])
        XCTAssertEqual(seen, "ab12", "说连上了的时候，版本已经是新的")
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

    /// 中文状态下没有段时按标点：标点作为第一个键发给服务端，换成全角马上上屏，不留在段里（2026-12-25 Lenic 定）。
    func testPunctuationAloneIsCommittedAtOnce() {
        connect()
        let comma = KeyInput(keyCode: 43, characters: ",", mods: [])
        XCTAssertTrue(client.handle(comma, owner: owner), "逗号截下")
        XCTAssertEqual(t.last["type"] as? String, "seg.start")
        XCTAssertNil(t.last["keys"], "开段时不带字母")
        t.reply(stateMsg(t.lastSeq, "s1", []))
        XCTAssertEqual(t.last["type"] as? String, "seg.key")
        XCTAssertEqual(t.last["key"] as? String, ",")
        // 标点还没上屏就接着打了两个字母：一个都不丢，进新的一段
        XCTAssertTrue(press("n"))
        XCTAssertTrue(press("i"))
        t.reply(["type": "seg.committed", "seq": t.lastSeq, "segId": "s1", "text": "，"])
        XCTAssertTrue(owner.doc.hasSuffix("，"), "逗号上屏了")
        XCTAssertEqual(t.last["type"] as? String, "seg.start")
        XCTAssertEqual(t.last["keys"] as? String, "n")
        t.reply(stateMsg(t.lastSeq, "s2", [["kind": "pending", "text": "n"]]))
        XCTAssertEqual(t.last["type"] as? String, "seg.key")
        XCTAssertEqual(t.last["key"] as? String, "i")
        t.reply(stateMsg(t.lastSeq, "s2", [["kind": "hanzi", "text": "你", "keys": "ni"]]))
        press("RET")
        t.reply(["type": "seg.committed", "seq": t.lastSeq, "segId": "s2", "text": "你"])
        XCTAssertTrue(owner.doc.hasSuffix("，你"))

        // Shift 打出的标点也一样
        let bang = KeyInput(keyCode: 18, characters: "!", mods: [.shift])
        XCTAssertTrue(client.handle(bang, owner: owner))
        t.reply(stateMsg(t.lastSeq, "s3", []))
        XCTAssertEqual(t.last["key"] as? String, "!")
        t.reply(["type": "seg.committed", "seq": t.lastSeq, "segId": "s3", "text": "！"])
        XCTAssertTrue(owner.doc.hasSuffix("！"))
        XCTAssertFalse(client.hasSegment)

        // 数字后面的点原样给应用（3.14）
        owner.context = "3"
        XCTAssertFalse(client.handle(KeyInput(keyCode: 47, characters: ".", mods: []), owner: owner))
        owner.context = "好"
        XCTAssertTrue(client.handle(KeyInput(keyCode: 47, characters: ".", mods: []), owner: owner))
        t.reply(stateMsg(t.lastSeq, "s4", []))
        t.reply(["type": "seg.committed", "seq": t.lastSeq, "segId": "s4", "text": "。"])

        // 中文状态下也是半角的符号：没有段时直接给应用，不开段（行首的 - 清单、# 标题）
        let n = t.sent.count
        owner.context = ""
        for ch in ["-", "*", "#", "+", "=", "%", "&", "@", "|", "~"] {
            XCTAssertFalse(client.handle(KeyInput(keyCode: 27, characters: ch, mods: []), owner: owner), ch)
            XCTAssertFalse(client.handle(KeyInput(keyCode: 27, characters: ch, mods: [.shift]), owner: owner), ch)
        }
        XCTAssertFalse(client.hasSegment)
        XCTAssertEqual(t.sent.count, n)
        // 有段时照样截下，交给服务端
        XCTAssertTrue(press("n"))
        t.reply(stateMsg(t.lastSeq, "s5", [["kind": "pending", "text": "n"]]))
        XCTAssertTrue(client.handle(KeyInput(keyCode: 27, characters: "-", mods: []), owner: owner))
        XCTAssertEqual(t.last["key"] as? String, "-")
        t.reply(stateMsg(t.lastSeq, "s5", [["kind": "pending", "text": "n"], ["kind": "en", "text": "-"]]))
        press("RET")
        t.reply(["type": "seg.committed", "seq": t.lastSeq, "segId": "s5", "text": "n-"])

        // 反斜杠不是标点；英文状态下标点都给应用
        XCTAssertFalse(client.handle(KeyInput(keyCode: 42, characters: "\\", mods: []), owner: owner))
        client.mode = .en
        XCTAssertFalse(client.handle(comma, owner: owner))
    }

    func testKeymapOps() {
        connect()
        press("n")
        t.reply(stateMsg(t.lastSeq, "s1", [["kind": "pending", "text": "n"]]))
        let cases: [(String, String)] = [("C-f", "right"), ("C-b", "left"), ("M-b", "wordLeft"), ("<left>", "left"), ("C-a", "start"),
                                         ("C-n", "candNext"), ("M-n", "pageNext"), ("SPC", "space"), ("DEL", "deleteLeft"),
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

    /// 英文候选：取消高亮、收起候选的 C-g 不算连按，之后的才算
    func testDismissingEnglishCandidatesDoesNotCount() {
        connect()
        press("`")
        let g: [[String: Any]] = [["kind": "en", "text": "g"]]
        t.reply(stateMsg(t.lastSeq, "s1", g, lang: "en", english: ["GitHub"], highlight: 0))
        XCTAssertEqual(client.segmentState?.candidates?.dismiss, true)
        press("C-g")
        XCTAssertEqual(t.last["op"] as? String, "undoLock")
        t.reply(stateMsg(t.lastSeq, "s1", g, lang: "en", english: ["GitHub"]))
        XCTAssertEqual(client.segmentState?.candidates?.highlight, -1)
        press("C-g")
        XCTAssertEqual(t.last["op"] as? String, "undoLock")
        t.reply(stateMsg(t.lastSeq, "s1", g, lang: "en"))
        press("C-g")
        XCTAssertEqual(t.last["op"] as? String, "undoLock", "候选刚收起，从这里开始才数")
        t.reply(stateMsg(t.lastSeq, "s1", g, lang: "en"))
        press("C-g")
        XCTAssertEqual(t.last["op"] as? String, "cancel")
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
        // 回车还在路上就接着打：h 开新的一段，数字原样补给应用
        // （中文状态下标点会开段，见 testPunctuationAloneIsCommittedAtOnce，所以这里用数字）
        press("RET")
        XCTAssertTrue(press("1"))
        XCTAssertTrue(press("h"))
        XCTAssertTrue(press("k"))
        t.reply(["type": "seg.committed", "seq": t.lastSeq, "segId": "s1", "text": "你"])
        XCTAssertEqual(owner.doc, "你1")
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
        XCTAssertTrue(client.offlineReason.contains("还没设密码"))
        // 断线时按 Shift 的提示不盖掉没连上的原因（真机上菜单第一行只剩“切换中英不起作用”，看不出是没设密码）
        client.toggleLang()
        XCTAssertTrue(client.notice.contains("切换中英不起作用"))
        XCTAssertTrue(client.offlineReason.contains("还没设密码"))

        pw = "bad"
        client.reconnect()
        t.open()
        t.reply(["type": "hello.err", "code": "bad_password", "message": "密码不对"])
        XCTAssertEqual(client.link, .offline)
        XCTAssertTrue(client.notice.contains("密码不对"))
        XCTAssertTrue(client.offlineReason.contains("密码不对"))
        clock.advance(30)
        XCTAssertEqual(transports.count, 1, "密码错不自动重连")
    }

    /// 输错太多次被暂时拒绝：过一会儿就好，照样自动重连。
    func testLockedOutKeepsReconnecting() {
        client.reconnect()
        t.open()
        t.reply(["type": "hello.err", "code": "locked_out", "message": "密码输错次数太多，请稍后再试"])
        XCTAssertEqual(client.link, .offline)
        XCTAssertTrue(client.offlineReason.contains("输错次数太多"))
        XCTAssertTrue(transports[0].closed)
        clock.advance(30)
        XCTAssertGreaterThan(transports.count, 1)
        t.open()
        t.reply(["type": "hello.ok", "seq": t.lastSeq, "version": 2, "server": ["name": "remote-ime", "version": "0.2.0"],
                 "config": ["perPage": 5]])
        XCTAssertEqual(client.link, .online)
        XCTAssertEqual(client.offlineReason, "")
    }

    /// 光标前的文字按 UTF-16 截断，开头剩半个 emoji 时照样能发出去。
    func testContextWithHalfACharacter() throws {
        let units: [UInt16] = [0xDE00, 0x6211] // 😀 的后一半，“我”
        let s = NSString(characters: units, length: units.count) as String
        let messages: [ClientMessage] = [
            .segStart(segId: "s1", lang: nil, context: s, lastCommit: nil, keys: "w"),
            .segResume(segId: "s1", state: SegmentState(lang: .zh), context: s),
        ]
        for m in messages {
            let o = try JSONSerialization.jsonObject(with: Data(m.json(seq: 1).utf8)) as? [String: Any]
            XCTAssertEqual(o?["type"] as? String, m.type)
            XCTAssertEqual(o?["context"] as? String, "我")
        }
        XCTAssertEqual(ClientMessage.wellFormed("😀我a"), "😀我a")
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
        XCTAssertEqual(t.last["op"] as? String, "wordLeft")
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

    func testSettingsPageChangesFrontApp() {
        login()
        client.focus(app: "com.tencent.xinWeChat", name: "微信")
        XCTAssertEqual(t.last["name"] as? String, "微信")
        t.reply(["type": "app.lang", "seq": t.lastSeq, "app": "com.tencent.xinWeChat", "lang": "en"])
        // 设置页把它改成中文：服务端主动推，不带 seq
        t.reply(["type": "app.lang", "app": "com.tencent.xinWeChat", "lang": "zh"])
        XCTAssertEqual(client.mode, .zh)
        XCTAssertEqual(hints.last, "zh")
        // 推的不是前台应用：先记着，不提示
        let n = hints.count
        t.reply(["type": "app.lang", "app": "com.apple.Notes", "lang": "zh"])
        XCTAssertEqual(hints.count, n)
        client.focus(app: "com.apple.Notes")
        XCTAssertNil(t.last["name"], "不知道名字就不带")
        XCTAssertEqual(client.mode, .zh)
    }

    private let chrome = "com.google.Chrome"

    /// 扮演服务端回 app.focus，顺便核对问的是什么。
    private func answerFocus(_ site: String, _ lang: String, line: UInt = #line) {
        XCTAssertEqual(t.last["type"] as? String, "app.focus", line: line)
        XCTAssertEqual(t.last["site"] as? String, site, line: line)
        t.reply(["type": "app.lang", "seq": t.lastSeq, "app": t.last["app"]!, "site": site, "lang": lang])
    }

    /// 读到了现在在哪。
    private func page(_ p: PageFocus) {
        client.readingPage(in: chrome)
        client.focus(page: p, in: chrome)
    }

    func testPerSiteMode() {
        login()
        client.focus(app: chrome, browser: true)
        answerFocus("", "en")
        XCTAssertEqual(client.mode, .en, "浏览器默认英文")
        XCTAssertEqual(hints, ["zh"], "等知道是哪个网站再提示")
        page(.site("github.com"))
        XCTAssertEqual(client.mode, .en, "第一次去的网站是英文")
        answerFocus("github.com", "en")
        clock.advance(0.2)
        XCTAssertEqual(hints, ["zh", "en"])
        page(.site("zhihu.com"))
        answerFocus("zhihu.com", "zh")
        XCTAssertEqual(client.mode, .zh)
        clock.advance(0.2)
        XCTAssertEqual(hints, ["zh", "en", "zh"])
        // 切换只记到这个网站名下
        client.toggleLang()
        XCTAssertEqual(t.last["type"] as? String, "app.lang")
        XCTAssertEqual(t.last["site"] as? String, "zhihu.com")
        XCTAssertEqual(t.last["lang"] as? String, "en")
        t.reply(["type": "ack", "seq": t.lastSeq])
        page(.site("github.com"))
        answerFocus("github.com", "en")
        // 回到去过的网站：本地记着，不等服务端；服务端说的为准（设置页里可能改过）
        page(.site("zhihu.com"))
        XCTAssertEqual(client.mode, .en)
        answerFocus("zhihu.com", "zh")
        XCTAssertEqual(client.mode, .zh)
        // 看不出来、没回应：照旧
        for p in [PageFocus.elsewhere, .noAnswer, .site("zhihu.com")] {
            let n = t.sent.count
            page(p)
            XCTAssertEqual(client.mode, .zh)
            XCTAssertEqual(t.sent.count, n)
        }
    }

    /// 设置页改了这个网站：服务端主动推，不带 seq。推的是别的网站时不动现在的。
    func testSettingsPageChangesFrontSite() {
        login()
        client.focus(app: chrome, browser: true)
        answerFocus("", "en")
        page(.site("a.com"))
        answerFocus("a.com", "en")
        clock.advance(0.2)
        t.reply(["type": "app.lang", "app": chrome, "site": "a.com", "lang": "zh"])
        XCTAssertEqual(client.mode, .zh)
        clock.advance(0.2)
        XCTAssertEqual(hints.last, "zh")
        t.reply(["type": "app.lang", "app": chrome, "site": "b.com", "lang": "en"])
        XCTAssertEqual(client.mode, .zh)
        page(.addressBar)
        t.reply(["type": "app.lang", "app": chrome, "site": "a.com", "lang": "zh"])
        XCTAssertEqual(client.mode, .en, "地址栏不受影响")
    }

    /// 地址栏、没有域名的页面、没权限读网址：从英文开始，能切，不记。
    func testPlacesWithoutSiteStartInEnglish() {
        login()
        client.focus(app: chrome, browser: true)
        answerFocus("", "en")
        page(.site("a.com"))
        answerFocus("a.com", "zh")
        for place in [PageFocus.addressBar, .noSite, .denied] {
            let n = t.sent.count
            page(place)
            XCTAssertEqual(client.mode, .en)
            client.toggleLang()
            XCTAssertEqual(client.mode, .zh, "要搜中文时能切")
            page(place)
            XCTAssertEqual(client.mode, .zh, "还在这里")
            page(.elsewhere)
            XCTAssertEqual(client.mode, .zh)
            XCTAssertEqual(t.sent.count, n, "不记")
            page(.site("a.com"))
            answerFocus("a.com", "zh")
            page(place)
            XCTAssertEqual(client.mode, .en, "下次进来又是英文")
            page(.site("a.com"))
            answerFocus("a.com", "zh")
        }
        // 换了应用再回来也从英文开始
        page(.denied)
        client.toggleLang()
        client.focus(app: "com.apple.TextEdit")
        t.reply(["type": "app.lang", "seq": t.lastSeq, "app": "com.apple.TextEdit", "lang": "en"])
        client.focus(app: chrome, browser: true)
        XCTAssertEqual(client.mode, .en)
        answerFocus("", "en")
    }

    /// 刚换标签页、还没读到是哪个网站就按了切换键：不能记到上一个网站名下。
    func testToggleWhileReadingPage() {
        login()
        client.focus(app: chrome, browser: true)
        answerFocus("", "en")
        page(.site("a.com"))
        answerFocus("a.com", "zh")
        client.readingPage(in: chrome)
        let n = t.sent.count
        client.toggleLang()
        XCTAssertEqual(client.mode, .en, "马上按想要的显示")
        XCTAssertEqual(t.sent.count, n, "先不记")
        client.focus(page: .site("b.com"), in: chrome)
        XCTAssertEqual(client.mode, .en)
        // 先问的那条回来说是中文，也以按的为准
        answerFocus("b.com", "zh")
        XCTAssertEqual(client.mode, .en)
        XCTAssertEqual(t.last["site"] as? String, "b.com")
        XCTAssertEqual(t.last["lang"] as? String, "en")
        t.reply(["type": "ack", "seq": t.lastSeq])
        page(.site("a.com"))
        XCTAssertEqual(client.mode, .zh, "上一个网站没被改")
    }

    /// 换网站时开着的段不受影响；结束后是新网站的状态。换了应用后来晚的结果不管。
    func testSiteChangeWithOpenSegmentAndLateAnswer() {
        login()
        client.focus(app: chrome, browser: true)
        answerFocus("", "en")
        page(.site("a.com"))
        answerFocus("a.com", "zh")
        clock.advance(0.2)
        hints = []
        XCTAssertTrue(client.handle(key("n"), owner: owner))
        t.reply(stateMsg(t.lastSeq, "s1", [["kind": "pending", "text": "n"]]))
        page(.site("b.com"))
        answerFocus("b.com", "en")
        clock.advance(0.2)
        XCTAssertEqual(client.shownLang, .zh)
        XCTAssertEqual(hints, [])
        XCTAssertTrue(client.handle(key("RET"), owner: owner))
        t.reply(["type": "seg.committed", "seq": t.lastSeq, "segId": "s1", "text": "n"])
        XCTAssertEqual(client.shownLang, .en)
        clock.advance(0.2)
        XCTAssertEqual(hints, ["en"])
        client.focus(app: "com.apple.TextEdit")
        t.reply(["type": "app.lang", "seq": t.lastSeq, "app": "com.apple.TextEdit", "lang": "zh"])
        let n = t.sent.count
        client.focus(page: .site("late.com"), in: chrome)
        XCTAssertEqual(client.mode, .zh)
        XCTAssertEqual(t.sent.count, n)
        // 回到浏览器：读到之前先用离开时那个网站的，也再问一次
        client.focus(app: chrome, browser: true)
        XCTAssertEqual(client.mode, .en)
        answerFocus("b.com", "zh")
        XCTAssertEqual(client.mode, .zh)
    }

    func testReconnectRefocusesSite() {
        login()
        client.focus(app: chrome, browser: true)
        answerFocus("", "en")
        page(.site("a.com"))
        answerFocus("a.com", "zh")
        t.drop()
        clock.advance(0.5)
        t.open()
        t.reply(["type": "hello.ok", "seq": t.lastSeq, "version": 2, "server": ["name": "x", "version": "1"], "config": [String: Any]()])
        answerFocus("a.com", "zh")
        XCTAssertEqual(client.mode, .zh)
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
        XCTAssertEqual(hints.last, "zh", "切成什么听服务端的，回复回来才提示")
        t.reply(stateMsg(t.lastSeq, "s1", [["kind": "pending", "text": "n"]], lang: "en"))
        XCTAssertEqual(hints.last, "en")
        XCTAssertEqual(client.shownLang, .en)
        XCTAssertEqual(client.mode, .zh, "段里切换不改应用的状态")
        press("RET")
        t.reply(["type": "seg.committed", "seq": t.lastSeq, "segId": "s1", "text": "n"])
        XCTAssertEqual(client.shownLang, .zh)
    }

    /// 段尾空格后这一段是英文：提示一下“英”；单按 Shift 转成中文、再按还原字母（仍是中文），每次都提示一次。
    func testHintFollowsSegmentLang() {
        login()
        client.focus(app: "a")
        t.reply(["type": "app.lang", "seq": t.lastSeq, "app": "a", "lang": "zh"])
        press("w")
        t.reply(stateMsg(t.lastSeq, "s1", [["kind": "pending", "text": "w"]]))
        hints = []
        press("o")
        t.reply(stateMsg(t.lastSeq, "s1", [hz("我", "wo")]))
        XCTAssertEqual(hints, [], "语言没变不提示")
        press("SPC")
        XCTAssertEqual(t.last["op"] as? String, "space")
        let space: [[String: Any]] = [hz("我", "wo"), ["kind": "en", "text": " "]]
        t.reply(stateMsg(t.lastSeq, "s1", space, lang: "en"))
        XCTAssertEqual(client.shownLang, .en)
        clock.advance(0.2)
        XCTAssertEqual(hints, ["en"], "不是手动切换的，等一小会儿再提示")
        press("n")
        t.reply(stateMsg(t.lastSeq, "s1", space + [["kind": "en", "text": "n"]], lang: "en"))
        press("i")
        t.reply(stateMsg(t.lastSeq, "s1", space + [["kind": "en", "text": "n"], ["kind": "en", "text": "i"]], lang: "en"))
        client.toggleLang()
        t.reply(stateMsg(t.lastSeq, "s1", space + [hz("你", "ni")]))
        XCTAssertEqual(hints, ["en", "zh"])
        client.toggleLang()
        t.reply(stateMsg(t.lastSeq, "s1", space + [["kind": "en", "text": "n"], ["kind": "en", "text": "i"]]))
        XCTAssertEqual(hints, ["en", "zh", "zh"])
        press("RET")
        t.reply(["type": "seg.committed", "seq": t.lastSeq, "segId": "s1", "text": "我 ni"])
        XCTAssertEqual(client.shownLang, .zh, "上屏后回到应用的状态")
        clock.advance(0.2)
        XCTAssertEqual(hints.count, 3, "段结束时语言没变，不提示")
    }

    /// 段里的语言跟着光标走（服务端定）：停下来才提示；连着移动、又变回去的不提示，菜单栏图标马上跟着变。
    func testHintAfterMovingSettles() {
        login()
        client.focus(app: "a")
        t.reply(["type": "app.lang", "seq": t.lastSeq, "app": "a", "lang": "zh"])
        let units: [[String: Any]] = [hz("我", "wo"), ["kind": "en", "text": "a"], hz("你", "ni")]
        press("w")
        t.reply(stateMsg(t.lastSeq, "s1", units))
        clock.advance(0.2)
        hints = []
        var changes = 0
        client.onChange = { changes += 1 }
        // 连着按 ←：中 → 英 → 中，中间没停
        press("<left>")
        t.reply(stateMsg(t.lastSeq, "s1", units, cursor: 2, lang: "en"))
        XCTAssertEqual(client.shownLang, .en)
        XCTAssertEqual(changes, 1, "菜单栏图标马上变")
        clock.advance(0.05)
        press("<left>")
        t.reply(stateMsg(t.lastSeq, "s1", units, cursor: 1))
        XCTAssertEqual(changes, 2)
        clock.advance(1)
        XCTAssertEqual(hints, [], "又变回中文了，不提示")
        // 停在英文后面：提示一次；同是英文时接着动不再提示，也不会把提示往后拖
        press("C-f")
        t.reply(stateMsg(t.lastSeq, "s1", units, cursor: 2, lang: "en"))
        clock.advance(0.08)
        press("x")
        t.reply(stateMsg(t.lastSeq, "s1", units, cursor: 2, lang: "en"))
        XCTAssertEqual(hints, [])
        clock.advance(0.05)
        XCTAssertEqual(hints, ["en"])
        clock.advance(1)
        XCTAssertEqual(hints, ["en"])
        // 英文状态下上屏：回到应用的中文，也提示
        press("RET")
        t.reply(["type": "seg.committed", "seq": t.lastSeq, "segId": "s1", "text": "我 a 你"])
        clock.advance(0.2)
        XCTAssertEqual(hints, ["en", "zh"])
        // 中文应用里用反引号开英文段：提示英；取消后提示中
        press("`")
        t.reply(stateMsg(t.lastSeq, "s2", [], lang: "en", leader: "`"))
        clock.advance(0.2)
        XCTAssertEqual(hints, ["en", "zh", "en"])
        press("DEL")
        t.reply(["type": "seg.cancelled", "seq": t.lastSeq, "segId": "s2"])
        clock.advance(0.2)
        XCTAssertEqual(hints, ["en", "zh", "en", "zh"])
    }

    /// 失去焦点时段上屏、语言变回去：输入法停用就不再提示（免得画到别的应用上），没停用照常提示。
    func testHintAfterLosingFocus() {
        login()
        for leave in [true, false] {
            press("`")
            t.reply(stateMsg(t.lastSeq, leave ? "s1" : "s2", [["kind": "en", "text": "a"]], lang: "en"))
            clock.advance(0.2)
            hints = []
            client.commitComposition(owner: owner)
            if leave { client.cancelHint() }
            t.reply(["type": "seg.committed", "seq": t.lastSeq, "segId": leave ? "s1" : "s2", "text": "a"])
            clock.advance(0.2)
            XCTAssertEqual(hints, leave ? [] : ["zh"])
            XCTAssertEqual(client.shownLang, .zh)
        }
    }

    /// 段里按键位表里 toggleLang 的键（默认 M-j）和单按 Shift 一样，也马上提示；可以配几个键；没有段时归应用。
    func testToggleKeyInKeymap() {
        login()
        client.focus(app: "a")
        t.reply(["type": "app.lang", "seq": t.lastSeq, "app": "a", "lang": "zh"])
        XCTAssertFalse(client.handle(key("M-j"), owner: owner))
        XCTAssertEqual(client.mode, .zh)
        press("n")
        t.reply(stateMsg(t.lastSeq, "s1", [["kind": "pending", "text": "n"]]))
        hints = []
        var n = t.sent.count
        XCTAssertTrue(client.handle(key("M-j"), owner: owner))
        XCTAssertEqual(t.sent.count, n + 1, "只发一次")
        XCTAssertEqual(t.last["op"] as? String, "toggleLang")
        t.reply(stateMsg(t.lastSeq, "s1", [["kind": "pending", "text": "n"]], lang: "en"))
        XCTAssertEqual(hints, ["en"], "手动切换马上提示")
        // 刚转成中文再按是还原字母，语言没变也提示一下
        press("M-j")
        t.reply(stateMsg(t.lastSeq, "s1", [["kind": "pending", "text": "n"]], lang: "en"))
        XCTAssertEqual(hints, ["en", "en"])
        clock.advance(0.2)
        XCTAssertEqual(hints.count, 2, "不再另外提示一次")
        t.reply(["type": "config", "config": ["keymap": ["toggleLang": ["M-j", "C-t"]]]])
        n = t.sent.count
        press("C-t")
        XCTAssertEqual(t.sent.count, n + 1)
        XCTAssertEqual(t.last["op"] as? String, "toggleLang")
    }

    /// 反引号引导符：段里没有内容时画出来，失焦或断线时按回车都不上屏。
    func testLeaderIsShownButNeverCommitted() {
        login()
        press("`")
        // 开段的回复还没回来就失焦：没有东西上屏
        client.commitComposition(owner: owner)
        XCTAssertEqual(owner.doc, "")
        t.reply(stateMsg(t.lastSeq, "s1", [], lang: "en", leader: "`"))
        t.reply(["type": "seg.committed", "seq": t.lastSeq, "segId": "s1", "text": ""])
        press("`")
        t.reply(stateMsg(t.lastSeq, "s2", [], lang: "en", leader: "`"))
        XCTAssertEqual(owner.marked, "`")
        press("a")
        t.reply(stateMsg(t.lastSeq, "s2", [["kind": "en", "text": "a"]], lang: "en"))
        XCTAssertEqual(owner.marked, "a")
        press("RET")
        t.reply(["type": "seg.committed", "seq": t.lastSeq, "segId": "s2", "text": "a"])
        press("`")
        t.reply(stateMsg(t.lastSeq, "s3", [], lang: "en", leader: "`"))
        t.drop()
        press("RET")
        XCTAssertFalse(client.hasSegment)
        XCTAssertEqual(owner.doc, "a")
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

final class ContextFallbackTests: XCTestCase {
    var clock: ManualScheduler!
    var t: FakeTransport!
    var client: ImeClient!
    var owner: FakeOwner!

    override func setUp() {
        clock = ManualScheduler()
        client = ImeClient(transport: { [unowned self] in self.t = FakeTransport(); return self.t }, password: { "pw" }, scheduler: clock)
        owner = FakeOwner()
        owner.context = nil // 读不到光标前文字（Ghostty、Sublime Text）
        client.reconnect()
        t.open()
        t.reply(["type": "hello.ok", "seq": t.lastSeq, "version": 2, "server": ["name": "x", "version": "1"], "config": [String: Any]()])
    }

    func press(_ name: String) -> Bool { client.handle(key(name), owner: owner) }

    /// 打一段“你好”并提交。
    func typeNihao(_ segId: String) {
        XCTAssertTrue(press("n"))
        t.reply(stateMsg(t.lastSeq, segId, [["kind": "pending", "text": "n"]]))
        XCTAssertTrue(press("RET"))
        t.reply(["type": "seg.committed", "seq": t.lastSeq, "segId": segId, "text": "你好"])
    }

    func testLastCommitWhenContextUnreadable() {
        typeNihao("s1")
        XCTAssertEqual(client.lastCommit?.keep, 2)
        // ← 一次、→ 一次，光标仍在那段里
        XCTAssertFalse(press("<left>"))
        XCTAssertEqual(client.lastCommit?.keep, 1)
        XCTAssertFalse(client.handle(KeyInput(keyCode: 124, characters: "\u{F703}", mods: []), owner: owner))
        XCTAssertEqual(client.lastCommit?.keep, 2)
        _ = press("w")
        XCTAssertEqual(t.last["type"] as? String, "seg.start")
        XCTAssertNil(t.last["context"])
        XCTAssertEqual(t.last["lastCommit"] as? Int, 2)
        XCTAssertNil(client.lastCommit, "开段后就用掉了")
    }

    func testLastCommitDroppedByOtherKeysAndClicks() {
        typeNihao("s1")
        XCTAssertFalse(press("C-a"))
        XCTAssertNil(client.lastCommit, "挪到行首：不再用")
        typeNihao("s2")
        client.cursorMoved() // 点了鼠标
        XCTAssertNil(client.lastCommit)
        typeNihao("s3")
        _ = press("DEL") // 在段尾退格：跟着缩短（也撤回学习）
        XCTAssertEqual(client.lastCommit?.keep, 1)
        XCTAssertEqual(client.lastCommit?.len, 1)
        XCTAssertEqual(t.last["type"] as? String, "commit.undo")
        t.reply(["type": "ack", "seq": t.lastSeq])
        _ = press("<left>")
        XCTAssertNil(client.lastCommit, "只剩一个字时再往左就出了这段")
        typeNihao("s4")
        client.focus(app: "other")
        XCTAssertNil(client.lastCommit, "换了应用")
        // 读得到光标前文字时发 context，不发 lastCommit
        t.reply(["type": "app.lang", "seq": t.lastSeq, "app": "other", "lang": "zh"])
        typeNihao("s5")
        owner.context = "说"
        _ = press("w")
        XCTAssertEqual(t.last["context"] as? String, "说")
        XCTAssertNil(t.last["lastCommit"])
    }

    func testCommitUndo() {
        typeNihao("s1")
        clock.advance(1)
        XCTAssertFalse(press("DEL"), "退格照样给应用")
        XCTAssertEqual(t.last["type"] as? String, "commit.undo")
        XCTAssertEqual(t.last["segId"] as? String, "s1")
        XCTAssertEqual(t.last["deleted"] as? Int, 1)
        t.reply(["type": "ack", "seq": t.lastSeq])
        clock.advance(1.5) // 每按一次重新计时
        _ = press("DEL")
        XCTAssertEqual(t.last["deleted"] as? Int, 2)
        t.reply(["type": "ack", "seq": t.lastSeq])
        let n = t.sent.count
        _ = press("DEL") // 删完了这段，再删不算
        XCTAssertEqual(t.sent.count, n)

        // 超过时间窗不算
        typeNihao("s2")
        clock.advance(2.5)
        let m = t.sent.count
        _ = press("DEL")
        XCTAssertEqual(t.sent.count, m)

        // 按了别的键就停止计数
        typeNihao("s3")
        _ = press("<left>")
        let k = t.sent.count
        _ = press("DEL")
        XCTAssertEqual(t.sent.count, k)
    }

    /// 退格一下删掉整个 emoji，服务端按码点数：删掉的个数要报对，不然少撤了学习。
    func testCommitUndoCountsEmojiByCodePoints() {
        XCTAssertTrue(press("n"))
        t.reply(stateMsg(t.lastSeq, "s1", [hz("你", "ni")]))
        XCTAssertTrue(press("RET"))
        t.reply(["type": "seg.committed", "seq": t.lastSeq, "segId": "s1", "text": "你❤️🙆‍♂️"])
        XCTAssertEqual(client.lastCommit?.keep, 3)
        _ = press("DEL")
        XCTAssertEqual(t.last["type"] as? String, "commit.undo")
        XCTAssertEqual(t.last["deleted"] as? Int, 4)
        t.reply(["type": "ack", "seq": t.lastSeq])
        _ = press("DEL")
        XCTAssertEqual(t.last["deleted"] as? Int, 6)
        t.reply(["type": "ack", "seq": t.lastSeq])
        _ = press("n")
        XCTAssertEqual(t.last["lastCommit"] as? Int, 1)
    }

    func testOfflineCommitNotUndoable() {
        XCTAssertTrue(press("n"))
        t.reply(stateMsg(t.lastSeq, "s1", [hz("你", "ni")]))
        t.drop()
        _ = press("RET")
        XCTAssertEqual(owner.doc, "你")
        XCTAssertEqual(client.lastCommit?.keep, 1, "断线时上屏的也能当上下文")
        let n = t.sent.count
        _ = press("DEL")
        XCTAssertEqual(t.sent.count, n, "服务端没学过，不撤回")
    }

    func testPanelMode() {
        XCTAssertFalse(client.panelMode)
        client.focus(app: "com.mitchellh.ghostty")
        XCTAssertTrue(client.panelMode)
        client.focus(app: "com.apple.TextEdit")
        XCTAssertFalse(client.panelMode)
        t.reply(["type": "config", "config": ["panelApps": ["com.apple.TextEdit"]]])
        XCTAssertTrue(client.panelMode, "名单是服务端的配置")
        // 全局选了普通：哪个应用都是，还不知道前台是哪个应用时也是
        client.focus(app: "com.apple.Notes")
        XCTAssertFalse(client.panelMode)
        t.reply(["type": "config", "config": ["segmentDisplay": "panel"]])
        XCTAssertTrue(client.panelMode)
        // 选回内嵌、旧服务端没有这一项：只看名单，终端始终是普通
        for config in [["segmentDisplay": "inline"], [:]] {
            t.reply(["type": "config", "config": config])
            XCTAssertFalse(client.panelMode)
        }
        client.focus(app: "com.googlecode.iterm2")
        XCTAssertTrue(client.panelMode)
    }
}

/// 终端里（段画在悬浮条里）按键不能漏进命令行：有段时终端里一直有占位的标记文字。
final class TerminalTests: XCTestCase {
    var clock: ManualScheduler!
    var t: FakeTransport!
    var client: ImeClient!
    var term: FakeTerminal!

    override func setUp() {
        clock = ManualScheduler()
        client = ImeClient(transport: { [unowned self] in self.t = FakeTransport(); return self.t }, password: { "pw" }, scheduler: clock)
        term = FakeTerminal(client: client)
        login()
        client.focus(app: "com.mitchellh.ghostty")
        t.reply(["type": "app.lang", "seq": t.lastSeq, "app": "com.mitchellh.ghostty", "lang": "zh"])
        XCTAssertTrue(client.panelMode)
    }

    func login() {
        client.reconnect()
        t.open()
        t.reply(["type": "hello.ok", "seq": t.lastSeq, "version": 2, "server": ["name": "x", "version": "1"], "config": [String: Any]()])
    }

    func state(_ segId: String, _ units: [[String: Any]]) { t.reply(stateMsg(t.lastSeq, segId, units)) }
    func committed(_ segId: String, _ text: String) {
        t.reply(["type": "seg.committed", "seq": t.lastSeq, "segId": segId, "text": text])
    }

    func testFirstKeyIsHeldBeforeTheServerAnswers() {
        term.keyDown("n")
        XCTAssertEqual(term.marked, Display.panelPlaceholder)
        XCTAssertEqual(term.leaked, [])
        XCTAssertEqual(term.events, ["read", "hold"], "先读光标前的文字，再放占位，免得读到占位")
    }

    func testTypeAndCommit() {
        for k in ["n", "i", "SPC", "RET"] { term.keyDown(k) }
        state("s1", [["kind": "pending", "text": "n"]])
        state("s1", [hz("你", "ni")])
        state("s1", [hz("你", "ni"), ["kind": "en", "text": " "]])
        XCTAssertEqual(t.last["op"] as? String, "commit")
        XCTAssertEqual(term.marked, Display.panelPlaceholder, "上屏的文字回来之前一直占着")
        committed("s1", "你")
        XCTAssertEqual(term.leaked, [])
        XCTAssertEqual(term.received, ["你"], "中文只进去一次，回车没有进去")
        XCTAssertEqual(term.marked, "")
        // 没有段了：回车照常给命令行
        term.keyDown("RET")
        XCTAssertEqual(term.received, ["你", "<RET>"])
    }

    func testKeysTypedBeforeTheCommitArrives() {
        term.keyDown("n")
        state("s1", [["kind": "pending", "text": "n"]])
        term.keyDown("RET")
        term.keyDown("h") // 回车还没回来就接着打：这个键另开一段
        committed("s1", "你")
        XCTAssertEqual(term.marked, Display.panelPlaceholder, "新的一段也要占着")
        term.keyDown("k")
        XCTAssertEqual(term.leaked, [])
        XCTAssertEqual(term.received, ["你"])
    }

    func testPunctuation() {
        term.keyDown(".")
        t.reply(stateMsg(t.lastSeq, "s1", []))
        XCTAssertEqual(t.last["key"] as? String, ".")
        committed("s1", "。")
        XCTAssertEqual(term.leaked, [])
        XCTAssertEqual(term.received, ["。"])
        XCTAssertEqual(term.marked, "")
    }

    func testCancelAndBackspace() {
        term.keyDown("n")
        state("s1", [["kind": "pending", "text": "n"]])
        term.keyDown("DEL")
        t.reply(["type": "seg.cancelled", "seq": t.lastSeq, "segId": "s1"])
        XCTAssertEqual(term.marked, "")
        XCTAssertEqual(term.leaked, [])
        XCTAssertEqual(term.received, [])
        term.keyDown("DEL")
        XCTAssertEqual(term.received, ["<DEL>"], "没有段了，退格给命令行")
    }

    func testTerminalDropsTheMarkedText() {
        term.keyDown("n")
        term.dropMarked()
        term.keyDown("i")
        XCTAssertEqual(term.marked, Display.panelPlaceholder)
        // 认不出的键、段里不起作用的键也一样
        term.dropMarked()
        term.keyDown("TAB")
        XCTAssertEqual(term.marked, Display.panelPlaceholder)
        term.dropMarked()
        XCTAssertTrue(client.handle(KeyInput(keyCode: 200, characters: nil, mods: []), owner: term))
        XCTAssertEqual(term.marked, Display.panelPlaceholder)
        XCTAssertEqual(term.leaked, [])
    }

    func testOffline() {
        term.keyDown("n")
        state("s1", [["kind": "pending", "text": "n"]])
        t.drop()
        for k in ["i", "SPC", "DEL"] { term.keyDown(k) } // 断线时不起作用，也不能漏
        XCTAssertEqual(term.marked, Display.panelPlaceholder)
        term.keyDown("RET")
        XCTAssertEqual(term.received, ["n"])
        XCTAssertEqual(term.marked, "")

        login()
        t.reply(["type": "app.lang", "seq": t.lastSeq, "app": "com.mitchellh.ghostty", "lang": "zh"])
        term.keyDown("n")
        t.drop()
        term.keyDown("C-g")
        XCTAssertEqual(term.marked, "")
        XCTAssertEqual(term.received, ["n"])
        XCTAssertEqual(term.leaked, [])
    }

    func testReconnectKeepsHolding() {
        term.keyDown("n")
        state("s1", [["kind": "pending", "text": "n"]])
        t.drop()
        login()
        XCTAssertEqual(term.marked, Display.panelPlaceholder)
        term.keyDown("i")
        XCTAssertEqual(term.leaked, [])
        XCTAssertEqual(term.received, [])
    }

    func testFocusLostBeforeTheServerAnswers() {
        term.keyDown("n")
        client.commitComposition(owner: term)
        XCTAssertEqual(term.received, ["n"])
        XCTAssertEqual(term.marked, "")
        XCTAssertEqual(term.leaked, [])
    }

    func testOtherAppsGetNoPlaceholder() {
        client.focus(app: "com.apple.TextEdit")
        t.reply(["type": "app.lang", "seq": t.lastSeq, "app": "com.apple.TextEdit", "lang": "zh"])
        let owner = FakeOwner()
        XCTAssertTrue(client.handle(key("n"), owner: owner))
        state("s1", [["kind": "pending", "text": "n"]])
        XCTAssertTrue(client.handle(key("i"), owner: owner))
        XCTAssertEqual(owner.events, ["show n"])
    }
}

final class SegmentPayloadTests: XCTestCase {
    func testPayloadWithSegment() throws {
        let state = SegmentState(units: [Unit(kind: "hanzi", text: "你", keys: "ni", lockId: 1, lockStart: true),
                                         Unit(kind: "hanzi", text: "好", keys: "hk", sep: true)],
                                 cursor: 1, lang: .zh, candidates: nil, text: "你好")
        XCTAssertNil(Display.barPayload(state, config: Config()), "没有候选、不画段：不显示")
        let json = try XCTUnwrap(Display.barPayload(state, config: Config(), withSegment: true))
        let o = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
        XCTAssertNil(o["candidates"])
        let seg = try XCTUnwrap(o["segment"] as? [String: Any])
        XCTAssertEqual(seg["cursor"] as? Int, 1)
        XCTAssertEqual(seg["separator"] as? String, "ˌ")
        XCTAssertNil(o["skin"], "旧服务端没有皮肤这一项：不交给页面")
        var config = Config()
        config.barSkin = "macos"
        let skinned = try XCTUnwrap(Display.barPayload(state, config: config, withSegment: true))
        XCTAssertEqual((try JSONSerialization.jsonObject(with: Data(skinned.utf8)) as? [String: Any])?["skin"] as? String, "macos")
        let units = try XCTUnwrap(seg["units"] as? [[String: Any]])
        XCTAssertEqual(units[0]["locked"] as? Bool, true)
        XCTAssertNil(units[0]["sep"])
        XCTAssertEqual(units[1]["sep"] as? Bool, true)
        XCTAssertNil(units[1]["locked"])

        // 英文段的引导符当一个单元画，光标在后面
        let empty = try XCTUnwrap(Display.barPayload(SegmentState(lang: .en, leader: "`"), config: Config(), withSegment: true))
        let e = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(empty.utf8)) as? [String: Any])
        let s = try XCTUnwrap(e["segment"] as? [String: Any])
        XCTAssertEqual((s["units"] as? [[String: Any]])?.first?["text"] as? String, "`")
        XCTAssertEqual(s["cursor"] as? Int, 1)
    }
}
