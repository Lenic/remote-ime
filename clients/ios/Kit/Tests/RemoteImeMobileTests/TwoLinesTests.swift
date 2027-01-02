// 手机和电脑两条线路什么时候换：弹出来先用手机，电脑在后台连好、手上打完了才换过去；断了换回手机接着打。

import RemoteImeCore
import RemoteImeTesting
import XCTest
@testable import RemoteImeMobile

final class TwoLinesTests: XCTestCase {
    private var clock: ManualScheduler!
    private var computers: [FakeTransport] = [], phones: [FakeTransport] = []
    private var engine: RemoteEngine!
    private var phoneWorks = true, hasComputer = true
    private var configs = 0
    private let doc = FakeDocument()
    private var computer: FakeTransport { computers.last! }
    private var phone: FakeTransport { phones.last! }

    override func setUp() {
        clock = ManualScheduler()
        (computers, phones, phoneWorks, hasComputer, configs) = ([], [], true, true, 0)
        engine = RemoteEngine(transport: { [unowned self] in
            computers.append(FakeTransport())
            return computer
        }, password: { "pw" }, phone: { [unowned self] in
            guard phoneWorks else { return nil }
            phones.append(FakeTransport())
            return phone
        }, hasComputer: { [unowned self] in hasComputer }, scheduler: clock)
        engine.onComputerConfig = { [unowned self] _ in configs += 1 }
        engine.document = doc
    }

    private func login(_ t: FakeTransport, scheme: String) {
        t.open()
        t.reply(["type": "hello.ok", "seq": t.lastSeq, "version": 2, "server": ["name": "x", "version": "1"], "config": [:], "scheme": scheme])
        clock.advance(0)
    }

    private func begin() {
        engine.start()
        login(phone, scheme: "小鹤")
    }

    private func type(_ c: String, on t: FakeTransport, shows: [[String: Any]]) {
        engine.press(.letter(c))
        t.reply(stateMsg(t.lastSeq, "s1", shows))
    }

    /// 过一段时间，连着的几条都照样回 ping
    private func run(_ seconds: TimeInterval) {
        for _ in 0..<Int(seconds * 4) {
            clock.advance(0.25)
            for t in phones + computers where !t.closed && t.last["type"] as? String == "ping" { t.reply(["type": "pong", "seq": t.lastSeq]) }
        }
    }

    func testPhoneFirstThenComputer() {
        begin()
        XCTAssertEqual(engine.status, .ready)
        XCTAssertTrue(engine.onPhone)
        XCTAssertEqual(engine.snapshot.freshness, .phone)
        XCTAssertEqual(engine.snapshot.scheme, "小鹤")
        type("n", on: phone, shows: [["kind": "pending", "text": "n"]])
        XCTAssertEqual(engine.phoneTrips.summary.count, 1)
        XCTAssertEqual(engine.roundTrips.summary.count, 0)
        login(computer, scheme: "微软")
        run(5)
        XCTAssertTrue(engine.onPhone, "正在打的时候不换")
        XCTAssertEqual(configs, 0)
        engine.press(.cancel)
        phone.reply(["type": "seg.cancelled", "seq": phone.lastSeq, "segId": "s1"])
        XCTAssertTrue(engine.onPhone, "刚打完也不换")
        clock.advance(RemoteEngine.switchAfter)
        XCTAssertFalse(engine.onPhone)
        XCTAssertEqual(engine.status, .ready, "登录早就做完了，换过去一下就好")
        XCTAssertEqual(engine.snapshot.freshness, .latest)
        XCTAssertEqual(engine.snapshot.scheme, "微软")
        XCTAssertEqual(configs, 1)
        XCTAssertEqual(computer.types.filter { $0 == "hello" }.count, 1, "密码只发一次")
        XCTAssertEqual(computers.count, 1)
        XCTAssertTrue(phone.closed)
    }

