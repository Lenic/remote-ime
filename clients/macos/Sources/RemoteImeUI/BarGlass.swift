// 候选条底下的液态玻璃（docs/architecture.md 1.2 第 2 个 PR 的第 10 条）：macOS 26 起系统自带的 NSGlassEffectView。
// 网页里模糊不到窗口后面的东西，所以玻璃由外壳垫在透明的网页底下，网页只画字。
//
// 没有的时候（系统早于 macOS 26、用旧的 SDK 编译、开着“减弱透明度”）available 是 false，
// 页面就用不带玻璃的皮肤（server/web/bar.html 的 useSkin）。

import Cocoa

enum BarGlass {
    /// 现在能不能用玻璃。“减弱透明度”随时可能改，所以每次画之前都问。
    static var available: Bool {
        supported && !NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency
    }

    /// 系统和编译用的 SDK 都有。NSGlassEffectView 从 macOS 26 的 SDK 开始有，跟着 Swift 6.2 来。
    static var supported: Bool {
        #if compiler(>=6.2)
        if #available(macOS 26.0, *) { return true }
        #endif
        return false
    }

    /// 一块玻璃，和它里面的空视图；用不了时是 nil。
    ///
    /// 玻璃会按背后的内容自己在浅色和深色之间换（深色模式下垫在白底上会变白），定死外观也拦不住。换了以后系统只告诉
    /// 玻璃里面的视图，所以放一个空的，看它的 effectiveAppearance 就知道现在是哪种，好让网页的字跟着换。
    static func make() -> (view: NSView, content: NSView)? {
        #if compiler(>=6.2)
        if #available(macOS 26.0, *) {
            let glass = NSGlassEffectView()
            // 不用 .clear：它几乎不压背后的明暗，压在文字上看不清候选
            glass.style = .regular
            let content = NSView()
            glass.contentView = content
            return (glass, content)
        }
        #endif
        return nil
    }

    static func setRadius(_ radius: CGFloat, of view: NSView) {
        #if compiler(>=6.2)
        if #available(macOS 26.0, *), let glass = view as? NSGlassEffectView, glass.cornerRadius != radius {
            glass.cornerRadius = radius
        }
        #endif
    }
}

/// 让系统把这个面板里的玻璃画成“正在用的窗口”那样：边缘有一圈亮光，影子更明显。
///
/// 系统只给有焦点的窗口这样画，候选条不能要焦点，也没有公开的开关。这里盖掉的是 AppKit 的两个**未公开**方法，
/// 所以默认不用，要自己打开（clients/macos/README.md 第 2 节“液态玻璃”）。苹果哪天改了名字，这两个方法就没人调了，
/// 样子退回普通的玻璃；改了用法的话，样子可能不对，关掉就好。
final class ActiveLookPanel: NSPanel {
    @objc(_hasActiveAppearance) func remoteImeActiveAppearance() -> Bool { true }
    @objc(_hasActiveAppearanceIgnoringKeyFocus) func remoteImeActiveAppearanceIgnoringKeyFocus() -> Bool { true }
}
