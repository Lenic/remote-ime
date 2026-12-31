// 远程打字时替网页收键（docs/architecture.md 3.5）：网页在这台电脑上，有人点进了输入框，服务端发来 typing.start，
// 键盘拦截就把键截下来交给服务端，转给选中的设备。⌘N 网页拿不到，这样才送得过去。
//
// 这里只管“现在该不该截、这个键写成什么”，不碰系统接口，方便测；接起来在 clients/macos 的 Typing.swift。
// 写法照网页的 server/web/settings/typing-keys.ts。没截的键照样到网页，由网页决定怎么办（粘贴写一句提示、⌘← 拦下不送）。

import Foundation

public struct TypingCapture: Sendable {
    /// 正在打到哪台设备上；nil 是没有人在打
    public var to: String?
    /// 键盘拦截在正常工作
    public var tapWorking = false
    /// 前台是浏览器。离开输入框时网页会说，这里再挡一道：网页卡死了也不能占着别的应用的键盘
    public var inBrowser = false

    private var tap = ModifierTap()

    public init() {}

    /// 现在要不要截。
    public var active: Bool { to != nil && tapWorking && inBrowser }

    /// 按了一个键：要截下、送过去的写法；nil 是不截。
    public mutating func key(_ input: KeyInput, keymap: [String: [String]]) -> String? {
        guard active else { return nil }
        tap.keyDown()
        return KeyName.typing(input, keymap: keymap)
    }

    /// 修饰键变了（从来不截）：单按了一下切换键就返回要送的键。
    public mutating func flagsChanged(_ mods: KeyMods, keyCode: UInt16, at now: TimeInterval, toggle: ToggleKey) -> String? {
        tap.key = toggle
        // 没在截时也要跟着看，不然刚点进来时不知道哪些键正按着
        return tap.flagsChanged(mods, keyCode: keyCode, at: now) && active ? KeyName.toggle : nil
    }

    /// 点了鼠标：按着 Shift 点不算单按。
    public mutating func clicked(at time: TimeInterval) {
        tap.sawOther(at: time)
    }
}

extension KeyName {
    /// 送给设备的“切换中英”（server/src/net/protocol.ts 的 RemoteKeyMsg）。
    public static let toggle = "C-\\"

    /// 远程打字时一个键的写法；nil 是不送。⌘ 和 ⌥ 都当 M-，和网页一样；带修饰键的只送键位表里有的，⌘R、⌘T 照旧归浏览器。
    public static func typing(_ input: KeyInput, keymap: [String: [String]]) -> String? {
        let mods = input.mods
        let shift = mods.contains(.shift)
        let held = mods.subtracting(.shift)
        if held.isEmpty {
            // Shift+Tab 留给浏览器，只用键盘的人靠它离开输入框
            if let named = special[input.keyCode] { return named == "TAB" && shift ? nil : named }
            return describe(input, meta: .command)?.printable
        }
        guard [.control, .command, .option].contains(held), !isSystemShortcut(keyCode: input.keyCode, mods: mods),
              let base = ansi[input.keyCode] else { return nil }
        let press = KeyPress(mods: Set((held == .control ? "C" : "M") + (shift ? "S" : "")), base: base)
        let known = keymap.contains { op, keys in op != "paste" && keys.contains(where: press.matches) }
        return known || press.name == toggle ? press.name : nil
    }
}
