// App 里“连接电脑”那一页的流程：看证书 → 人核对指纹 → 才用密码登录一次试试。
// 指纹核对过以后只认它；换了 IP 不用重新核对，证书变了要重新核对，这之前不会发密码。

import Combine
import Foundation
import RemoteImeCore

public final class ServerSetup: ObservableObject {
    public enum Step: Equatable {
        case editing
        case working(String)
        /// 等人核对指纹；changed 是和以前认过的不一样
        case confirm(fingerprint: String, changed: Bool)
        case failed(String)
        /// 登录成功，用了多少毫秒
        case connected(ms: Double)
    }

    @Published public var address: String
    @Published public var password: String
    @Published public var deviceName: String
    @Published public private(set) var step = Step.editing

    private let store: SharedStore
    private let passwords: PasswordStore
    /// 存好以后告诉键盘
    private let saved: () -> Void
    private var probe: CertificateProbe?
    private var client: ImeClient?

    public init(store: SharedStore, passwords: PasswordStore, defaultName: String, saved: @escaping () -> Void = {}) {
        self.store = store
        self.passwords = passwords
        self.saved = saved
        let s = store.settings
        address = s.address
        deviceName = s.deviceName.isEmpty ? defaultName : s.deviceName
        password = passwords.password ?? ""
    }

    public var fingerprint: String? { store.settings.fingerprint }

    public func connect() {
        guard case let .success(url) = ServerAddress.parse(address) else {
            if case let .failure(e) = ServerAddress.parse(address) { step = .failed(e.message) }
            return
        }
        guard !password.isEmpty else { return step = .failed("还没填密码") }
        guard save({ _ in }) else { return }
        if store.settings.fingerprint == nil { look(url, changed: false) } else { login(url) }
    }

    /// 点了“一样”：以后只认这个指纹。
    public func accept() {
        guard case let .confirm(fingerprint, _) = step, let url = try? ServerAddress.parse(address).get() else { return }
        guard save({ $0.fingerprint = fingerprint }) else { return }
        login(url)
    }

    public func reject() {
        step = .failed("指纹不一样，连到的可能不是你的电脑。没有发过密码，先查一下地址对不对。")
    }

    private func save(_ change: (inout ServerSettings) -> Void) -> Bool {
        var s = store.settings
        s.address = address.trimmingCharacters(in: .whitespacesAndNewlines)
        s.deviceName = deviceName
        change(&s)
        do {
            try passwords.save(password)
            try store.save(s)
        } catch {
            step = .failed("没存成：\(error)")
            return false
        }
        saved()
        return true
    }

    private func look(_ url: URL, changed: Bool) {
        step = .working("正在取证书…")
        let p = CertificateProbe()
        probe = p
        p.run(url, kind: store.settings.network) { [weak self] result in
            guard let self = self, self.probe === p else { return }
            self.probe = nil
            switch result {
            case let .success(fingerprint): self.step = .confirm(fingerprint: fingerprint, changed: changed)
            case let .failure(e): self.step = .failed(e.message)
            }
        }
    }

    private func login(_ url: URL) {
        step = .working("正在登录…")
        let settings = store.settings
        let started = ProcessInfo.processInfo.systemUptime
        var options = ImeClient.Options()
        options.name = "ios-app"
        options.whereToSet = "在上面重新填"
        let c = ImeClient(transport: { settings.transport(url) }, password: { [password] in password }, options: options)
        client = c
        c.onChange = { [weak self, weak c] in
            guard let self = self, let c = c, self.client === c else { return }
            if c.link == .online {
                self.finish(.connected(ms: (ProcessInfo.processInfo.systemUptime - started) * 1000))
            } else if c.link == .offline, !c.offlineReason.isEmpty {
                // 只试一次，不等状态机自己重连
                let why = c.offlineReason.replacingOccurrences(of: "，[0-9.]+ 秒后重连$", with: "", options: .regularExpression)
                self.finish(.failed(why))
                if why == WebSocketTransport.refusedCertificate { self.look(url, changed: true) }
            }
        }
        c.reconnect()
    }

    private func finish(_ result: Step) {
        let c = client
        client = nil
        step = result
        // 正在状态机的回调里，等它走完再停
        DispatchQueue.main.async { c?.stop() }
    }
}

extension ServerSettings {
    /// 只认核对过的指纹。
    public func transport(_ url: URL) -> Transport {
        network.transport(url) { [fingerprint] in Fingerprint.of($0) == fingerprint }
    }
}
