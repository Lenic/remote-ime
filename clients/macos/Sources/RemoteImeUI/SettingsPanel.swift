// “设置服务端…”的小窗口：服务端地址和密码。
//
// 以前用 NSAlert 加一个 NSStackView 当附加视图，真机上两个输入框被自动布局压成了零宽（只剩左边一条细线），
// 点哪儿都打不了字。这里自己搭窗口、用固定的位置和大小，并照顾到输入法进程的几个特殊处：
//
//   不抢焦点也能打字  输入法进程是 LSUIElement，在别的应用前台时不一定激活得了（macOS 14 起激活要对方让出）。
//                     用 .nonactivatingPanel 的面板：不激活进程也能当键盘窗口，输入框照常收键
//   ⌘V 等快捷键       输入法进程没有主菜单，⌘X ⌘C ⌘V ⌘A ⌘Z 没人接；面板自己把它们转成剪切、复制、粘贴等动作
//   不用自己打字      当前输入法就是 remote-ime 自己，输入框用罗马字母键盘（和密码框一样），不会在自己的窗口里开段
//   不是模态          不卡住主线程的事件循环，开着窗口时别的应用照样能用输入法

import Cocoa

public final class SettingsPanel: NSObject, NSWindowDelegate {
    /// 点了“保存并连接”：地址（空的已换成默认地址）、新密码（没填是 nil，不改）
    public var onSave: ((_ url: String, _ password: String?) -> Void)?

    public let window: NSPanel
    public let urlField: NSTextField
    public let passwordField: NSSecureTextField
    public let messageLabel: NSTextField
    private let defaultURL: String

    /// 窗口内容的宽度和输入框的宽度（测试用）
    public static let contentWidth: CGFloat = 420
    public static let fieldWidth: CGFloat = 300

    public init(defaultURL: String) {
        self.defaultURL = defaultURL
        let w = SettingsPanel.contentWidth
        let h: CGFloat = 186
        window = SettingsWindow(contentRect: NSRect(x: 0, y: 0, width: w, height: h),
                                styleMask: [.titled, .closable, .nonactivatingPanel], backing: .buffered, defer: false)
        window.title = "remote-ime 服务端"
        window.level = .floating
        window.isReleasedWhenClosed = false
        window.hidesOnDeactivate = false
        window.becomesKeyOnlyIfNeeded = false
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]

        urlField = NSTextField(string: "")
        passwordField = NSSecureTextField(string: "")
        messageLabel = NSTextField(wrappingLabelWithString: "")
        super.init()
        window.delegate = self

        let content = NSView(frame: NSRect(x: 0, y: 0, width: w, height: h))
        let labelW: CGFloat = 60
        let left: CGFloat = 20
        let fieldX = left + labelW + 8
        let fieldW = w - fieldX - 20

        messageLabel.frame = NSRect(x: left, y: h - 58, width: w - 2 * left, height: 42)
        messageLabel.font = .systemFont(ofSize: 12)
        messageLabel.textColor = .secondaryLabelColor
        content.addSubview(messageLabel)

        func label(_ s: String, y: CGFloat) {
            let l = NSTextField(labelWithString: s)
            l.alignment = .right
            l.frame = NSRect(x: left, y: y + 3, width: labelW, height: 18)
            content.addSubview(l)
        }
        label("地址", y: h - 96)
        urlField.frame = NSRect(x: fieldX, y: h - 96, width: fieldW, height: 24)
        urlField.placeholderString = defaultURL
        urlField.isEditable = true
        urlField.isSelectable = true
        urlField.usesSingleLineMode = true
        urlField.cell?.isScrollable = true
        urlField.cell?.wraps = false
        content.addSubview(urlField)

        label("密码", y: h - 130)
        passwordField.frame = NSRect(x: fieldX, y: h - 130, width: fieldW, height: 24)
        passwordField.usesSingleLineMode = true
        content.addSubview(passwordField)

