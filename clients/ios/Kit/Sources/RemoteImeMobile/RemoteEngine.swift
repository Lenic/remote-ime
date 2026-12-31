// 转换交给电脑上的服务端。发键、断线、重连都用两个客户端共用的状态机（ImeClient），这里只多管两件事：
//
//   没连上时按的键先排着（held），照字母显示在键盘上方，连上再按顺序发。不能像 macOS 那样当英文放出去：
//   键盘每次弹出来都要重连，开头的一两个字母会变成英文。只有点了“上屏”，才照看到的放进输入框
//
//   连着时按了字母，过一会儿（echoDelay）还没有结果，就先把字母显示出来，结果到了再换成汉字
//
//   连着时没有段的键（空格、回车、英文状态的字母）直接进输入框

import Foundation
import RemoteImeCore

public final class RemoteEngine: KeyboardEngine {
    /// 没连上时最多替人排几个键，再多就不收
    static let maxHeld = 100
    /// 按下以后等多久还没有结果，就先显示字母。平常二十毫秒上下就回来，不会闪
    static let echoDelay: TimeInterval = 0.05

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
        client.onKeyReply = { [weak self] in self?.roundTrips.add($0, server: $1) }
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
        s.waiting = late + held.compactMap(RemoteEngine.text).joined()
        guard let state = state else { return s }
        s.parts = state.units.map { .init($0.display, locked: $0.locked, separated: $0.sep == true, converted: $0.keys != nil) }
        s.cursor = state.cursor
        s.picking = state.picking == true
        s.changes = (state.changes ?? []).map { .init($0.text, applied: $0.applied == true) }
        if let bar = state.candidates {
            s.candidates = bar.items.map(\.text)
            s.highlight = bar.items.indices.contains(bar.highlight) ? bar.highlight : nil
            s.hasPrevious = bar.page > 0
            s.hasNext = bar.page + 1 < bar.pages
        }
        return s
    }

    /// 按了一会儿还没有结果的字母。
    private var late: String {
        let before = scheduler.now() - RemoteEngine.echoDelay + 0.001
        return client.unanswered.prefix { $0.at <= before }.map(\.text).joined()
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

    public func enterField(english: Bool) {
        client.enterField(english: english)
        onChange?()
    }

    public func press(_ key: KeyAction) {
        if client.link == .online && held.isEmpty {
            send(key)
            if !client.unanswered.isEmpty {
                _ = scheduler.after(RemoteEngine.echoDelay) { [weak self] in
                    if let self = self, !self.late.isEmpty { self.onChange?() }
                }
            }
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
        case .symbol where nothing:
            passThrough(key)
        case .letter, .symbol,
             .space where !nothing:
            if held.count < RemoteEngine.maxHeld { held.append(key) }
            flush()
        case .cancel:
            held = []
            if client.hasSegment { send(key) }
        case .delete where !held.isEmpty, .undo where !held.isEmpty:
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
            break // 选候选、点词、撤销，还有删段里的字：连上再说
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
        guard let press = keyPress(key) else { return }
        switch key {
        case .letter, .symbol, .space, .delete, .commit:
            if !client.handle(press, owner: self) { passThrough(key) }
        default:
            // 只对段起作用的
            if client.hasSegment { _ = client.handle(press, owner: self) }
        }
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
        case let .letter(c, _), let .symbol(c): return c
        case .space: return " "
        default: return nil
        }
    }

    private func keyPress(_ key: KeyAction) -> KeyPress? {
        switch key {
        case let .letter(c, near):
            var p = KeyPress(mods: [], base: c, printable: c)
            p.near = near
            return p
        case let .symbol(c):
            var p = KeyPress(mods: [], base: c, printable: c)
            p.literal = true
            return p
        case .space: return KeyPress(mods: [], base: "SPC", printable: " ", op: "space")
        case .delete: return KeyPress(mods: [], base: "DEL", op: "deleteLeft")
        case .commit: return KeyPress(mods: [], base: "RET", op: "commit")
        case let .pick(i, text): return .pick(i + 1, text: text)
        case let .change(i, text): return .toggleChange(i + 1, text: text)
        case let .word(i): return state.flatMap { $0.units.indices.contains(i) ? .toWord(i + 1, unit: $0.units[i]) : nil }
        case .end: return KeyPress(mods: [], base: "<end>", op: "end")
        case .undo: return KeyPress(mods: [], base: "<undo>", op: "undoLock")
        case .cancel: return KeyPress(mods: [], base: "<cancel>", op: "cancel")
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
