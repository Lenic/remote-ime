// 服务端密码存在偏好设置里：一个服务端地址一条，明文（docs/architecture.md 第 7 节）。

import Foundation

public struct PasswordDefaults {
    public static let key = "serverPasswords"
    private let defaults: UserDefaults

    public init(_ defaults: UserDefaults) {
        self.defaults = defaults
    }

    public func password(for url: String) -> String? {
        defaults.dictionary(forKey: PasswordDefaults.key)?[url] as? String
    }

    /// 存密码；nil 或空串是删掉。
    public func set(_ password: String?, for url: String) {
        var all = defaults.dictionary(forKey: PasswordDefaults.key) ?? [:]
        all[url] = password.flatMap { $0.isEmpty ? nil : $0 }
        if all.isEmpty {
            defaults.removeObject(forKey: PasswordDefaults.key)
        } else {
            defaults.set(all, forKey: PasswordDefaults.key)
        }
    }
}
