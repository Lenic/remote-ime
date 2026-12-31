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

    private func setup(_ kind: NetworkKind, _ server: TestServer) throws -> (ServerSetup, SharedStore) {
        let store = try tempStore()
        var s = ServerSettings()
        s.network = kind
        try store.save(s)
        let setup = ServerSetup(store: store, passwords: MemoryPassword(), defaultName: "测试")
        setup.address = server.address
        setup.password = server.password
        return (setup, store)
    }

    private func settled(_ setup: ServerSetup) -> Bool { if case .working = setup.step { return false } else { return true } }

    func testCheckFingerprintThenLogin() throws {
        let server = try TestServer.fromEnvironment()
        for kind in NetworkKind.allCases {
            let (setup, store) = try setup(kind, server)
            setup.connect()
            wait("\(kind) 取证书") { settled(setup) }
            XCTAssertEqual(setup.step, .confirm(fingerprint: server.fingerprint, changed: false), "\(kind)")
            XCTAssertNil(store.settings.fingerprint, "没点“一样”以前不算认过")
            setup.accept()
            wait("\(kind) 登录") { settled(setup) }
            guard case .connected = setup.step else { return XCTFail("\(kind)：\(setup.step)") }
            XCTAssertEqual(store.settings.fingerprint, server.fingerprint)
            XCTAssertEqual(store.settings.deviceName, "测试")

            // 认过以后证书变了：不登录，重新让人核对
            var s = store.settings
            s.fingerprint = String(server.fingerprint.reversed())
            try store.save(s)
            setup.connect()
            wait("\(kind) 指纹变了") { if case .confirm = setup.step { return true } else { return false } }
            XCTAssertEqual(setup.step, .confirm(fingerprint: server.fingerprint, changed: true), "\(kind)")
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
            var s = ServerSettings()
            s.address = server.address
            s.fingerprint = server.fingerprint
            s.network = kind
            let url = try XCTUnwrap(s.url)
            let engine = RemoteEngine(transport: { s.transport(url) }, password: { server.password })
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
