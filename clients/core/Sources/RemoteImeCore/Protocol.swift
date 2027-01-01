// 客户端和服务端之间的协议（docs/architecture.md 第 3、3.1 节；类型以 server/src/net/protocol.ts 为准）：
// WebSocket，一帧一条 JSON 消息，协议主版本 2。客户端发的每条消息带 type 和递增的 seq，回复原样带回 seq；
// 服务端主动推的 config、app.lang、typing.* 不带 seq。收到不认识的字段就忽略（Codable 本来就这样）。

import Foundation

public let protocolVersion = 2

public enum Lang: String, Codable, Equatable, Sendable {
    case zh, en
}

/// 段里的一个单元（server/src/segment/segment.ts 的 Unit）。光标是“在第几个单元前面”。
public struct Unit: Codable, Equatable, Sendable {
    /// hanzi 汉字、raw 不合法的两键、pending 未完成的键、en 英文字符、punct 全角标点、emoji、paste 粘贴的一整块
    public var kind: String
    public var text: String
    /// paste 太长或有换行时画这个（开头、总字数、结尾），上屏的仍是 text
    public var shown: String?
    /// 音节的两个双拼键
    public var keys: String?
    /// 按偏的键改过的，照按的是哪两个键；没改过的没有
    public var typed: String?
    /// 同一个数的字是一个锁定词，越大越晚
    public var lockId: Int?
    public var lockStart: Bool?
    public var edited: Bool?
    /// 前面画词间分隔符
    public var sep: Bool?

    public init(kind: String, text: String, keys: String? = nil, lockId: Int? = nil, lockStart: Bool? = nil,
                edited: Bool? = nil, sep: Bool? = nil, shown: String? = nil, typed: String? = nil) {
        self.kind = kind
        self.text = text
        self.shown = shown
        self.keys = keys
        self.typed = typed
        self.lockId = lockId
        self.lockStart = lockStart
        self.edited = edited
        self.sep = sep
    }

    public var locked: Bool { lockId != nil }

    /// 段里画的文字
    public var display: String { shown ?? text }

    /// 认是不是同一个单元：转换出来的字、改好的编码会跟着后面打的变，按的键不变
    var identity: String { typed ?? keys ?? text }
}

/// 手指也可能是想按的另一个键（server/src/engine/spelling.ts 的 AlsoKey）：纠正按偏的键用。
public struct AlsoKey: Equatable, Sendable {
    public var key: String
    /// 比按下的那个键不像多少：两种可能的比取自然对数，0 是一样像
    public var cost: Double

    public init(key: String, cost: Double) {
        self.key = key
        self.cost = cost
    }

    var object: [String: Any] { ["key": key, "cost": cost] }
}

public struct CandidateItem: Codable, Equatable, Sendable {
    public var text: String
    public var kind: String?

    public init(text: String, kind: String? = nil) {
        self.text = text
        self.kind = kind
    }
}

/// 候选条：当前页的候选、第几页（从 0 开始）、一共几页、高亮第几个（从 0 开始，-1 是没有高亮：边打边出的候选默认不高亮）。
public struct CandidateBar: Codable, Equatable, Sendable {
    public var items: [CandidateItem]
    public var page: Int
    public var pages: Int
    public var highlight: Int
    /// 现在按 C-g / Esc 只取消高亮或收起候选条，不算进“连按两次取消整段”
    public var dismiss: Bool?

    public init(items: [CandidateItem], page: Int = 0, pages: Int = 1, highlight: Int = 0, dismiss: Bool? = nil) {
        self.items = items
        self.page = page
        self.pages = pages
        self.highlight = highlight
        self.dismiss = dismiss
    }
}

/// 一处可能转错的词的改法（server/src/segment/segment.ts 的 ChangeHint）。
public struct ChangeHint: Codable, Equatable, Sendable {
    /// 按哪个数字键改上去、改回来，画在前面
    public var digit: Int
    /// 如“时间→事件”
    public var text: String
    /// 已经改上去了
    public var applied: Bool?

    public init(digit: Int, text: String, applied: Bool? = nil) {
        self.digit = digit
        self.text = text
        self.applied = applied
    }
}

/// 段的完整状态，每个段操作都回一份。candidates 为 nil 时不显示候选条；text 是断线时按它上屏的整段文字。
public struct SegmentState: Codable, Equatable, Sendable {
    public var units: [Unit]
    public var cursor: Int
    public var lang: Lang
    public var candidates: CandidateBar?
    /// 可能转错的词，最多四处；没有、旧服务端时是 nil。没有候选时也可能有，这时候选条里只画它们
    public var changes: [ChangeHint]?
    public var text: String
    /// 英文段的引导符（反引号）：段里还没有内容时画它，不是段的内容，不上屏
    public var leader: String?
    /// 选词状态：光标是移到段中间来的，候选是光标右边那个字的；没有就是在打字，候选是光标左边的。重连时原样发回
    public var picking: Bool?

