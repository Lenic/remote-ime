// 客户端本地只存连上服务端以前就要用的：服务端地址和密码（docs/architecture.md 第 7、9 节），都在偏好设置里，
// 也就是 ~/Library/Preferences/com.github.lenic.inputmethod.RemoteIme.plist。其余配置都在服务端，随 hello.ok 下发。
//
// 密码不放钥匙串：没有苹果的开发者证书时，重新编译后的程序读不到旧密码，系统会弹框等人输入，而弹框里打字要经过
// 输入法，输入法又在等弹框，整个键盘卡死（2026-12-22 真机遇到）。

import Foundation
import RemoteImeCore
import RemoteImeSystem

enum Settings {
    static let defaultURL = "ws://127.0.0.1:17321"
    private static let urlKey = "serverURL"

    /// 锁定的字在应用里怎么标（brackets、segment、thick），真机上对照用：
    ///   defaults write com.github.lenic.inputmethod.RemoteIme lockStyle segment
    /// 改了下一次画段时就用新的，不用重启输入法。
    static var lockStyle: LockStyle {
        UserDefaults.standard.string(forKey: "lockStyle").flatMap(LockStyle.init(rawValue:)) ?? .default
    }

    /// 液态玻璃画成“正在用的窗口”那样，边缘有亮光。用了未公开的接口（RemoteImeUI/BarGlass.swift），默认关着：
    ///   defaults write com.github.lenic.inputmethod.RemoteIme activeGlass -bool YES
    /// 面板启动时建好，改了要重新启动输入法。
    static var activeGlass: Bool { UserDefaults.standard.bool(forKey: "activeGlass") }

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

    /// 现在这个地址的密码；没设过是 nil。
    static var password: String? { passwords.password(for: serverURL) }

    static let passwords = PasswordDefaults(.standard)
}
