// 紧接着打字按的数字还是数字（docs/requirements.md 5.3，docs/architecture.md 4.6）：边打边出的候选每个键都在变，
// 离上一个键不到 limit 的数字，人来不及看清候选就按了，多半是正好要打数字。这时在消息里带 unseen 告诉服务端，照打不选。
//
// 按按下那一刻算，和键排没排着队、服务端回得快不快无关。

import Foundation

struct FastDigit {
    /// 三个客户端一样
    static let limit: TimeInterval = 0.3

    /// 上一个键是什么时候按的；翻看候选的键（C-f 等）是冲着候选去的，不算，后面紧接着按的数字照样选
    private var last: TimeInterval = -.infinity

    /// 按了一个键：browse 是翻看候选的。
    mutating func note(at now: TimeInterval, browse: Bool = false) {
        last = browse ? -.infinity : now
    }

    /// 现在按的数字算不算接着打字。
    func isFast(at now: TimeInterval) -> Bool { now - last < FastDigit.limit }
}
