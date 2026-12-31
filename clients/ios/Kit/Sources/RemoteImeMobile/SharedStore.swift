// App 和键盘共用的文件夹（App Group）。里面只有连接要用的和量出来的数字，没有打过的字。
//
//   settings.json   App 写：连过的电脑（名字、地址、证书指纹）、现在用哪台、设备名、用哪套网络接口
//   device.json     键盘写：这台手机的编号，第一次用时编一个，以后不变；电脑靠它认出是同一台
//   keyboard.json   键盘写：连上没有、用时、内存，测试页显示
//
// 没开“完全访问”时键盘碰不到这个文件夹。密码不在这里，在钥匙串（PasswordStore），一台电脑一条。

import Foundation
import RemoteImeCore

/// 连过的一台电脑。是不是同一台看证书指纹，不看地址：两个地方的 IP 可能碰巧一样，同一台的 IP 也会变。
public struct Computer: Codable, Equatable, Identifiable, Sendable {
    /// 也是钥匙串里那条密码的名字
    public var id: String
    /// 人起的，或者电脑自己报的；空的是还不知道
    public var name: String
    public var address: String
    /// 人核对过的
    public var fingerprint: String

    public init(id: String = UUID().uuidString, name: String = "", address: String, fingerprint: String) {
        (self.id, self.name, self.address, self.fingerprint) = (id, name, address, fingerprint)
    }

    public var url: URL? { try? ServerAddress.parse(address).get() }
    /// 显示的名字：还不知道时写地址
    public var title: String { name.isEmpty ? url?.host ?? address : name }
}

public struct ServerSettings: Codable, Equatable, Sendable {
    public static let maxComputers = 5
    /// 0.7 以前只有一台，密码在钥匙串里就叫这个；升级时接着用，不用搬
    static let firstID = "server"

    /// 按添加的先后，连成功过的才在里面
    public var computers: [Computer] = []
    /// 现在用的那台的 id
    public var current: String?
    /// 这台手机叫什么，电脑上远程打字的网页列设备用
    public var deviceName = ""
    public var network = NetworkKind.urlSession
    /// 打字时不让 Wi-Fi 睡着（测试页的开关）。0.2 存下的设置里没有这一项，所以可以是 nil
    public var keepAwake: Bool?
    /// 按着字母时在上面放大显示（首页的开关）；nil 是没动过，照旧显示
    public var keyPreview: Bool?
    /// 没上屏的字放在输入框里（内嵌），不放就在键盘上方（普通）；首页的开关，nil 是没动过，放在输入框里
    public var inlineSegment: Bool?
    public var inline: Bool { inlineSegment ?? true }

    public init() {}

    public var computer: Computer? { computers.first { $0.id == current } }
    public var url: URL? { computer?.url }
    /// 报给电脑的这台手机；没起过名字的用 fallback
    public func device(id: String, fallback: String) -> RemoteDevice { RemoteDevice(id: id, name: deviceName, fallback: fallback) }

    private enum Old: String, CodingKey { case address, fingerprint }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        deviceName = try c.decodeIfPresent(String.self, forKey: .deviceName) ?? ""
        network = try c.decodeIfPresent(NetworkKind.self, forKey: .network) ?? .urlSession
        keepAwake = try c.decodeIfPresent(Bool.self, forKey: .keepAwake)
        keyPreview = try c.decodeIfPresent(Bool.self, forKey: .keyPreview)
        inlineSegment = try c.decodeIfPresent(Bool.self, forKey: .inlineSegment)
        if let list = try c.decodeIfPresent([Computer].self, forKey: .computers) {
            computers = list
            current = try c.decodeIfPresent(String.self, forKey: .current)
            return
        }
        // 0.7 以前存的：只有一台，核对过指纹的变成列表的第一台
        let old = try decoder.container(keyedBy: Old.self)
        if let address = try old.decodeIfPresent(String.self, forKey: .address),
           let fingerprint = try old.decodeIfPresent(String.self, forKey: .fingerprint) {
            computers = [Computer(id: ServerSettings.firstID, address: address, fingerprint: fingerprint)]
            current = ServerSettings.firstID
        }
    }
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

    /// 这台手机的编号；没存成（少见）就只管这一次。
    public func deviceID() -> String {
        if let id: String = read("device.json") { return id }
        let id = UUID().uuidString
        try? write(id, "device.json")
        return id
    }

    private func read<T: Decodable>(_ name: String) -> T? {
        (try? Data(contentsOf: directory.appendingPathComponent(name))).flatMap { try? JSONDecoder().decode(T.self, from: $0) }
    }

    private func write<T: Encodable>(_ value: T, _ name: String) throws {
        try JSONEncoder().encode(value).write(to: directory.appendingPathComponent(name), options: .atomic)
    }
}

public protocol PasswordStore {
    /// id 是 Computer.id
    func password(for id: String) -> String?
    func save(_ password: String, for id: String) throws
    func remove(for id: String)
}

public struct KeychainError: Error {
    public let status: OSStatus
}

/// 钥匙串里的服务端密码。放在共用文件夹的那个组里，App 和键盘都读得到；只留在这台手机上，不进备份。
public struct KeychainPassword: PasswordStore {
    private let group: String

    public init(group: String) { self.group = group }

    private func query(_ id: String) -> [CFString: Any] {
        [
            kSecClass: kSecClassGenericPassword,
            kSecAttrService: "remote-ime",
            kSecAttrAccount: id,
            kSecAttrAccessGroup: group,
            kSecUseDataProtectionKeychain: true,
        ]
    }

    public func password(for id: String) -> String? {
        var out: CFTypeRef?
        guard SecItemCopyMatching(query(id).merging([kSecReturnData: true]) { $1 } as CFDictionary, &out) == errSecSuccess else { return nil }
        return (out as? Data).map { String(decoding: $0, as: UTF8.self) }
    }

    public func remove(for id: String) { SecItemDelete(query(id) as CFDictionary) }

    public func save(_ password: String, for id: String) throws {
        let value: [CFString: Any] = [
            kSecValueData: Data(password.utf8),
            kSecAttrAccessible: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
        ]
        var status = SecItemUpdate(query(id) as CFDictionary, value as CFDictionary)
        if status == errSecItemNotFound { status = SecItemAdd(query(id).merging(value) { $1 } as CFDictionary, nil) }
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
