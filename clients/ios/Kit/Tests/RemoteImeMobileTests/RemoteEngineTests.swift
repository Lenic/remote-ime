// 远程引擎：没连上时按的键先排着、不当英文放出去；连上按顺序发；没有段时的键直接进输入框。

import RemoteImeCore
import RemoteImeTesting
import XCTest
@testable import RemoteImeMobile

final class FakeDocument: TextDocument {
    var text = ""
    func insert(_ s: String) { text += s }
    func deleteBackward() { _ = text.popLast() }
    var before: String? { text }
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
        }, password: { "pw" }, scheduler: clock)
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
        XCTAssertEqual(engine.snapshot.waiting, "")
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

    func testStillWaitsWhenTheFirstTryFails() {
        type("n")
        server.drop("连不上")
        XCTAssertEqual(engine.status, .unavailable("连不上，0.5 秒后重连"))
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
        type("n")
        XCTAssertEqual(doc.text, "")
    }
}
