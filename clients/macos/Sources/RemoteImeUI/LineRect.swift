// 应用报的“段里第几个字在屏幕哪里”能不能用。候选条和光标旁的提示都靠它定位。
//
// 应用给不出时没有统一的说法：有的给零矩形，有的给零大小或屏幕外的位置。直接拿来用，面板就跑到屏幕左下角
// （英文候选刚做出来时就是这样：光标在段尾，光标处没有字）。所以先挑一遍，都不能用再由面板自己找地方放。

import Foundation

public enum LineRect {
    /// 能不能用：不是零大小、不正好在坐标原点（主屏幕的左下角），而且在某个屏幕里。
    /// 只有宽或高是零的照用：光标的宽度本来就可以是零。
    public static func usable(_ r: NSRect, screens: [NSRect]) -> Bool {
        guard [r.origin.x, r.origin.y, r.width, r.height].allSatisfy(\.isFinite) else { return false }
        if r.origin == .zero || (r.width == 0 && r.height == 0) { return false }
        return screens.contains { $0.insetBy(dx: -1, dy: -1).contains(r.origin) || $0.intersects(r) }
    }

    /// 依次问第几个字在哪，返回第一个能用的；重复的只问一次（问应用要跨进程，慢）。
    public static func first(of indexes: [Int], screens: [NSRect], lookup: (Int) -> NSRect) -> NSRect? {
        var asked = Set<Int>()
        for i in indexes where asked.insert(i).inserted {
            let r = lookup(i)
            if usable(r, screens: screens) { return r }
        }
        return nil
    }

    /// 应用给不出位置时，拿鼠标右下方当作光标那一行。
    public static func beside(mouse m: NSPoint) -> NSRect {
        NSRect(x: m.x + 12, y: m.y - 20, width: 0, height: 16)
    }
}
