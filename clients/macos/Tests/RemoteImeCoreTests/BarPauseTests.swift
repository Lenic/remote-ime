// 边打边出的候选条停下打字才显示（需求第 6 节“停下来才显示”）：什么时候显示、收起，按键带不带 unseen。

import XCTest
@testable import RemoteImeCore

final class BarPauseTests: XCTestCase {
    var clock: ManualScheduler!
    var t: FakeTransport!
    var client: ImeClient!
    var owner: FakeOwner!

    let ni: [[String: Any]] = [hz("你", "ni")]
    let nihk: [[String: Any]] = [hz("你", "ni"), hz("好", "hk")]

    override func setUp() {
        clock = ManualScheduler()
        client = ImeClient(transport: { [unowned self] in
            self.t = FakeTransport()
            return self.t
        }, password: { "pw" }, scheduler: clock)
        owner = FakeOwner()
        connect(delay: 500)
    }

    func connect(delay: Int) {
        client.reconnect()
        t.open()
        t.reply(["type": "hello.ok", "seq": t.lastSeq, "version": 2, "server": ["name": "remote-ime", "version": "0.2.0"],
                 "config": ["candidateDelayMs": delay, "keymap": ["pickNext": ["TAB"]]] as [String: Any]])
    }

    func press(_ name: String) { XCTAssertTrue(client.handle(key(name), owner: owner)) }
    func reply(_ units: [[String: Any]], cursor: Int? = nil, tail: [String]? = nil, candidates: [String]? = nil, highlight: Int = -1) {
        t.reply(stateMsg(t.lastSeq, "s1", units, cursor: cursor, candidates: candidates, highlight: highlight, tail: tail))
    }
    var unseen: Bool { t.last["unseen"] as? Bool ?? false }

    /// 打“ni”，服务端给出候选。
    func typeNi() {
        press("n")
        reply([["kind": "pending", "text": "n"]])
        press("i")
        reply(ni, tail: ["你好", "尼"])
    }

    func testShowsAfterPauseAndHidesOnTyping() {
        typeNi()
        XCTAssertNil(owner.bar)
        clock.advance(0.4)
        XCTAssertNil(owner.bar)
        clock.advance(0.11)
        XCTAssertEqual(owner.bar, ["你好", "尼"])
        // 接着打：不等服务端回就收起
        press("h")
        XCTAssertNil(owner.bar)
        reply(ni + [["kind": "pending", "text": "h"]], tail: ["你好"])
        XCTAssertNil(owner.bar)
        // 停顿从最后一个键算起
        clock.advance(0.4)
        press("k")
        reply(nihk, tail: ["拟好"])
        clock.advance(0.4)
        XCTAssertNil(owner.bar)
        clock.advance(0.11)
        XCTAssertEqual(owner.bar, ["拟好"])
    }

    func testDigitCountsAsTypingUntilSeen() {
        typeNi()
        press("1")
        XCTAssertTrue(unseen)
        reply(ni + [["kind": "en", "text": "1"]])
        press("DEL")
        reply(ni, tail: ["你好"])
        clock.advance(0.5)
        XCTAssertNotNil(owner.bar)
        // 刚冒出来，来不及看
        clock.advance(0.1)
        press("1")
        XCTAssertTrue(unseen)
        reply(ni + [["kind": "en", "text": "1"]])
        press("DEL")
        reply(ni, tail: ["你好"])
        clock.advance(0.75)
        press("1")
        XCTAssertFalse(unseen, "看清楚了再按就是选")
    }

    /// Tab 没看见候选时不起作用：正等着的接着等，刚冒出来的不收；看清楚了再按就是选。
    func testTabBeforeSeenDoesNotDisturb() {
        typeNi()
        clock.advance(0.4)
        press("TAB")
        XCTAssertEqual(t.last["op"] as? String, "pickNext")
        XCTAssertTrue(unseen)
        reply(ni, tail: ["你好", "尼"])
        clock.advance(0.11)
        XCTAssertEqual(owner.bar, ["你好", "尼"], "停顿从打字算起，不从 Tab 算")
        clock.advance(0.05)
        press("TAB")
        XCTAssertTrue(unseen)
        XCTAssertEqual(owner.bar, ["你好", "尼"], "不闪")
        reply(ni, tail: ["你好", "尼"])
        clock.advance(0.3)
        press("TAB")
        XCTAssertEqual(t.last["op"] as? String, "pickNext")
        XCTAssertFalse(unseen)
        XCTAssertNil(owner.bar, "和数字一样，选了就收起")
    }