    /// 不停顿地打：离线开的段打完为止都用手机，下一段第一个键就用电脑
    func testNextSegmentUsesTheComputer() {
        begin()
        type("n", on: phone, shows: [["kind": "pending", "text": "n"]])
        login(computer, scheme: "微软")
        type("i", on: phone, shows: [hz("你", "ni")])
        XCTAssertTrue(engine.onPhone)
        engine.press(.commit)
        phone.reply(["type": "seg.committed", "seq": phone.lastSeq, "segId": "s1", "text": "你"])
        XCTAssertEqual(doc.text, "你")
        engine.press(.delete)
        XCTAssertEqual(phone.last["type"] as? String, "commit.undo", "刚上屏又退格，还告诉手机")
        phone.reply(["type": "ack", "seq": phone.lastSeq])
        XCTAssertTrue(engine.onPhone)
        engine.press(.letter("h"))
        clock.advance(0)
        XCTAssertFalse(engine.onPhone)
        XCTAssertEqual(computer.types.prefix(2), ["hello", "seg.start"])
        XCTAssertEqual(computer.last["keys"] as? String, "h")
        XCTAssertFalse(phone.types.suffix(1).contains("seg.start"))
        XCTAssertEqual(computers.count, 1)
        clock.advance(RemoteEngine.switchAfter)
        XCTAssertEqual(computers.count, 1, "不会再换一次")
        XCTAssertEqual(engine.status, .ready)
    }

    func testComputerDropsInTheMiddle() {
        begin()
        login(computer, scheme: "微软")
        clock.advance(RemoteEngine.switchAfter)
        XCTAssertFalse(engine.onPhone)
        type("n", on: computer, shows: [["kind": "pending", "text": "n"]])
        computer.drop()
        engine.press(.letter("i"))
        clock.advance(0.1)
        XCTAssertTrue(engine.onPhone)
        login(phone, scheme: "微软")
        XCTAssertEqual(phone.types.prefix(2), ["hello", "seg.resume"])
        phone.reply(stateMsg(phone.lastSeq, "s1", [["kind": "pending", "text": "n"]]))
        clock.advance(0)
        XCTAssertEqual(phone.last["key"] as? String, "i", "断了以后按的接着发")
        XCTAssertEqual(doc.text, "")
    }

    func testKeepsCallingTheComputer() {
        begin()
        computer.drop("连不上")
        XCTAssertEqual(engine.computerProblem, "连不上")
        XCTAssertEqual(engine.status, .ready, "手机照样能打")
        failAllTries()
        XCTAssertEqual(engine.computerProblem, "连不上", "停了也还说得出为什么")
        engine.networkIsBack()
        computer.drop("连不上")
        failAllTries()
        let n = computers.count
        engine.networkIsBack()
        XCTAssertEqual(computers.count, n + 1, "网络回来了马上试")
        computer.open()
        computer.reply(["type": "hello.err", "seq": 0, "code": "bad_password", "message": "密码不对"])
        XCTAssertTrue(engine.computerProblem.contains("密码不对"))
        run(60)
        XCTAssertEqual(computers.count, n + 1, "密码不对不再试，免得被锁")
        XCTAssertTrue(engine.onPhone)
    }

    /// 刚断了一次以后：隔得越来越久地再试 6 次，就停下
    private func failAllTries(file: StaticString = #filePath, line: UInt = #line) {
        for wait in [0.5, 1, 2, 5, 15, 30] as [TimeInterval] {
            let before = computers.count
            run(wait - 0.25)
            XCTAssertEqual(computers.count, before, "还没到 \(wait) 秒", file: file, line: line)
            run(0.25)
            XCTAssertEqual(computers.count, before + 1, file: file, line: line)
            computer.drop("连不上")
        }
        let n = computers.count
        run(600)
        XCTAssertEqual(computers.count, n, "试够了就停", file: file, line: line)
    }

