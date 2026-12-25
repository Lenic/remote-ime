// 候选条放在哪、内嵌模式下怎么跟着光标走（docs/requirements.md 第 6 节“窗口怎么跟着走”，docs/architecture.md 1.2）。
// 只算位置和时间，不碰窗口，方便测；用它的是 CandidatePanel。

import Foundation

public enum BarPlace {
    /// 离屏幕边至少留这么宽
    static let gap: CGFloat = 8
    /// 停下多久算停稳了（秒）：连着打字、连着移光标时两下之间一般不到这么久
    static let settle: TimeInterval = 0.25
    /// 挪过去用多久（秒）
    static let glide: TimeInterval = 0.15
    /// 一下离开这么远就直接到新位置，不挪（约 20 个汉字）
    static let far: CGFloat = 320

    /// 从光标开始往右放，在光标那一行下面；右边放不下往左让，下面放不下放上面，离屏幕边都留出 gap。
    /// 比屏幕还宽时保住左边：序号从左边开始。
    static func frame(_ size: NSSize, line: NSRect, visible: NSRect?) -> NSRect {
        var origin = NSPoint(x: line.minX, y: line.minY - size.height - 2)
        if let area = visible?.insetBy(dx: gap, dy: gap) {
            if origin.y < area.minY { origin.y = line.maxY + 2 }
            origin.x = max(area.minX, min(origin.x, area.maxX - size.width))
        }
        return NSRect(origin: origin, size: size)
    }

    /// 光标从 last 到了 line，正显示着的候选条对着 shown：要不要马上跟过去，不等停稳。
    /// 换了行时要马上跟：留在原处会盖住新的那一行。一下跳得很远（到段首、段尾）也是。
    static func jumps(shown: NSRect, last: NSRect, to line: NSRect) -> Bool {
        abs(line.midY - shown.midY) > max(shown.height, line.height, 8) / 2 || abs(line.minX - last.minX) > far
    }

    /// 停稳以后挪不挪：太远就直接到。
    static func glides(from a: NSPoint, to b: NSPoint) -> Bool {
        a != b && abs(a.x - b.x) <= far
    }

    /// 挪到一半在哪，t 从 0 到 1：开始快，快到时慢下来。
    static func between(_ a: NSPoint, _ b: NSPoint, at t: Double) -> NSPoint {
        let left = pow(1 - min(max(t, 0), 1), 3)
        return NSPoint(x: b.x + (a.x - b.x) * left, y: b.y + (a.y - b.y) * left)
    }
}
