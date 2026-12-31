// 连真的服务端的加密端口（小样本数据），两套网络接口都试：取指纹、核对、登录、打字上屏。
// tools/test/ios.test.ts 起服务端，用环境变量把地址、密码、指纹交过来；没有时跳过。
// 双拼键：我 wo、喜 xi、欢 hr、你 ni、好 hk（server/test/net/fixtures.ts）。

import RemoteImeCore
import XCTest
@testable import RemoteImeMobile

struct TestServer {
    let address: String, password: String, fingerprint: String

    static func fromEnvironment() throws -> TestServer {
        let env = ProcessInfo.processInfo.environment
        guard let url = env["REMOTE_IME_TEST_WSS"], let pw = env["REMOTE_IME_TEST_PASSWORD"], let f = env["REMOTE_IME_TEST_FINGERPRINT"] else {
            throw XCTSkip("没有 REMOTE_IME_TEST_WSS 等环境变量")
        }
        return TestServer(address: url, password: pw, fingerprint: f)
    }
}

final class RealServerTests: XCTestCase {
    private func wait(_ what: String, _ seconds: TimeInterval = 8, until cond: () -> Bool) {
        let end = Date().addingTimeInterval(seconds)
        while !cond() && Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.005)) }
        XCTAssertTrue(cond(), "等不到：\(what)")
    }

    private func settled(_ form: ComputerForm) -> Bool { !form.isWorking }

    func testComputers() throws {
        let server = try TestServer.fromEnvironment()
        for kind in NetworkKind.allCases {
            let store = try tempStore(), passwords = MemoryPassword()
            var s = ServerSettings()
            s.network = kind
            try store.save(s)
            let computers = Computers(store: store, passwords: passwords)

            // 添加：先核对指纹，密码不对的不进列表
            let form = ComputerForm(computers)
            form.address = server.address
            form.password = "wrong-password"
            form.connect()
            wait("\(kind) 取证书") { settled(form) }
            XCTAssertEqual(form.step, .confirm(fingerprint: server.fingerprint, changed: false), "\(kind)")
            form.accept()
            wait("\(kind) 密码不对") { settled(form) }
            guard case .failed = form.step else { return XCTFail("\(kind)：\(form.step)") }
            XCTAssertEqual(store.settings.computers, [], "没连上的不记")
            XCTAssertEqual(passwords.all, [:])
            form.password = server.password
            form.connect()
            wait("\(kind) 取证书") { settled(form) }
            form.accept()
            wait("\(kind) 登录") { settled(form) }
            XCTAssertEqual(form.step, .done)
            let added = try XCTUnwrap(store.settings.computer)
            XCTAssertEqual(added.fingerprint, server.fingerprint)
            XCTAssertFalse(added.name.isEmpty, "电脑自己报的名字")
            XCTAssertEqual(passwords.password(for: added.id), server.password)
            guard case .connected = computers.status else { return XCTFail("\(kind)：\(computers.status)") }

            // 再添加同一台，换个写法的地址：认得出，不用再核对，不多一行，起的名字还在
            computers.rename(added.id, "公司的 Mac")
            let again = ComputerForm(computers)
            again.address = server.address + "/web/settings.html"
            again.password = server.password
            again.connect()
            wait("\(kind) 再加一次") { settled(again) }
            XCTAssertEqual(again.step, .done)
            XCTAssertEqual(store.settings.computers.count, 1)
            XCTAssertEqual(store.settings.computer?.title, "公司的 Mac")
            XCTAssertEqual(store.settings.computer?.address, again.address)

            // 家里那台的地址上现在是公司的 Mac：不发密码，也不能把它改成那台
            s = store.settings
            s.computers.append(Computer(id: "home", name: "家里的 Mac", address: server.address, fingerprint: "AB"))
            try store.save(s)
            passwords.save(server.password, for: "home")
            let two = Computers(store: store, passwords: passwords)
            two.select("home")
            wait("\(kind) 指纹不对") { two.status != .working }
            guard case let .failed(why) = two.status else { return XCTFail("\(kind)：\(two.status)") }
            XCTAssertTrue(why.contains("没有发密码"), why)
            XCTAssertEqual(store.settings.current, "home", "连不上也算切了")
            let wrong = ComputerForm(two, editing: s.computers[1])
            wrong.connect()
            wait("\(kind) 是另一台") { settled(wrong) }
            guard case let .failed(other) = wrong.step else { return XCTFail("\(kind)：\(wrong.step)") }
            XCTAssertTrue(other.contains("公司的 Mac"), other)
            two.select(added.id)
            wait("\(kind) 切回来") { if case .connected = two.status { return true } else { return false } }

            // 证书换了：重新核对，核对完还是那一行
            s = store.settings
            s.computers = [Computer(id: "home", address: server.address, fingerprint: "AB")]
            s.current = "home"
            try store.save(s)
            let changed = Computers(store: store, passwords: passwords)
            let edit = ComputerForm(changed, editing: changed.list[0])
            XCTAssertEqual(edit.password, server.password)
            edit.connect()
            wait("\(kind) 指纹变了") { settled(edit) }
            XCTAssertEqual(edit.step, .confirm(fingerprint: server.fingerprint, changed: true), "\(kind)")
            edit.accept()
            wait("\(kind) 重新认") { settled(edit) }
            XCTAssertEqual(edit.step, .done)
            XCTAssertEqual(store.settings.computers.map(\.id), ["home"])
            XCTAssertEqual(store.settings.computer?.fingerprint, server.fingerprint)
            XCTAssertEqual(store.settings.computer?.name, added.name, "没起过名字的填上")
        }
    }

    /// 电脑那边由 tools/test/ios.test.ts 扮演网页：看到名字是“测试手机”开头的新设备，就选它、按几个键、离开
    func testReceiving() throws {
        let server = try TestServer.fromEnvironment()
        for kind in NetworkKind.allCases {
            let computer = Computer(address: server.address, fingerprint: server.fingerprint)
            let url = try XCTUnwrap(computer.url)
            let device = RemoteDevice(id: UUID().uuidString, name: "测试手机 \(kind)", fallback: "")
            let engine = RemoteEngine(transport: { computer.transport(url, kind) }, password: { server.password }, device: { device })
            let doc = FakeDocument()
            engine.document = doc
            var hidden = false
            engine.onChange = { [unowned engine] in hidden = hidden || engine.snapshot.keysHidden }
            engine.start()
            wait("\(kind) 离开后上屏") { doc.text == "你好\na我" }
            XCTAssertEqual(doc.text, "你好\na我")
            XCTAssertTrue(hidden, "接收时按键收起来")
            wait("\(kind) 按键回来") { !engine.snapshot.receiving }
            engine.stop()
        }
    }

    func testNobodyListening() throws {
        for kind in NetworkKind.allCases {
            var result: Result<String, ProbeError>?
            let probe = CertificateProbe()
            probe.run(URL(string: "wss://127.0.0.1:1/")!, kind: kind) { result = $0 }
            wait("\(kind) 连不上") { result != nil }
            guard case let .failure(e)? = result else { return XCTFail("\(kind)") }
            XCTAssertTrue(e.message.contains("服务端没在跑"), "\(kind)：\(e.message)")
        }
    }

    func testTyping() throws {
        let server = try TestServer.fromEnvironment()
        for kind in NetworkKind.allCases {
            let computer = Computer(address: server.address, fingerprint: server.fingerprint)
            let url = try XCTUnwrap(computer.url)
            let engine = RemoteEngine(transport: { computer.transport(url, kind) }, password: { server.password })
            let doc = FakeDocument()
            engine.document = doc
            engine.start()
            for c in "nihk" { engine.press(.letter(String(c))) } // 还没连上就按
            XCTAssertEqual(engine.snapshot.waiting, "nihk")
            func shows(_ text: String) -> Bool { engine.snapshot.parts.map(\.text).joined() == text && engine.snapshot.waiting.isEmpty }
            wait("\(kind) 你好") { shows("你好") }
            XCTAssertEqual(engine.semicolonKey, true, "默认的微软双拼要分号键")
            engine.press(.move(-5)) // 按住空格滑：到段首停住，再滑回段尾
            wait("\(kind) 段首") { engine.snapshot.cursor == 0 && engine.snapshot.freshness == .latest }
            engine.press(.move(5))
            wait("\(kind) 段尾") { engine.snapshot.cursor == 2 && !engine.snapshot.picking }
            for _ in 0..<2 {
                engine.press(.space) // 段尾第一次留一个空格，第二次上屏
                wait("\(kind) 空格") { shows("你好 ") || engine.snapshot.isEmpty }
            }
            wait("\(kind) 上屏") { doc.text == "你好" }
            let summary = engine.roundTrips.summary
            XCTAssertGreaterThanOrEqual(summary.count, 6)
            XCTAssertNotNil(summary.server, "服务端说了自己算了多久")
            // 收起来再弹出来，接着打
            engine.press(.letter("w"))
            wait("\(kind) w") { shows("w") }
            engine.stop()
            engine.start()
            for c in "oxihr" { engine.press(.letter(String(c))) }
            wait("\(kind) 我喜欢") { shows("我喜欢") }
            engine.press(.commit)
            wait("\(kind) 上屏") { doc.text == "你好我喜欢" }
            // 键还在路上就断开重连：一个不丢，也不重复。开着唤醒的小包一起跑
            engine.keepAwake = true
            for c in "wo" { engine.press(.letter(String(c))) }
            engine.stop()
            engine.start()
            for c in "xi" { engine.press(.letter(String(c))) }
            engine.start()
            for c in "hr" { engine.press(.letter(String(c))) }
            wait("\(kind) 断开重连后的我喜欢") { shows("我喜欢") }
            XCTAssertEqual(engine.snapshot.freshness, .latest)
            engine.press(.cancel)
            wait("\(kind) 取消") { engine.snapshot.isEmpty }
            print("\(kind)：连上 \(Int(engine.connectTime! * 1000)) 毫秒，按键一半在 \(String(format: "%.1f", summary.total.medianMs)) 毫秒以内")
            engine.stop()
        }
    }
}
