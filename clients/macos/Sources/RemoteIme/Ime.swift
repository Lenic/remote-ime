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
            // 连上服务端时，候选条页面上次没加载成功就再加载
            guard let self = self, self.client.link == .online else { return }
            self.panel.reloadIfNeeded()
        }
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
