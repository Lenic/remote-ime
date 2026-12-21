// 整个输入法进程只有一条到服务端的连接、一个客户端状态机（所有文本框共用），放在这里。

import Cocoa
import RemoteImeCore
import RemoteImeUI

final class Ime {
    static let shared = Ime()

    let client: ImeClient
    /// 候选条：整个进程一个，跟着有段的那个文本框走
    let panel = CandidatePanel()
    /// 键盘拦截：有段时截下 ⌘ ⌥ ⌃ 组合键，M- 才能用 ⌘
    let keyTap = KeyTap()
    /// 认单按 Shift
    var shiftTap = ShiftTap()
    /// 光标旁的中英提示
    let hint = HintPanel()
    /// 菜单栏图标：中、英，断开时红色带 ×
    private var statusItem: NSStatusItem?
    /// 菜单项的动作（菜单栏图标的菜单用）
    let actions = MenuActions()
    /// 鼠标点击的全局监听
    private var mouseMonitor: Any?
    /// 最近一个收到键或激活的输入控制器（提示放在它的光标旁）
    weak var activeController: RemoteImeController?

    private init() {
        client = ImeClient(
            transport: {
                // 地址不合法时用一个必然连不上的地址，状态机按连不上处理、提示重连
                WebSocketTransport(url: URL(string: Settings.serverURL) ?? URL(string: "ws://127.0.0.1:1")!)
            },
            password: { Keychain.password(for: Settings.serverURL) }
        )
    }

