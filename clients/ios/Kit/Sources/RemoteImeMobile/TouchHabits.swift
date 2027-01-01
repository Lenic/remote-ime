// 手一直往哪边偏：“按一遍”量出来的，每个键按过几次、平均落在离它中心多远的地方（docs/architecture.md 4.10）。
// 只有次数和平均值，没有打过什么、先后。只存在手机上（SharedStore 的 touch.json），不传电脑。

import CoreGraphics
import Foundation

public struct TouchHabits: Codable, Equatable, Sendable {
    /// 一个键按过几次，平均往右、往下偏几点
    public struct Mean: Codable, Equatable, Sendable {
        public var n: Int
        public var x: Double, y: Double

        public init(n: Int = 0, x: Double = 0, y: Double = 0) { (self.n, self.x, self.y) = (n, x, y) }

        /// 两份合起来，按次数算
        static func + (a: Mean, b: Mean) -> Mean {
            let n = a.n + b.n
            guard n > 0 else { return a }
            return Mean(n: n, x: (a.x * Double(a.n) + b.x * Double(b.n)) / Double(n), y: (a.y * Double(a.n) + b.y * Double(b.n)) / Double(n))
        }

        /// 次数少时往 other 靠，当作在那里多按了 times 次
        func leaning(to other: Mean, _ times: Int) -> Mean { self + Mean(n: times, x: other.x, y: other.y) }
    }

    /// 一种拿法：竖着，或者横着
    public struct Hold: Codable, Equatable, Sendable {
        /// 键在哪（KeyLayout.spot）→ 平均偏多少
        public var spots: [String: Mean] = [:]
        public init() {}

        public var isEmpty: Bool { spots.isEmpty }
        /// 一共按过几次
        public var count: Int { spots.values.reduce(0) { $0 + $1.n } }

        public mutating func add(_ other: Hold) { spots.merge(other.spots) { $0 + $1 } }

        /// 左手按的键，别的归右手
        private static let left = Set("qwertasdfgzxcv")
        /// 一只手、一个键按得少时，往 0、往这只手的平均靠多少
        private static let handPrior = 10, keyPrior = 3

        /// 这套键位上每个键算它偏多少，和 layout.keys 一一对应。没按过的键用同一只手的平均；一次都没按过就都是 0。
        /// 电脑上评测用的 tools/src/eval/touch.ts（habitOf）算法一样，两边用同一组数测。
        func shifts(_ layout: KeyLayout) -> [CGVector] {
            guard !isEmpty else { return Array(repeating: .zero, count: layout.keys.count) }
            func isLeft(_ spot: String) -> Bool { spot.first.map(Hold.left.contains) ?? false }
            func hand(_ left: Bool) -> Mean {
                spots.filter { isLeft($0.key) == left }.values.reduce(Mean(), +).leaning(to: Mean(), Hold.handPrior)
            }
            let hands = (left: hand(true), right: hand(false))
            return layout.keys.map { key in
                guard let spot = layout.spot(key.kind) else { return .zero }
                let m = (spots[spot] ?? Mean()).leaning(to: isLeft(spot) ? hands.left : hands.right, Hold.keyPrior)
                return CGVector(dx: m.x, dy: m.y)
            }
        }

        /// 一个容易按偏的键
        public struct Leaning: Equatable, Sendable {
            public var key: String
            /// 往右、往下偏几点
            public var x: Double, y: Double
        }

        /// 偏出一个键的这么多才算：再小分不清是偏还是抖
        private static let noticeable: CGFloat = 0.15

        /// 容易按偏的键，偏得多的在前。只看按过的。
        public func leanings(_ layout: KeyLayout) -> [Leaning] {
            zip(layout.keys, shifts(layout)).compactMap { key, d -> (Leaning, CGFloat)? in
                guard case let .letter(c) = key.kind, let spot = layout.spot(key.kind), spots[spot] != nil else { return nil }
                let far = max(abs(d.dx) / layout.pitch, abs(d.dy) / layout.rowHeight)
                return far >= Hold.noticeable ? (Leaning(key: c, x: d.dx, y: d.dy), far) : nil
            }.sorted { $0.1 > $1.1 }.map(\.0)
        }

        /// 每个按过的键中心在哪、平均落在哪，画图用
        public func points(_ layout: KeyLayout) -> [(key: String, center: CGPoint, at: CGPoint)] {
            zip(layout.keys, shifts(layout)).compactMap { key, d in
                guard case let .letter(c) = key.kind, let spot = layout.spot(key.kind), spots[spot] != nil else { return nil }
                let center = CGPoint(x: key.frame.midX, y: key.frame.midY)
                return (c, center, CGPoint(x: center.x + d.dx, y: center.y + d.dy))
            }
        }
    }

    public var upright = Hold(), sideways = Hold()
    public init() {}

    public var isEmpty: Bool { upright.isEmpty && sideways.isEmpty }

    /// 横屏、按键分在两边的是 split
    public subscript(split split: Bool) -> Hold {
        get { split ? sideways : upright }
        set { if split { sideways = newValue } else { upright = newValue } }
    }
}
