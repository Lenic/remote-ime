import RemoteImeTesting
import XCTest
@testable import RemoteImeCore

final class KeyNameTests: XCTestCase {
    func name(_ i: KeyInput, _ meta: MetaKey = .option) -> String? {
        KeyName.describe(i, meta: meta)?.name
    }

    func testPlainCharacters() {
        XCTAssertEqual(name(KeyInput(keyCode: 45, characters: "n", mods: [])), "n")
        XCTAssertEqual(KeyName.describe(KeyInput(keyCode: 45, characters: "n", mods: []), meta: .option)?.printable, "n")
        // 大写字母：S- 加小写，名字写成大写字母本身
        let a = KeyName.describe(KeyInput(keyCode: 0, characters: "A", mods: [.shift]), meta: .option)!
        XCTAssertEqual(a.name, "A")
        XCTAssertEqual(a.printable, "A")
        XCTAssertTrue(a.matches("A"))
        XCTAssertTrue(a.matches("S-a"))
        // Shift 打出的符号就是符号本身
        let bang = KeyName.describe(KeyInput(keyCode: 18, characters: "!", mods: [.shift]), meta: .option)!
        XCTAssertEqual(bang.name, "!")
        XCTAssertTrue(bang.matches("!"))
        // 别的键盘布局给的字符照用
        XCTAssertEqual(name(KeyInput(keyCode: 43, characters: "，", mods: [])), "，")
    }

    func testSpecialKeys() {
        XCTAssertEqual(name(key("RET")), "RET")
        XCTAssertEqual(name(KeyInput(keyCode: 76, characters: "\u{3}", mods: [])), "RET")
        XCTAssertEqual(name(key("SPC")), "SPC")
        XCTAssertEqual(KeyName.describe(key("SPC"), meta: .option)?.printable, " ")
        XCTAssertEqual(name(key("DEL")), "DEL")
        XCTAssertEqual(name(key("<escape>")), "<escape>")
        XCTAssertEqual(name(key("<left>")), "<left>")
        XCTAssertEqual(name(KeyInput(keyCode: 121, characters: "\u{F72D}", mods: [])), "<next>")
        XCTAssertEqual(name(KeyInput(keyCode: 116, characters: "\u{F72C}", mods: [])), "<prior>")
        XCTAssertEqual(name(KeyInput(keyCode: 117, characters: "\u{F728}", mods: [.shift])), "S-<delete>")
        XCTAssertNil(KeyName.describe(key("<left>"), meta: .option)?.printable)
    }

    func testMetaIsOptionByKeyCode() {
        // ⌥F 打出的是 ƒ，按键码认
        XCTAssertEqual(name(KeyInput(keyCode: 3, characters: "ƒ", mods: [.option])), "M-f")
        // ⌥N 是死键（˜），也按键码认
        XCTAssertEqual(name(KeyInput(keyCode: 45, characters: "˜", mods: [.option])), "M-n")
        XCTAssertEqual(name(KeyInput(keyCode: 45, characters: "", mods: [.option])), "M-n")
        // ⌥⇧D
        let d = KeyName.describe(KeyInput(keyCode: 2, characters: "Î", mods: [.option, .shift]), meta: .option)!
        XCTAssertEqual(d.name, "M-S-d")
        XCTAssertTrue(d.matches("M-S-d"))
        XCTAssertTrue(d.matches("M-D"))
        XCTAssertNil(d.printable)
        // M- 是 ⌥ 时 ⌘ 写成 s-，不在键位表里
        XCTAssertEqual(name(KeyInput(keyCode: 3, characters: "f", mods: [.command])), "s-f")
    }

    func testMetaIsCommand() {
        XCTAssertEqual(name(KeyInput(keyCode: 3, characters: "f", mods: [.command]), .command), "M-f")
        XCTAssertEqual(name(KeyInput(keyCode: 3, characters: "ƒ", mods: [.option]), .command), "A-f")
    }

    func testControl() {
        XCTAssertEqual(name(KeyInput(keyCode: 5, characters: "\u{7}", mods: [.control])), "C-g")
        XCTAssertEqual(name(KeyInput(keyCode: 0, characters: "\u{1}", mods: [.control])), "C-a")
        XCTAssertTrue(KeyName.describe(KeyInput(keyCode: 0, characters: "\u{1}", mods: [.control]), meta: .option)!.matches("C-a"))
        // 认不出的键：功能键、死键没有字符
        XCTAssertNil(name(KeyInput(keyCode: 122, characters: "\u{F704}", mods: [])))
        XCTAssertNil(name(KeyInput(keyCode: 45, characters: "", mods: [])))
    }