        let save = NSButton(title: "保存并连接", target: self, action: #selector(saveClicked(_:)))
        save.keyEquivalent = "\r"
        save.bezelStyle = .rounded
        save.frame = NSRect(x: w - 20 - 110, y: 14, width: 110, height: 30)
        content.addSubview(save)
        let cancel = NSButton(title: "取消", target: self, action: #selector(cancelClicked(_:)))
        cancel.keyEquivalent = "\u{1b}"
        cancel.bezelStyle = .rounded
        cancel.frame = NSRect(x: w - 20 - 110 - 8 - 80, y: 14, width: 80, height: 30)
        content.addSubview(cancel)

        // Tab 在两个输入框之间来回
        urlField.nextKeyView = passwordField
        passwordField.nextKeyView = urlField
        window.contentView = content
        window.initialFirstResponder = passwordField
    }

    /// 打开窗口（已经开着就放到最前面）。
    /// - Parameters:
    ///   - url: 现在的地址
    ///   - hasPassword: 这个地址存过密码没有
    ///   - status: 现在的连接状态，写在窗口上面（比如“没连上：密码不对”）
    public func show(url: String, hasPassword: Bool, status: String) {
        urlField.stringValue = url
        passwordField.stringValue = ""
        passwordField.placeholderString = hasPassword ? "已存，不改就留空" : "服务端第一次启动时设的密码"
        messageLabel.stringValue = status.isEmpty
            ? "地址默认是本机的 \(defaultURL)，密码存在这台 Mac 的偏好设置里。"
            : status
        if !window.isVisible { window.center() }
        // 能激活就激活（从菜单栏图标点开时一般可以）；激活不了时面板不激活也能当键盘窗口
        if #available(macOS 14.0, *) {
            NSApp.activate()
        } else {
            NSApp.activate(ignoringOtherApps: true)
        }
        window.makeKeyAndOrderFront(nil)
        window.orderFrontRegardless()
        window.makeFirstResponder(hasPassword ? urlField : passwordField)
    }

    public func close() {
        window.orderOut(nil)
    }

    /// 地址去掉首尾空白，空的换成默认地址。
    public var enteredURL: String {
        let s = urlField.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        return s.isEmpty ? defaultURL : s
    }

    @objc public func saveClicked(_ sender: Any?) {
        let url = enteredURL
        guard let u = URL(string: url), let scheme = u.scheme?.lowercased(), scheme == "ws" || scheme == "wss", u.host != nil else {
            messageLabel.stringValue = "地址要像 \(defaultURL) 这样，以 ws:// 或 wss:// 开头。"
            messageLabel.textColor = .systemRed
            window.makeFirstResponder(urlField)
            return
        }
        messageLabel.textColor = .secondaryLabelColor
        let pw = passwordField.stringValue
        close()
        onSave?(url, pw.isEmpty ? nil : pw)
    }

    @objc public func cancelClicked(_ sender: Any?) {
        close()
    }
}

/// 设置窗口：输入法进程没有主菜单，常用的编辑快捷键自己接；普通输入框用罗马字母键盘。
final class SettingsWindow: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }

    /// 普通输入框共用的字段编辑器：只许罗马字母键盘（密码框系统自己会这样做）
    private lazy var romanEditor: RomanFieldEditor = {
        let t = RomanFieldEditor()
        t.isFieldEditor = true
        t.allowsUndo = true
        return t
    }()

    override func fieldEditor(_ createFlag: Bool, for object: Any?) -> NSText? {
        if object is NSSecureTextField { return super.fieldEditor(createFlag, for: object) }
        if object is NSTextField { return romanEditor }
        return super.fieldEditor(createFlag, for: object)
    }

    /// 编辑快捷键：键 → 动作
    static let editActions: [String: Selector] = [
        "x": #selector(NSText.cut(_:)),
        "c": #selector(NSText.copy(_:)),
        "v": #selector(NSText.paste(_:)),
        "a": #selector(NSResponder.selectAll(_:)),
        "z": Selector(("undo:")),
        "Z": Selector(("redo:")),
    ]

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        let mods = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        if mods == .command || mods == [.command, .shift],
           let chars = event.charactersIgnoringModifiers {
            let key = mods.contains(.shift) ? chars.uppercased() : chars.lowercased()
            if key == "w" || key == "W" {
                orderOut(nil)
                return true
            }
            // 交给当前的输入框（字段编辑器）沿响应链往上找能做的；窗口不是键盘窗口时也照样
            if let action = SettingsWindow.editActions[key], let r = firstResponder, r.tryToPerform(action, with: self) {
                return true
            }
        }
        return super.performKeyEquivalent(with: event)
    }
}

/// 只用罗马字母键盘的字段编辑器：remote-ime 是当前输入法时，不在自己的窗口里开段。
final class RomanFieldEditor: NSTextView {
    override var inputContext: NSTextInputContext? {
        let ctx = super.inputContext
        if let ctx = ctx, ctx.allowedInputSourceLocales != [NSAllRomanInputSourcesLocaleIdentifier] {
            ctx.allowedInputSourceLocales = [NSAllRomanInputSourcesLocaleIdentifier]
        }
        return ctx
    }
}
