// 段在应用里怎么画（docs/architecture.md 第 3 节“段的显示样式”）：用系统的 marked text。
// 词间分隔符（配置 separator，默认 ˌ）画在 sep 的单元前面，光标和分隔符在同一位置时，
// 光标画在分隔符右边（表示光标在下一个词的开头）。
//
// 锁定的字怎么标（LockStyle）：原来是没锁定细线、锁定粗线，真机上发现只要段里有粗线（或者段分成几节），
// 应用就把光标藏起来（输入法的约定里粗线那节是“正在转换的一节”，代替光标）。所以默认改成整段一条细线、
// 不分节，锁定的词用一对符号（配置 lockMarks，默认 ‹›）括起来；另两种留着在真机上对照（clients/macos/README.md 2 节）。
//
// 这里只算文字、每一段用哪种下划线、光标在第几个 UTF-16 单位（NSRange 用的单位）；AppKit 的属性在外壳里加。

import Foundation

/// 锁定的字在应用里怎么标。
public enum LockStyle: String, CaseIterable, Sendable {
    /// 整段细线、不分节，锁定的词用一对符号括起来（默认）
    case brackets
    /// 整段前后加这对符号，没锁定的字不画线，锁定的字细线
    case segment
    /// 原来的画法：没锁定细线、锁定粗线，按词分节（段里有粗线时很多应用不画光标）
    case thick

    public static let `default` = LockStyle.brackets
}

public struct MarkedText: Equatable, Sendable {
    public enum Underline: Equatable, Sendable {
        case none, thin, thick
    }

    public struct Run: Equatable, Sendable {
        /// UTF-16 单位
        public var location: Int
        public var length: Int
        public var locked: Bool
        public var underline: Underline
    }

    public var text: String
    /// 按顺序首尾相接，覆盖整段文字；相邻的同一个锁定词（或同是没锁定的字）并成一段
    public var runs: [Run]
    /// 光标位置（UTF-16 单位）
    public var cursor: Int
    /// 候选条对着第几个 UTF-16 单位的那个字：选词时对着光标处的字，打字时对着正在打的词的词头
    /// （光标在段尾时光标处没有字；对着词头，接着打字时候选条也不会跟着往右跑）
    public var barIndex: Int
    /// 要不要按 runs 分节（NSMarkedClauseSegment）：只有原来的粗线画法分节
    public var clauses: Bool
}

public enum Display {
    /// 段画在悬浮条里时（普通模式，终端总是这样）放在应用里的占位：一个全角空格。终端看标记文字空不空来判断是不是正在输入，
    /// 空的就把输入法吃掉的键也收走。用全角空格是照 Squirrel 的做法（它不在应用里画段时也放这个，注释里说半角的会让基线不稳）。
    public static let panelPlaceholder = "\u{3000}"

    public static func marked(_ state: SegmentState, config: Config, style: LockStyle = .default) -> MarkedText {
        let separator = config.separator
        let (open, close) = (config.lockMarks[0], config.lockMarks[1])
        // 英文段刚用反引号打开、还没有内容：只画引导符，光标在它后面
        if state.units.isEmpty, let leader = state.leader {
            let n = (leader as NSString).length
            return MarkedText(text: leader, runs: [.init(location: 0, length: n, locked: false, underline: .thin)],
                              cursor: n, barIndex: 0, clauses: false)
        }
        var text = ""
        var runs: [MarkedText.Run] = []
        var cursor: Int?
        var barIndex: Int?
        let wordStart = typingWordStart(state)
        var pos = 0
        // 每段的“样式键”：没锁定是 nil，锁定是 lockId；同一个键的相邻部分并在一起
        var runKey: Int?? = .none

        func underline(locked: Bool) -> MarkedText.Underline {
            switch style {
            case .brackets: return .thin
            case .segment: return locked ? .thin : .none
            case .thick: return locked ? .thick : .thin
            }
        }

        func append(_ s: String, key: Int?) {
            let n = (s as NSString).length
            guard n > 0 else { return }
            if case .some(let k) = runKey, k == key, var last = runs.popLast() {
                last.length += n
                runs.append(last)
            } else {
                runs.append(.init(location: pos, length: n, locked: key != nil, underline: underline(locked: key != nil)))
                runKey = .some(key)
            }
            text += s
            pos += n
        }

        let units = state.units
        if style == .segment && !units.isEmpty { append(open, key: nil) }
        for (i, u) in units.enumerated() {
            let prev = i > 0 ? units[i - 1].lockId : nil
            let closes = style == .brackets && prev != nil && prev != u.lockId
            let opens = style == .brackets && u.lockId != nil && u.lockId != prev
            // 前一个锁定词到这里结束：先收口（光标在它后面时画在右符号的右边）
            if closes { append(close, key: prev) }
            // 分隔符本身不属于哪个词，画没锁定的样子；挨着锁定的符号时不画（已经分开了，也省地方）
            if u.sep == true && !closes && !opens { append(separator, key: nil) }
            if i == state.cursor { cursor = pos }
            if opens { append(open, key: u.lockId) }
            if i == wordStart { barIndex = pos }
            append(u.display, key: u.lockId)
        }
        if style == .brackets, let last = units.last?.lockId { append(close, key: last) }
        // 光标在段尾：画在最后的右符号后面；整段括起来时画在结尾的右符号前面
        let end = cursor ?? pos
        if style == .segment && !units.isEmpty { append(close, key: nil) }
        // brackets 整段同一种细线：并成一段，免得应用当成好几节
        if style == .brackets, !runs.isEmpty {
            runs = [.init(location: 0, length: pos, locked: runs.contains { $0.locked }, underline: .thin)]
        }
        return MarkedText(text: text, runs: runs, cursor: end, barIndex: barIndex ?? end, clauses: style == .thick)
    }