    /// 点状态点：马上连，连着的时候转圈，没连上写几秒原因，又有 6 次
    func testTappingTheDotCallsAgain() {
        begin()
        computer.drop("连不上")
        failAllTries()
        let n = computers.count
        engine.press(.callComputer)
        XCTAssertEqual(computers.count, n + 1)
        XCTAssertTrue(engine.snapshot.calling)
        XCTAssertEqual(engine.snapshot.freshness, .phone)
        engine.press(.callComputer)
        XCTAssertEqual(computers.count, n + 1, "正在连，再点不算")
        type("n", on: phone, shows: [["kind": "pending", "text": "n"]])
        computer.drop("连不上")
        XCTAssertFalse(engine.snapshot.calling)
        XCTAssertEqual(engine.snapshot.notice, "连不上")
        XCTAssertEqual(engine.snapshot.parts.count, 1, "打着的段不受影响")
        clock.advance(0)
        failAllTries()
        XCTAssertEqual(engine.snapshot.notice, "", "写几秒就没了")
        engine.press(.callComputer)
        login(computer, scheme: "微软")
        XCTAssertFalse(engine.snapshot.calling)
        XCTAssertTrue(engine.onPhone, "打着的段用手机打完")
        engine.press(.cancel)
        phone.reply(["type": "seg.cancelled", "seq": phone.lastSeq, "segId": "s1"])
        clock.advance(RemoteEngine.switchAfter)
        XCTAssertFalse(engine.onPhone)
        let connected = computers.count
        engine.press(.callComputer)
        XCTAssertEqual(computers.count, connected, "连着时点了没事")
        XCTAssertEqual(engine.status, .ready)
    }

    /// 连上过再断，又有 6 次；收起再弹出也是
    func testTriesStartOver() {
        begin()
        computer.drop("连不上")
        run(0.5)
        computer.drop("连不上")
        run(1)
        login(computer, scheme: "微软")
        run(RemoteEngine.switchAfter)
        XCTAssertFalse(engine.onPhone)
        computer.drop()
        clock.advance(0.1)
        login(phone, scheme: "微软")
        computer.drop("连不上")
        failAllTries()
        engine.stop()
        let n = computers.count
        begin()
        XCTAssertEqual(computers.count, n + 1)
        computer.drop("连不上")
        failAllTries()
    }

    func testTappingWithWrongPasswordOrNoComputer() {
        begin()
        let refuse = { [unowned self] in
            computer.open()
            computer.reply(["type": "hello.err", "seq": 0, "code": "bad_password", "message": "密码不对"])
        }
        refuse()
        XCTAssertEqual(engine.snapshot.notice, "", "没点过不打扰")
        engine.press(.callComputer)
        XCTAssertEqual(computers.count, 2)
        refuse()
        XCTAssertTrue(engine.snapshot.notice.contains("密码不对"))
        run(60)
        XCTAssertEqual(computers.count, 2, "点一下只试一次")
        hasComputer = false
        engine.press(.callComputer)
        XCTAssertTrue(engine.snapshot.notice.contains("还没添加电脑"))
        XCTAssertFalse(engine.snapshot.calling)
    }

    /// 手机转换不了：连不上就打不了字，一直试；点状态点不等下一次
    func testKeepsTryingWithoutThePhone() {
        phoneWorks = false
        engine.start()
        for _ in 0..<20 {
            computer.drop("连不上")
            let n = computers.count
            clock.advance(1)
            XCTAssertEqual(computers.count, n + 1)
        }
        computer.drop("连不上")
        let n = computers.count
        engine.press(.callComputer)
        XCTAssertEqual(computers.count, n + 1)
        computer.open()
        computer.reply(["type": "hello.err", "seq": computer.lastSeq, "code": "bad_password", "message": "密码不对"])
        clock.advance(10)
        XCTAssertEqual(computers.count, n + 1)
        engine.press(.callComputer)
        login(computer, scheme: "微软")
        XCTAssertEqual(engine.status, .ready)
    }

    /// 网刚断时：连接不成也不报错，或者连上了不回登录
    func testComputerNeverAnswers() {
        begin()
        computer.open()
        run(Standby.loginWithin)
        XCTAssertTrue(computers[0].closed)
        XCTAssertEqual(engine.computerProblem, "电脑没有回应")
        run(0.5)
        XCTAssertEqual(computers.count, 2)
        engine.networkIsBack()
        XCTAssertTrue(computers[1].closed, "换了网，连到一半的不等了")
        XCTAssertEqual(computers.count, 3)
        login(computer, scheme: "微软")
        XCTAssertFalse(engine.onPhone)
        run(10)
        XCTAssertEqual(computers.count, 3)
        XCTAssertEqual(engine.status, .ready)
    }

