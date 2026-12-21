// 段在应用里怎么画（docs/architecture.md 第 3 节“段的显示样式”）：用系统的 marked text，
// 没锁定的字细下划线，锁定的字粗下划线；词间分隔符（配置 separator，默认中点）画在 sep 的单元前面，
// 光标和分隔符在同一位置时，光标画在分隔符右边（表示光标在下一个词的开头）。
//
// 这里只算文字、每一段用哪种下划线、光标在第几个 UTF-16 单位（NSRange 用的单位）；AppKit 的属性在外壳里加。

import Foundation

public struct MarkedText: Equatable, Sendable {
    public struct Run: Equatable, Sendable {
        /// UTF-16 单位
        public var location: Int
        public var length: Int
        public var locked: Bool
    }

    public var text: String
    /// 按顺序首尾相接，覆盖整段文字；相邻的同一个锁定词（或同是没锁定的字）并成一段
    public var runs: [Run]
    /// 光标位置（UTF-16 单位）
    public var cursor: Int
}

public enum Display {
    public static func marked(_ state: SegmentState, separator: String) -> MarkedText {
        var text = ""
        var runs: [MarkedText.Run] = []
        var cursor: Int?
        var pos = 0
        // 每段的“样式键”：没锁定是 nil，锁定是 lockId；同一个键的相邻部分并在一起
        var runKey: Int?? = .none

        func append(_ s: String, key: Int?) {
            let n = (s as NSString).length
            guard n > 0 else { return }
            if case .some(let k) = runKey, k == key, var last = runs.popLast() {
                last.length += n
                runs.append(last)
            } else {
                runs.append(.init(location: pos, length: n, locked: key != nil))
                runKey = .some(key)
            }
            text += s
            pos += n
        }

        for (i, u) in state.units.enumerated() {
            if u.sep == true {
                // 分隔符本身不属于哪个词，画细线
                append(separator, key: nil)
            }
            if i == state.cursor { cursor = pos }
            append(u.text, key: u.lockId)
        }
        return MarkedText(text: text, runs: runs, cursor: cursor ?? pos)
    }
}

// MARK: - 候选条

extension Display {
    /// 交给候选条页面（server/web/bar.html 的 remoteIme.render）的 JSON；没有候选时 nil（候选条收起）。
    /// id 是第几次画，页面画完回报时带回来。
    /// withSegment：段也画在候选条里（终端，应用里不放未确认的文字），这时没有候选也要画。
    public static func barPayload(_ state: SegmentState, config: Config, withSegment: Bool = false, id: Int = 0) -> String? {
        var o: [String: Any] = [
            "orientation": config.barOrientation == "vertical" ? "vertical" : "horizontal",
            "id": id,
        ]
        if let bar = state.candidates, !bar.items.isEmpty {
            o["candidates"] = [
                "items": bar.items.map { ["text": $0.text] },
                "page": bar.page,
                "pages": bar.pages,
                "highlight": bar.highlight,
            ] as [String: Any]
        } else if !withSegment {
            return nil
        }
        if withSegment {
            o["segment"] = [
                "units": state.units.map { u -> [String: Any] in
                    var d: [String: Any] = ["text": u.text]
                    if u.locked { d["locked"] = true }
                    if u.sep == true { d["sep"] = true }
                    return d
                },
                "cursor": state.cursor,
                "separator": config.separator,
            ] as [String: Any]
        }
        guard let data = try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys]) else { return nil }
        return String(decoding: data, as: UTF8.self)
    }

    /// 候选条页面的地址：和 WebSocket 同一个主机和端口，ws 换成 http、wss 换成 https。
    public static func barPageURL(webSocket url: URL) -> URL? {
        guard var c = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        switch c.scheme?.lowercased() {
        case "ws": c.scheme = "http"
        case "wss": c.scheme = "https"
        default: return nil
        }
        c.path = "/web/bar.html"
        c.query = nil
        c.fragment = nil
        return c.url
    }
}
