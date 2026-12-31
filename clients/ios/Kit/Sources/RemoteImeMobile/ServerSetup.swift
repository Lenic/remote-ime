// App 里管电脑的两件事：
//
//   Computers      列表：点一台就切过去、连一次试试，改名字，删除
//   ComputerForm   添加一台、改地址和密码：看证书 → 人核对指纹 → 才用密码登录 → 连上了才存
//
// 是不是同一台只看证书指纹。核对过的指纹不用再核对，所以换了 IP 只要改地址；证书变了要重新核对，这之前不会发密码。

import Combine
import Foundation
import RemoteImeCore

/// 登录一次试试：只认这台电脑的指纹，不重连。
final class LoginTry {
    struct Success: Equatable {
        /// 用了多少毫秒
        var ms: Double
        /// 电脑自己报的名字，旧服务端没有
        var name: String?
    }

    private let client: ImeClient
    private let started = ProcessInfo.processInfo.systemUptime
    private var done: ((Result<Success, ProbeError>) -> Void)?
    private var cancelled = false

    /// 在主线程回一次。
    init(_ computer: Computer, _ url: URL, password: String, network: NetworkKind, done: @escaping (Result<Success, ProbeError>) -> Void) {
        self.done = done
        var options = ImeClient.Options()
        options.name = "ios-app"
        options.whereToSet = "重新填"
        client = ImeClient(transport: { computer.transport(url, network) }, password: { password }, options: options)
        client.onChange = { [weak self] in self?.changed() }
        client.reconnect()
    }

    private func changed() {
        if client.link == .online {
            finish(.success(Success(ms: (ProcessInfo.processInfo.systemUptime - started) * 1000, name: client.computerName)))
        } else if client.link == .offline, !client.offlineReason.isEmpty {
            // 只试一次，不等状态机自己重连
            let why = client.offlineReason.replacingOccurrences(of: "，[0-9.]+ 秒后重连$", with: "", options: .regularExpression)
            finish(.failure(ProbeError(message: why)))
        }
    }

    private func finish(_ result: Result<Success, ProbeError>) {
        guard let done = done else { return }
        self.done = nil
        let c = client
        // 正在状态机的回调里，等它走完再停
        DispatchQueue.main.async { [self] in
            c.stop()
            if !cancelled { done(result) }
        }
    }

    func cancel() {
        cancelled = true
        done = nil
        client.stop()
    }
}

public final class Computers: ObservableObject {
    /// 现在用的那台连得怎么样，写在它那一行里
    public enum Status: Equatable {
        /// 这次打开 App 还没试过
        case unknown
        case working
        case connected(ms: Double)
        case failed(String)
    }

    @Published public private(set) var list: [Computer]
    @Published public private(set) var current: String?
    @Published public private(set) var status = Status.unknown

    let store: SharedStore
    let passwords: PasswordStore
    /// 存好以后告诉键盘
    private let saved: () -> Void
    private var attempt: LoginTry?

    public init(store: SharedStore, passwords: PasswordStore, saved: @escaping () -> Void = {}) {
        self.store = store
        self.passwords = passwords
        self.saved = saved
        list = store.settings.computers
        current = store.settings.current
    }

    public var isFull: Bool { list.count >= ServerSettings.maxComputers }

    /// 切到这一台，连一次试试。连不上也算切了：人可能还没到那边。
    public func select(_ id: String) {
        guard let computer = list.first(where: { $0.id == id }) else { return }
        attempt?.cancel()
        attempt = nil
        if current != id, let why = change({ $0.current = id }) { return status = .failed(why) }
        guard let url = computer.url, let password = passwords.password(for: id) else {
            return status = .failed("读不到密码：点右边的 ⓘ 重新填")
        }
        status = .working
        attempt = LoginTry(computer, url, password: password, network: store.settings.network) { [weak self] result in
            guard let self = self else { return }
            self.attempt = nil
            switch result {
            case let .success(s):
                self.status = .connected(ms: s.ms)
                self.learnName(s.name, id)
            case let .failure(e):
                self.status = .failed(e.message == WebSocketTransport.refusedCertificate
                    ? "这个地址上的证书不是这台电脑的，没有发密码。可能连到了别的电脑；自己换过证书的话，点右边的 ⓘ 改一次地址和密码，重新核对"
                    : e.message)
            }
        }
    }

    /// 空的是改回电脑自己的名字，下次连上时填。
    public func rename(_ id: String, _ name: String) {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        _ = change(signal: false) { s in
            if let i = s.computers.firstIndex(where: { $0.id == id }) { s.computers[i].name = name }
        }
    }

    /// 连同密码一起删。删的是现在用的，就换到剩下的第一台。
    public func delete(_ id: String) {
        let wasCurrent = current == id
        guard change({ s in
            s.computers.removeAll { $0.id == id }
            if wasCurrent { s.current = nil }
        }) == nil else { return }
        passwords.remove(for: id)
        guard wasCurrent else { return }
        attempt?.cancel()
        attempt = nil
        status = .unknown
        if let next = list.first { select(next.id) }
    }

