// 连真的服务端（小样本数据）：tools/test/macos.test.ts 起服务端，再用环境变量把地址和密码交给 swift test。
// 没有这两个环境变量时跳过。双拼键：我 wo、喜 xi、欢 hr、你 ni、好 hk（server/test/net/fixtures.ts）。

import XCTest
@testable import RemoteImeCore

final class E2ETests: XCTestCase {
    var client: ImeClient!
    var owner: FakeOwner!
    var transport: WebSocketTransport?

    /// 转主线程的事件循环，直到条件成立（最多 seconds 秒）。
    func wait(_ what: String, _ seconds: TimeInterval = 5, until cond: () -> Bool) {
        let end = Date().addingTimeInterval(seconds)
        while !cond() && Date() < end {
            RunLoop.main.run(until: Date().addingTimeInterval(0.01))
        }
        XCTAssertTrue(cond(), "等不到：\(what)")
    }

    func press(_ keys: String) {
        for k in keys.split(separator: " ") {
            let names = k.count > 1 && (k.contains("-") || k.uppercased() == k) ? [String(k)] : k.map(String.init)
            for n in names { _ = client.handle(key(n), owner: owner) }
        }
        wait("处理完 \(keys)") { client.idle }
    }

    /// 停一下再按数字：是看着候选按的，不是接着打字。
    func pause() {
        XCTAssertNotNil(owner.bar)
        RunLoop.main.run(until: Date().addingTimeInterval(FastDigit.limit + 0.05))
    }

    /// 段里粘贴：全文留着，太长的缩着画，断线重连后还在，上屏的是全文
    func testPasteAgainstRealServer() throws {
        let env = ProcessInfo.processInfo.environment
        guard let url = env["REMOTE_IME_TEST_URL"].flatMap(URL.init(string:)), let pw = env["REMOTE_IME_TEST_PASSWORD"] else {
            throw XCTSkip("没有 REMOTE_IME_TEST_URL / REMOTE_IME_TEST_PASSWORD")
        }
        var options = ImeClient.Options()
        options.reconnectDelays = [0.3]
        let text = "开头。\n" + String(repeating: "中", count: Clip.maxChars - 10) + "\n结尾。"
        client = ImeClient(transport: { [unowned self] in
            let t = WebSocketTransport(url: url)
            self.transport = t
            return t
        }, password: { pw }, clipboard: { done in DispatchQueue.main.async { done(.text(text)) } }, options: options)
        owner = FakeOwner()
        client.reconnect()
        wait("连上") { client.link == .online }
        press("n i C-v")
        XCTAssertEqual(client.segmentState?.units.map(\.kind), ["hanzi", "paste"], "有句号也没提交")
        XCTAssertEqual(owner.marked, "你[开头。⏎中...中⏎结尾。]")
        transport?.dropForTesting()
        wait("断开") { client.link == .offline }
        wait("重连", 5) { client.link == .online && client.idle }
        press("h k M-b M-b DEL")
        XCTAssertEqual(owner.shown, text + "好", "一次跳过整块，删的是它左边的“你”")
        press("RET")
        XCTAssertEqual(owner.doc, text + "好")
    }

