// 转换交给电脑上的服务端。发键、断线、重连都用两个客户端共用的状态机（ImeClient），这里只多管两件事：
//
//   没连上时按的键先排着（held），照字母显示在键盘上方，连上再按顺序发。不能像 macOS 那样当英文放出去：
//   键盘每次弹出来都要重连，开头的一两个字母会变成英文。只有点了“上屏”，才照看到的放进输入框
//
//   连着时没有段的键（空格、回车、英文状态的字母）直接进输入框

import Foundation
import RemoteImeCore

public final class RemoteEngine: KeyboardEngine {
    /// 没连上时最多替人排几个键，再多就不收
    static let maxHeld = 100

    public var onChange: (() -> Void)?
    public weak var document: TextDocument?
    /// 从弹出来到能打字用了多久（秒）
    public private(set) var connectTime: TimeInterval?
    public private(set) var roundTrips = RoundTrips()

    private let client: ImeClient
    private let scheduler: Scheduler
    private var held: [KeyAction] = []
    private var state: SegmentState?
    private var startedAt: TimeInterval?

    public init(transport: @escaping () -> Transport, password: @escaping () -> String?, scheduler: Scheduler = MainScheduler()) {
        var options = ImeClient.Options()
        options.name = "ios"
        options.whereToSet = "打开 remote-ime 这个 App 填"
        self.scheduler = scheduler
        client = ImeClient(transport: transport, password: password, scheduler: scheduler, options: options)
        client.onChange = { [weak self] in self?.clientChanged() }
        client.onKeyReply = { [weak self] in self?.roundTrips.add($0) }
    }

    public var status: EngineStatus {
        switch client.link {
        case .online: return .ready
        case .connecting: return .connecting
        case .offline: return client.offlineReason.isEmpty ? .connecting : .unavailable(client.offlineReason)
        }
    }

    public var snapshot: SegmentSnapshot {
        var s = SegmentSnapshot()
        s.english = client.shownLang == .en
        s.waiting = held.compactMap(RemoteEngine.text).joined()
        guard let state = state else { return s }
        s.parts = state.units.map { .init($0.display, locked: $0.locked, separated: $0.sep == true) }
        s.cursor = state.cursor
        if let bar = state.candidates {
            s.candidates = bar.items.map(\.text)
            s.highlight = bar.items.indices.contains(bar.highlight) ? bar.highlight : nil
            s.hasPrevious = bar.page > 0
            s.hasNext = bar.page + 1 < bar.pages
        }
        return s
    }

    public func start() {
        startedAt = scheduler.now()
        connectTime = nil
        client.reconnect()
    }

    public func stop() {
        startedAt = nil
        client.stop()
    }

    public func press(_ key: KeyAction) {
        if client.link == .online && held.isEmpty {
            send(key)
        } else {
            hold(key)
        }
        onChange?()
    }

    // MARK: - 没连上时

    private func hold(_ key: KeyAction) {
        // 没有在打的中文：和键盘没有服务端时一样，直接进输入框
        let nothing = held.isEmpty && !client.hasSegment
        switch key {
        case .letter where nothing && client.mode == .en:
            passThrough(key)
        case .letter,
             .space where !nothing:
            if held.count < RemoteEngine.maxHeld { held.append(key) }
            flush()
        case .delete where !held.isEmpty:
            held.removeLast()
        case .commit where !nothing:
            // 照看到的上屏：先是段的副本，再是排着的字母
            client.commitComposition(owner: self)
            let text = held.compactMap(RemoteEngine.text).joined()
            held = []
            if !text.isEmpty { document?.insert(text) }
        case .space where nothing, .delete where nothing, .commit where nothing:
            passThrough(key)
        case .toggleLang:
            client.toggleLang() // 没连上时不起作用
        default:
            break // 选候选、翻页，还有删段里的字：连上再说
        }
    }

    /// 连上了：排着的按顺序发。
    private func flush() {
        while client.link == .online, !held.isEmpty { send(held.removeFirst()) }
    }

    private func clientChanged() {
        if client.link == .online {
            if let at = startedAt {
                connectTime = scheduler.now() - at
                startedAt = nil
            }
            if !held.isEmpty {
                // 等状态机把登录这一步做完（有段时要先发回去接着编辑），再发排着的键
                _ = scheduler.after(0) { [weak self] in
                    self?.flush()
                    self?.onChange?()
                }
            }
        }
        onChange?()
    }

    // MARK: - 连着时

    private func send(_ key: KeyAction) {
        if case .toggleLang = key { return client.toggleLang() }
        if !client.handle(RemoteEngine.keyPress(key), owner: self) { passThrough(key) }
    }

    /// 没有段时键盘自己做的事。
    private func passThrough(_ key: KeyAction) {
        switch key {
        case .delete: document?.deleteBackward()
        case .commit: document?.insert("\n")
        default: RemoteEngine.text(key).map { document?.insert($0) }
        }
    }

    private static func text(_ key: KeyAction) -> String? {
        switch key {
        case let .letter(c): return c
        case .space: return " "
        default: return nil
        }
    }

    private static func keyPress(_ key: KeyAction) -> KeyPress {
        switch key {
        case let .letter(c): return KeyPress(mods: [], base: c, printable: c)
        case .space: return KeyPress(mods: [], base: "SPC", printable: " ", op: "space")
        case .delete: return KeyPress(mods: [], base: "DEL", op: "deleteLeft")
        case .commit: return KeyPress(mods: [], base: "RET", op: "commit")
        case let .pick(i, text): return .pick(i + 1, text: text)
        case .pageNext: return KeyPress(mods: [], base: "<next>", op: "pageNext")
        case .pagePrev: return KeyPress(mods: [], base: "<prior>", op: "pagePrev")
        case .toggleLang: return KeyPress(mods: [], base: "<lang>", op: "toggleLang")
        }
    }
}

extension RemoteEngine: SegmentOwner {
    public func contextBefore(max: Int) -> String? { document?.before.map { String($0.suffix(max)) } }

    /// 段画在键盘上方，输入框里什么都不放，也就不用占位
    public func hold() {}

    public func show(_ state: SegmentState, config: Config) {
        self.state = state
        onChange?()
    }

    public func clear() {
        state = nil
        onChange?()
    }

    public func insert(_ text: String) {
        state = nil
        document?.insert(text)
        onChange?()
    }
}