    public init(units: [Unit] = [], cursor: Int = 0, lang: Lang = .zh, candidates: CandidateBar? = nil, text: String = "",
                leader: String? = nil, picking: Bool? = nil, changes: [ChangeHint]? = nil) {
        self.units = units
        self.cursor = cursor
        self.lang = lang
        self.candidates = candidates
        self.changes = changes
        self.text = text
        self.leader = leader
        self.picking = picking
    }
}

/// 服务端下发的配置（server/src/net/config.ts）。缺的项用默认值，免得服务端加了项、旧客户端解不开。
public struct Config: Decodable, Equatable, Sendable {
    public var autoSpace = true
    public var barOrientation = "horizontal"
    /// 候选条的皮肤，原样交给候选条页面，客户端不管有哪几套。旧服务端没有这一项，是空的
    public var barSkin = ""
    /// 悬浮条里的每一行最多几个汉字宽，原样交给候选条页面
    public var barMaxWidth = 40
    public var englishKey = "`"
    public var endPunct = ["。", "？", "！", "……"]
    public var doubleCancelMs = 500
    public var contextChars = 50
    /// macOS 其他应用里 M- 对应的键：command 或 option
    public var macosMeta = "command"
    public var perPage = 5
    public var separator = "ˌ"
    /// 锁定的词前后加的一对符号 [左, 右]
    public var lockMarks = ["‹", "›"]
    public var heartbeatMs = 5000
    public var heartbeatMisses = 2
    public var keyTimeoutMs = 1000
    public var undoWindowMs = 2000
    public var lastCommitTtlMs = 60_000
    /// 没上屏的段画在哪：inline 内嵌，画在应用里；panel 普通，画在自己的悬浮条里
    public var segmentDisplay = "inline"
    /// 不管 segmentDisplay 是什么，始终用普通模式的应用（bundle id），默认是终端
    public var panelApps = Config.defaultPanelApps
    /// panelApps 里不是终端的：上屏时换行照旧
    public var notTerminals: [String] = []
    /// 切换中英的键（ToggleKey 的 rawValue），旧服务端没有这一项
    public var macosToggleKey = "shift"
    /// 双拼方案拿不拿分号当编码，屏幕上的键盘据此放不放分号键。和 config 并排发来，不是配置项；旧服务端没有，是 nil
    public var semicolonKey: Bool?
    /// 双拼方案的名字，和 semicolonKey 一样是并排发来的
    public var scheme: String?
    /// 不认识的值（服务端比客户端新）按单按 Shift 算
    public var toggleKey: ToggleKey { ToggleKey(rawValue: macosToggleKey) ?? .shift }
    /// 段内操作 → 按键（Emacs 的 kbd 写法）
    public var keymap: [String: [String]] = Config.defaultKeymap

    /// 服务端没给的操作用这里的键。后来加的操作（accept、wordRight、paste 等）不写：旧服务端不认，键位表里没有时那些键就还是不起作用
    public static let defaultKeymap: [String: [String]] = [
        "right": ["C-f", "<right>"],
        "left": ["C-b", "<left>"],
        "wordLeft": ["M-b"],
        "start": ["C-a"],
        "end": ["C-e"],
        "candNext": ["C-n", "<down>"],
        "candPrev": ["C-p", "<up>"],
        "pageNext": ["M-n", "<next>"],
        "pagePrev": ["M-p", "<prior>"],
        "space": ["SPC"],
        "deleteLeft": ["DEL"],
        "deleteRight": ["C-d"],
        "deleteWord": ["M-S-d"],
        "undoLock": ["C-g", "<escape>"],
        "commit": ["RET"],
        "toggleLang": ["M-j"],
    ]

    public static let defaultPanelApps = [
        "com.apple.Terminal", "com.googlecode.iterm2", "com.mitchellh.ghostty", "com.github.wez.wezterm",
        "org.alacritty", "net.kovidgoyal.kitty", "dev.warp.Warp-Stable",
    ]

    public init() {}

