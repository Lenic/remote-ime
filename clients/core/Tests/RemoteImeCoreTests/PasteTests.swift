// 段里粘贴剪贴板：什么时候读、读回来放哪、读不到时怎么办、终端里换行变空格。

import RemoteImeTesting
import XCTest
@testable import RemoteImeCore

final class PasteTests: XCTestCase {
    var clock: ManualScheduler!
    var transports: [FakeTransport] = []
    var client: ImeClient!
    var owner: FakeOwner!
    /// 等着回答的读剪贴板
    var reads: [(ClipboardContent) -> Void] = []
    /// 不是 nil 时读剪贴板马上有结果
    var content: ClipboardContent?
    var messages: [String] = []

    var t: FakeTransport { transports.last! }

    override func setUp() {
        clock = ManualScheduler()
        transports = []
        reads = []
        content = nil
        messages = []
        client = ImeClient(transport: { [unowned self] in
            let t = FakeTransport()
            self.transports.append(t)
            return t
        }, password: { "pw" }, clipboard: { [unowned self] done in
            if let c = self.content { done(c) } else { self.reads.append(done) }
        }, scheduler: clock)
        client.onMessage = { [unowned self] in self.messages.append($0) }
        owner = FakeOwner()
    }

    func connect() {
        client.reconnect()
        login()
    }

    func login() {
        t.open()
        t.reply(["type": "hello.ok", "seq": t.lastSeq, "version": 2, "server": ["name": "remote-ime", "version": "0.6.0"],
                 "config": ["keymap": ["paste": ["C-v", "C-y", "M-v"]]]])
    }

    @discardableResult
    func press(_ name: String) -> Bool { client.handle(key(name), owner: owner) }

    /// 开一段，里面是“你”。
    func startSegment() {
        press("n")
        t.reply(stateMsg(t.lastSeq, "s1", [hz("你", "ni")]))
    }

    func paste(_ text: String) -> [String: Any] { ["kind": "paste", "text": text] }

    func testAllThreeKeysPaste() {
        connect()
        startSegment()
        content = .text("a\r\nb\u{1b}[0m")
        for k in ["C-v", "C-y", "M-v"] {
            XCTAssertTrue(press(k))
            XCTAssertEqual(t.last["type"] as? String, "seg.paste", k)
            XCTAssertEqual(t.last["segId"] as? String, "s1")
            XCTAssertEqual(t.last["text"] as? String, "a\nb[0m", "换行统一，去掉控制字符")
            t.reply(stateMsg(t.lastSeq, "s1", [hz("你", "ni")]))
        }
        XCTAssertTrue(messages.isEmpty)
    }

    func testNoSegmentKeysGoToTheApp() {
        connect()
        content = .text("x")
        for k in ["C-v", "C-y", "M-v"] { XCTAssertFalse(press(k), k) }
        XCTAssertEqual(t.types, ["hello"])
    }

    /// 旧服务端的键位表里没有 paste：和以前一样不起作用，也不去读剪贴板
    func testOldServer() {
        client.reconnect()
        t.open()
        t.reply(["type": "hello.ok", "seq": t.lastSeq, "version": 2, "server": ["name": "remote-ime", "version": "0.6.0"], "config": [String: Any]()])
        startSegment()
        let n = t.sent.count
        XCTAssertTrue(press("C-v"))
        XCTAssertTrue(reads.isEmpty)
        XCTAssertEqual(t.sent.count, n)
    }

    /// 读的时候后面打的字先排着，读回来后按次序发
    func testKeysWaitForTheClipboard() {
        connect()
        startSegment()
        press("C-v")
        press("h")
        XCTAssertEqual(t.types.last, "seg.start", "粘贴还没发，后面的字也没发")
        reads[0](.text("foo"))
        XCTAssertEqual(t.last["type"] as? String, "seg.paste")
        t.reply(stateMsg(t.lastSeq, "s1", [hz("你", "ni"), paste("foo")]))
        XCTAssertEqual(t.last["key"] as? String, "h")
    }

