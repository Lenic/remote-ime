// App 首页要知道的：键盘设好了没有，还差哪一步。

import Foundation

public enum KeyboardSetup: Equatable, Sendable {
    /// 系统的键盘列表里没有它
    case notAdded
    /// 加了，还没见它写过共用文件夹：没开“完全访问”，或者开了还没弹出来过。App 分不清是哪个
    case notSeen
    case ready

    /// keyboards 是系统里打开的键盘（AppleKeyboards），读不到是 nil，这时只看键盘报过没有。
    /// 键盘报过，就是开过“完全访问”；后来又关掉的，App 看不出来，键盘自己会写。
    public init(keyboards: [String]?, id: String, seen: Bool) {
        if let keyboards = keyboards, !keyboards.contains(id) {
            self = .notAdded
        } else {
            self = seen ? .ready : .notSeen
        }
    }

    /// 系统没有给 App 查这个的接口，大家都读这一项。
    public static func current(_ store: SharedStore, bundle: Bundle = .main) -> KeyboardSetup {
        KeyboardSetup(
            keyboards: UserDefaults.standard.stringArray(forKey: "AppleKeyboards"),
            id: "\(bundle.bundleIdentifier ?? "").Keyboard",
            seen: store.report != nil
        )
    }
}
