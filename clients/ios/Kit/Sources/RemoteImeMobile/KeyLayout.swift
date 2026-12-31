// 每一页上每个键在哪、写什么，大小和间距照 iOS 自带的键盘（竖屏 iPhone，量过 390、402、440 点宽的）。
// 键和键之间的缝归最近的那个键。
//
// 123 页和符号页照自带的中文键盘（2026-12-31 在 iOS 27.3 的模拟器里逐个点过）：有什么符号、点完哪些会自己回到字母页。
// 只有一处不同：它的颜文字键换成了 ‘ ’。英文状态下是自带英文键盘的那些。

import CoreGraphics
import Foundation
import RemoteImeCore

public struct KeyLayout {
    public enum Page: Equatable, Sendable {
        case letters, numbers, symbols
    }

    public struct Key: Equatable {
        public enum Kind: Equatable {
            case letter(String)
            case symbol(String)
            case space, delete, commit, lang, shift
            /// 换到哪一页
            case page(Page)
            /// 换键盘的地球键：系统没有自己画时才放
            case globe
        }
        public var kind: Kind
        public var frame: CGRect
    }

    /// 一行多高，连着下面的缝。大屏的 iPhone 高一些；横屏很宽，不能再高
    public static func rowHeight(width: CGFloat) -> CGFloat { (414 ... 500).contains(width) ? 56 : 54 }
    public static func height(width: CGFloat) -> CGFloat { rowHeight(width: width) * 4 }

    /// 第二行末尾的分号：微软、搜狗、紫光双拼里它是 ing，不放就打不出“行”；别的方案用不着，不放
    static let letters = ["qwertyuiop", "asdfghjkl;", "zxcvbnm"]
    static let digits = "1234567890"
    static func symbolRows(_ page: Page, english: Bool) -> [String] {
        switch (page, english) {
        case (.letters, _): return letters
        case (.numbers, false): return [digits, "-/：；（）￥@“”", "。，、？！."]
        case (.numbers, true): return [digits, "-/:;()$&@\"", ".,?!'"]
        case (.symbols, false): return ["【】｛｝#%^*+=", "_—\\｜～《》$&·", "…，‘’？！'"]
        case (.symbols, true): return ["[]{}#%^*+=", "_\\|~<>€£¥•", ".,?!'"]
        }
    }

    /// 键上写的一个，打出来是两个字符的
    private static let doubled = ["—": "——", "…": "……"]

    /// 点了这个符号以后，自己回到字母页。
    public static func returnsToLetters(_ symbol: String, english: Bool) -> Bool {
        if english { return symbol == "'" }
        return !(digits + "-/：￥.～$").contains(symbol) && !doubled.values.contains(symbol)
    }

    public let page: Page
    public let keys: [Key]
    /// 相邻两个字母键的中心隔多远
    private let pitch: CGFloat

    public init(width: CGFloat, globe: Bool, page: Page = .letters, english: Bool = false, semicolon: Bool = true) {
        let side: CGFloat = 20 / 3, gap: CGFloat = 6, top: CGFloat = 6
        let rowHeight = KeyLayout.rowHeight(width: width)
        let h = rowHeight - 11
        let unit = (width - side * 2 - gap * 9) / 10
        let wide = unit * 1.34
        /// 第三行第 i 个字母的左边；最后一行的键和它们对齐
        func third(_ i: CGFloat) -> CGFloat { side + (i + 1.5) * (unit + gap) }
        func y(_ row: Int) -> CGFloat { CGFloat(row) * rowHeight + top }
        var keys: [Key] = []
        for (row, line) in KeyLayout.symbolRows(page, english: english).enumerated() {
            let line = page == .letters && !semicolon ? line.filter { $0 != ";" } : line
            let n = CGFloat(line.count)
            // 符号页的第三行没有 7 个时，每个键宽一些，占一样大的地方
            let w = page != .letters && row == 2 ? (unit * 7 + gap * 6 - gap * (n - 1)) / n : unit
            let x = (width - n * w - (n - 1) * gap) / 2
            for (i, c) in line.enumerated() {
                let text = String(c)
                keys.append(Key(kind: page == .letters ? .letter(text) : .symbol(KeyLayout.doubled[text] ?? text),
                                frame: CGRect(x: x + CGFloat(i) * (w + gap), y: y(row), width: w, height: h)))
            }
        }
        let left: Key.Kind = page == .letters ? .shift : .page(page == .numbers ? .symbols : .numbers)
        keys.append(Key(kind: left, frame: CGRect(x: side, y: y(2), width: wide, height: h)))
        keys.append(Key(kind: .delete, frame: CGRect(x: width - side - wide, y: y(2), width: wide, height: h)))
        var x = side
        // 两个小键一起到 z 的右边，空格从 x 到 n，上屏从 m 开始。切换中英在最左边，和常见的中文输入法一样
        let small = (third(0) + unit - side - gap) / 2
        for kind in (globe ? [Key.Kind.globe] : []) + [.lang, .page(page == .letters ? .numbers : .letters)] {
            keys.append(Key(kind: kind, frame: CGRect(x: x, y: y(3), width: small, height: h)))
            x += small + gap
        }
        let commit = third(6)
        keys.append(Key(kind: .space, frame: CGRect(x: x, y: y(3), width: commit - gap - x, height: h)))
        keys.append(Key(kind: .commit, frame: CGRect(x: commit, y: y(3), width: width - side - commit, height: h)))
        self.page = page
        self.keys = keys
        pitch = unit + gap
    }

    /// 离这个点最近的键。
    public func nearest(_ p: CGPoint) -> Int {
        func distance(_ r: CGRect) -> CGFloat {
            let dx = max(r.minX - p.x, 0, p.x - r.maxX), dy = max(r.minY - p.y, 0, p.y - r.maxY)
            return dx * dx + dy * dy
        }
        return keys.indices.min { distance(keys[$0].frame) < distance(keys[$1].frame) }!
    }

    /// 按下的是字母键 i，落点 p 旁边还有哪个字母键也很近；差得超过半个键宽就不算。
    public func near(_ p: CGPoint, pressed i: Int) -> NearKey? {
        func distance(_ r: CGRect) -> CGFloat { hypot(r.midX - p.x, r.midY - p.y) }
        let others = keys.enumerated().compactMap { j, k -> (String, CGFloat)? in
            if j != i, case let .letter(c) = k.kind { return (c, distance(k.frame)) } else { return nil }
        }
        guard case .letter = keys[i].kind, let (key, d) = others.min(by: { $0.1 < $1.1 }) else { return nil }
        let gap = max(0, Double((d - distance(keys[i].frame)) / pitch))
        return gap <= 0.5 ? NearKey(key: key, gap: (gap * 100).rounded() / 100) : nil
    }
}
