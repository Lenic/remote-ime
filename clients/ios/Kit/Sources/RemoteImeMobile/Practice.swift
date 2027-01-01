// “按一遍”：照着打十几句，量出手往哪边偏。知道该按哪个键，所以落点离它多远就是偏多少。
// 落点只在内存里，全部打完才算出平均值；半路退出什么都不留。

import CoreGraphics
import Foundation
import JavaScriptCore

public struct Practice {
    public struct Sentence: Codable, Equatable, Sendable {
        public var text: String
        /// 要按的键，一个字两个
        public var keys: String
        public init(text: String, keys: String) { (self.text, self.keys) = (text, keys) }
    }

    /// 按双拼方案挑好的句子
    public struct Script: Codable, Equatable, Sendable {
        public var scheme: String
        public var semicolon: Bool
        public var sentences: [Sentence]
        public init(scheme: String, semicolon: Bool, sentences: [Sentence]) {
            (self.scheme, self.semicolon, self.sentences) = (scheme, semicolon, sentences)
        }

        /// js 是 Engine/practice.ts 打成的。computer 是电脑的配置那一帧，没连过是空的；scheme 是手机上选的方案，空的是和电脑一样。
        public static func load(_ js: URL, computer: String, scheme: String) -> Script? {
            guard let code = try? String(contentsOf: js, encoding: .utf8), let c = JSContext() else { return nil }
            c.evaluateScript(code)
            guard let out = c.objectForKeyedSubscript("practice")?.call(withArguments: [computer, scheme]), out.isString,
                  let script = try? JSONDecoder().decode(Script.self, from: Data(out.toString().utf8)), !script.sentences.isEmpty else { return nil }
            return script
        }
    }

    private struct Tap {
        var spot: String
        var x: CGFloat, y: CGFloat
    }

    public let script: Script
    private let keys: [Character]
    private var taps: [Tap] = []

    public init(_ script: Script) {
        self.script = script
        keys = script.sentences.flatMap { Array($0.keys) }
    }

    public var isDone: Bool { taps.count == keys.count }
    public var progress: Double { Double(taps.count) / Double(max(1, keys.count)) }
    /// 接下来该按哪个键；打完了是 nil
    public var next: String? { isDone ? nil : String(keys[taps.count]) }
    /// 在打第几句，这一句打完了几个键；打完了停在最后一句的末尾
    public var place: (sentence: Int, keys: Int) {
        var left = taps.count
        for (i, s) in script.sentences.enumerated() {
            if left < s.keys.count { return (i, left) }
            left -= s.keys.count
        }
        return (script.sentences.count - 1, script.sentences.last?.keys.count ?? 0)
    }

    /// 离该按的键这么远以内，算是想按它、按偏了：左右一个半键多一点，上下不到一行。再远就是按错了键
    private static let reach = (x: CGFloat(1.6), y: CGFloat(0.9))

    /// 手指落在 p（KeyLayout 的坐标）。返回 false 是离得太远，不算。
    public mutating func tap(_ p: CGPoint, _ layout: KeyLayout) -> Bool {
        guard let next = next, let key = layout.keys.first(where: { $0.kind == .letter(next) }), let spot = layout.spot(key.kind) else { return false }
        let x = p.x - key.frame.midX, y = p.y - key.frame.midY
        guard abs(x) <= layout.pitch * Practice.reach.x, abs(y) <= layout.rowHeight * Practice.reach.y else { return false }
        taps.append(Tap(spot: spot, x: x, y: y))
        return true
    }

    /// 删除键：退回一个，刚才那一下不算
    public mutating func back() { _ = taps.popLast() }

    /// 离同一个键别的落点这么远（点，约 4 毫米）的不算进平均：多半是想错了键，按到隔壁去了
    private static let stray: CGFloat = 24

    /// 打完了，每个键平均偏多少
    public var result: TouchHabits.Hold {
        func middle(_ v: [CGFloat]) -> CGFloat {
            let s = v.sorted(), i = s.count / 2
            return s.count % 2 == 1 ? s[i] : (s[i - 1] + s[i]) / 2
        }
        var hold = TouchHabits.Hold()
        for (spot, all) in Dictionary(grouping: taps, by: \.spot) {
            let x = middle(all.map(\.x)), y = middle(all.map(\.y))
            let kept = all.filter { hypot($0.x - x, $0.y - y) <= Practice.stray }
            guard !kept.isEmpty else { continue }
            let n = CGFloat(kept.count)
            hold.spots[spot] = TouchHabits.Mean(n: kept.count, x: Double(kept.map(\.x).reduce(0, +) / n), y: Double(kept.map(\.y).reduce(0, +) / n))
        }
        return hold
    }
}
