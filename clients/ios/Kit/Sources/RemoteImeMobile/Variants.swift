// 长按符号出来的那一排：有哪几个、各在哪边，照 iOS 自带的中文、英文键盘（2026-12-31 在 iOS 27.3 的模拟器里逐个长按过）。
//
// 和自带的不一样的：自带中文键盘的 ¥ 那排有两个 $，这里只留一个；= 的那排改到左边，好让 = 正对着手指；
// 我们的 … 键打出来是两个，所以那排里多一个单个的；英文的 $ 在自带的日区键盘上是 ¥，照它的那排换了位置。

import CoreGraphics

public struct Variants: Equatable, Sendable {
    /// 从左到右，包括键上写的那个
    public let items: [String]
    /// 键上写的是第几个
    public let base: Int

    /// 方括号里的是键上写的
    private static let chinese = parse([
        "[1] 一 壹 １ ① ⑴ ⒈ ❶ ㊀ ㈠",
        "贰 [2] 二 ２ ② ⑵ ⒉ ❷ ㊁ ㈡",
        "③ 叁 [3] 三 ３ ⑶ ⒊ ❸ ㊂ ㈢",
        "⒋ ④ 肆 [4] 四 ４ ⑷ ❹ ㊃ ㈣",
        "㊄ ⒌ ⑤ 伍 [5] 五 ５ ⑸ ❺ ㈤",
        "㊅ ⒍ ⑥ 陆 六 [6] ６ ⑹ ❻ ㈥",
        "㈦ ㊆ ⒎ ⑦ 柒 七 [7] ７ ⑺ ❼",
        "㈧ ㊇ ❽ ⒏ ⑧ 捌 八 [8] ８ ⑻",
        "㈨ ㊈ ❾ ⒐ ⑼ ⑨ 玖 九 [9] ９",
        "° ⓪ 零 ０ [0]",
        "[-] — － – •", "[/] ／ \\", "[：] :", "[；] ;", "[（] (", ") [）]",
        "₽ ₩ £ € $ ¥ [￥]", "[@] ＠", "『 「 ＂ \" [“]", "』 」 ＂ \" [”]",
        "[。] …… …", ", [，]", "[？] ?", "! [！]", "… ． [.]",
        "[【] ［ [ 〔", "[】] ］ ] 〕", "[｛] {", "[｝] }", "[#] ＃", "‰ ％ [%]", "＾ [^]", "[*] ＊", "＋ [+]", "≈ ≠ ＝ [=]",
        "[_] ＿", "[\\] ＼", "[｜] |", "~ [～]", "[《] 〈 < ＜", "＞ > 〉 [》]", "§ ＆ [&]", "° • [·]",
        "[……] … ⋯", "` ‘ ’ ＇ [']",
    ])
    private static let english = parse([
        "° [0]", "[-] – — •", "[/] \\", "₽ ₩ £ € ¥ [$] ¢", "[&] §", "« » „ “ ” [\"]",
        "[.] …", "[?] ¿", "[!] ¡", "` ‘ ’ [']", "[%] ‰", "≈ ≠ [=]",
    ])

    private static func parse(_ rows: [String]) -> [String: Variants] {
        Dictionary(uniqueKeysWithValues: rows.map { row in
            var items = row.split(separator: " ").map(String.init)
            let base = items.firstIndex { $0.count > 2 && $0.hasPrefix("[") && $0.hasSuffix("]") }!
            items[base] = String(items[base].dropFirst().dropLast())
            return (items[base], Variants(items: items, base: base))
        })
    }

    /// 长按这个符号出哪一排；没有的是 nil。
    public static func of(_ symbol: String, english: Bool) -> Variants? { (english ? Variants.english : chinese)[symbol] }

    /// 和键上写的只差全角、半角的，看不出区别，要标上。
    public func widthMark(_ i: Int) -> String? {
        guard i != base else { return nil }
        if Variants.wide(items[base]) == items[i] { return "全" }
        return Variants.wide(items[i]) == items[base] ? "半" : nil
    }

    private static func wide(_ s: String) -> String? {
        if s == "¥" { return "￥" }
        guard s.unicodeScalars.count == 1, let c = s.unicodeScalars.first, (0x21 ... 0x7E).contains(c.value) else { return nil }
        return String(UnicodeScalar(c.value + 0xFEE0)!)
    }

    /// 一格多宽、整排多大：尽量让键上写的那个正对着键，放不下就往里挪。
    public func frame(over key: CGRect, width: CGFloat) -> (panel: CGRect, cell: CGFloat) {
        let edge: CGFloat = 2, n = CGFloat(items.count)
        let cell = min(key.width + 4, (width - edge * 2 - Variants.padding * 2) / n)
        let w = cell * n + Variants.padding * 2
        let x = key.midX - (CGFloat(base) + 0.5) * cell - Variants.padding
        return (CGRect(x: min(max(edge, x), width - edge - w), y: key.minY - 5 - Variants.height, width: w, height: Variants.height), cell)
    }

    public static let padding: CGFloat = 8, height: CGFloat = 62

    /// 出来以后手指横着挪了 dx，现在是第几个。从键上写的那个数起，不管手指按在键的哪里，刚出来时一定是它。
    public func index(moved dx: CGFloat, cell: CGFloat) -> Int {
        min(max(0, base + Int((dx / cell).rounded())), items.count - 1)
    }
}