    func testParse() {
        XCTAssertEqual(KeyName.parse("M-S-d").mods, ["M", "S"])
        XCTAssertEqual(KeyName.parse("M-S-d").base, "d")
        XCTAssertEqual(KeyName.parse("M-D").mods, ["M", "S"])
        XCTAssertEqual(KeyName.parse("SPC").base, "SPC")
        XCTAssertEqual(KeyName.parse("SPC").mods, [])
        XCTAssertEqual(KeyName.parse("S-<delete>").base, "<delete>")
        XCTAssertEqual(KeyName.parse("C-g").mods, ["C"])
        XCTAssertEqual(KeyName.parse("<left>").base, "<left>")
    }
}

final class DisplayTests: XCTestCase {
    func testRunsAndCursor() {
        let units = [
            Unit(kind: "hanzi", text: "张", keys: "vh", lockId: 1, lockStart: true),
            Unit(kind: "hanzi", text: "三", keys: "sj", lockId: 1),
            Unit(kind: "hanzi", text: "丰", keys: "fg", lockId: 2, lockStart: true, sep: true),
            Unit(kind: "hanzi", text: "好", keys: "hk", sep: true),
            Unit(kind: "pending", text: "n"),
        ]
        let m = Display.marked(SegmentState(units: units, cursor: 2, text: "张三丰好n"), config: Config(), style: .thick)
        XCTAssertEqual(m.text, "张三ˌ丰ˌ好n")
        // 光标在“丰”前面，画在分隔符右边
        XCTAssertEqual(m.cursor, 3)
        XCTAssertEqual(m.runs.map { [$0.location, $0.length] }, [[0, 2], [2, 1], [3, 1], [4, 3]])
        XCTAssertEqual(m.runs.map(\.locked), [true, false, true, false])
        XCTAssertEqual(m.runs.map(\.underline), [.thick, .thin, .thick, .thin])
        XCTAssertTrue(m.clauses)
    }

    let lockedUnits = [
        Unit(kind: "hanzi", text: "张", keys: "vh", lockId: 1, lockStart: true),
        Unit(kind: "hanzi", text: "三", keys: "sj", lockId: 1),
        Unit(kind: "hanzi", text: "丰", keys: "fg", lockId: 2, lockStart: true, sep: true),
        Unit(kind: "hanzi", text: "好", keys: "hk", sep: true),
        Unit(kind: "pending", text: "n"),
    ]

    /// 默认画法：整段一条细线、不分节（段里有粗线或分了节，应用就不画光标），锁定的词用‹›括起来。
    func testBracketsIsDefault() {
        XCTAssertEqual(LockStyle.default, .brackets)
        func m(_ cursor: Int) -> MarkedText {
            Display.marked(SegmentState(units: lockedUnits, cursor: cursor, text: "张三丰好n"), config: Config())
        }
        XCTAssertEqual(m(2).text, "‹张三›‹丰›好n", "挨着锁定符号的分隔符不画")
        XCTAssertEqual(m(2).runs, [.init(location: 0, length: 9, locked: true, underline: .thin)])
        XCTAssertFalse(m(2).clauses)
        XCTAssertEqual(m(0).cursor, 0, "光标在锁定词前面：画在‹左边")
        XCTAssertEqual(m(1).cursor, 2, "锁定词中间")
        XCTAssertEqual(m(2).cursor, 4, "两个锁定词之间：›右边、‹左边")
        XCTAssertEqual(m(3).cursor, 7, "锁定词后面：›右边")
        XCTAssertEqual(m(5).cursor, 9, "段尾")
        // 没有锁定时和原来一样，只是整段细线
        let plain = [Unit(kind: "hanzi", text: "我", keys: "wo"), Unit(kind: "hanzi", text: "喜", keys: "xi", sep: true)]
        let p = Display.marked(SegmentState(units: plain, cursor: 1, text: "我喜"), config: Config())
        XCTAssertEqual(p.text, "我ˌ喜")
        XCTAssertEqual(p.cursor, 2)
        XCTAssertEqual(p.runs, [.init(location: 0, length: 3, locked: false, underline: .thin)])
        // 锁定词在段尾
        let tail = [Unit(kind: "hanzi", text: "我", keys: "wo"), Unit(kind: "hanzi", text: "喜", keys: "xi", lockId: 1, lockStart: true, sep: true)]
        let t = Display.marked(SegmentState(units: tail, cursor: 2, text: "我喜"), config: Config())
        XCTAssertEqual(t.text, "我‹喜›")
        XCTAssertEqual(t.cursor, 4)
    }

