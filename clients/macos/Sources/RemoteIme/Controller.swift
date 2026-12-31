// IMK 的输入控制器：系统给每个文本输入会话（一个文本框）建一个。它只做外壳的事：
// 把按键交给共用的客户端状态机（ImeClient），把段画成 marked text、候选交给候选条，上屏，读光标前的文字。

import Cocoa
import InputMethodKit
import RemoteImeCore
import RemoteImeUI

@objc(RemoteImeController)
final class RemoteImeController: IMKInputController, SegmentOwner {
    private static let notFound = NSRange(location: NSNotFound, length: NSNotFound)
    /// 应用里画着的段中，光标在第几个 UTF-16 单位（在段尾时是最后一个字）；没有段、段画在悬浮条里时是 0
    private var caretIndex = 0

    override func recognizedEvents(_ sender: Any!) -> Int {
        Int(NSEvent.EventTypeMask([.keyDown, .flagsChanged]).rawValue)
    }

    override func handle(_ event: NSEvent!, client sender: Any!) -> Bool {
        guard let event = event else { return false }
        Ime.shared.activeController = self
        let f = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        if event.type == .flagsChanged {
            // 单按 Shift（或设置页选的别的键）切换中英（修饰键变化不吃掉，应用照常收到）
            var m: KeyMods = []
            if f.contains(.shift) { m.insert(.shift) }
            if f.contains(.control) { m.insert(.control) }
            if f.contains(.option) { m.insert(.option) }
            if f.contains(.command) { m.insert(.command) }
            if f.contains(.function) { m.insert(.control) } // fn 也算别的修饰键
            let at = event.timestamp > 0 ? event.timestamp : ProcessInfo.processInfo.systemUptime
            Ime.shared.modifierTap.key = Ime.shared.toggleKey
            if Ime.shared.modifierTap.flagsChanged(m, keyCode: event.keyCode, at: at),
               !Ime.shared.typing.capturing { Ime.shared.client.toggleLang() }
            return false
        }
        guard event.type == .keyDown else { return false }
        Ime.shared.keyTap.imeSawKey()
        Ime.shared.modifierTap.keyDown()
        Ime.shared.pages.keyPressed()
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

    /// 输入法激活（切到这个文本框、这个应用）：告诉状态机前台是哪个应用，按应用记中英。
    override func activateServer(_ sender: Any!) {
        super.activateServer(sender)
        Ime.shared.activeController = self
        if let id = (sender as? IMKTextInput)?.bundleIdentifier() ?? textClient?.bundleIdentifier(), !id.isEmpty {
            Ime.shared.focus(app: id)
        }
    }

    override func deactivateServer(_ sender: Any!) {
        Ime.shared.client.commitComposition(owner: self)
        // 换文本框时，新的那个可能先激活，这时不算离开
        if Ime.shared.activeController === self {
            Ime.shared.client.cancelHint()
            Ime.shared.pages.deactivate()
        }
        Ime.shared.panel.hide()
        super.deactivateServer(sender)
    }

    // MARK: - 输入法菜单

    override func menu() -> NSMenu! {
        // 和菜单栏图标的菜单是同一份；这里的项由 IMK 发给输入控制器，所以下面几个方法名要和 MenuActions 一样
        Ime.shared.buildMenu(target: nil)
    }

    @objc func showSettings(_ sender: Any?) {
        Ime.shared.actions.showSettings(sender)
    }

    @objc func openSettingsPage(_ sender: Any?) {
        Ime.shared.actions.openSettingsPage(sender)
    }

    @objc func requestKeyTap(_ sender: Any?) {
        Ime.shared.actions.requestKeyTap(sender)
    }

    @objc func openClipboardSettings(_ sender: Any?) {
        Ime.shared.actions.openClipboardSettings(sender)
    }

    @objc func restart(_ sender: Any?) {
        Ime.shared.actions.restart(sender)
    }

    @objc func reconnect(_ sender: Any?) {
        Ime.shared.actions.reconnect(sender)
    }

    /// 光标处那个字（屏幕坐标），光标旁的中英提示放在它旁边；应用给不出时用段首的，再没有就是零。
    var caretRect: NSRect { lineRect(of: [caretIndex, 0]) }

    /// 依次问应用段里第几个字在屏幕哪里，用第一个能用的（LineRect）；都没有就是零，由面板自己找地方放。
    private func lineRect(of indexes: [Int]) -> NSRect {
        guard let c = textClient else { return .zero }
        return LineRect.first(of: indexes, screens: NSScreen.screens.map(\.frame)) { i in
            var rect = NSRect.zero
            _ = c.attributes(forCharacterIndex: i, lineHeightRectangle: &rect)
            return rect
        } ?? .zero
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

    func hold() {
        let s = NSAttributedString(string: Display.panelPlaceholder, attributes: [.underlineStyle: NSUnderlineStyle.single.rawValue])
        textClient?.setMarkedText(s, selectionRange: NSRange(location: 0, length: 0), replacementRange: Self.notFound)
    }

    func show(_ state: SegmentState, config: Config) {
        guard let c = textClient else { return }
        caretIndex = 0
        if Ime.shared.client.panelMode { return showBar(state, config: config) } // 普通模式：应用里只有占位（hold）
        let m = Display.marked(state, config: config, style: Settings.lockStyle)
        let s = NSMutableAttributedString(string: m.text)
        for (i, r) in m.runs.enumerated() {
            // 自己指定下划线（第 0 步画法 1）；粗线会让很多应用藏起光标，默认只用细线，锁定的词用一对符号标（Display.swift）
            let style: NSUnderlineStyle
            switch r.underline {
            case .none: style = []
            case .thin: style = .single
            case .thick: style = .thick
            }
            var attrs: [NSAttributedString.Key: Any] = [.underlineStyle: style.rawValue]
            if m.clauses { attrs[.markedClauseSegment] = i }
            s.addAttributes(attrs, range: NSRange(location: r.location, length: r.length))
        }
        c.setMarkedText(s, selectionRange: NSRange(location: m.cursor, length: 0), replacementRange: Self.notFound)
        caretIndex = min(m.cursor, max(0, s.length - 1))
        showBar(state, config: config)
    }

    func showBar(_ state: SegmentState, config: Config) {
        if Ime.shared.client.panelMode {
            // 普通模式：段和候选都画在悬浮条里，放在段开始的地方（光标处）下面，不跟着段里的光标走
            if let payload = Display.barPayload(state, config: config, withSegment: true) {
                Ime.shared.panel.show(payload: payload, below: caretRect)
            }
            return
        }
        // 候选条：光标右边有字时放在那个字下面，打字时边打边出的放在光标左边正在打的词的词头下面。
        // 光标在段尾时光标处没有字，问了应用多半给零（候选条就跑到屏幕左下角），所以不能直接拿 m.cursor 去问
        if let payload = Display.barPayload(state, config: config) {
            let m = Display.marked(state, config: config, style: Settings.lockStyle)
            let last = max(0, (m.text as NSString).length - 1)
            Ime.shared.panel.show(payload: payload, below: lineRect(of: [min(m.barIndex, last), caretIndex, 0]), follow: true)
        } else {
            Ime.shared.panel.hide()
        }
    }

    func clear() {
        caretIndex = 0
        Ime.shared.panel.hide()
        textClient?.setMarkedText("", selectionRange: NSRange(location: 0, length: 0), replacementRange: Self.notFound)
    }

    func insert(_ text: String) {
        caretIndex = 0
        Ime.shared.panel.hide()
        guard let c = textClient else { return }
        if text.isEmpty {
            clear()
        } else {
            c.insertText(text, replacementRange: Self.notFound)
        }
    }
}
