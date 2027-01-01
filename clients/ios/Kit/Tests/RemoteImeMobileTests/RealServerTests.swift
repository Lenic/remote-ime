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
    private func wait(_ what: String, _ seconds: TimeInterval = 30, until cond: () -> Bool) {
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

    /// 手机自己转换的数据（Engine/build.mjs 做出来的），没做过就跳过
    private func madeFiles() throws -> LocalEngine.Files {
        let made = URL(fileURLWithPath: #filePath).appendingPathComponent("../../../../Keyboard/Local").standardizedFileURL
        func file(_ name: String) -> URL { made.appendingPathComponent(name) }
        let files = LocalEngine.Files(script: file("engine.js"), dict: file("sysdict.db"), model: file("vime.bin"), vocab: file("vime-vocab.json"))
        guard [files.script, files.dict, files.model, files.vocab].allSatisfy({ FileManager.default.fileExists(atPath: $0.path) }) else {
            throw XCTSkip("没做过手机自己转换的数据：node clients/ios/Engine/build.mjs")
        }
        return files
    }

    /// 引擎为了对词库先打开过、放掉又重新打开，整句模型都还用得上
    func testModelAfterReopening() throws {
        let local = LocalEngine(files: try madeFiles())
        local.configure(computer: "", scheme: "flypy")
        let engine = RemoteEngine(transport: { FakeLine() }, password: { nil }, phone: { LocalTransport(local) }, hasComputer: { false })
        let doc = FakeDocument()
        engine.document = doc
        func numbers() -> LocalEngine.Numbers {
            var n: LocalEngine.Numbers?
            local.numbers { n = $0 }
            wait("数字") { n != nil }
            return n!
        }
        var done = false
        local.sync(full: true, request: { $1(nil) }) { _ in done = true }
        wait("只为词库打开") { done }
        XCTAssertNil(numbers().modelMs, "对词库用不着模型")
        for round in 1...3 {
            engine.start()
            wait("第 \(round) 次打开") { engine.status == .ready }
            wait("第 \(round) 次打开模型", 30) { numbers().modelMs != nil }
            let before = numbers().asked
            for c in "jbtmtmqibuco" { engine.press(.letter(String(c))) }
            wait("第 \(round) 次打字") { engine.snapshot.parts.count == 6 && engine.snapshot.waiting.isEmpty }
            wait("第 \(round) 次打开后模型打分") { numbers().asked > before }
            XCTAssertEqual(numbers().problem, "")
            engine.press(.cancel)
            wait("取消") { engine.snapshot.isEmpty }
            engine.stop()
            local.unload()
        }
    }

    /// 手机自己转换时也纠正按偏的键，用的是同一份引擎；换回照按的也行
    func testCorrectsOnPhone() throws {
        let local = LocalEngine(files: try madeFiles())
        local.configure(computer: "", scheme: "mspy")
        let engine = RemoteEngine(transport: { FakeLine() }, password: { nil }, phone: { LocalTransport(local) }, hasComputer: { false })
        let doc = FakeDocument()
        engine.document = doc
        func text() -> String { engine.snapshot.waiting.isEmpty ? engine.snapshot.parts.map(\.text).joined() : "" }
        engine.start()
        wait("打开") { engine.status == .ready }
        let layout = KeyLayout(width: 390, globe: false)
        /// 想按 want，手指往右偏了 off 个键宽（负的往左）
        func tap(_ want: String, _ off: CGFloat = 0) {
            let f = layout.keys.first { $0.kind == .letter(want) }!.frame
            let p = CGPoint(x: f.midX + off * (f.width + 6), y: f.midY), i = layout.nearest(p)
            guard case let .letter(pressed) = layout.keys[i].kind else { return XCTFail("\(want) 按到了别的键上") }
            engine.press(.letter(pressed, also: layout.also(p, pressed: i)))
        }
        tap("k"); tap("e", -0.9); tap("y"); tap("i")
        wait("kwyi") { text() == "可以" }
        XCTAssertEqual(engine.snapshot.changes.first?.text.hasPrefix("可以→"), true)
        engine.press(.change(0, engine.snapshot.changes[0].text))
        wait("换回照按的") { text() != "可以" && !text().isEmpty }
        engine.press(.cancel)
        wait("取消") { engine.snapshot.isEmpty }
        tap("x"); tap(";", -0.7)
        wait("xl") { text() == "行" }
        engine.press(.cancel)
        wait("取消") { engine.snapshot.isEmpty }
        // 长句子：每个键都偏一点，看一个字要多久
        engine.resetRoundTrips()
        for c in "womfxmzlxdykyixxifhkdeuiqkyijnjijiuywfuideshihodejieguo" { tap(String(c), 0.3) }
        wait("长句子") { engine.snapshot.waiting.isEmpty && engine.snapshot.parts.count > 20 }
        if let c = engine.phoneTrips.summary.chars { print("手机的引擎在 Mac 上，打完一个字：中位 \(c.medianMs)，95% \(c.p95Ms)，最慢 \(c.maxMs) 毫秒") }
        engine.press(.cancel)
        engine.stop()
        local.unload()
    }

    /// 手机自己的引擎（Engine/build.mjs 做出来的）先打，后台连上电脑换过去，再对词库；断了换回来接着打。没做过就跳过。
    func testPhoneThenComputer() throws {
        let server = try TestServer.fromEnvironment()
        let files = try madeFiles()
        let words = FileManager.default.temporaryDirectory.appendingPathComponent("words-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: words, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: words) }
        let computer = Computer(address: server.address, fingerprint: server.fingerprint), url = try XCTUnwrap(computer.url)
        var link: Transport?, reachable = false, unsent = false, config = ""
        let local = LocalEngine(files: files, words: words)
        local.onUnsent = { unsent = $0 }
        local.configure(computer: "", scheme: "flypy")
        let engine = RemoteEngine(transport: {
            let t = reachable ? computer.transport(url, .urlSession) : Computer(address: "", fingerprint: "AB").transport(URL(string: "wss://127.0.0.1:1")!, .urlSession)
            link = t
            return t
        }, password: { server.password }, device: { RemoteDevice(id: "3F2504E0-4F89-41D3-9A0C-0305E82C3301", name: "自己转换的手机", fallback: "") },
        phone: { local.isBroken ? nil : LocalTransport(local) })
        engine.onComputerConfig = { config = $0 }
        let doc = FakeDocument()
        engine.document = doc
        func type(_ s: String) { for c in s { engine.press(.letter(String(c))) } }
        func shows(_ text: String) -> Bool { engine.snapshot.parts.map(\.text).joined() == text && engine.snapshot.waiting.isEmpty }
        func sync(_ full: Bool) -> String? {
            var result: String??
            local.sync(full: full, request: { engine.exchange($0, $1) }) { result = .some($0) }
            wait("对词库") { result != nil }
            return result ?? "没有回音"
        }

        engine.start()
        wait("手机的引擎") { engine.status == .ready }
        XCTAssertTrue(engine.onPhone)
        XCTAssertEqual(engine.snapshot.scheme, "小鹤", "没连上时另选的方案")
        type("nihc") // 小鹤的 hao 是 hc，微软是 hk
        wait("小鹤的你好") { shows("你好") }
        XCTAssertEqual(engine.snapshot.freshness, .phone)
        engine.press(.commit)
        wait("上屏") { doc.text == "你好" }
        wait("记下学了") { unsent }
        XCTAssertNotNil(sync(true), "没连着电脑，对不成")
        XCTAssertTrue(unsent)
        wait("说了为什么没连上电脑") { !engine.computerProblem.isEmpty }

        reachable = true
        engine.networkIsBack()
        type("ni")
        wait("正在打") { shows("你") }
        RunLoop.main.run(until: Date().addingTimeInterval(1.5))
        XCTAssertTrue(engine.onPhone, "正在打的时候不换")
        engine.press(.commit)
        wait("换到电脑") { !engine.onPhone && engine.status == .ready }
        XCTAssertEqual(engine.snapshot.freshness, .latest)
        XCTAssertEqual(engine.snapshot.scheme, "微软")
        XCTAssertFalse(config.isEmpty)
        local.configure(computer: config, scheme: "")
        XCTAssertNil(sync(true))
        wait("交过了") { !unsent }
        XCTAssertNil(sync(true), "没有变化，再对一次也行")
        local.unload()

        // 打到一半断了：换到手机接着打，照电脑的方案
        type("nih")
        wait("你h") { engine.snapshot.parts.count == 2 && engine.snapshot.waiting.isEmpty }
        reachable = false
        link?.onClose?("测试断线")
        type("k")
        wait("断了接着打") { engine.onPhone && shows("你好") }
        engine.press(.commit)
        wait("接着上屏") { doc.text == "你好你你好" }
        XCTAssertEqual(doc.text, "你好你你好")
        engine.stop()
        local.unload()
        var n = LocalEngine.Numbers()
        local.numbers { n = $0 }
        wait("数字") { n.engineMs > 0 }
        XCTAssertEqual(n.problem, "")
    }
}

/// 连不上的电脑
private final class FakeLine: Transport {
    var onOpen: (() -> Void)?
    var onText: ((String) -> Void)?
    var onClose: ((String) -> Void)?
    func connect() {}
    func send(_ text: String) {}
    func close() {}
}