    /// 另一种：整段前后加‹›，没锁定的不画线，锁定的细线。
    func testSegmentStyle() {
        let m = Display.marked(SegmentState(units: lockedUnits, cursor: 2, text: "张三丰好n"), config: Config(), style: .segment)
        XCTAssertEqual(m.text, "‹张三ˌ丰ˌ好n›")
        XCTAssertEqual(m.cursor, 4)
        XCTAssertEqual(m.runs.map { [$0.location, $0.length] }, [[0, 1], [1, 2], [3, 1], [4, 1], [5, 4]])
        XCTAssertEqual(m.runs.map(\.underline), [.none, .thin, .none, .thin, .none])
        XCTAssertFalse(m.clauses)
        let end = Display.marked(SegmentState(units: lockedUnits, cursor: 5, text: "张三丰好n"), config: Config(), style: .segment)
        XCTAssertEqual(end.cursor, 8, "段尾：结尾的›左边")
        XCTAssertEqual(Display.marked(SegmentState(), config: Config(), style: .segment).text, "")
    }

    /// 锁定的符号和分隔符都跟着服务端的配置走。
    func testMarksFromConfig() {
        var config = Config()
        config.lockMarks = ["[", "]"]
        config.separator = "'"
        let units = lockedUnits + [Unit(kind: "hanzi", text: "吗", keys: "ma", sep: true)]
        let m = Display.marked(SegmentState(units: units, cursor: 0, text: "张三丰好n吗"), config: config)
        XCTAssertEqual(m.text, "[张三][丰]好n'吗")
    }

    /// 反引号开的英文段还没有内容：画引导符，光标在后面；有内容就不画。
    func testLeader() {
        for style in LockStyle.allCases {
            let m = Display.marked(SegmentState(lang: .en, leader: "`"), config: Config(), style: style)
            XCTAssertEqual(m.text, "`")
            XCTAssertEqual(m.cursor, 1)
            XCTAssertEqual(m.runs, [.init(location: 0, length: 1, locked: false, underline: .thin)])
        }
        XCTAssertEqual(Display.marked(SegmentState(lang: .en), config: Config()).text, "")
    }

    func testCursorAtEndAndUTF16() {
        let units = [Unit(kind: "hanzi", text: "𠀀", keys: "aa"), Unit(kind: "en", text: "x")]
        let m = Display.marked(SegmentState(units: units, cursor: 2, text: "𠀀x"), config: Config())
        XCTAssertEqual(m.cursor, 3)
        XCTAssertEqual(m.runs.count, 1)
        XCTAssertEqual(m.runs[0].length, 3)
        XCTAssertEqual(Display.marked(SegmentState(), config: Config()).runs, [])
    }

    /// 候选条对着哪个字：中文候选对着光标处的字；英文候选对着正在打的词的词头，光标在段尾时也不越界。
    func testBarIndex() {
        func en(_ s: String) -> [RemoteImeCore.Unit] { s.map { Unit(kind: "en", text: String($0)) } }
        func index(_ units: [RemoteImeCore.Unit], _ cursor: Int, english: Bool, style: LockStyle = .default) -> Int {
            let bar = CandidateBar(items: [CandidateItem(text: "x")], highlight: english ? -1 : 0, dismiss: english ? true : nil)
            return Display.marked(SegmentState(units: units, cursor: cursor, candidates: bar, picking: english ? nil : true), config: Config(), style: style).barIndex
        }
        let zh = [Unit(kind: "hanzi", text: "我", keys: "wo"), Unit(kind: "hanzi", text: "喜", keys: "xi", sep: true)]
        XCTAssertEqual(index(zh, 1, english: false), 2, "我ˌ喜：对着喜，不是分隔符")
        XCTAssertEqual(index(en("git"), 3, english: true), 0)
        XCTAssertEqual(index(en("use git"), 7, english: true), 4, "前面的词不算")
        XCTAssertEqual(index(en("console.lo"), 10, english: true), 8, "符号后面那一截")
        XCTAssertEqual(index(en("don't"), 5, english: true), 0)
        XCTAssertEqual(index(zh + en("git"), 5, english: true), 3, "汉字后面，算上分隔符")
        XCTAssertEqual(index(en("gi") + zh, 2, english: true), 0, "在段中间打英文")
        XCTAssertEqual(index(en("gi") + zh, 2, english: false), 2, "中文候选仍对着光标处的字")
        let locked = [Unit(kind: "hanzi", text: "你", keys: "ni", lockId: 1, lockStart: true)] + en("git")
        XCTAssertEqual(index(locked, 4, english: true), 3, "‹你›git")
        XCTAssertEqual(index(en("git"), 3, english: true, style: .segment), 1, "‹git›")
    }

