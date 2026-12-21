// 客户端本地存的两样配置（docs/architecture.md 第 7、9 节）：服务端地址存在偏好设置里，密码存在钥匙串里。
// 其余配置都在服务端，随 hello.ok 下发。

import Foundation
import RemoteImeCore
import Security

enum Settings {
    static let defaultURL = "ws://127.0.0.1:17321"
    private static let urlKey = "serverURL"

    /// 锁定的字在应用里怎么标（brackets、segment、thick），真机上对照用：
    ///   defaults write com.github.lenic.inputmethod.RemoteIme lockStyle segment
    /// 改了下一次画段时就用新的，不用重启输入法。
    static var lockStyle: LockStyle {
        UserDefaults.standard.string(forKey: "lockStyle").flatMap(LockStyle.init(rawValue:)) ?? .default
    }

    /// 服务端地址，默认本机。
    static var serverURL: String {
        get { UserDefaults.standard.string(forKey: urlKey) ?? defaultURL }
        set {
            if newValue.isEmpty || newValue == defaultURL {
                UserDefaults.standard.removeObject(forKey: urlKey)
            } else {
                UserDefaults.standard.set(newValue, forKey: urlKey)
            }
        }
    }
}

/// 钥匙串里的密码：一个服务端地址一条（通用密码，服务名是输入法的 bundle id）。
enum Keychain {
    static let service = "com.github.lenic.inputmethod.RemoteIme"

    private static func query(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: account]
    }

    static func password(for account: String) -> String? {
        var q = query(account)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    /// 存密码；nil 或空串是删掉。返回是否成功。
    @discardableResult
    static func setPassword(_ password: String?, for account: String) -> Bool {
        let q = query(account)
        guard let pw = password, !pw.isEmpty else {
            let s = SecItemDelete(q as CFDictionary)
            return s == errSecSuccess || s == errSecItemNotFound
        }
        let data = Data(pw.utf8)
        let s = SecItemUpdate(q as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if s == errSecSuccess { return true }
        guard s == errSecItemNotFound else { return false }
        var add = q
        add[kSecValueData as String] = data
        add[kSecAttrLabel as String] = "remote-ime 服务端密码"
        return SecItemAdd(add as CFDictionary, nil) == errSecSuccess
    }
}