    /// 表单连上了：已经有这台的更新它，没有的加在最后。switching 是以后用它。返回没存成的原因。
    func keep(_ computer: Computer, password: String, _ s: LoginTry.Success, switching: Bool) -> String? {
        do { try passwords.save(password, for: computer.id) } catch { return "没存成：\(error)" }
        var computer = computer
        if computer.name.isEmpty { computer.name = s.name ?? "" }
        let why = change {
            if let i = $0.computers.firstIndex(where: { $0.id == computer.id }) { $0.computers[i] = computer } else { $0.computers.append(computer) }
            if switching { $0.current = computer.id }
        }
        if why == nil, current == computer.id {
            attempt?.cancel()
            attempt = nil
            status = .connected(ms: s.ms)
        }
        return why
    }

    private func learnName(_ name: String?, _ id: String) {
        guard let name = name, list.first(where: { $0.id == id })?.name.isEmpty == true else { return }
        rename(id, name)
    }

    private func change(signal: Bool = true, _ edit: (inout ServerSettings) -> Void) -> String? {
        var s = store.settings
        edit(&s)
        do { try store.save(s) } catch { return "没存成：\(error)" }
        list = s.computers
        current = s.current
        if signal { saved() }
        return nil
    }
}

public final class ComputerForm: ObservableObject, Identifiable {
    public enum Step: Equatable {
        case editing
        case working(String)
        /// 等人核对指纹；changed 是和这台电脑以前的不一样
        case confirm(fingerprint: String, changed: Bool)
        case failed(String)
        /// 连上了，也存好了
        case done
    }

    @Published public var address: String
    @Published public var password: String
    @Published public private(set) var step = Step.editing

    /// 正在改的那台；nil 是添加
    public let editing: Computer?
    private let computers: Computers
    private var probe: CertificateProbe?
    private var attempt: LoginTry?

    public init(_ computers: Computers, editing: Computer? = nil) {
        self.computers = computers
        self.editing = editing
        address = editing?.address ?? ""
        password = editing.flatMap { computers.passwords.password(for: $0.id) } ?? ""
    }

    public var isWorking: Bool { if case .working = step { return true } else { return false } }

    public func connect() {
        guard !isWorking else { return }
        guard case let .success(url) = ServerAddress.parse(address) else {
            if case let .failure(e) = ServerAddress.parse(address) { step = .failed(e.message) }
            return
        }
        guard !password.isEmpty else { return step = .failed("还没填密码") }
        step = .working("正在取证书…")
        let p = CertificateProbe()
        probe = p
        p.run(url, kind: computers.store.settings.network) { [weak self] result in
            guard let self = self, self.probe === p else { return }
            self.probe = nil
            switch result {
            case let .success(fingerprint): self.found(fingerprint, url)
            case let .failure(e): self.step = .failed(e.message)
            }
        }
    }

    private func found(_ fingerprint: String, _ url: URL) {
        let known = computers.list.first { $0.fingerprint == fingerprint }
        if let known = known, let editing = editing, known.id != editing.id {
            step = .failed("这个地址上是列表里的“\(known.title)”，不是“\(editing.title)”。没有发密码。")
        } else if known != nil {
            login(fingerprint, url)
        } else {
            step = .confirm(fingerprint: fingerprint, changed: editing != nil)
        }
    }

    /// 点了“一样”：以后只认这个指纹。
    public func accept() {
        guard case let .confirm(fingerprint, _) = step, let url = try? ServerAddress.parse(address).get() else { return }
        login(fingerprint, url)
    }

    public func reject() {
        step = .failed("指纹不一样，连到的可能不是你的电脑。没有发过密码，先查一下地址对不对。")
    }

    /// 关掉表单：没连完的不算。
    public func cancel() {
        probe = nil
        attempt?.cancel()
        attempt = nil
    }

    private func login(_ fingerprint: String, _ url: URL) {
        step = .working("正在登录…")
        let password = self.password
        // 添加时填的是已经有的那台：更新它，不多出一行
        var computer = editing ?? computers.list.first { $0.fingerprint == fingerprint } ?? Computer(address: "", fingerprint: fingerprint)
        computer.address = address.trimmingCharacters(in: .whitespacesAndNewlines)
        computer.fingerprint = fingerprint
        attempt = LoginTry(computer, url, password: password, network: computers.store.settings.network) { [weak self] result in
            guard let self = self else { return }
            self.attempt = nil
            switch result {
            case let .success(s):
                // 登录时名字可能改了，用列表里现在的
                if let now = self.computers.list.first(where: { $0.id == computer.id }) { computer.name = now.name }
                self.step = self.computers.keep(computer, password: password, s, switching: self.editing == nil).map(Step.failed) ?? .done
            case let .failure(e): self.step = .failed(e.message)
            }
        }
    }
}

extension Computer {
    /// 只认核对过的指纹。
    public func transport(_ url: URL, _ network: NetworkKind) -> Transport {
        network.transport(url) { [fingerprint] in Fingerprint.of($0) == fingerprint }
    }
}