    func testWaitingComputerGoesAway() {
        begin()
        engine.press(.symbol("，"))
        login(computer, scheme: "微软")
        computer.drop()
        clock.advance(RemoteEngine.switchAfter)
        XCTAssertTrue(engine.onPhone, "等着的时候断了，不换")
        XCTAssertEqual(engine.status, .ready)
    }

    func testStopClosesBoth() {
        begin()
        engine.stop()
        XCTAssertTrue(phone.closed)
        XCTAssertTrue(computer.closed)
        clock.advance(60)
        XCTAssertEqual(computers.count, 1)
    }

    func testNoComputer() {
        hasComputer = false
        begin()
        clock.advance(10)
        XCTAssertEqual(computers.count, 0)
        XCTAssertEqual(engine.computerProblem, "")
        XCTAssertEqual(engine.snapshot.freshness, .phone)
    }

    func testPhoneBroken() {
        engine.start()
        phoneWorks = false
        phone.drop("手机自己转换出错")
        clock.advance(0.1)
        XCTAssertFalse(engine.onPhone)
        login(computer, scheme: "微软")
        XCTAssertEqual(engine.status, .ready)
        XCTAssertEqual(engine.snapshot.freshness, .latest)
    }

    func testRemoteTypingSwitchesAtOnce() {
        begin()
        type("n", on: phone, shows: [["kind": "pending", "text": "n"]])
        login(computer, scheme: "微软")
        computer.reply(["type": "remote.start", "from": "公司的 Mac"])
        clock.advance(0)
        XCTAssertFalse(engine.onPhone)
        XCTAssertEqual(computer.types.prefix(2), ["hello", "seg.resume"], "打到一半的带过去")
        XCTAssertTrue(engine.snapshot.receiving)
    }

    func testExchange() {
        begin()
        var answer: String?? = nil
        engine.exchange("{\"type\":\"learn.get\",\"part\":0}") { answer = .some($0) }
        XCTAssertEqual(answer, .some(nil), "手机自己转换时没有电脑可问")
        login(computer, scheme: "微软")
        clock.advance(RemoteEngine.switchAfter)
        answer = nil
        engine.exchange("{\"type\":\"learn.get\",\"part\":0}") { answer = .some($0) }
        XCTAssertEqual(computer.last["type"] as? String, "learn.get")
        XCTAssertNil(answer)
        computer.reply(["type": "learn.part", "seq": computer.lastSeq, "parts": 0])
        XCTAssertTrue((answer ?? nil)?.contains("learn.part") ?? false)
        answer = nil
        engine.exchange("{\"type\":\"learn.get\",\"part\":0}") { answer = .some($0) }
        computer.drop()
        XCTAssertEqual(answer, .some(nil), "断了就不等了")
    }
}

final class WordSyncTests: XCTestCase {
    func testOncePerDayAndComputer() {
        var s = WordSync(), calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Tokyo")!
        let noon = Date(timeIntervalSince1970: 1_798_772_400) // 2027-01-01 12:00 东京
        XCTAssertTrue(s.isDue("a", now: noon, calendar: calendar))
        (s.at, s.computer) = (noon, "a")
        XCTAssertFalse(s.isDue("a", now: noon.addingTimeInterval(3600), calendar: calendar))
        XCTAssertTrue(s.isDue("b", now: noon, calendar: calendar), "换了电脑")
        XCTAssertTrue(s.isDue("a", now: noon.addingTimeInterval(12 * 3600), calendar: calendar), "第二天")
    }

    func testSchemesFromTheComputer() throws {
        let store = try tempStore()
        XCTAssertEqual(store.computerConfig, "")
        XCTAssertNil(ComputerConfig(store.computerConfig))
        XCTAssertEqual(ComputerConfig.choices(nil).count, 7)
        store.computerConfig = "{\"type\":\"config\",\"config\":{\"shuangpin\":\"custom\",\"shuangpinLayout\":\"[方案]\\n方案名称 = 我的\\n\"}}"
        let c = try XCTUnwrap(ComputerConfig(store.computerConfig))
        XCTAssertEqual(c.shuangpin, "custom")
        XCTAssertEqual(ComputerConfig.choices(c).last?.name, "我的")
        XCTAssertTrue(ServerSettings().convertsOnPhone, "没动过就是开着")
    }
}
