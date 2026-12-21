// IMK 的输入控制器：系统给每个文本输入会话（一个文本框）建一个。它只做外壳的事：
// 把按键交给共用的客户端状态机（ImeClient），把段画成 marked text、候选交给候选条，上屏，读光标前的文字。

import Cocoa
import InputMethodKit
import RemoteImeCore

@objc(RemoteImeController)
final class RemoteImeController: IMKInputController, SegmentOwner {
    private static let notFound = NSRange(location: NSNotFound, length: NSNotFound)

    override func recognizedEvents(_ sender: Any!) -> Int {
        Int(NSEvent.EventTypeMask.keyDown.rawValue)
    }

    override func handle(_ event: NSEvent!, client sender: Any!) -> Bool {
        guard let event = event, event.type == .keyDown else { return false }
        let f = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        var mods: KeyMods = []
        if f.contains(.shift) { mods.insert(.shift) }
        if f.contains(.control) { mods.insert(.control) }
        if f.contains(.option) { mods.insert(.option) }
        if f.contains(.command) { mods.insert(.command) }
        let input = KeyInput(keyCode: event.keyCode, characters: event.characters, mods: mods)
        return Ime.shared.client.handle(input, owner: self)
    }

    /// 系统要求结束这一段：点了别处、换了文本框或应用。按显示的文字上屏。
    override func commitComposition(_ sender: Any!) {
        Ime.shared.client.commitComposition(owner: self)
    }

    override func deactivateServer(_ sender: Any!) {
        Ime.shared.client.commitComposition(owner: self)
        Ime.shared.panel.hide()
        super.deactivateServer(sender)
    }

    // MARK: - 输入法菜单

    override func menu() -> NSMenu! {
        let menu = NSMenu()
        let status = NSMenuItem(title: Ime.shared.statusLine, action: nil, keyEquivalent: "")
        status.isEnabled = false
        menu.addItem(status)
        let tap = NSMenuItem(title: Ime.shared.keyTapLine, action: nil, keyEquivalent: "")
        tap.isEnabled = false
        menu.addItem(tap)
        menu.addItem(.separator())
        menu.addItem(NSMenuItem(title: "设置服务端…", action: #selector(showSettings(_:)), keyEquivalent: ""))
        menu.addItem(NSMenuItem(title: "重新连接", action: #selector(reconnect(_:)), keyEquivalent: ""))
        if !Ime.shared.keyTap.running {
            menu.addItem(NSMenuItem(title: "申请键盘拦截权限…", action: #selector(requestKeyTap(_:)), keyEquivalent: ""))
        }
        return menu
    }

    @objc func showSettings(_ sender: Any?) {
        // 菜单关掉以后再弹，免得和菜单的事件循环搅在一起
        DispatchQueue.main.async { Ime.shared.showSettingsDialog() }
    }

    @objc func requestKeyTap(_ sender: Any?) {
        KeyTap.requestPermission()
        // 系统已经问过一次就不再弹框：直接打开“隐私与安全性”，在“输入监控”等列表里打开 remote-ime
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent") {
            NSWorkspace.shared.open(url)
        }
    }

    @objc func reconnect(_ sender: Any?) {
        Ime.shared.client.reconnect()
    }

    // MARK: - SegmentOwner

    private var textClient: (IMKTextInput & NSObjectProtocol)? { client() }

    func contextBefore(max: Int) -> String? {
        guard max > 0, let c = textClient else { return max > 0 ? nil : "" }
        let sel = c.selectedRange()
        guard sel.location != NSNotFound else { return nil }
        let start = Swift.max(0, sel.location - max)
        if sel.location == start { return "" }
        let range = NSRange(location: start, length: sel.location - start)
        // 有的应用只实现其中一个（第 0 步实测两种都试）
        if let s = c.attributedSubstring(from: range)?.string { return s }
        var actual = NSRange(location: NSNotFound, length: 0)
        return c.string(from: range, actualRange: &actual)
    }

    func show(_ state: SegmentState, config: Config) {
        guard let c = textClient else { return }
        let m = Display.marked(state, separator: config.separator)
        let s = NSMutableAttributedString(string: m.text)
        for (i, r) in m.runs.enumerated() {
            // 自己指定粗细（第 0 步画法 1：TextEdit、Safari、Chrome、Electron、Telegram 都分得清）
            let style = r.locked ? NSUnderlineStyle.thick : NSUnderlineStyle.single
            s.addAttributes([.underlineStyle: style.rawValue, .markedClauseSegment: i],
                            range: NSRange(location: r.location, length: r.length))
        }
        c.setMarkedText(s, selectionRange: NSRange(location: m.cursor, length: 0), replacementRange: Self.notFound)
        // 候选条：光标离开段尾时服务端给候选，放在光标处那个字的那一行下面
        if let payload = Display.barPayload(state, config: config) {
            var rect = NSRect.zero
            _ = c.attributes(forCharacterIndex: m.cursor, lineHeightRectangle: &rect)
            Ime.shared.panel.show(payload: payload, below: rect)
        } else {
            Ime.shared.panel.hide()
        }
    }

    func clear() {
        Ime.shared.panel.hide()
        textClient?.setMarkedText("", selectionRange: NSRange(location: 0, length: 0), replacementRange: Self.notFound)
    }

    func insert(_ text: String) {
        Ime.shared.panel.hide()
        guard let c = textClient else { return }
        if text.isEmpty {
            clear()
        } else {
            c.insertText(text, replacementRange: Self.notFound)
        }
    }
}