    /// 打字时的中文候选对着光标左边那个词的词首，不越界；高亮了（带 dismiss）也不挪地方。
    func testBarIndexWhileTyping() {
        func hz(_ s: String, sep: Bool? = nil, lock: Int? = nil) -> RemoteImeCore.Unit {
            Unit(kind: "hanzi", text: s, keys: "xx", lockId: lock, lockStart: lock == nil ? nil : true, sep: sep)
        }
        func index(_ units: [RemoteImeCore.Unit], cursor: Int? = nil, highlight: Int = -1, style: LockStyle = .default) -> Int {
            let bar = CandidateBar(items: [CandidateItem(text: "x")], highlight: highlight, dismiss: highlight >= 0 ? true : nil)
            return Display.marked(SegmentState(units: units, cursor: cursor ?? units.count, candidates: bar), config: Config(), style: style).barIndex
        }
        let words = [hz("我"), hz("喜", sep: true), hz("欢")]
        let half = Unit(kind: "pending", text: "n")
        XCTAssertEqual(index([hz("你")]), 0)
        XCTAssertEqual(index(words), 2, "我ˌ喜欢：对着喜")
        XCTAssertEqual(index(words, highlight: 0), 2)
        XCTAssertEqual(index(words + [hz("你", sep: true)], cursor: 3), 2, "在段中间打字也一样")
        XCTAssertEqual(index(words + [half]), 2, "打了一半的键不算")
        XCTAssertEqual(index([Unit(kind: "punct", text: "，"), hz("你"), half]), 1, "标点后面")
        XCTAssertEqual(index([Unit(kind: "en", text: "2"), hz("月")]), 1, "数字后面")
        XCTAssertEqual(index([hz("我", lock: 1), hz("你", sep: true)]), 3, "‹我›你")
        XCTAssertEqual(index(words, style: .segment), 3, "‹我ˌ喜欢›")
    }
}

final class ProtocolTests: XCTestCase {
    func testDecodeHelloOkWithPartialConfig() throws {
        let json = #"{"type":"hello.ok","seq":1,"version":2,"server":{"name":"remote-ime","version":"0.2.0"},"config":{"perPage":7,"keymap":{"commit":["RET","C-m"]},"newThing":1}}"#
        guard case let .helloOk(version, name, _, bar, computer, config) = try ServerMessage.decode(Data(json.utf8)) else {
            return XCTFail("不是 hello.ok")
        }
        XCTAssertEqual(version, 2)
        XCTAssertEqual(name, "remote-ime")
        XCTAssertNil(bar, "旧服务端没有")
        XCTAssertNil(computer, "旧服务端没有")
        XCTAssertEqual(config.perPage, 7)
        XCTAssertEqual(config.doubleCancelMs, 500)
        XCTAssertEqual(config.segmentDisplay, "inline")
        XCTAssertEqual(config.notTerminals, [])
        XCTAssertEqual(config.keymap["commit"], ["RET", "C-m"])
        XCTAssertEqual(config.keymap["left"], ["C-b", "<left>"])
        XCTAssertEqual(config.keymap["wordLeft"], ["M-b"])
        XCTAssertEqual(config.keymap["toggleLang"], ["M-j"])
        XCTAssertNil(config.keymap["accept"], "旧服务端不认这个操作：Tab 照旧不起作用")
        XCTAssertEqual(config.separator, "ˌ")
        XCTAssertEqual(config.lockMarks, ["‹", "›"])
    }

