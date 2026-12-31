// App 和键盘共用的文件夹（App Group）。里面只有连接要用的和量出来的数字，没有打过的字。
//
//   settings.json   App 写：地址、证书指纹、设备名、用哪套网络接口
//   keyboard.json   键盘写：连上没有、用时、内存，测试页显示
//
// 没开“完全访问”时键盘碰不到这个文件夹。密码不在这里，在钥匙串（PasswordStore）。

import Foundation

public struct ServerSettings: Codable, Equatable, Sendable {
    public var address = ""
    /// 核对过的证书指纹；nil 是还没核对
    public var fingerprint: String?
    /// 这台手机叫什么，以后给电脑上的网页列设备用
    public var deviceName = ""
    public var network = NetworkKind.urlSession
    /// 打字时不让 Wi-Fi 睡着（测试页的开关）。0.2 存下的设置里没有这一项，所以可以是 nil
    public var keepAwake: Bool?
    /// 按着字母时在上面放大显示（首页的开关）；nil 是没动过，照旧显示
    public var keyPreview: Bool?

    public init() {}

    /// 能连的地址：填好了，指纹也核对过
    public var url: URL? { fingerprint == nil ? nil : try? ServerAddress.parse(address).get() }
}

/// 键盘报给测试页的数字。
public struct KeyboardReport: Codable, Equatable, Sendable {
    public var at = Date()
    public var version = ""
    public var network = NetworkKind.urlSession
    public var online = false
    /// 没连上的原因；连上了是空的
    public var reason = ""
    /// 从弹出来到能打字用了多少毫秒
    public var connectMs: Double?
    public var keys = RoundTrips.Summary()
    public var memory = MemoryUse()
    /// 上次连上时放不放分号键，下次弹出来还没连上时照它。0.5 存下的没有这一项
    public var semicolonKey: Bool?

    public init() {}
}

public struct SharedStore {
    private let directory: URL

    public init(directory: URL) {
        self.directory = directory
    }

    /// Info.plist 的 RemoteImeGroup 写着共用文件夹的名字；拿不到（没有完全访问、签名不对）是 nil。
    public static func appGroup(_ bundle: Bundle = .main) -> SharedStore? {
        guard let id = groupID(bundle), let url = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: id) else { return nil }
        return SharedStore(directory: url)
    }

    public static func groupID(_ bundle: Bundle = .main) -> String? {
        bundle.object(forInfoDictionaryKey: "RemoteImeGroup") as? String
    }

    public var settings: ServerSettings { read("settings.json") ?? ServerSettings() }
    public func save(_ settings: ServerSettings) throws { try write(settings, "settings.json") }

    /// 改一项设置，告诉键盘。
    public func change(_ edit: (inout ServerSettings) -> Void) {
        var s = settings
        edit(&s)
        try? save(s)
        Signal.settings.post()
    }

    public var report: KeyboardReport? { read("keyboard.json") }
    public func save(_ report: KeyboardReport) throws { try write(report, "keyboard.json") }

    private func read<T: Decodable>(_ name: String) -> T? {
        (try? Data(contentsOf: directory.appendingPathComponent(name))).flatMap { try? JSONDecoder().decode(T.self, from: $0) }
    }

    private func write<T: Encodable>(_ value: T, _ name: String) throws {
        try JSONEncoder().encode(value).write(to: directory.appendingPathComponent(name), options: .atomic)
    }
}

public protocol PasswordStore {
    var password: String? { get }
    func save(_ password: String) throws
}

public struct KeychainError: Error {
    public let status: OSStatus
}

/// 钥匙串里的服务端密码。放在共用文件夹的那个组里，App 和键盘都读得到；只留在这台手机上，不进备份。
public struct KeychainPassword: PasswordStore {
    private let query: [CFString: Any]

    public init(group: String) {
        query = [
            kSecClass: kSecClassGenericPassword,
            kSecAttrService: "remote-ime",
            kSecAttrAccount: "server",
            kSecAttrAccessGroup: group,
            kSecUseDataProtectionKeychain: true,
        ]
    }

    public var password: String? {
        var out: CFTypeRef?
        guard SecItemCopyMatching(query.merging([kSecReturnData: true]) { $1 } as CFDictionary, &out) == errSecSuccess else { return nil }
        return (out as? Data).map { String(decoding: $0, as: UTF8.self) }
    }

    public func save(_ password: String) throws {
        let value: [CFString: Any] = [
            kSecValueData: Data(password.utf8),
            kSecAttrAccessible: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
        ]
        var status = SecItemUpdate(query as CFDictionary, value as CFDictionary)
        if status == errSecItemNotFound { status = SecItemAdd(query.merging(value) { $1 } as CFDictionary, nil) }
        guard status == errSecSuccess else { throw KeychainError(status: status) }
    }
}

/// App 和键盘互相说一声“有变化”，不带内容（Darwin 通知，两个进程都收得到）。
public enum Signal: String, CaseIterable {
    /// 地址、密码、网络接口改了
    case settings
    /// 锁屏测试开始、结束
    case lockTestStart, lockTestStop
    /// 按键来回的数字清零
    case resetCounts

    private var name: String { "\(SharedStore.groupID() ?? "remote-ime").\(rawValue)" }
    private static var handlers: [String: () -> Void] = [:]

    public func post() {
        CFNotificationCenterPostNotification(CFNotificationCenterGetDarwinNotifyCenter(), .init(name as CFString), nil, nil, true)
    }

    /// 收到时在主线程调 handler；一个进程里一种只留最后一个。
    public func observe(_ handler: @escaping () -> Void) {
        let first = Signal.handlers.updateValue(handler, forKey: name) == nil
        guard first else { return }
        CFNotificationCenterAddObserver(CFNotificationCenterGetDarwinNotifyCenter(), nil, { _, _, name, _, _ in
            guard let name = name?.rawValue as String? else { return }
            DispatchQueue.main.async { Signal.handlers[name]?() }
        }, name as CFString, nil, .deliverImmediately)
    }
}