    /// 系统弹窗问着的时候：不再打字就一直等；接着打字超过 1 秒就不等了，键盘不能卡住
    func testSlowClipboardDoesNotBlockTyping() {
        connect()
        startSegment()
        press("C-v")
        press("h")
        clock.advance(0.9)
        XCTAssertEqual(t.types.last, "seg.start")
        clock.advance(0.2)
        XCTAssertEqual(t.last["key"] as? String, "h")
        XCTAssertEqual(messages, ["剪贴板没读出来，这次没粘贴"])
        t.reply(stateMsg(t.lastSeq, "s1", [hz("你", "ni"), ["kind": "pending", "text": "h"]]))
        let n = t.sent.count
        reads[0](.text("foo"))
        XCTAssertEqual(t.sent.count, n, "晚到的不再插进来")
        XCTAssertTrue(client.idle)
    }

    func testAnsweringTheAlertLaterStillPastes() {
        connect()
        startSegment()
        press("C-v")
        clock.advance(4)
        reads[0](.text("foo"))
        XCTAssertEqual(t.last["type"] as? String, "seg.paste")
        XCTAssertTrue(messages.isEmpty)
    }

    func testKeyLongAfterPasteGivesUpAtOnce() {
        connect()
        startSegment()
        press("C-v")
        clock.advance(4)
        press("RET")
        XCTAssertEqual(t.last["op"] as? String, "commit")
        XCTAssertEqual(messages.count, 1)
    }

    /// 图片、文件、空的、不让读：不插入，段不动，只在光标旁写一句
    func testNothingToPaste() {
        connect()
        startSegment()
        let n = t.sent.count
        for c in [ClipboardContent.noText, .denied, .busy] {
            content = c
            XCTAssertTrue(press("C-v"))
        }
        content = .text("\u{1b}")
        press("C-v")
        XCTAssertEqual(t.sent.count, n)
        XCTAssertEqual(messages, ["剪贴板里没有文字", "没读到剪贴板，多半是没有权限，看输入法菜单", "系统还在等你回答能不能读剪贴板"])
        XCTAssertTrue(client.hasSegment)
        XCTAssertEqual(owner.shown, "你")
        press("h") // 接着打字没事
        XCTAssertEqual(t.last["key"] as? String, "h")
    }

    func testLimit() {
        connect()
        startSegment()
        content = .text(String(repeating: "好", count: Clip.maxChars + 1))
        let n = t.sent.count
        press("C-v")
        XCTAssertEqual(t.sent.count, n)
        XCTAssertEqual(messages, ["有 10001 字，太长了，没粘贴（最多 10000）"])
        content = .text(String(repeating: "好", count: Clip.maxChars))
        press("C-v")
        XCTAssertEqual(t.last["type"] as? String, "seg.paste")
        t.reply(stateMsg(t.lastSeq, "s1", [hz("你", "ni"), paste(String(repeating: "好", count: Clip.maxChars))]))
        content = .text("x")
        press("C-v")
        XCTAssertEqual(messages.last, "加上已经粘的超过 10000 字，没粘贴")
    }

    /// 弹窗把焦点抢走，段按显示的上屏了：晚到的内容不要
    func testFocusLostWhileReading() {
        connect()
        startSegment()
        press("C-v")
        client.commitComposition(owner: owner)
        XCTAssertEqual(owner.doc, "你")
        XCTAssertEqual(t.last["op"] as? String, "commit")
        t.reply(["type": "seg.committed", "seq": t.lastSeq, "segId": "s1", "text": "你"])
        reads[0](.text("foo"))
        XCTAssertEqual(owner.doc, "你")
        XCTAssertTrue(client.idle)
    }

    /// 按下时有段，轮到时段已经上屏了：放进应用，不丢
    func testSegmentEndedBeforeItsTurn() {
        connect()
        startSegment()
        content = .text("foo")
        press("RET")
        press("C-v")
        t.reply(["type": "seg.committed", "seq": t.lastSeq, "segId": "s1", "text": "你"])
        XCTAssertEqual(owner.doc, "你foo")
        XCTAssertFalse(client.hasSegment)
    }

