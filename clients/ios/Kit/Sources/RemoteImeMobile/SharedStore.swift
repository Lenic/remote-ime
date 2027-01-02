// App 和键盘共用的文件夹（App Group）。里面只有连接要用的和量出来的数字，没有打过的字。
//
//   settings.json   App 写：连过的电脑（名字、地址、证书指纹）、现在用哪台、设备名、用哪套网络接口
//   device.json     键盘写：这台手机的编号，第一次用时编一个，以后不变；电脑靠它认出是同一台
//   keyboard.json   键盘写：连上没有、用时、内存，测试页显示
//   computer.json   键盘写：上次连着的电脑给的配置，没连上时手机照它转换
//   touch.json      App 写：“按一遍”量出来的，每个键按过几次、平均偏多少（TouchHabits.swift）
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
    /// 按着字母时在上面放大显示（App 里的开关）；nil 是没动过，照旧显示
    public var keyPreview: Bool?
    public var showsPreview: Bool { keyPreview ?? true }
    /// 纠正按偏的键（App 里的开关）；nil 是没动过，开着
    public var correctsTouch: Bool?
    public var corrects: Bool { correctsTouch ?? true }
    /// 没上屏的字放在输入框里（内嵌），不放就在键盘上方（普通）；App 里的开关，nil 是没动过，放在输入框里
    public var inlineSegment: Bool?
    public var inline: Bool { inlineSegment ?? true }
    /// 连不上电脑时手机自己转换（App 里的开关）；nil 是没动过，开着
    public var onPhone: Bool?
    public var convertsOnPhone: Bool { onPhone ?? true }
    /// 手机自己转换时用哪个双拼方案（服务端配置里的写法）；nil 是和电脑一样
    public var offlineScheme: String?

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
        correctsTouch = try c.decodeIfPresent(Bool.self, forKey: .correctsTouch)
        inlineSegment = try c.decodeIfPresent(Bool.self, forKey: .inlineSegment)
        onPhone = try c.decodeIfPresent(Bool.self, forKey: .onPhone)
        offlineScheme = try c.decodeIfPresent(String.self, forKey: .offlineScheme)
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
    /// 空格上写的双拼方案，下次弹出来还没连上时照它
    public var scheme: String?
    /// 现在是手机自己在转换；computerProblem 是这时为什么没连上电脑
    public var onPhone: Bool?
    public var computerProblem: String?
    /// 手机自己转换时每个键用多久
    public var phoneKeys: RoundTrips.Summary?
    public var local: LocalEngine.Numbers?
    public var words: WordSync?

    public init() {}
}

/// 手机和电脑对词库：只有什么时候对的、成没成，没有词。键盘记在自己那里，报给测试页看。
public struct WordSync: Codable, Equatable, Sendable {
    /// 上次取回电脑那边的是什么时候、哪一台（Computer.id）
    public var at: Date?
    public var computer: String?
    /// 手机上学了、还没交给电脑的
    public var unsent = false
    /// 上次没成的原因
    public var problem = ""

    public init() {}

    /// 今天还没和这台电脑对过，要取一次
    public func isDue(_ computer: String?, now: Date = Date(), calendar: Calendar = .current) -> Bool {
        self.computer != computer || !(at.map { calendar.isDate($0, inSameDayAs: now) } ?? false)
    }
}

/// 上次连着的电脑给的配置里，App 要知道的。
public struct ComputerConfig {
    /// 双拼方案，按设置页列的顺序；自定义的写法是 custom（server/src/engine/scheme.ts、layouts/）
    public static let schemes = [("mspy", "微软"), ("flypy", "小鹤"), ("ziranma", "自然码"), ("sogou", "搜狗"),
                                 ("abc", "智能ABC"), ("ziguang", "紫光"), ("jiajia", "拼音加加")]
    /// 电脑上用的方案
    public let shuangpin: String
    /// 自定义方案的名字；没写过布局就是 nil
    public let customName: String?

    public init?(_ raw: String) {
        struct Frame: Decodable {
            struct Config: Decodable { var shuangpin: String?; var shuangpinLayout: String? }
            var config: Config
        }
        guard let c = (try? JSONDecoder().decode(Frame.self, from: Data(raw.utf8)))?.config else { return nil }
        shuangpin = c.shuangpin ?? ComputerConfig.schemes[0].0
        let layout = c.shuangpinLayout ?? ""
        var name = "自定义"
        for line in layout.split(whereSeparator: \.isNewline) {
            let parts = line.split(separator: "=", maxSplits: 1).map { $0.trimmingCharacters(in: .whitespaces) }
            if parts.count == 2, parts[0] == "方案名称", !parts[1].isEmpty { name = parts[1] }
        }
        customName = layout.isEmpty ? nil : name
    }

    /// 离线时能选的：自带的几种，加上电脑带来的自定义方案
    public static func choices(_ computer: ComputerConfig?) -> [(id: String, name: String)] {
        schemes.map { (id: $0.0, name: $0.1) } + (computer?.customName.map { [(id: "custom", name: $0)] } ?? [])
    }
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

    /// 上次连着的电脑给的配置，那一帧的原文；没连过是空的
    public var computerConfig: String {
        get { (try? String(contentsOf: directory.appendingPathComponent("computer.json"), encoding: .utf8)) ?? "" }
        nonmutating set { try? Data(newValue.utf8).write(to: directory.appendingPathComponent("computer.json"), options: .atomic) }
    }

    /// 手一直往哪边偏；没按过一遍就是空的
    public var habits: TouchHabits { read("touch.json") ?? TouchHabits() }

    /// 存下来，告诉键盘；空的就把文件删掉
    public func save(_ habits: TouchHabits) throws {
        if habits.isEmpty {
            let file = directory.appendingPathComponent("touch.json")
            if FileManager.default.fileExists(atPath: file.path) { try FileManager.default.removeItem(at: file) }
        } else {
            try write(habits, "touch.json")
        }
        Signal.settings.post()
    }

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