    func start() {
        client.onChange = { [weak self] in
            guard let self = self else { return }
            self.updateStatusItem()
            // 连上服务端时，候选条页面上次没加载成功就再加载
            if self.client.link == .online { self.panel.reloadIfNeeded() }
        }
        client.onHint = { [weak self] lang, link in
            guard let self = self else { return }
            self.hint.show(Ime.label(lang, link), near: self.activeController?.caretRect ?? .zero)
            self.updateStatusItem()
        }
        // 点了鼠标：光标可能挪到别处了，上次提交的那段不再当上下文（全局监听，不要权限；第 0 步实测每个应用都记得到）
        mouseMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .otherMouseDown]) { [weak self] _ in
            self?.client.cursorMoved()
        }
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        item.menu = NSMenu()
        item.menu?.delegate = actions
        statusItem = item
        updateStatusItem()
        keyTap.hasSegment = { [weak self] in self?.client.hasSegment ?? false }
        keyTap.onKey = { [weak self] in self?.client.handleIntercepted($0) ?? false }
        // 拦截开着时 M- 按配置 macosMeta（默认 ⌘）；没开时自动改用 ⌥
        keyTap.onStatus = { [weak self] s in self?.client.metaOverride = s == .running ? nil : .option }
        if !KeyTap.hasPermission { KeyTap.requestPermission() }
        keyTap.start()
        loadPanel()
        client.reconnect()
    }

    /// 按现在的服务端地址加载候选条页面。
    func loadPanel() {
        if let ws = URL(string: Settings.serverURL), let page = Display.barPageURL(webSocket: ws) {
            panel.load(page)
        }
    }

    /// 中英状态的字：中、英；没连上时加“断开”。
    static func label(_ lang: Lang, _ link: Link) -> String {
        let l = lang == .zh ? "中" : "英"
        return link == .online ? l : "\(l) 断开"
    }

    /// 菜单栏图标跟着现在打字母会是什么走（有段时是段的语言）；没连上时红色带 ×。
    func updateStatusItem() {
        guard let button = statusItem?.button else { return }
        let l = client.shownLang == .zh ? "中" : "英"
        if client.link == .online {
            button.attributedTitle = NSAttributedString(string: l)
        } else {
            button.attributedTitle = NSAttributedString(string: l + "×", attributes: [.foregroundColor: NSColor.systemRed])
        }
        button.toolTip = "remote-ime：\(statusLine)"
    }

    /// 输入法菜单和菜单栏图标的菜单。target 是 nil 时动作交给输入控制器（IMK 的菜单）。
    func buildMenu(target: AnyObject?) -> NSMenu {
        let menu = NSMenu()
        fill(menu, target: target)
        return menu
    }

    func fill(_ menu: NSMenu, target: AnyObject?) {
        menu.removeAllItems()
        for line in [statusLine, keyTapLine, "现在：\(Ime.label(client.shownLang, client.link))"] {
            let item = NSMenuItem(title: line, action: nil, keyEquivalent: "")
            item.isEnabled = false
            menu.addItem(item)
        }
        menu.addItem(.separator())
        var items = [NSMenuItem(title: "设置服务端…", action: #selector(MenuActions.showSettings(_:)), keyEquivalent: ""),
                     NSMenuItem(title: "重新连接", action: #selector(MenuActions.reconnect(_:)), keyEquivalent: "")]
        if !keyTap.running {
            items.append(NSMenuItem(title: "申请键盘拦截权限…", action: #selector(MenuActions.requestKeyTap(_:)), keyEquivalent: ""))
        }
        for item in items {
            item.target = target
            menu.addItem(item)
        }
    }

    /// 输入法菜单第一行：连接状态和最近的提示。
    var statusLine: String {
        let link: String
        switch client.link {
        case .online: link = "已连接 \(Settings.serverURL)"
        case .connecting: link = "正在连接 \(Settings.serverURL)"
        case .offline: link = "没连上 \(Settings.serverURL)"
        }
        return client.notice.isEmpty ? link : "\(link)：\(client.notice)"
    }

    /// 输入法菜单第二行：键盘拦截开没开、M- 是哪个键。
    var keyTapLine: String {
        let meta = client.meta == .command ? "⌘" : "⌥"
        switch keyTap.status {
        case .running: return "键盘拦截：开着，M- 是 \(meta)"
        case .noPermission: return "键盘拦截：没有权限，M- 是 ⌥"
        case .failed: return "键盘拦截：开不了，M- 是 ⌥"
        case .notStarted, .stopped: return "键盘拦截：没开，M- 是 ⌥"
        }
    }

    /// 设置服务端地址和密码的对话框。改了就重连。
    func showSettingsDialog() {
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.messageText = "remote-ime 服务端"
        alert.informativeText = "地址默认是本机的 \(Settings.defaultURL)。密码是服务端第一次启动时设的那个，存在钥匙串里；不改密码就留空。"
        let url = NSTextField(string: Settings.serverURL)
        url.placeholderString = Settings.defaultURL
        let pw = NSSecureTextField(string: "")
        pw.placeholderString = Keychain.password(for: Settings.serverURL) == nil ? "密码" : "密码（已存，不改就留空）"
        for f in [url, pw] { f.frame = NSRect(x: 0, y: 0, width: 300, height: 24) }
        let stack = NSStackView(views: [url, pw])
        stack.orientation = .vertical
        stack.spacing = 8
        stack.frame = NSRect(x: 0, y: 0, width: 300, height: 56)
        alert.accessoryView = stack
        alert.addButton(withTitle: "保存并连接")
        alert.addButton(withTitle: "取消")
        alert.window.initialFirstResponder = pw
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        let newURL = url.stringValue.trimmingCharacters(in: .whitespaces)
        Settings.serverURL = newURL.isEmpty ? Settings.defaultURL : newURL
        if !pw.stringValue.isEmpty {
            if !Keychain.setPassword(pw.stringValue, for: Settings.serverURL) {
                let a = NSAlert()
                a.messageText = "密码没能存进钥匙串"
                a.runModal()
            }
        }
        loadPanel()
        client.reconnect()
    }
}

/// 菜单项的动作。名字和输入控制器上的一样（IMK 的菜单把动作发给输入控制器，它再转到这里）。
final class MenuActions: NSObject, NSMenuDelegate {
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

    /// 菜单栏图标的菜单每次打开前重新填（状态是最新的）。
    func menuNeedsUpdate(_ menu: NSMenu) {
        Ime.shared.fill(menu, target: self)
    }
}