    enum CodingKeys: String, CodingKey {
        case autoSpace, barOrientation, barSkin, barMaxWidth, englishKey, endPunct, doubleCancelMs, contextChars, macosMeta, perPage, separator, lockMarks
        case heartbeatMs, heartbeatMisses, keyTimeoutMs, undoWindowMs, lastCommitTtlMs, segmentDisplay, panelApps, notTerminals, macosToggleKey, keymap
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        func v<T: Decodable>(_ k: CodingKeys, _ d: T) -> T { ((try? c.decodeIfPresent(T.self, forKey: k)) ?? nil) ?? d }
        let d = Config()
        autoSpace = v(.autoSpace, d.autoSpace)
        barOrientation = v(.barOrientation, d.barOrientation)
        barSkin = v(.barSkin, d.barSkin)
        barMaxWidth = v(.barMaxWidth, d.barMaxWidth)
        englishKey = v(.englishKey, d.englishKey)
        endPunct = v(.endPunct, d.endPunct)
        doubleCancelMs = v(.doubleCancelMs, d.doubleCancelMs)
        contextChars = v(.contextChars, d.contextChars)
        macosMeta = v(.macosMeta, d.macosMeta)
        perPage = v(.perPage, d.perPage)
        separator = v(.separator, d.separator)
        let marks = v(.lockMarks, d.lockMarks)
        lockMarks = marks.count == 2 ? marks : d.lockMarks
        heartbeatMs = v(.heartbeatMs, d.heartbeatMs)
        heartbeatMisses = v(.heartbeatMisses, d.heartbeatMisses)
        keyTimeoutMs = v(.keyTimeoutMs, d.keyTimeoutMs)
        undoWindowMs = v(.undoWindowMs, d.undoWindowMs)
        lastCommitTtlMs = v(.lastCommitTtlMs, d.lastCommitTtlMs)
        segmentDisplay = v(.segmentDisplay, d.segmentDisplay)
        panelApps = v(.panelApps, d.panelApps)
        notTerminals = v(.notTerminals, d.notTerminals)
        macosToggleKey = v(.macosToggleKey, d.macosToggleKey)
        // 键位表按操作叠在默认值上（服务端下发的是完整的，这里只是兜底）
        keymap = Config.defaultKeymap.merging(v(.keymap, [String: [String]]())) { _, new in new }
    }
}

// MARK: - 服务端 → 客户端

public enum ServerMessage: Equatable {
    /// barVersion 是候选条页面的版本，旧服务端没有
    case helloOk(version: Int, serverName: String, serverVersion: String, barVersion: String?, computer: String?, config: Config)
    case helloErr(code: String, message: String)
    case segState(seq: Int, segId: String, state: SegmentState)
    case segCommitted(seq: Int, segId: String, text: String)
    case segCancelled(seq: Int, segId: String)
    /// site 是浏览器里的域名；不是在说网站时没有
    case appLang(seq: Int?, app: String, site: String?, lang: Lang)
    case config(Config)
    /// 这台电脑的网页上有人在远程打字，打到叫 to 的设备上：可以接管按键了
    case typingStart(to: String)
    case typingStop
    /// 别的电脑在往这台设备上打字：开始（from 是那台电脑）、一个键（键位表的写法；at 是那边按下的毫秒，只能互相比）、不打了
    case remoteStart(from: String)
    case remoteKey(String, at: Double)
    case remoteStop
    case pong(seq: Int)
    case ack(seq: Int)
    case queryResult(seq: Int)
    case error(seq: Int?, segId: String?, code: String, message: String)
    /// 不认识的消息类型：忽略
    case unknown(type: String, seq: Int?)

    /// 回复带的 seq（服务端主动推的 config、app.lang 没有）。
    public var seq: Int? {
        switch self {
        case .helloOk, .helloErr, .config, .typingStart, .typingStop, .remoteStart, .remoteKey, .remoteStop: return nil
        case let .segState(seq, _, _), let .segCommitted(seq, _, _), let .segCancelled(seq, _): return seq
        case let .pong(seq), let .ack(seq), let .queryResult(seq): return seq
        case let .appLang(seq, _, _, _), let .error(seq, _, _, _), let .unknown(_, seq): return seq
        }
    }

    private struct Head: Decodable { var type: String; var seq: Int?; var ms: Double? }
    private struct HelloOk: Decodable {
        struct Server: Decodable { var name: String; var version: String; var bar: String?; var computer: String? }
        var version: Int; var server: Server; var config: Config; var semicolonKey: Bool?; var scheme: String?
    }
    private struct HelloErr: Decodable { var code: String; var message: String }
    private struct SegStateBody: Decodable { var segId: String; var state: SegmentState }
    private struct SegCommittedBody: Decodable { var segId: String; var text: String }
    private struct SegIdBody: Decodable { var segId: String }
    private struct AppLangBody: Decodable { var app: String; var site: String?; var lang: Lang }
    private struct TypingStartBody: Decodable { var to: String }
    private struct RemoteStartBody: Decodable { var from: String }
    private struct RemoteKeyBody: Decodable { var key: String; var at: Double }
    private struct ConfigBody: Decodable { var config: Config; var semicolonKey: Bool?; var scheme: String? }
    private struct ErrorBody: Decodable { var segId: String?; var code: String; var message: String }