    func testDecodeLockMarks() throws {
        func marks(_ v: String) throws -> [String] {
            let json = #"{"type":"config","config":{"lockMarks":\#(v)}}"#
            guard case let .config(c) = try ServerMessage.decode(Data(json.utf8)) else { return [] }
            return c.lockMarks
        }
        XCTAssertEqual(try marks(#"["[","]"]"#), ["[", "]"])
        XCTAssertEqual(try marks(#"["["]"#), ["‹", "›"], "不成对就用默认的")
    }

    func testDecodeSegState() throws {
        let data = try JSONSerialization.data(withJSONObject: stateMsg(5, "s1", [hz("你", "ni", lock: 2)], candidates: ["你", "呢"]))
        guard case let .segState(seq, segId, state) = try ServerMessage.decode(data) else { return XCTFail() }
        XCTAssertEqual(seq, 5)
        XCTAssertEqual(segId, "s1")
        XCTAssertEqual(state.units[0].lockId, 2)
        XCTAssertEqual(state.candidates?.items.map(\.text), ["你", "呢"])
        XCTAssertEqual(try ServerMessage.decode(Data(#"{"type":"whatever","seq":3}"#.utf8)), .unknown(type: "whatever", seq: 3))
        XCTAssertThrowsError(try ServerMessage.decode(Data("nope".utf8)))
    }

    func testEncodeResume() {
        let state = SegmentState(units: [Unit(kind: "hanzi", text: "你", keys: "ni", lockId: 1, lockStart: true, edited: true, sep: true)],
                                 cursor: 1, lang: .zh, text: "你")
        let o = ClientMessage.segResume(segId: "s1", state: state, context: "说").object(seq: 9)
        XCTAssertEqual(o["type"] as? String, "seg.resume")
        XCTAssertEqual(o["seq"] as? Int, 9)
        XCTAssertEqual(o["cursor"] as? Int, 1)
        XCTAssertEqual(o["context"] as? String, "说")
        let u = (o["units"] as? [[String: Any]])?.first
        XCTAssertEqual(u?["keys"] as? String, "ni")
        XCTAssertEqual(u?["lockId"] as? Int, 1)
        XCTAssertEqual(u?["edited"] as? Bool, true)
        XCTAssertNil(u?["sep"]) // 服务端不认的字段不发
        XCTAssertNil(o["picking"])
        let picking = SegmentState(picking: true)
        XCTAssertEqual(ClientMessage.segResume(segId: "s1", state: picking, context: nil).object(seq: 1)["picking"] as? Bool, true)
        let start = ClientMessage.segStart(segId: "s2", lang: nil, context: nil, lastCommit: nil, keys: "n").object(seq: 1)
        XCTAssertNil(start["lang"])
        XCTAssertNil(start["context"])
        XCTAssertEqual(start["keys"] as? String, "n")
        let hello = ClientMessage.hello(password: "pw", clientVersion: "0.2.0").object(seq: 1)
        XCTAssertEqual(hello["version"] as? Int, 2)
        XCTAssertEqual((hello["client"] as? [String: String])?["name"], "macos")
    }
}

final class BarPayloadTests: XCTestCase {
    func testPayload() throws {
        var config = Config()
        let state = SegmentState(units: [], cursor: 0, lang: .zh,
                                 candidates: CandidateBar(items: [CandidateItem(text: "你", kind: "char")], page: 0, pages: 2, highlight: 0),
                                 text: "")
        let json = try XCTUnwrap(Display.barPayload(state, config: config, id: 7))
        let o = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
        XCTAssertEqual(o["orientation"] as? String, "horizontal")
        XCTAssertEqual(o["maxChars"] as? Int, 40)
        XCTAssertEqual(o["id"] as? Int, 7)
        let c = try XCTUnwrap(o["candidates"] as? [String: Any])
        XCTAssertEqual((c["items"] as? [[String: String]])?.first?["text"], "你")
        XCTAssertEqual(c["pages"] as? Int, 2)
        config.barOrientation = "vertical"
        XCTAssertTrue(Display.barPayload(state, config: config)!.contains("\"vertical\""))
        XCTAssertNil(Display.barPayload(SegmentState(), config: config))
    }

    /// 可能转错的词原样交给页面；没有候选、只有它们时也要画。
    func testChangesPayload() throws {
        func changes(_ state: SegmentState) throws -> [[String: Any]]? {
            let json = try XCTUnwrap(Display.barPayload(state, config: Config()))
            let o = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
            return o["changes"] as? [[String: Any]]
        }
        let bar = CandidateBar(items: [CandidateItem(text: "你好")])
        XCTAssertNil(try changes(SegmentState(candidates: bar)), "没有，或者旧服务端")
        let list = try changes(SegmentState(changes: [ChangeHint(digit: 6, text: "时间→事件", applied: true), ChangeHint(digit: 7, text: "及是→几十")]))
        XCTAssertEqual(list?.map { $0["text"] as? String }, ["时间→事件", "及是→几十"])
        XCTAssertEqual(list?.map { $0["digit"] as? Int }, [6, 7])
        XCTAssertEqual(list?.map { $0["applied"] as? Bool }, [true, false])
    }

    func testPageURL() {
        XCTAssertEqual(Display.barPageURL(webSocket: URL(string: "ws://127.0.0.1:17321")!)?.absoluteString,
                       "http://127.0.0.1:17321/web/bar.html")
        XCTAssertEqual(Display.barPageURL(webSocket: URL(string: "wss://host:9/x?y=1")!)?.absoluteString,
                       "https://host:9/web/bar.html")
        XCTAssertNil(Display.barPageURL(webSocket: URL(string: "http://host")!))
        XCTAssertEqual(Display.barPageURL(webSocket: URL(string: "ws://127.0.0.1:17321")!, version: "ab12")?.absoluteString,
                       "http://127.0.0.1:17321/web/bar.html?v=ab12")
        XCTAssertEqual(Display.settingsPageURL(webSocket: URL(string: "ws://127.0.0.1:17321")!)?.absoluteString,
                       "http://127.0.0.1:17321/web/settings.html")
    }
}

final class InterceptTests: XCTestCase {
    func testShouldIntercept() {
        // 没有段时什么都不截
        XCTAssertFalse(KeyName.shouldIntercept(keyCode: 3, mods: [.command], hasSegment: false))
        // 有段时截 ⌘ ⌥ ⌃ 组合键
        XCTAssertTrue(KeyName.shouldIntercept(keyCode: 3, mods: [.command], hasSegment: true))
        XCTAssertTrue(KeyName.shouldIntercept(keyCode: 5, mods: [.control], hasSegment: true))
        XCTAssertTrue(KeyName.shouldIntercept(keyCode: 2, mods: [.command, .shift], hasSegment: true))
        XCTAssertTrue(KeyName.shouldIntercept(keyCode: 45, mods: [.option], hasSegment: true))
        // 不带修饰键（或只带 Shift）的键输入法本来就收得到
        XCTAssertFalse(KeyName.shouldIntercept(keyCode: 0, mods: [], hasSegment: true))
        XCTAssertFalse(KeyName.shouldIntercept(keyCode: 0, mods: [.shift], hasSegment: true))
        // 系统自己的快捷键放行
        XCTAssertFalse(KeyName.shouldIntercept(keyCode: 48, mods: [.command], hasSegment: true), "⌘Tab")
        XCTAssertFalse(KeyName.shouldIntercept(keyCode: 50, mods: [.command], hasSegment: true), "⌘`")
        XCTAssertFalse(KeyName.shouldIntercept(keyCode: 49, mods: [.control], hasSegment: true), "⌃空格")
        XCTAssertFalse(KeyName.shouldIntercept(keyCode: 21, mods: [.command, .shift], hasSegment: true), "⇧⌘4")
        XCTAssertTrue(KeyName.shouldIntercept(keyCode: 21, mods: [.command], hasSegment: true), "⌘4 不是截屏")
    }
}

final class ModifierTapTests: XCTestCase {
    private let codes: [ToggleKey: UInt16] = [.leftShift: 56, .rightShift: 60, .rightCommand: 54, .rightOption: 61]
    private var time: TimeInterval = 100

    /// 修饰键变化，每次过 0.1 秒。
    private func change(_ t: inout ModifierTap, _ mods: KeyMods, _ code: UInt16 = 56) -> Bool {
        time += 0.1
        return t.flagsChanged(mods, keyCode: code, at: time)
    }

    func testTap() {
        var t = ModifierTap()
        XCTAssertEqual(t.key, .shift, "默认")
        XCTAssertFalse(change(&t, [.shift]))
        XCTAssertTrue(change(&t, []), "按下松开")
        XCTAssertFalse(change(&t, []), "松开两次只算一次")
        // 左右 Shift 都算
        XCTAssertFalse(change(&t, [.shift], 60))
        XCTAssertTrue(change(&t, [], 60))
        // 按着 Shift 打了字母
        XCTAssertFalse(change(&t, [.shift]))
        t.keyDown()
        XCTAssertFalse(change(&t, []))
        // Shift 加了别的修饰键
        XCTAssertFalse(change(&t, [.shift]))
        XCTAssertFalse(change(&t, [.shift, .command], 55))
        XCTAssertFalse(change(&t, [.shift], 55))
        XCTAssertFalse(change(&t, []), "⌘ 先松开、Shift 后松开：按过 ⇧⌘，不算")
        // 先按 ⌘ 再按 Shift
        XCTAssertFalse(change(&t, [.command], 55))
        XCTAssertFalse(change(&t, [.command, .shift]))
        XCTAssertFalse(change(&t, [.command]))
        XCTAssertFalse(change(&t, [], 55))
    }

    /// 只认一边的键：另一边、两边一起按、别的修饰键都不算。
    func testOneSide() {
        for (key, code) in codes {
            var t = ModifierTap()
            t.key = key
            let other: UInt16 = [54: 55, 56: 60, 60: 56, 61: 58][code]!
            XCTAssertFalse(change(&t, key.mod, code))
            XCTAssertTrue(change(&t, [], code), key.label)
            XCTAssertFalse(change(&t, key.mod, other))
            XCTAssertFalse(change(&t, [], other), "\(key.label)：另一边不算")
            XCTAssertFalse(change(&t, key.mod, code))
            XCTAssertFalse(change(&t, key.mod, other))
            XCTAssertFalse(change(&t, key.mod, other))
            XCTAssertFalse(change(&t, [], code), "\(key.label)：两边一起按不算")
            XCTAssertFalse(change(&t, [.control], 59))
            XCTAssertFalse(change(&t, [], 59))
        }
    }

    /// 拦截看见的键、点的鼠标夹在按下和松开之间就不算；修饰键的变化晚到时，按时刻比，不按先后比。
    func testKeysSeenElsewhere() {
        var t = ModifierTap()
        t.key = .rightCommand
        // 右 ⌘ + C：应用忙着，按下和松开都比 C 晚到
        t.sawOther(at: 10.1)
        XCTAssertFalse(t.flagsChanged([.command], keyCode: 54, at: 10))
        XCTAssertFalse(t.flagsChanged([], keyCode: 54, at: 10.2))
        // 单按右 ⌘ 以后马上打字：字先到，也还是单按
        t.sawOther(at: 11.3)
        t.sawOther(at: 11.4)
        XCTAssertFalse(t.flagsChanged([.command], keyCode: 54, at: 11))
        XCTAssertTrue(t.flagsChanged([], keyCode: 54, at: 11.2))
        // 按着打了很多键
        XCTAssertFalse(t.flagsChanged([.command], keyCode: 54, at: 20))
        for i in 1...100 { t.sawOther(at: 20 + Double(i) / 100) }
        XCTAssertFalse(t.flagsChanged([], keyCode: 54, at: 21))
        // 按着 Shift 点鼠标选文字
        t.key = .shift
        XCTAssertFalse(t.flagsChanged([.shift], keyCode: 56, at: 30))
        t.sawOther(at: 30.1)
        XCTAssertFalse(t.flagsChanged([], keyCode: 56, at: 30.2))
    }

    /// 右 ⌘、右 ⌥ 靠键盘拦截，拦截没在跑时退回单按 Shift；配置里不认识的值也是单按 Shift。
    func testToggleKeyFromConfig() throws {
        func key(_ json: String) throws -> ToggleKey {
            guard case let .config(c) = try ServerMessage.decode(Data(#"{"type":"config","config":{\#(json)}}"#.utf8)) else {
                throw NSError(domain: "不是 config", code: 0)
            }
            return c.toggleKey
        }
        XCTAssertEqual(try key(""), .shift, "旧服务端没有这一项")
        XCTAssertEqual(try key(#""macosToggleKey":"caps-lock""#), .shift)
        for k in ToggleKey.allCases {
            XCTAssertEqual(try key(#""macosToggleKey":"\#(k.rawValue)""#), k)
            XCTAssertEqual(k.usable(tapWorking: true), k)
            XCTAssertEqual(k.usable(tapWorking: false), [.rightCommand, .rightOption].contains(k) ? .shift : k)
        }
    }
}
