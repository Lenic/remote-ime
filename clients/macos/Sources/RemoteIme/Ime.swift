// 整个输入法进程只有一条到服务端的连接、一个客户端状态机（所有文本框共用），放在这里。

import Cocoa
import RemoteImeAX
import RemoteImeCore
import RemoteImeSystem
import RemoteImeUI

final class Ime {
    static let shared = Ime()

    let client: ImeClient
    /// 候选条：整个进程一个，跟着有段的那个文本框走
    let panel = CandidatePanel(activeGlass: Settings.activeGlass)
    /// 键盘拦截：有段时截下 ⌘ ⌥ ⌃ 组合键，M- 才能用 ⌘
    let keyTap = KeyTap()
    /// 认单按切换中英的键
    var modifierTap = ModifierTap()
    /// 现在用哪个键切换中英：设置页选的，要键盘拦截而拦截没在跑时是单按 Shift
    var toggleKey: ToggleKey { client.config.toggleKey.usable(tapWorking: keyTap.working) }
    /// 浏览器里现在在哪个网站上：什么时候读、怎么读
    let pages: PageTracker
    private let browserPages: BrowserPages
    /// 最近一次读到的（输入法菜单里写出来）；前台不是浏览器时是 nil
    private var page: PageFocus?
    /// 远程打字时替网页收键
    let typing: Typing
    /// 光标旁的中英提示
    let hint = HintPanel()
    /// 段里粘贴时读剪贴板
    private let pasteboard: PasteboardReader
    /// 菜单栏图标：中、英，断开时红色带 ×
    private var statusItem: NSStatusItem?
    /// 菜单项的动作（菜单栏图标的菜单用）
    let actions = MenuActions()
    /// “设置服务端…”的窗口（第一次打开时建）
    private var settingsPanel: SettingsPanel?
    /// 鼠标点击的全局监听
    private var mouseMonitor: Any?
    /// 最近一个收到键或激活的输入控制器（提示放在它的光标旁）
    weak var activeController: RemoteImeController?

    private init() {
        let reader = PasteboardReader()
        pasteboard = reader
        var options = ImeClient.Options()
        options.capturesTyping = true
        client = ImeClient(
            transport: {
                // 地址不合法时用一个必然连不上的地址，状态机按连不上处理、提示重连
                WebSocketTransport(url: URL(string: Settings.serverURL) ?? URL(string: "ws://127.0.0.1:1")!)
            },
            password: { Settings.password },
            clipboard: { reader.read($0) },
            options: options
        )
        let browser = BrowserPages()
        browserPages = browser
        pages = PageTracker { _, pid, done in browser.read(pid: pid, done) }
        typing = Typing(client: client, pages: browser)
    }