    /// 解析一帧。不是合法 JSON、缺字段时抛错（调用方丢掉这一帧）。
    public static func decode(_ data: Data) throws -> ServerMessage { try decodeTimed(data).message }

    /// 连同服务端算了多少毫秒；旧服务端、和段无关的回复没有。
    static func decodeTimed(_ data: Data) throws -> (message: ServerMessage, ms: Double?) {
        let head = try JSONDecoder().decode(Head.self, from: data)
        return (try decode(head, data), head.ms)
    }

    private static func decode(_ head: Head, _ data: Data) throws -> ServerMessage {
        let dec = JSONDecoder()
        let seq = head.seq ?? 0
        switch head.type {
        case "hello.ok":
            var m = try dec.decode(HelloOk.self, from: data)
            (m.config.semicolonKey, m.config.scheme) = (m.semicolonKey, m.scheme)
            return .helloOk(version: m.version, serverName: m.server.name, serverVersion: m.server.version,
                            barVersion: m.server.bar, computer: m.server.computer, config: m.config)
        case "hello.err":
            let m = try dec.decode(HelloErr.self, from: data)
            return .helloErr(code: m.code, message: m.message)
        case "seg.state":
            let m = try dec.decode(SegStateBody.self, from: data)
            return .segState(seq: seq, segId: m.segId, state: m.state)
        case "seg.committed":
            let m = try dec.decode(SegCommittedBody.self, from: data)
            return .segCommitted(seq: seq, segId: m.segId, text: m.text)
        case "seg.cancelled":
            return .segCancelled(seq: seq, segId: try dec.decode(SegIdBody.self, from: data).segId)
        case "app.lang":
            let m = try dec.decode(AppLangBody.self, from: data)
            return .appLang(seq: head.seq, app: m.app, site: m.site, lang: m.lang)
        case "config":
            var m = try dec.decode(ConfigBody.self, from: data)
            (m.config.semicolonKey, m.config.scheme) = (m.semicolonKey, m.scheme)
            return .config(m.config)
        case "typing.start":
            return .typingStart(to: try dec.decode(TypingStartBody.self, from: data).to)
        case "typing.stop":
            return .typingStop
        case "remote.start":
            return .remoteStart(from: try dec.decode(RemoteStartBody.self, from: data).from)
        case "remote.key":
            let m = try dec.decode(RemoteKeyBody.self, from: data)
            return .remoteKey(m.key, at: m.at)
        case "remote.stop":
            return .remoteStop
        case "pong":
            return .pong(seq: seq)
        case "ack":
            return .ack(seq: seq)
        case "query.result":
            return .queryResult(seq: seq)
        case "error":
            let m = try dec.decode(ErrorBody.self, from: data)
            return .error(seq: head.seq, segId: m.segId, code: m.code, message: m.message)
        default:
            return .unknown(type: head.type, seq: head.seq)
        }
    }
}

// MARK: - 客户端 → 服务端

/// 会接收远程打字的设备。
public struct RemoteDevice: Equatable, Sendable {
    /// 一直不变，服务端靠它认出重连的是同一台
    public var id: String
    /// 给人看的，网页上选设备时列的就是它
    public var name: String

    /// 名字里去掉服务端不收的字符（看不见的），太长就截短；什么都不剩时用 fallback。不合规矩会登录不了。
    public init(id: String, name: String, fallback: String) {
        self.id = id
        let seen = String(String.UnicodeScalarView(name.unicodeScalars.filter {
            switch $0.properties.generalCategory {
            case .control, .format, .surrogate, .privateUse, .unassigned: return false
            default: return true
            }
        })).trimmingCharacters(in: .whitespacesAndNewlines)
        var short = seen
        while short.utf16.count > 128 { short.removeLast() }
        self.name = short.isEmpty ? fallback : short
    }
}

