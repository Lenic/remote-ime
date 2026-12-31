// swift-tools-version:5.9
// macOS 和 iOS 客户端共用的部分（docs/architecture.md 1.2、1.4）。
//
//   RemoteImeCore     只用 Foundation：协议、按键名、键位表、段的显示、客户端状态机、WebSocket 连接。
//   RemoteImeTesting  测试用的假连接、手动拨的时钟，几个包的测试都用它，不进任何一个客户端。
//
// 改了 Sources/RemoteImeCore，两个客户端的版本号都要升（CONTRIBUTING.md 第 7 节）。

import PackageDescription

let package = Package(
    name: "core",
    platforms: [.macOS(.v12), .iOS(.v17)],
    products: [
        .library(name: "RemoteImeCore", targets: ["RemoteImeCore"]),
        .library(name: "RemoteImeTesting", targets: ["RemoteImeTesting"]),
    ],
    targets: [
        .target(name: "RemoteImeCore"),
        .target(name: "RemoteImeTesting", dependencies: ["RemoteImeCore"]),
        .testTarget(name: "RemoteImeCoreTests", dependencies: ["RemoteImeCore", "RemoteImeTesting"]),
    ]
)
