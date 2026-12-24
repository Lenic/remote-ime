// 读系统剪贴板，给段里粘贴用（docs/architecture.md 2.5）。
//
// 读的时候系统可能弹窗问用户，读的那个调用一直等到有人点了才返回。输入法的主线程一停，整台电脑的键盘都打不了字，
// 所以放在后台读，读完回主线程。NSPasteboard 不保证几个线程能同时用：同一时刻只有一处在用它，
// 上一次没读完（弹窗还开着）时，再来的直接回 busy，查权限用上次的结果。

import AppKit
import RemoteImeCore

public final class PasteboardReader {
    private let board: NSPasteboard
    private let queue = DispatchQueue(label: "remote-ime.pasteboard", qos: .userInitiated)
    private var reading = false
    private var lastAccess: ClipboardAccess?
    /// 读成过，系统却还是“没问过”：这个版本的系统不问，菜单里就不用提了
    private var neverAsks = false

    public init(_ board: NSPasteboard = .general) {
        self.board = board
    }

    /// 现在的权限；旧系统没有这回事、或者看出来系统不会问，是 nil。在主线程调。
    public var access: ClipboardAccess? {
        if !reading { lastAccess = PasteboardReader.access(of: board) }
        return neverAsks && lastAccess == .notAsked ? nil : lastAccess
    }

    private static func access(of board: NSPasteboard) -> ClipboardAccess? {
        // macOS 15.4 的 SDK（Xcode 16.3，Swift 6.1）才有；更旧的 Xcode 也要编得过
        #if compiler(>=6.1)
        if #available(macOS 15.4, *) {
            switch board.accessBehavior {
            case .default: return .notAsked
            case .ask: return .ask
            case .alwaysAllow: return .allowed
            case .alwaysDeny: return .denied
            @unknown default: return nil
            }
        }
        #endif
        return nil
    }

    /// 读一次，在主线程调，读完在主线程回 done。权限关着时也照样试：粘贴类的操作系统可能放行。
    public func read(_ done: @escaping (ClipboardContent) -> Void) {
        guard !reading else { return done(.busy) }
        reading = true
        queue.async { [board] in
            let content = PasteboardReader.content(of: board)
            DispatchQueue.main.async {
                self.reading = false
                if case .text = content, PasteboardReader.access(of: board) == .notAsked { self.neverAsks = true }
                done(content)
            }
        }
    }

    private static func content(of board: NSPasteboard) -> ClipboardContent {
        // 在访达里复制文件时也带着文件名的文字，不是用户想粘的
        guard board.availableType(from: [.fileURL]) == nil, board.availableType(from: [.string]) != nil else { return .noText }
        guard let text = board.string(forType: .string) else { return .denied }
        return text.isEmpty ? .noText : .text(text)
    }
}
