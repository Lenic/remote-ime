// swift-tools-version:5.9
// remote-ime 的 macOS 客户端（docs/architecture.md 第 1 节、clients/macos/README.md）。
//
//   RemoteImeCore  和 iOS 客户端共用，在 clients/core：协议、按键名、键位表、段的显示、客户端状态机、WebSocket 连接。
//   RemoteImeSystem  只有 macOS 用、但不碰系统接口的部分：认浏览器在哪个网站、拦截的权限、密码怎么存。
//                  和 RemoteImeCore 一样用 swift test 测（CI 的 macOS 任务里跑）。
//   RemoteImeUI    浮在应用上面的窗口：候选条（WKWebView 加载服务端的页面）；读剪贴板。测试里连真服务端加载页面。
//   RemoteImeAX    用辅助功能接口读浏览器现在在哪个网站上。测试里开真的浏览器试。
//   RemoteIme      输入法本身：IMK 外壳、偏好设置、输入法菜单。build.sh 把它装成 .app。

import PackageDescription

let core = Target.Dependency.product(name: "RemoteImeCore", package: "core")

let package = Package(
    name: "RemoteIme",
    platforms: [.macOS(.v12)],
    products: [
        .executable(name: "RemoteIme", targets: ["RemoteIme"]),
    ],
    dependencies: [.package(path: "../core")],
    targets: [
        .target(name: "RemoteImeSystem", dependencies: [core]),
        .target(
            name: "RemoteImeUI",
            dependencies: [core],
            linkerSettings: [.linkedFramework("Cocoa"), .linkedFramework("WebKit")]
        ),
        .target(
            name: "RemoteImeAX",
            dependencies: [core, "RemoteImeSystem"],
            linkerSettings: [.linkedFramework("ApplicationServices")]
        ),
        .executableTarget(
            name: "RemoteIme",
            dependencies: [core, "RemoteImeSystem", "RemoteImeUI", "RemoteImeAX"],
            linkerSettings: [
                .linkedFramework("Cocoa"),
                .linkedFramework("InputMethodKit"),
                .linkedFramework("Carbon"),
            ]
        ),
        .testTarget(
            name: "RemoteImeSystemTests",
            dependencies: [core, "RemoteImeSystem", .product(name: "RemoteImeTesting", package: "core")]
        ),
        .testTarget(name: "RemoteImeUITests", dependencies: ["RemoteImeUI", core]),
        .testTarget(name: "RemoteImeAXTests", dependencies: ["RemoteImeAX", core]),
    ]
)