    func testAgainstRealServer() throws {
        let env = ProcessInfo.processInfo.environment
        guard let url = env["REMOTE_IME_TEST_URL"].flatMap(URL.init(string:)), let pw = env["REMOTE_IME_TEST_PASSWORD"] else {
            throw XCTSkip("没有 REMOTE_IME_TEST_URL / REMOTE_IME_TEST_PASSWORD")
        }
        var options = ImeClient.Options()
        options.reconnectDelays = [0.3]
        client = ImeClient(transport: { [unowned self] in
            let t = WebSocketTransport(url: url)
            self.transport = t
            return t
        }, password: { pw }, options: options)
        owner = FakeOwner()
        client.reconnect()
        wait("连上") { client.link == .online }

        // 打字、上屏
        press("w o x i h r")
        XCTAssertEqual(owner.shown, "我喜欢")
        // 应用里画的段带词间分隔符
        XCTAssertEqual(owner.marked?.replacingOccurrences(of: "ˌ", with: ""), "我喜欢")
        press("RET")
        XCTAssertEqual(owner.doc, "我喜欢")
        XCTAssertFalse(client.hasSegment)

        // 连按两次 C-g 取消整段
        press("n i h k")
        XCTAssertEqual(owner.shown, "你好")
        press("C-g C-g")
        XCTAssertFalse(client.hasSegment)
        XCTAssertNil(owner.shown)
        XCTAssertEqual(owner.doc, "我喜欢")

        // 断线重连后接着编辑
        press("n i")
        XCTAssertEqual(owner.shown, "你")
        transport?.dropForTesting()
        wait("断开") { client.link == .offline }
        XCTAssertTrue(client.hasSegment)
        wait("重连", 5) { client.link == .online && client.idle }
        press("h k")
        XCTAssertEqual(owner.shown, "你好")
        press("SPC") // 段尾第一个空格留在段里，第二个才提交
        XCTAssertEqual(owner.shown, "你好 ")
        press("SPC")
        XCTAssertEqual(owner.doc, "我喜欢你好")

        // 断线时回车按显示的上屏
        press("w o x")
        XCTAssertEqual(owner.shown, "我x")
        transport?.dropForTesting()
        wait("断开") { client.link == .offline }
        press("RET")
        XCTAssertEqual(owner.doc, "我喜欢你好我x")
        wait("重连") { client.link == .online && client.idle }

        // 失去焦点：马上按显示的上屏，服务端那边也提交
        press("n i h k")
        client.commitComposition(owner: owner)
        XCTAssertEqual(owner.doc, "我喜欢你好我x你好")
        wait("提交完") { client.idle }
        XCTAssertFalse(client.hasSegment)

        // 英文段
        press("`")
        XCTAssertEqual(owner.marked, "`")
        press("A b")
        press("SPC SPC")
        XCTAssertEqual(owner.doc, "我喜欢你好我x你好Ab")

        // 段尾空格后打英文，单按 Shift 把光标左边的字母和一个英文标点转成中文，再按还原
        press("w o SPC o k , n i h k")
        client.toggleLang()
        wait("转换") { client.idle }
        XCTAssertEqual(owner.shown, "我 ok，你好")
        client.toggleLang()
        wait("还原") { client.idle }
        XCTAssertEqual(owner.shown, "我 ok,nihk")
        XCTAssertEqual(client.shownLang, .zh)
        press("M-b") // 按词左移
        XCTAssertEqual(client.segmentState?.cursor, 2)
        press("C-g C-g")

        // 段尾空格切成英文后，M-b 回到中文里：又是中文，数字键选候选；M-j 切成英文后数字原样输入
        press("w o x i h r SPC")
        XCTAssertEqual(client.shownLang, .en)
        press("M-b")
        XCTAssertEqual(client.shownLang, .zh)
        XCTAssertNotNil(client.segmentState?.candidates)
        press("1")
        XCTAssertNotNil(client.segmentState?.units[1].lockId)
        XCTAssertEqual(client.segmentState?.units.count, 4)
        press("M-b M-j")
        XCTAssertEqual(client.shownLang, .en)
        XCTAssertNil(client.segmentState?.candidates)
        press("2")
        XCTAssertEqual(client.segmentState?.units.count, 5)
        press("C-g C-g")

        // 段尾的中文候选：默认不高亮，数字选（往后猜的词把没打的音节补上），C-g 撤回，再打数字就是数字
        press("n i")
        XCTAssertEqual(client.segmentState?.candidates?.highlight, -1)
        XCTAssertEqual(client.segmentState?.candidates?.items.first?.text, "你好")
        XCTAssertEqual(owner.bar?.first, "你好")
        pause()
        press("1")
        XCTAssertEqual(owner.shown, "你好")
        XCTAssertNil(client.segmentState?.candidates)
        press("C-g 1")
        XCTAssertEqual(client.segmentState?.units.map(\.text), ["你", "1"])
        press("C-g C-g")
        XCTAssertFalse(client.hasSegment)

        // 可能转错的词写在候选下面：按数字或 Tab 改上去、改回来，刚改过一处的接着按不用等
        press("n i h k x i")
        XCTAssertEqual(client.segmentState?.changes?.prefix(2), [ChangeHint(digit: 6, text: "喜→西"), ChangeHint(digit: 7, text: "喜→系")])
        pause()
        press("7")
        XCTAssertEqual(owner.shown, "你好系")
        press("6")
        XCTAssertEqual(owner.shown, "你好西")
        press("TAB")
        XCTAssertEqual(owner.shown, "你好喜")
        press("C-g C-g")
        XCTAssertFalse(client.hasSegment)

        // Tab：没有改法时不起作用；打英文时选第一个补全
        press("w o x i h r TAB")
        XCTAssertEqual(owner.shown, "我喜欢")
        press("SPC w i TAB")
        XCTAssertEqual(owner.shown, "我喜欢 window")
        press("C-g C-g")
        XCTAssertFalse(client.hasSegment)

        // C-f C-b 按字、M-f M-b 按词；M-d 删右边一个词，C-k 删到段尾
        press("w o x i h r n i h k M-b M-b M-f C-b")
        XCTAssertEqual(client.segmentState?.cursor, 2)
        press("C-f C-n")
        XCTAssertEqual(client.segmentState?.candidates?.highlight, 1)
        press("M-b M-d")
        XCTAssertEqual(owner.shown, "我你好")
        press("C-k")
        XCTAssertEqual(owner.shown, "我")
        press("C-g C-g")
        XCTAssertFalse(client.hasSegment)

        // emoji 候选在这一页最后：按数字换成 emoji，C-g 换回去
        press("n i h k t m q i")
        let items = client.segmentState?.candidates?.items ?? []
        XCTAssertEqual(items.last?.text, "🌈")
        pause()
        press("\(items.count)")
        XCTAssertEqual(owner.shown, "🌈")
        press("C-g")
        XCTAssertEqual(client.segmentState?.units.map(\.text), ["你", "好", "天", "气"])
        press("C-g C-g")
        XCTAssertFalse(client.hasSegment)

        // 英文候选：数字选，空格是空格，收起候选的 C-g 不算连按
        press("` g i t")
        XCTAssertEqual(client.segmentState?.candidates?.items.map(\.text), ["GitHub", "GitLab", "GitHub Actions"])
        XCTAssertEqual(client.segmentState?.candidates?.highlight, -1)
        press("SPC g i t")
        pause()
        press("2")
        XCTAssertEqual(owner.shown, "git GitLab")
        press("SPC g i")
        pause()
        press("C-g 3")
        XCTAssertEqual(owner.shown, "git GitLab gi3")
        // 连着打：数字就是数字
        press("SPC g i t 1")
        XCTAssertEqual(owner.shown, "git GitLab gi3 git1")
        press("C-g C-g")
        XCTAssertFalse(client.hasSegment)

        // 段中间：移过去是选词，打字是输入，空格就是空格
        press("n i h k C-a")
        XCTAssertEqual(client.segmentState?.candidates?.highlight, 0)
        press("x i")
        XCTAssertEqual(client.segmentState?.candidates?.highlight, -1)
        press("SPC")
        XCTAssertEqual(client.segmentState?.units.map(\.text), ["喜", " ", "你", "好"])
        press("C-g C-g")
        XCTAssertFalse(client.hasSegment)
        client.stop()
    }
}
