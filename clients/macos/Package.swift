// swift-tools-version:5.9
// remote-ime 的 macOS 客户端（docs/architecture.md 第 1 节、clients/macos/README.md）。
//
//   RemoteImeCore  只用 Foundation 的部分：协议、按键名、键位表、段的显示、客户端状态机、WebSocket 连接。
//                  不碰 AppKit，用 swift test 测（CI 的 macOS 任务里跑）。
//   RemoteImeUI    浮在应用上面的窗口：候选条（WKWebView 加载服务端的页面）；读剪贴板。测试里连真服务端加载页面。
//   RemoteImeAX    用辅助功能接口读浏览器现在在哪个网站上。测试里开真的浏览器试。
//   RemoteIme      输入法本身：IMK 外壳、偏好设置、输入法菜单。build.sh 把它装成 .app。

import PackageDescription

let package = Package(
    name: "RemoteIme",
    platforms: [.macOS(.v12)],
    products: [
        .executable(name: "RemoteIme", targets: ["RemoteIme"]),
    ],
    targets: [
        .target(name: "RemoteImeCore"),
        .target(
            name: "RemoteImeUI",
            dependencies: ["RemoteImeCore"],
            linkerSettings: [.linkedFramework("Cocoa"), .linkedFramework("WebKit")]
        ),
        .target(
            name: "RemoteImeAX",
            dependencies: ["RemoteImeCore"],
            linkerSettings: [.linkedFramework("ApplicationServices")]
        ),
        .executableTarget(
            name: "RemoteIme",
            dependencies: ["RemoteImeCore", "RemoteImeUI", "RemoteImeAX"],
            linkerSettings: [
                .linkedFramework("Cocoa"),
                .linkedFramework("InputMethodKit"),
                .linkedFramework("Carbon"),
            ]
        ),
        .testTarget(name: "RemoteImeCoreTests", dependencies: ["RemoteImeCore"]),
        .testTarget(name: "RemoteImeUITests", dependencies: ["RemoteImeUI", "RemoteImeCore"]),
        .testTarget(name: "RemoteImeAXTests", dependencies: ["RemoteImeAX", "RemoteImeCore"]),
    ]
)
