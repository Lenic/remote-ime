// swift-tools-version:5.9
// remote-ime 的 macOS 客户端（docs/architecture.md 第 1 节、clients/macos/README.md）。
//
//   RemoteImeCore  只用 Foundation 的部分：协议、按键名、键位表、段的显示、客户端状态机、WebSocket 连接。
//                  不碰 AppKit，用 swift test 测（CI 的 macOS 任务里跑）。
//   RemoteIme      输入法本身：IMK 外壳、钥匙串、输入法菜单。build.sh 把它装成 .app。

import PackageDescription

let package = Package(
    name: "RemoteIme",
    platforms: [.macOS(.v12)],
    products: [
        .executable(name: "RemoteIme", targets: ["RemoteIme"]),
    ],
    targets: [
        .target(name: "RemoteImeCore"),
        .executableTarget(
            name: "RemoteIme",
            dependencies: ["RemoteImeCore"],
            linkerSettings: [
                .linkedFramework("Cocoa"),
                .linkedFramework("InputMethodKit"),
                .linkedFramework("Carbon"),
                .linkedFramework("Security"),
            ]
        ),
        .testTarget(name: "RemoteImeCoreTests", dependencies: ["RemoteImeCore"]),
    ]
)
