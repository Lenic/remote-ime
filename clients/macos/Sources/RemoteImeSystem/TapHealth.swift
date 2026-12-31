// 键盘拦截是不是真的收得到按键。
//
// 重新编译后签名变了，“输入监控”等列表里旧的 remote-ime 开关看着还开着，系统也说有权限、拦截也建得起来，
// 但按键根本到不了拦截（真机上遇到过：菜单写着“开着”，⌘ 却不起作用）。
// 拦截在会话这一层，每个按键都先经过它，再到应用、到输入法。所以输入法收到一个键时，拦截应该刚刚见过一个键；
// 连着几次都没见过，就当拦截是聋的：M- 退回 ⌥，菜单写明要把权限删掉重加。拦截又见到键时恢复。

import Foundation

public struct TapHealth: Equatable, Sendable {
    /// 输入法收到键时，拦截最近一次见到键要在这么多秒以内才算收得到
    public var window: TimeInterval = 1
    /// 连着几次没见到就算聋
    public var misses = 3

    public private(set) var deaf = false
    private var lastSeen: TimeInterval = -.infinity
    private var missed = 0

    public init() {}

    /// 拦截见到一个按键。返回 deaf 有没有变。
    @discardableResult
    public mutating func tapSaw(at now: TimeInterval) -> Bool {
        lastSeen = now
        missed = 0
        guard deaf else { return false }
        deaf = false
        return true
    }

    /// 输入法收到一个按键（拦截开着时）。返回 deaf 有没有变。
    @discardableResult
    public mutating func imeSaw(at now: TimeInterval) -> Bool {
        if now - lastSeen <= window {
            missed = 0
            return false
        }
        missed += 1
        guard !deaf, missed >= misses else { return false }
        deaf = true
        return true
    }

    /// 拦截重建或拆掉了：从头算。
    public mutating func reset() {
        self = TapHealth()
    }
}
