// swift-tools-version:5.9
// iOS 客户端里除了外壳以外的部分（docs/architecture.md 1.4）。App 和键盘扩展都用它。
//
//   RemoteImeMobile      不碰 UIKit：按指纹连服务端、共用文件夹和钥匙串、键盘引擎、按键的位置、量数字。
//                        在 Mac 上用 swift test 就能测，不用模拟器
//   RemoteImeKeyboardUI  键盘的样子和触摸，只认 KeyboardEngine 给的“一段现在是什么样”，在模拟器里测

import PackageDescription

let core = Target.Dependency.product(name: "RemoteImeCore", package: "core")
let testing = Target.Dependency.product(name: "RemoteImeTesting", package: "core")

let package = Package(
    name: "Kit",
    platforms: [.iOS(.v17), .macOS(.v13)],
    products: [
        .library(name: "RemoteImeMobile", targets: ["RemoteImeMobile"]),
        .library(name: "RemoteImeKeyboardUI", targets: ["RemoteImeKeyboardUI"]),
    ],
    dependencies: [.package(path: "../../core")],
    targets: [
        .target(name: "RemoteImeMobile", dependencies: [core]),
        .target(name: "RemoteImeKeyboardUI", dependencies: ["RemoteImeMobile"]),
        .testTarget(name: "RemoteImeMobileTests", dependencies: ["RemoteImeMobile", core, testing]),
        .testTarget(name: "RemoteImeKeyboardUITests", dependencies: ["RemoteImeKeyboardUI", "RemoteImeMobile", core]),
    ]
)
