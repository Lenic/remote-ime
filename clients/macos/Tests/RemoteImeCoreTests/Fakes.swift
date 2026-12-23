// 测试用的假连接、手动拨的时钟和假文本框。

import Foundation
@testable import RemoteImeCore

final class ManualScheduler: Scheduler {
    private final class Task: Cancellable {
        var due: TimeInterval
        let interval: TimeInterval?
        let block: () -> Void
        var cancelled = false
        init(due: TimeInterval, interval: TimeInterval?, block: @escaping () -> Void) {
            self.due = due
            self.interval = interval
            self.block = block
        }
        func cancel() { cancelled = true }
    }

    private(set) var time: TimeInterval = 1000
    private var tasks: [Task] = []

    func now() -> TimeInterval { time }

    func after(_ seconds: TimeInterval, _ block: @escaping () -> Void) -> Cancellable {
        let t = Task(due: time + seconds, interval: nil, block: block)
        tasks.append(t)
        return t
    }

    func every(_ seconds: TimeInterval, _ block: @escaping () -> Void) -> Cancellable {
        let t = Task(due: time + seconds, interval: seconds, block: block)
        tasks.append(t)
        return t
    }

    /// 时间往前拨，到点的计时器按时间顺序跑。
    func advance(_ seconds: TimeInterval) {
        let end = time + seconds
        while true {
            tasks.removeAll { $0.cancelled }
            guard let next = tasks.filter({ $0.due <= end }).min(by: { $0.due < $1.due }) else { break }
            time = next.due
            if let i = next.interval { next.due += i } else { next.cancelled = true }
            next.block()
        }
        time = end
    }
}

final class FakeTransport: Transport {
    var onOpen: (() -> Void)?
    var onText: ((String) -> Void)?
    var onClose: ((String) -> Void)?
    private(set) var sent: [[String: Any]] = []
    private(set) var connected = false
    private(set) var closed = false

    func connect() { connected = true }
    func send(_ text: String) {
        sent.append((try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] ?? [:])
    }
    func close() { closed = true }

    // ---- 测试里扮演服务端 ----
    func open() { onOpen?() }
    func drop(_ why: String = "断了") { onClose?(why) }
    func reply(_ o: [String: Any]) {
        let data = try! JSONSerialization.data(withJSONObject: o)
        onText?(String(decoding: data, as: UTF8.self))
    }
    var last: [String: Any] { sent.last ?? [:] }
    var lastSeq: Int { last["seq"] as? Int ?? -1 }
    var types: [String] { sent.map { $0["type"] as? String ?? "?" } }
}

final class FakeOwner: SegmentOwner {
    var context: String? = "说："
    /// 上屏的文字（应用里的文字）
    var doc = ""
    /// 现在画着的段（marked text，带词间分隔符）
    var marked: String?
    /// 现在画着的段的文字（不带分隔符）
    var shown: String?
    var events: [String] = []

    func contextBefore(max: Int) -> String? { context.map { String($0.suffix(max)) } }
    func show(_ state: SegmentState, config: Config) {
        marked = Display.marked(state, config: config).text
        shown = state.text
        events.append("show \(marked!)")
    }
    func clear() {
        marked = nil
        shown = nil
        events.append("clear")
    }
    func insert(_ text: String) {
        marked = nil
        shown = nil
        doc += text
        events.append("insert \(text)")
    }
}

/// 一个汉字单元。
func hz(_ text: String, _ keys: String, lock: Int? = nil) -> [String: Any] {
    var u: [String: Any] = ["kind": "hanzi", "text": text, "keys": keys]
    if let lock = lock { u["lockId"] = lock }
    return u
}

func stateMsg(_ seq: Int, _ segId: String, _ units: [[String: Any]], cursor: Int? = nil, candidates: [String]? = nil,
              lang: String = "zh", leader: String? = nil, english: [String]? = nil, highlight: Int = -1) -> [String: Any] {
    let text = units.map { $0["text"] as! String }.joined()
    var state: [String: Any] = ["units": units, "cursor": cursor ?? units.count, "lang": lang, "text": text]
    if let c = candidates {
        state["candidates"] = ["items": c.map { ["text": $0, "kind": "word"] }, "page": 0, "pages": 1, "highlight": 0]
    } else if let c = english {
        state["candidates"] = ["items": c.map { ["text": $0, "kind": "en"] }, "page": 0, "pages": 1, "highlight": highlight, "dismiss": true]
    } else {
        state["candidates"] = NSNull()
    }
    if let l = leader { state["leader"] = l }
    return ["type": "seg.state", "seq": seq, "segId": segId, "state": state]
}

/// 一次按键：字母、数字等不带修饰键的字符，或者 Emacs 写法（RET、C-g、M-f、<left>）。
func key(_ name: String) -> KeyInput {
    switch name {
    case "RET": return KeyInput(keyCode: 36, characters: "\r", mods: [])
    case "SPC": return KeyInput(keyCode: 49, characters: " ", mods: [])
    case "DEL": return KeyInput(keyCode: 51, characters: "\u{7f}", mods: [])
    case "<escape>": return KeyInput(keyCode: 53, characters: "\u{1b}", mods: [])
    case "<left>": return KeyInput(keyCode: 123, characters: "\u{F702}", mods: [])
    case "TAB": return KeyInput(keyCode: 48, characters: "\t", mods: [])
    default: break
    }
    if name.hasPrefix("C-") {
        let ch = String(name.dropFirst(2))
        let code = KeyName.ansi.first { $0.value == ch }!.key
        return KeyInput(keyCode: code, characters: "\u{07}", mods: [.control])
    }
    if name.hasPrefix("M-") {
        let ch = String(name.dropFirst(2))
        let code = KeyName.ansi.first { $0.value == ch }!.key
        return KeyInput(keyCode: code, characters: "ƒ", mods: [.option])
    }
    let lower = name.lowercased()
    let code = KeyName.ansi.first { $0.value == lower }?.key ?? 0
    return KeyInput(keyCode: code, characters: name, mods: name != lower ? [.shift] : [])
}