    func start() {
        client.onChange = { [weak self] in
            guard let self = self else { return }
            self.updateStatusItem()
            if self.client.link == .online { self.loadPanel() }
        }
        client.onHint = { [weak self] lang, link in
            guard let self = self else { return }
            // 有段时放在光标那一行的上面：下面是候选条（终端里还有段本身）
            self.hint.show(Ime.label(lang, link), near: self.activeController?.caretRect ?? .zero,
                           above: self.client.hasSegment, avoiding: self.panel.occupied)
            self.updateStatusItem()
        }
        client.onMessage = { [weak self] text in
            guard let self = self else { return }
            self.hint.show(text, near: self.activeController?.caretRect ?? .zero,
                           above: self.client.hasSegment, avoiding: self.panel.occupied, for: 2)
        }
        pages.onStart = { [weak self] in self?.client.readingPage(in: $0) }
        pages.onResult = { [weak self] app, focus in
            self?.page = focus
            self?.client.focus(page: focus, in: app)
        }
        browserPages.onChange = { [weak self] in self?.pages.changed() }
        // 点了鼠标：光标可能挪到别处了，上次提交的那段不再当上下文（全局监听，不要权限；第 0 步实测每个应用都记得到）
        mouseMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .otherMouseDown]) { [weak self] event in
            self?.client.cursorMoved()
            self?.typing.clicked(at: event.timestamp)
            self?.modifierTap.sawOther(at: event.timestamp) // 按着 Shift 点鼠标（选文字）不算单按
        }
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        item.menu = NSMenu()
        item.menu?.delegate = actions
        statusItem = item
        updateStatusItem()
        keyTap.hasSegment = { [weak self] in self?.client.hasSegment ?? false }
        keyTap.onKey = { [weak self] in self?.client.handleIntercepted($0) ?? false }
        // 单按右 ⌘、右 ⌥ 切换时，要知道中间有没有按别的键；别的切换键用不着，不看
        keyTap.watchKeys = { [weak self] in self?.toggleKey.needsTap ?? false }
        keyTap.onTyping = { [weak self] in self?.typing.key($0, at: $1) ?? false }
        keyTap.onFlags = { [weak self] in self?.typing.flagsChanged($0, keyCode: $1, at: $2) }
        keyTap.onSeen = { [weak self] in self?.modifierTap.sawOther(at: $0) }
        // 拦截开着时 M- 按配置 macosMeta（默认 ⌘）；没开时自动改用 ⌥
        keyTap.onStatus = { [weak self] s in
            guard let self = self else { return }
            self.client.metaOverride = s == .running ? nil : .option
            self.typing.tapChanged(working: s == .running)
            self.updateStatusItem()
        }
        if !KeyTap.access.all { KeyTap.requestPermission() }
        typing.start()
        keyTap.start()
        client.reconnect()
    }

    /// 应用的名字（访达、终端），设置页里显示用；找不到就没有。
    static func appName(_ id: String) -> String? {
        NSRunningApplication.runningApplications(withBundleIdentifier: id).lazy.compactMap(\.localizedName)
            .first { !$0.isEmpty }.map { String($0.prefix(100)) }
    }

    /// 输入法在这个应用里激活了；是浏览器的话，去读现在是哪个网站。
    func focus(app: String) {
        guard PageFinder.browsers.contains(app), let pid = Ime.pid(of: app) else {
            client.focus(app: app, name: Ime.appName(app))
            if page != nil { browserPages.stop() }
            pages.leave()
            page = nil
            return
        }
        client.focus(app: app, browser: true)
        pages.activate(app: app, pid: pid)
    }

    /// 同一个 bundle id 开着几份时，要前台那一份。
    private static func pid(of app: String) -> pid_t? {
        if let front = NSWorkspace.shared.frontmostApplication, front.bundleIdentifier == app { return front.processIdentifier }
        return NSRunningApplication.runningApplications(withBundleIdentifier: app).first?.processIdentifier
    }

    /// 连上服务端以后加载候选条页面。页面没变、已经加载好时什么也不做；服务端更新了页面、或者上次没加载成功，就重新加载。
    func loadPanel() {
        if let ws = URL(string: Settings.serverURL), let page = Display.barPageURL(webSocket: ws, version: client.barVersion) {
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
        var lines = [statusLine]
        // 连着时的提示、断开时按 Shift 之类的提示单独一行，不盖掉没连上的原因
        if !client.notice.isEmpty && client.notice != client.offlineReason {
            lines.append("提示：\(client.notice)")
        }
        lines.append(keyTapLine)
        if let help = keyTapHelp { lines.append(help) }
        let clipboardLine = pasteboard.access?.menuLine
        if let line = clipboardLine { lines.append(line) }
        lines += ["现在：\(Ime.label(client.shownLang, client.link))"]
        if let toggle = toggleKeyLine { lines.append(toggle) }
        if let page = page { lines.append(PageFinder.menuLine(page)) }
        for line in lines {
            let item = NSMenuItem(title: line, action: nil, keyEquivalent: "")
            item.isEnabled = false
            menu.addItem(item)
        }
        menu.addItem(.separator())
        var items = [NSMenuItem(title: "打开设置页", action: #selector(MenuActions.openSettingsPage(_:)), keyEquivalent: ""),
                     NSMenuItem(title: "设置服务端…", action: #selector(MenuActions.showSettings(_:)), keyEquivalent: ""),
                     NSMenuItem(title: "重新连接", action: #selector(MenuActions.reconnect(_:)), keyEquivalent: "")]
        if !keyTap.working {
            items.append(NSMenuItem(title: "申请键盘拦截权限…", action: #selector(MenuActions.requestKeyTap(_:)), keyEquivalent: ""))
            items.append(NSMenuItem(title: "重新启动输入法", action: #selector(MenuActions.restart(_:)), keyEquivalent: ""))
        }
        if clipboardLine != nil {
            items.append(NSMenuItem(title: "打开剪贴板权限的设置…", action: #selector(MenuActions.openClipboardSettings(_:)), keyEquivalent: ""))
        }
        for item in items {
            item.target = target
            menu.addItem(item)
        }
    }

    /// 输入法菜单第一行：连接状态；没连上时写原因。
    var statusLine: String {
        switch client.link {
        case .online: return "已连接 \(Settings.serverURL)"
        case .connecting: return "正在连接 \(Settings.serverURL)"
        case .offline:
            let why = client.offlineReason
            return why.isEmpty ? "没连上 \(Settings.serverURL)" : "没连上 \(Settings.serverURL)：\(why)"
        }
    }

    /// 输入法菜单第二行：键盘拦截开没开、M- 是哪个键。
    var keyTapLine: String {
        let meta = client.meta == .command ? "⌘" : "⌥"
        switch keyTap.status {
        case .running: return "键盘拦截：开着，M- 是 \(meta)"
        case .noPermission: return "键盘拦截：没有权限，M- 是 ⌥"
        case .failed: return "键盘拦截：开不了，M- 是 ⌥"
        case .deaf: return "键盘拦截：收不到按键，M- 是 ⌥"
        case .notStarted, .stopped: return "键盘拦截：没开，M- 是 ⌥"
        }
    }

    /// 切换键换过时多一行：现在用的是哪个。
    var toggleKeyLine: String? {
        let chosen = client.config.toggleKey
        if chosen == .shift { return nil }
        let line = "切换中英：单按 \(toggleKey.label)"
        return toggleKey == chosen ? line : "\(line)（\(chosen.label) 要键盘拦截）"
    }

    /// 拦截没开成时多一行：缺哪个权限、怎么办。
    var keyTapHelp: String? {
        let os = ProcessInfo.processInfo.operatingSystemVersion
        switch keyTap.status {
        case .noPermission: return KeyTap.access.missingLine(os)
        case .deaf: return KeyTap.access.missingLine(os) ?? TapAccess.deafLine(os)
        default: return nil
        }
    }

    /// 结束这个进程：正在用着的输入法，系统会重新启动它。没提交的段先照显示的上屏。
    func restart() {
        client.commitComposition(owner: nil)
        keyTap.stop()
        NSApp.terminate(nil)
    }

    /// 用默认浏览器打开服务端的设置页（登录和改配置都在网页里）。
    func openSettingsPage() {
        if let ws = URL(string: Settings.serverURL), let page = Display.settingsPageURL(webSocket: ws) {
            NSWorkspace.shared.open(page)
        }
    }

    /// 设置服务端地址和密码的窗口。保存了就重连。
    func showSettingsDialog() {
        let panel = settingsPanel ?? {
            let p = SettingsPanel(defaultURL: Settings.defaultURL)
            p.onSave = { [weak self] url, password in self?.saveSettings(url: url, password: password) }
            settingsPanel = p
            return p
        }()
        let url = Settings.serverURL
        let status = client.link == .online ? "已连接 \(url)。" : statusLine
        panel.show(url: url, hasPassword: Settings.password != nil, status: status)
    }

    private func saveSettings(url: String, password: String?) {
        Settings.serverURL = url
        if let pw = password { Settings.passwords.set(pw, for: url) }
        client.reconnect()
    }
}

/// 菜单项的动作。名字和输入控制器上的一样（IMK 的菜单把动作发给输入控制器，它再转到这里）。
final class MenuActions: NSObject, NSMenuDelegate {
    @objc func showSettings(_ sender: Any?) {
        // 菜单关掉以后再弹，免得和菜单的事件循环搅在一起
        DispatchQueue.main.async { Ime.shared.showSettingsDialog() }
    }

    @objc func openSettingsPage(_ sender: Any?) {
        Ime.shared.openSettingsPage()
    }

    @objc func requestKeyTap(_ sender: Any?) {
        KeyTap.requestPermission()
        // 系统已经问过一次就不再弹框：直接打开“隐私与安全性”里缺的那一页，在列表里打开 remote-ime
        NSWorkspace.shared.open((KeyTap.access.missing.first ?? .control).settingsURL)
    }

    @objc func openClipboardSettings(_ sender: Any?) {
        NSWorkspace.shared.open(ClipboardAccess.settingsURL)
    }

    @objc func restart(_ sender: Any?) {
        // 菜单关掉以后再结束
        DispatchQueue.main.async { Ime.shared.restart() }
    }

    @objc func reconnect(_ sender: Any?) {
        Ime.shared.client.reconnect()
    }

    /// 菜单栏图标的菜单每次打开前重新填（状态是最新的）。
    func menuNeedsUpdate(_ menu: NSMenu) {
        Ime.shared.fill(menu, target: self)
    }
}
