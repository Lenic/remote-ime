// 字母页上每个键在哪，大小和间距照 iOS 自带的键盘（竖屏 iPhone）。键和键之间的缝归最近的那个键。

import CoreGraphics
import Foundation

public struct KeyLayout {
    public struct Key: Equatable {
        public enum Kind: Equatable {
            case letter(String)
            case space, delete, commit, lang
            /// 换键盘的地球键：系统没有自己画时才放
            case globe
        }
        public var kind: Kind
        public var frame: CGRect
    }

    public static let rowHeight: CGFloat = 54
    public static let height = rowHeight * 4

    /// 第二行末尾的分号：微软、搜狗、紫光双拼里它是 ing，不放就打不出“行”
    static let rows = ["qwertyuiop", "asdfghjkl;", "zxcvbnm"]

    public let keys: [Key]

    public init(width: CGFloat, globe: Bool) {
        let side: CGFloat = 3, gap: CGFloat = 6, top: CGFloat = 6
        let h = KeyLayout.rowHeight - 12
        let unit = (width - side * 2 - gap * 9) / 10
        func y(_ row: Int) -> CGFloat { CGFloat(row) * KeyLayout.rowHeight + top }
        var keys: [Key] = []
        for (row, letters) in KeyLayout.rows.enumerated() {
            let n = CGFloat(letters.count)
            let x = (width - n * unit - (n - 1) * gap) / 2
            for (i, c) in letters.enumerated() {
                keys.append(Key(kind: .letter(String(c)), frame: CGRect(x: x + CGFloat(i) * (unit + gap), y: y(row), width: unit, height: h)))
            }
        }
        let wide = unit * 1.3
        keys.append(Key(kind: .delete, frame: CGRect(x: width - side - wide, y: y(2), width: wide, height: h)))
        var x = side
        if globe {
            keys.append(Key(kind: .globe, frame: CGRect(x: x, y: y(3), width: wide, height: h)))
            x += wide + gap
        }
        keys.append(Key(kind: .lang, frame: CGRect(x: x, y: y(3), width: wide, height: h)))
        x += wide + gap
        let commit = unit * 2.5
        keys.append(Key(kind: .space, frame: CGRect(x: x, y: y(3), width: width - side - commit - gap - x, height: h)))
        keys.append(Key(kind: .commit, frame: CGRect(x: width - side - commit, y: y(3), width: commit, height: h)))
        self.keys = keys
    }

    /// 离这个点最近的键。
    public func nearest(_ p: CGPoint) -> Int {
        func distance(_ r: CGRect) -> CGFloat {
            let dx = max(r.minX - p.x, 0, p.x - r.maxX), dy = max(r.minY - p.y, 0, p.y - r.maxY)
            return dx * dx + dy * dy
        }
        return keys.indices.min { distance(keys[$0].frame) < distance(keys[$1].frame) }!
    }
}