public enum ClientMessage: Equatable {
    /// client 是客户端的名字（macos、ios）；capture 是能替网页收键；device 是会接收远程打字
    case hello(password: String, clientVersion: String, client: String = "macos", capture: Bool = false, device: RemoteDevice? = nil)
    case segStart(segId: String, lang: Lang?, context: String?, lastCommit: Int?, keys: String?, also: [AlsoKey] = [])
    /// unseen：紧接着上一个键按的数字，照打不选；literal、also 是手机键盘的（server/src/net/protocol.ts）
    case segKey(segId: String, key: String, unseen: Bool = false, literal: Bool = false, also: [AlsoKey] = [])
    case segOp(segId: String, op: String, index: Int?)
    /// 把一块文字粘贴进段里
    case segPaste(segId: String, text: String)
    case segResume(segId: String, state: SegmentState, context: String?)
    case commitUndo(segId: String, deleted: Int)
    /// name 是应用的名字，给设置页显示
    case appFocus(app: String, site: String?, name: String?)
    case appLang(app: String, site: String?, lang: Lang)
    /// 远程打字：接管了按键没有；截下的一个键，at 是按下的时刻（毫秒）
    case typingCapture(on: Bool)
    case typingKey(String, at: Double)
    case ping

    public var type: String {
        switch self {
        case .hello: return "hello"
        case .segStart: return "seg.start"
        case .segKey: return "seg.key"
        case .segOp: return "seg.op"
        case .segPaste: return "seg.paste"
        case .segResume: return "seg.resume"
        case .commitUndo: return "commit.undo"
        case .appFocus: return "app.focus"
        case .appLang: return "app.lang"
        case .typingCapture: return "typing.capture"
        case .typingKey: return "typing.key"
        case .ping: return "ping"
        }
    }

    /// 消息的 JSON 对象（带上 seq）。
    public func object(seq: Int) -> [String: Any] {
        var o: [String: Any] = ["type": type, "seq": seq]
        switch self {
        case let .hello(password, clientVersion, client, capture, device):
            o["version"] = protocolVersion
            var c: [String: Any] = ["name": client, "version": clientVersion]
            if capture { c["capture"] = true }
            if let d = device { c.merge(["id": d.id, "device": d.name, "receive": true]) { $1 } }
            o["client"] = c
            o["password"] = password
        case let .segStart(segId, lang, context, lastCommit, keys, also):
            o["segId"] = segId
            if let lang = lang { o["lang"] = lang.rawValue }
            if let context = context { o["context"] = Self.wellFormed(context) }
            if let lastCommit = lastCommit { o["lastCommit"] = lastCommit }
            if let keys = keys { o["keys"] = keys }
            if !also.isEmpty { o["also"] = also.map(\.object) }
        case let .segKey(segId, key, unseen, literal, also):
            o["segId"] = segId
            o["key"] = key
            if unseen { o["unseen"] = true }
            if literal { o["literal"] = true }
            if !also.isEmpty { o["also"] = also.map(\.object) }
        case let .segOp(segId, op, index):
            o["segId"] = segId
            o["op"] = op
            if let index = index { o["index"] = index }
        case let .segPaste(segId, text):
            o["segId"] = segId
            o["text"] = text
        case let .segResume(segId, state, context):
            o["segId"] = segId
            o["lang"] = state.lang.rawValue
            o["cursor"] = state.cursor
            if let context = context { o["context"] = Self.wellFormed(context) }
            if state.picking == true { o["picking"] = true }
            o["units"] = state.units.map { u -> [String: Any] in
                var d: [String: Any] = ["kind": u.kind, "text": u.text]
                if let keys = u.keys { d["keys"] = keys }
                if let lockId = u.lockId { d["lockId"] = lockId }
                if u.edited == true { d["edited"] = true }
                return d
            }
        case let .commitUndo(segId, deleted):
            o["segId"] = segId
            o["deleted"] = deleted
        case let .appFocus(app, site, name):
            o["app"] = app
            if let site = site { o["site"] = site }
            if let name = name { o["name"] = name }
        case let .appLang(app, site, lang):
            o["app"] = app
            if let site = site { o["site"] = site }
            o["lang"] = lang.rawValue
        case let .typingCapture(on):
            o["on"] = on
        case let .typingKey(key, at):
            o["key"] = key
            o["at"] = at
        case .ping:
            break
        }
        return o
    }

    /// 去掉落单的半个字符：应用给的光标前文字按 UTF-16 数着截，开头可能正好切开一个 emoji 或扩展区汉字，
    /// 带着半个字符转 JSON 可能失败，整条消息就发不出去。
    static func wellFormed(_ s: String) -> String {
        String(decoding: Array(s.utf16), as: UTF16.self).replacingOccurrences(of: "\u{FFFD}", with: "")
    }

    /// 一帧的文字。
    public func json(seq: Int) -> String {
        let data = (try? JSONSerialization.data(withJSONObject: object(seq: seq), options: [.sortedKeys])) ?? Data("{}".utf8)
        return String(decoding: data, as: UTF8.self)
    }
}
