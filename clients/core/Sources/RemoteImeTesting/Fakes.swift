// 测试用的假连接、手动拨的时钟，和服务端回的消息。

import Foundation
import RemoteImeCore

public final class ManualScheduler: Scheduler {
    public init() {}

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

    public private(set) var time: TimeInterval = 1000
    private var tasks: [Task] = []

    public func now() -> TimeInterval { time }

    public func after(_ seconds: TimeInterval, _ block: @escaping () -> Void) -> Cancellable {
        let t = Task(due: time + seconds, interval: nil, block: block)
        tasks.append(t)
        return t
    }

    public func every(_ seconds: TimeInterval, _ block: @escaping () -> Void) -> Cancellable {
        let t = Task(due: time + seconds, interval: seconds, block: block)
        tasks.append(t)
        return t
    }

    /// 时间往前拨，到点的计时器按时间顺序跑。
    public func advance(_ seconds: TimeInterval) {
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

public final class FakeTransport: Transport {
    public init() {}

    public var onOpen: (() -> Void)?
    public var onText: ((String) -> Void)?
    public var onClose: ((String) -> Void)?
    public private(set) var sent: [[String: Any]] = []
    public private(set) var connected = false
    public private(set) var closed = false

    public func connect() { connected = true }
    public func send(_ text: String) {
        sent.append((try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] ?? [:])
    }
    public func close() { closed = true }

    // ---- 测试里扮演服务端 ----
    public func open() { onOpen?() }
    public func drop(_ why: String = "断了") { onClose?(why) }
    public func reply(_ o: [String: Any]) {
        let data = try! JSONSerialization.data(withJSONObject: o)
        onText?(String(decoding: data, as: UTF8.self))
    }
    public var last: [String: Any] { sent.last ?? [:] }
    public var lastSeq: Int { last["seq"] as? Int ?? -1 }
    public var types: [String] { sent.map { $0["type"] as? String ?? "?" } }
}

/// 一个汉字单元。
public func hz(_ text: String, _ keys: String, lock: Int? = nil) -> [String: Any] {
    var u: [String: Any] = ["kind": "hanzi", "text": text, "keys": keys]
    if let lock = lock { u["lockId"] = lock }
    return u
}

public func stateMsg(_ seq: Int, _ segId: String, _ units: [[String: Any]], cursor: Int? = nil, candidates: [String]? = nil,
              lang: String = "zh", leader: String? = nil, english: [String]? = nil, highlight: Int = -1, tail: [String]? = nil) -> [String: Any] {
    let text = units.map { $0["text"] as! String }.joined()
    var state: [String: Any] = ["units": units, "cursor": cursor ?? units.count, "lang": lang, "text": text]
    if let c = candidates {
        state["candidates"] = ["items": c.map { ["text": $0, "kind": "word"] }, "page": 0, "pages": 1, "highlight": 0]
        state["picking"] = true
    } else if let c = english {
        state["candidates"] = ["items": c.map { ["text": $0, "kind": "en"] }, "page": 0, "pages": 1, "highlight": highlight, "dismiss": true]
    } else if let c = tail { // 打字时的中文候选
        state["candidates"] = ["items": c.map { ["text": $0, "kind": "word"] }, "page": 0, "pages": 2, "highlight": highlight]
    } else {
        state["candidates"] = NSNull()
    }
    if let l = leader { state["leader"] = l }
    return ["type": "seg.state", "seq": seq, "segId": segId, "state": state]
}
