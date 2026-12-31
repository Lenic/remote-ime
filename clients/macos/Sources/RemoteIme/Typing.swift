// 远程打字（docs/architecture.md 3.5）：在这台电脑的网页上打到别的设备时，由键盘拦截收键，框旁边一直显示一块提示。
// 提示亮着就是正在截，灭了就是没截；要不要截、键怎么写由 TypingCapture 定。

import Cocoa
import RemoteImeAX
import RemoteImeCore
import RemoteImeSystem
import RemoteImeUI

final class Typing {
    /// 网页上那个框的 id（server/web/settings/typing.tsx）
    private static let box = "typing-box"
    /// 每隔多久再问一次框在哪：窗口会挪、页面会滚
    private static let follow: TimeInterval = 0.3
    /// 问几次还没有就先放在鼠标旁边。Chrome 刚被问到时还没把网页交给辅助功能接口
    private static let patience = 3

    private let client: ImeClient
    private let pages: BrowserPages
    private let panel = HintPanel()
    private var capture = TypingCapture()
    private var active = false
    private var timer: Timer?
    private var misses = 0
    private var place: NSRect?

    init(client: ImeClient, pages: BrowserPages) {
        self.client = client
        self.pages = pages
    }

    func start() {
        client.onTyping = { [weak self] to in self?.update { $0.to = to } }
        NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
        ) { [weak self] _ in self?.appChanged() }
        appChanged()
    }

    private func appChanged() {
        let id = NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? ""
        update { $0.inBrowser = PageFinder.browsers.contains(id) }
    }

    func tapChanged(working: Bool) {
        update { $0.tapWorking = working }
    }

    func clicked(at time: TimeInterval) {
        capture.clicked(at: time)
    }

    /// 键盘拦截看见的键；返回 true 是截下送走了。
    func key(_ input: KeyInput, at time: TimeInterval) -> Bool {
        guard let name = capture.key(input, keymap: client.config.keymap) else { return false }
        client.sendTyping(name, at: time)
        return true
    }

    /// 键盘拦截看见的修饰键变化，照样放行。
    func flagsChanged(_ mods: KeyMods, keyCode: UInt16, at time: TimeInterval) {
        let toggle = client.config.toggleKey
        if let name = capture.flagsChanged(mods, keyCode: keyCode, at: time, toggle: toggle) { client.sendTyping(name, at: time) }
    }

    /// 正在截：输入法自己的单按切换这时不算。
    var capturing: Bool { active }

    private func update(_ change: (inout TypingCapture) -> Void) {
        let to = capture.to
        change(&capture)
        if capture.active != active {
            active = capture.active
            client.captureTyping(active)
            active ? show() : hide()
        } else if active, capture.to != to {
            draw()
        }
    }

    // MARK: - 提示

    private func show() {
        misses = 0
        place = nil
        locate()
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: Typing.follow, repeats: true) { [weak self] _ in self?.locate() }
    }

    private func hide() {
        timer?.invalidate()
        timer = nil
        panel.hide()
    }

    private func locate() {
        guard let pid = NSWorkspace.shared.frontmostApplication?.processIdentifier else { return }
        pages.box(pid: pid, id: Typing.box) { [weak self] found in
            guard let self = self, self.active else { return }
            if let r = found.map(Typing.flip), LineRect.usable(r, screens: NSScreen.screens.map(\.frame)) {
                guard r != self.place else { return }
                self.place = r
            } else {
                self.misses += 1
                guard self.place == nil, self.misses == Typing.patience else { return }
                self.place = LineRect.beside(mouse: NSEvent.mouseLocation)
            }
            self.draw()
        }
    }

    private func draw() {
        guard let to = capture.to, let place = place else { return }
        panel.pin("正在 \(to) 上打字", beside: place)
    }

    /// 辅助功能接口从主屏幕的左上角往下量，AppKit 从左下角往上量。
    private static func flip(_ r: CGRect) -> NSRect {
        NSRect(x: r.minX, y: (NSScreen.screens.first?.frame.maxY ?? 0) - r.maxY, width: r.width, height: r.height)
    }
}