    /// 画的是缩略，断线时上屏的、重连时发回去的都是全文
    func testShownIsOnlyForDisplay() {
        connect()
        startSegment()
        content = .text("第一行\n最后")
        press("C-v")
        var u = paste("第一行\n最后")
        u["shown"] = "[第一行⏎最后]"
        t.reply(stateMsg(t.lastSeq, "s1", [hz("你", "ni"), u]))
        XCTAssertEqual(owner.marked, "你[第一行⏎最后]")
        XCTAssertEqual(Display.barPayload(client.segmentState!, config: client.config, withSegment: true)!.contains("⏎"), true)
        t.drop()
        XCTAssertTrue(press("C-v"), "断线时不起作用，也不漏给应用")
        XCTAssertTrue(reads.isEmpty)
        clock.advance(1)
        login()
        XCTAssertEqual(t.last["type"] as? String, "seg.resume")
        let units = t.last["units"] as! [[String: Any]]
        XCTAssertEqual(units[1]["text"] as? String, "第一行\n最后")
        XCTAssertNil(units[1]["shown"])
        t.drop()
        press("RET")
        XCTAssertEqual(owner.doc, "你第一行\n最后")
    }

    /// 终端里换行、Tab 换成空格，哪条路上屏都一样
    func testTerminalNeverGetsNewlines() {
        connect()
        client.focus(app: "com.googlecode.iterm2")
        t.reply(["type": "app.lang", "seq": t.lastSeq, "app": "com.googlecode.iterm2", "lang": "zh"])
        startSegment()
        press("RET")
        t.reply(["type": "seg.committed", "seq": t.lastSeq, "segId": "s1", "text": "你ls\n\tpwd\n"])
        XCTAssertEqual(owner.doc, "你ls  pwd ")
        // 失焦：先换了应用，再结束原来的段
        owner.doc = ""
        press("n")
        t.reply(stateMsg(t.lastSeq, "s2", [paste("a\nb")]))
        client.focus(app: "com.apple.TextEdit")
        client.commitComposition(owner: owner)
        XCTAssertEqual(owner.doc, "a b")
    }

    /// 普通模式不等于终端：全局选了普通、名单里说明了不是终端的（微信），换行都留着；没说明的当终端
    func testNewlinesInPanelModeOutsideTerminals() {
        connect()
        func commit(in app: String, _ config: [String: Any]) -> String {
            t.reply(["type": "config", "config": config])
            client.focus(app: app)
            t.reply(["type": "app.lang", "seq": t.lastSeq, "app": app, "lang": "zh"])
            XCTAssertTrue(client.panelMode)
            owner.doc = ""
            press("n")
            let id = t.last["segId"] as? String ?? ""
            t.reply(stateMsg(t.lastSeq, id, [paste("a\nb")]))
            press("RET")
            t.reply(["type": "seg.committed", "seq": t.lastSeq, "segId": id, "text": "a\nb"])
            return owner.doc
        }
        let chat = "com.tencent.xinWeChat", term = "com.apple.Terminal"
        XCTAssertEqual(commit(in: chat, ["segmentDisplay": "panel"]), "a\nb")
        XCTAssertEqual(commit(in: term, ["segmentDisplay": "panel", "notTerminals": [term]]), "a b", "自带的终端总是终端")
        XCTAssertEqual(commit(in: chat, ["panelApps": [chat]]), "a b")
        XCTAssertEqual(commit(in: "com.example.other", ["panelApps": ["com.example.other", chat], "notTerminals": [chat]]), "a b")
        XCTAssertEqual(commit(in: chat, ["panelApps": [chat], "notTerminals": [chat]]), "a\nb")
    }

    func testClean() {
        XCTAssertEqual(Clip.clean("a\r\nb\rc\n\td\u{1b}\u{0}\u{7f}\u{85}é 　😀"), "a\nb\nc\n\tdé 　😀")
        XCTAssertEqual(Clip.clean("\r\r\n\n"), "\n\n\n")
    }

    func testAccessLines() {
        // 还没问过时看不出系统会不会问，不提
        for a in [ClipboardAccess.notAsked, .allowed] { XCTAssertNil(a.menuLine) }
        for a in [ClipboardAccess.ask, .denied] { XCTAssertTrue(a.menuLine!.hasPrefix("读剪贴板：")) }
        XCTAssertEqual(ClipboardAccess.settingsURL.scheme, "x-apple.systempreferences")
    }
}
