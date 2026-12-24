// 段里粘贴剪贴板（docs/requirements.md 5.5，docs/architecture.md 2.5）里不碰 AppKit 的部分：
// 读到的是什么、发给服务端之前怎么整理、终端里上屏前怎么改、系统的剪贴板权限现在是哪一种。
// 真的去读在 RemoteImeUI/PasteboardReader.swift，什么时候读、读回来放哪由 ImeClient 管。

import Foundation

/// 读一次剪贴板的结果。
public enum ClipboardContent: Equatable, Sendable {
    case text(String)
    /// 是空的，或者是图片、文件这类没有文字可粘的
    case noText
    /// 有文字，却读不到：多半是系统不让读（在弹窗里选了不允许，或者设置里关了）
    case denied
    /// 上一次还没读完：多半是系统的弹窗还开着
    case busy
}

public enum Clip {
    /// 一段里粘贴的内容加起来最多几个字，和 server/src/segment/paste.ts 的 MAX_PASTE_CHARS 一致：
    /// 超过的话重连时一条消息放不下，所以先在这里查。
    public static let maxChars = 10_000

    /// 换行统一成 \n，去掉看不见的控制字符（留下换行和 Tab）。和服务端的 cleanPaste 一样，先做一遍字数才对得上。
    public static func clean(_ text: String) -> String {
        var out = String.UnicodeScalarView()
        var afterCR = false
        for u in text.unicodeScalars {
            if u == "\n" && afterCR {
                afterCR = false
                continue
            }
            afterCR = u == "\r"
            if afterCR {
                out.append("\n")
            } else if u == "\n" || u == "\t" || u.properties.generalCategory != .control {
                out.append(u)
            }
        }
        return String(out)
    }

    /// 上屏到终端之前：换行、Tab 换成空格。输入法直接上屏的换行，终端多半当成按了回车，命令会马上执行；Tab 会触发补全。
    public static func forTerminal(_ text: String) -> String {
        text.replacingOccurrences(of: "\n", with: " ").replacingOccurrences(of: "\t", with: " ")
    }
}

/// macOS 15.4 起，应用自己去读剪贴板要用户允许（“从其他 App 粘贴”，Paste from Other Apps）。没有提前申请的接口：
/// 第一次读的时候系统弹窗问，问过以后才出现在系统设置的列表里，在那里能改成一直允许。
public enum ClipboardAccess: Equatable, Sendable {
    /// 系统还没问过（苹果的 .default）
    case notAsked
    /// 每次读都问
    case ask
    case allowed, denied

    /// 输入法菜单里写的一行；一直允许时不写。
    public var menuLine: String? {
        switch self {
        case .notAsked: return "读剪贴板：系统还没问过，第一次在段里粘贴时可能会问"
        case .ask: return "读剪贴板：每次都会问；在系统设置里改成允许就不问了"
        case .denied: return "读剪贴板：没有权限，段里不能粘贴"
        case .allowed: return nil
        }
    }

    /// 系统设置里那一页的地址。
    public static let settingsURL = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Pasteboard")!
}