    /// 光标左移以后的候选不用等，Tab 马上选第二个。
    func testTabAfterMovingLeft() {
        typeNi()
        press("M-b")
        reply(ni, cursor: 0, candidates: ["你", "尼"])
        press("TAB")
        XCTAssertEqual(t.last["op"] as? String, "pickNext")
        XCTAssertFalse(unseen)
    }

    /// 看没看见按按下那一刻算，排着队也不变。
    func testSeenIsDecidedWhenPressed() {
        typeNi()
        clock.advance(1)
        press("h")
        press("1") // h 的回复还没回来
        reply(ni + [["kind": "pending", "text": "h"]], tail: ["你好"])
        XCTAssertEqual(t.last["key"] as? String, "1")
        XCTAssertTrue(unseen)
    }

    func testBrowseKeysCallItOut() {
        typeNi()
        press("M-n")
        XCTAssertTrue(unseen)
        reply(ni, tail: ["你好", "尼"])
        XCTAssertEqual(owner.bar, ["你好", "尼"])
        press("2")
        XCTAssertFalse(unseen, "自己叫出来的，不用再等")
        reply([hz("尼", "ni", lock: 1)])
        XCTAssertNil(owner.bar)

        press("w")
        reply(ni + [["kind": "pending", "text": "w"]])
        press("o")
        reply(ni + [hz("我", "wo")], tail: ["窝"])
        XCTAssertNil(owner.bar)
        press("C-f")
        reply(ni + [hz("我", "wo")], tail: ["窝"], highlight: 0)
        XCTAssertEqual(owner.bar, ["窝"])
        // C-g 取消高亮：候选条还在，下一下才收起
        press("C-g")
        XCTAssertFalse(unseen)
        reply(ni + [hz("我", "wo")], tail: ["窝"])
        XCTAssertEqual(owner.bar, ["窝"])
        press("C-g")
        XCTAssertFalse(unseen)
    }

    func testMovingLeftDoesNotWait() {
        typeNi()
        press("M-b")
        reply(ni, cursor: 0, candidates: ["你", "尼"])
        XCTAssertEqual(owner.bar, ["你", "尼"])
        press("1")
        XCTAssertFalse(unseen)
    }

    /// 候选条还没显示时 C-g 直接撤销锁定，两下就取消整段；英文候选也一样。
    func testUndoLockWhileHidden() {
        press("`")
        let g: [[String: Any]] = [["kind": "en", "text": "g"]]
        t.reply(stateMsg(t.lastSeq, "s1", g, lang: "en", english: ["GitHub"]))
        press("C-g")
        XCTAssertEqual(t.last["op"] as? String, "undoLock")
        XCTAssertTrue(unseen)
        t.reply(stateMsg(t.lastSeq, "s1", g, lang: "en"))
        press("C-g")
        XCTAssertEqual(t.last["op"] as? String, "cancel")
    }

    func testCommitWhileWaitingShowsNothing() {
        typeNi()
        press("RET")
        t.reply(["type": "seg.committed", "seq": t.lastSeq, "segId": "s1", "text": "你"])
        let n = owner.events.count
        clock.advance(1)
        XCTAssertEqual(owner.events.count, n)
    }

    /// 0 是一直显示，和以前一样；这时不发 unseen。
    func testZeroDelayAlwaysShows() {
        t.reply(["type": "config", "config": ["candidateDelayMs": 0]])
        typeNi()
        XCTAssertEqual(owner.bar, ["你好", "尼"])
        press("1")
        XCTAssertNil(t.last["unseen"])
    }
}
