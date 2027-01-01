// 每一页上每个键在哪、写什么，大小和间距照 iOS 自带的键盘（竖屏 iPhone，量过 390、402、440 点宽的）。
// 键和键之间的缝归最近的那个键。
//
// 123 页和符号页照自带的中文键盘（2026-12-31 在 iOS 27.3 的模拟器里逐个点过）：有什么符号、点完哪些会自己回到字母页。
// 只有一处不同：它的颜文字键换成了 ‘ ’。英文状态下是自带英文键盘的那些。
//
// 横屏时键分在左右两边，一边五列，两个拇指各管一边；中间三行放改法、没上屏的字、候选（KeyboardView 摆的）：
//
//    q w e r t │ 改法           ● │ y u i o p
//    a s d f g │ 没上屏的字       │ h j k l ;
//    ⇧ z x c v │ 候选           ✕ │ b n m  ⌫
//    中/英 123 [        空格        ] 上屏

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

    /// 横屏：竖着最宽的 iPhone 是 440 点。有刘海的，系统自己把两边让开了，给键盘的没有屏幕那么宽
    public static func isSplit(width: CGFloat) -> Bool { width > 500 }

    /// 一行多高，连着缝。大屏的 iPhone 高一些；横屏时屏幕本来就矮，和自带的横屏键盘一样矮
    public static func rowHeight(width: CGFloat) -> CGFloat { isSplit(width: width) ? 40 : width >= 414 ? 56 : 54 }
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
    public let pitch: CGFloat
    /// 一行多高，连着缝
    public let rowHeight: CGFloat
    /// 横屏，按键分在左右两边
    public let isSplit: Bool
    /// 竖屏、没有分号键：第二行只有 9 个键，往右挪了半个键
    private let isShifted: Bool

    public init(width: CGFloat, globe: Bool, page: Page = .letters, english: Bool = false, semicolon: Bool = true) {
        self.page = page
        isSplit = KeyLayout.isSplit(width: width)
        rowHeight = KeyLayout.rowHeight(width: width)
        isShifted = !isSplit && !semicolon
        if isSplit {
            let s = Split(width: width)
            keys = s.keys(globe: globe, page: page, english: english, semicolon: semicolon)
            pitch = s.pitch
            return
        }
        let side: CGFloat = 20 / 3, gap: CGFloat = 6, top: CGFloat = 6
        let rowHeight = self.rowHeight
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
        self.keys = keys
        pitch = unit + gap
    }

    /// 横屏左右两块的位置
    private struct Split {
        static let side: CGFloat = 20 / 3, gap: CGFloat = 6, top: CGFloat = 3.5
        let rowHeight: CGFloat
        /// 相邻两列隔多远；左边那块、右边那块从哪里开始
        let pitch: CGFloat, left: CGFloat, right: CGFloat

        init(width: CGFloat) {
            rowHeight = KeyLayout.rowHeight(width: width)
            left = Split.side
            // 键和竖屏的差不多大，拇指够得到；多出来的宽度都给中间
            pitch = min(50, max(40, (width - left * 2) * 0.064))
            right = width - Split.side + Split.gap - pitch * 5
        }

        /// 从 start 起第 slot 列、占 span 列的键
        private func frame(_ start: CGFloat, _ slot: CGFloat, span: CGFloat = 1, row: Int) -> CGRect {
            CGRect(x: start + slot * pitch, y: CGFloat(row) * rowHeight + Split.top, width: span * pitch - Split.gap, height: rowHeight - Split.top * 2)
        }

        func keys(globe: Bool, page: Page, english: Bool, semicolon: Bool) -> [Key] {
            var keys: [Key] = []
            func add(_ c: Character, _ frame: CGRect) {
                let text = String(c)
                keys.append(Key(kind: page == .letters ? .letter(text) : .symbol(KeyLayout.doubled[text] ?? text), frame: frame))
            }
            for (row, line) in KeyLayout.symbolRows(page, english: english).enumerated() {
                let line = Array(page == .letters && !semicolon ? line.filter { $0 != ";" } : line)
                // 第三行：左边第一列是大写，右边最后两列是删除；键少时宽一些，占一样大的地方
                let third = row == 2, n = third ? min(4, (line.count + 1) / 2) : 5
                for (i, c) in line.enumerated() {
                    let onLeft = i < n, k = CGFloat(onLeft ? i : i - n)
                    let span: CGFloat = !third ? 1 : onLeft ? 4 / CGFloat(n) : 3 / CGFloat(line.count - n)
                    add(c, frame(onLeft ? left : right, k * span + (third && onLeft ? 1 : 0), span: span, row: row))
                }
            }
            let first: Key.Kind = page == .letters ? .shift : .page(page == .numbers ? .symbols : .numbers)
            keys.append(Key(kind: first, frame: frame(left, 0, row: 2)))
            keys.append(Key(kind: .delete, frame: frame(right, 3, span: 2, row: 2)))
            // 空格横跨中间，两个拇指都按得到；上屏在删除的正下面
            var slot: CGFloat = 0
            for kind in (globe ? [Key.Kind.globe] : []) + [.lang, .page(page == .letters ? .numbers : .letters)] {
                keys.append(Key(kind: kind, frame: frame(left, slot, span: 1.2, row: 3)))
                slot += 1.2
            }
            let commit = frame(right, 3, span: 2, row: 3)
            var space = frame(left, slot, row: 3)
            space.size.width = commit.minX - Split.gap - space.minX
            keys.append(Key(kind: .space, frame: space))
            keys.append(Key(kind: .commit, frame: commit))
            return keys
        }

        /// 左右两块之间
        var middle: CGRect {
            let from = left + pitch * 5 + 4, to = right - 10
            return CGRect(x: from, y: 0, width: to - from, height: rowHeight * 3)
        }
    }

    /// 横屏时中间空着的三行，每一行和旁边的键一样高；竖屏没有。
    public static func middle(width: CGFloat) -> CGRect? {
        isSplit(width: width) ? Split(width: width).middle : nil
    }

    /// 离这个点最近的键。
    public func nearest(_ p: CGPoint) -> Int {
        func distance(_ r: CGRect) -> CGFloat {
            let dx = max(r.minX - p.x, 0, p.x - r.maxX), dy = max(r.minY - p.y, 0, p.y - r.maxY)
            return dx * dx + dy * dy
        }
        return keys.indices.min { distance(keys[$0].frame) < distance(keys[$1].frame) }!
    }

    /// 字母键记习惯时叫什么：就是键上的字母；第二行挪了位置的是另一处，后面加一撇。别的键没有
    func spot(_ kind: Key.Kind) -> String? {
        guard case let .letter(c) = kind else { return nil }
        return isShifted && KeyLayout.letters[1].contains(c) ? c + "'" : c
    }

    /// 手指抖动有多大（点）：约 2 毫米，论文里量的。大小不同的 iPhone，一点差不多一样大
    private static let spread: CGFloat = 12
    /// 左右隔壁的键最多差这么多：正正按在隔壁键中间的，整句不通时也救得回来
    private static let sideCost = 3.5
    /// 差得比这多的不带；最多带几个
    private static let maxCost = 6.0, maxAlso = 4

    /// 按下的是字母键 i，从落点 p 看还可能是想按哪几个字母键，最像的在前；habits 是手一直往哪边偏，照它算，
    /// 旁边的键可能比按下的还像，差多少就是负的。坐标不出这里，报出去的只有键和差多少。
    /// 电脑上评测用的 tools/src/eval/touch.ts 照着它写，两边用同一组数测。
    public func also(_ p: CGPoint, pressed i: Int, habits: TouchHabits.Hold = .init()) -> [AlsoKey] {
        guard case .letter = keys[i].kind else { return [] }
        let shifts = habits.shifts(self)
        /// 离想按这个键时平均落在的地方多远
        func distance(_ j: Int) -> CGFloat {
            let dx = keys[j].frame.midX + shifts[j].dx - p.x, dy = keys[j].frame.midY + shifts[j].dy - p.y
            return dx * dx + dy * dy
        }
        let at = keys[i].frame, pressed = distance(i)
        let others = keys.enumerated().compactMap { j, k -> AlsoKey? in
            guard j != i, case let .letter(c) = k.kind else { return nil }
            var cost = Double((distance(j) - pressed) / (2 * KeyLayout.spread * KeyLayout.spread))
            if k.frame.midY == at.midY, abs(k.frame.midX - at.midX) < pitch * 1.5 { cost = min(cost, KeyLayout.sideCost) }
            return cost <= KeyLayout.maxCost ? AlsoKey(key: c, cost: (cost * 100).rounded() / 100) : nil
        }
        return Array(others.sorted { $0.cost < $1.cost }.prefix(KeyLayout.maxAlso))
    }
}
