// remote-ime 的 App：设置连哪台电脑、量数字。打字的是键盘扩展（Keyboard/）。

import RemoteImeMobile
import SwiftUI
import UIKit

@main
struct RemoteImeApp: App {
    private let store = SharedStore.appGroup()
    private let group = SharedStore.groupID()

    var body: some Scene {
        WindowGroup {
            if let store = store, let group = group {
                HomeView(store: store, setup: ServerSetup(store: store, passwords: KeychainPassword(group: group),
                                                          defaultName: UIDevice.current.name) { Signal.settings.post() })
            } else {
                Text("读不到共用文件夹：签名里没有 App Group。照 clients/ios/README.md 重新装一次。").padding()
            }
        }
    }
}