    /// 出着边打边出的候选时，光标左边正在打的那个词从第几个单元开始；
    /// 出的是光标右边那个字的候选（选词状态）、或者没有候选、也没有可能转错的词时是 nil。
    private static func typingWordStart(_ state: SegmentState) -> Int? {
        guard state.candidates != nil || state.changes != nil, state.picking != true else { return nil }
        let units = state.units
        let end = min(max(state.cursor, 0), units.count)
        guard end > 0 else { return nil }
        if units[end - 1].kind != "en" {
            // 中文：显示的那个词的词首；打了一半的键跳过，算它前面的词
            var i = end - 1
            if units[i].kind == "pending" && i > 0 { i -= 1 }
            while i > 0, units[i].sep != true, ["hanzi", "raw"].contains(units[i - 1].kind) { i -= 1 }
            return i
        }
        var i = end
        while i > 0, units[i - 1].kind == "en",
              units[i - 1].text.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "'") }) { i -= 1 }
        return i < end ? i : nil
    }
}

// MARK: - 候选条

extension Display {
    /// 交给候选条页面（server/web/bar.html 的 remoteIme.render）的 JSON；没有候选、也没有可能转错的词时 nil（候选条收起）。
    /// id 是第几次画，页面画完回报时带回来。
    /// withSegment：段也画在候选条里（普通模式，应用里只有占位），这时没有候选也要画。
    public static func barPayload(_ state: SegmentState, config: Config, withSegment: Bool = false, id: Int = 0) -> String? {
        var o: [String: Any] = [
            "orientation": config.barOrientation == "vertical" ? "vertical" : "horizontal",
            "id": id,
            "maxChars": config.barMaxWidth,
        ]
        if !config.barSkin.isEmpty { o["skin"] = config.barSkin }
        if let changes = state.changes {
            o["changes"] = changes.map { ["digit": $0.digit, "text": $0.text, "applied": $0.applied == true] as [String: Any] }
        }
        if let bar = state.candidates, !bar.items.isEmpty {
            o["candidates"] = [
                "items": bar.items.map { ["text": $0.text] },
                "page": bar.page,
                "pages": bar.pages,
                "highlight": bar.highlight,
            ] as [String: Any]
        } else if state.changes == nil && !withSegment {
            return nil
        }
        if withSegment {
            var units = state.units.map { u -> [String: Any] in
                var d: [String: Any] = ["text": u.display]
                if u.locked { d["locked"] = true }
                if u.sep == true { d["sep"] = true }
                return d
            }
            var cursor = state.cursor
            // 引导符当一个单元画，光标在它后面
            if units.isEmpty, let leader = state.leader {
                units = [["text": leader]]
                cursor = 1
            }
            o["segment"] = [
                "units": units,
                "cursor": cursor,
                "separator": config.separator,
            ] as [String: Any]
        }
        guard let data = try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys]) else { return nil }
        return String(decoding: data, as: UTF8.self)
    }

    /// 候选条页面的地址。带上页面的版本，服务端换了新页面时地址就变，面板会重新加载。
    public static func barPageURL(webSocket url: URL, version: String? = nil) -> URL? {
        guard let page = pageURL("/web/bar.html", webSocket: url) else { return nil }
        guard let version = version, var c = URLComponents(url: page, resolvingAgainstBaseURL: false) else { return page }
        c.queryItems = [URLQueryItem(name: "v", value: version)]
        return c.url
    }

    /// 设置页的地址，用浏览器打开。
    public static func settingsPageURL(webSocket url: URL) -> URL? { pageURL("/web/settings.html", webSocket: url) }

    /// 服务端上一个网页的地址：和 WebSocket 同一个主机和端口，ws 换成 http、wss 换成 https。
    private static func pageURL(_ path: String, webSocket url: URL) -> URL? {
        guard var c = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        switch c.scheme?.lowercased() {
        case "ws": c.scheme = "http"
        case "wss": c.scheme = "https"
        default: return nil
        }
        c.path = path
        c.query = nil
        c.fragment = nil
        return c.url
    }
}
