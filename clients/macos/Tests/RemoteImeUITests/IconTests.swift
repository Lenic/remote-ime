// 图标：用系统自己的画法，把菜单栏图标按 1x、2x 画在浅色和深色底上，看两个键帽分不分得开。
// 设了 REMOTE_IME_SCREENSHOT_DIR 时把画出来的图存在那里（CI 上传成 macos-icons）。

import Cocoa
import XCTest

final class IconTests: XCTestCase {
    private let resources = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("Resources")

    private func bitmap(_ size: NSSize, scale: Int, draw: (NSRect) -> Void) throws -> NSBitmapImageRep {
        let rep = try XCTUnwrap(NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: Int(size.width) * scale, pixelsHigh: Int(size.height) * scale,
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        rep.size = size
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        draw(NSRect(origin: .zero, size: size))
        return rep
    }

    private func save(_ rep: NSBitmapImageRep, _ name: String) throws {
        guard let dir = ProcessInfo.processInfo.environment["REMOTE_IME_SCREENSHOT_DIR"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name))
    }

    func testMenuIconIsClearInLightAndDark() throws {
        let icon = try XCTUnwrap(NSImage(contentsOf: resources.appendingPathComponent("menu-icon.pdf")))
        XCTAssertEqual(icon.size, NSSize(width: 22, height: 16))
        // 名字、背景的灰度、系统给模板图上的颜色
        for (name, back, ink) in [("light", 0.93, 0.0), ("dark", 0.16, 1.0)] {
            for scale in [1, 2] {
                let rep = try bitmap(icon.size, scale: scale) { rect in
                    // 模板图只看透明度：先画图，再把有颜色的地方换成 ink，最后垫上背景
                    icon.draw(in: rect)
                    NSColor(deviceWhite: ink, alpha: 1).setFill()
                    rect.fill(using: .sourceIn)
                    NSColor(deviceWhite: back, alpha: 1).setFill()
                    rect.fill(using: .destinationOver)
                }
                try save(rep, "menu-\(name)-\(scale)x.png")
                func at(_ x: Double, _ y: Double) -> Double {
                    Double(rep.colorAt(x: Int(x * Double(scale)), y: Int(y * Double(scale)))?.redComponent ?? -1)
                }
                let what = "\(name) \(scale)x"
                XCTAssertEqual(at(1.2, 8), ink, accuracy: 0.05, "\(what)：左键的边")
                XCTAssertEqual(at(5.5, 8), back, accuracy: 0.05, "\(what)：左键中间是空的")
                XCTAssertEqual(at(10.5, 8), back, accuracy: 0.05, "\(what)：两个键之间")
                XCTAssertEqual(at(16.5, 8), ink, accuracy: 0.05, "\(what)：右键是实的")
                XCTAssertEqual(at(0.2, 0.2), back, accuracy: 0.05, "\(what)：底是透明的")
            }
        }
    }

    func testAppIconLoads() throws {
        let icon = try XCTUnwrap(NSImage(contentsOf: resources.appendingPathComponent("AppIcon.icns")))
        let sizes = Set(icon.representations.map { $0.pixelsWide })
        XCTAssertTrue(sizes.isSuperset(of: [32, 64, 128, 256, 512, 1024]), "\(sizes)")
        for size in [16, 32, 128] {
            let rep = try bitmap(NSSize(width: size, height: size), scale: 1) { icon.draw(in: $0) }
            try save(rep, "app-\(size).png")
            let corner = try XCTUnwrap(rep.colorAt(x: 0, y: 0))
            XCTAssertEqual(corner.alphaComponent, 0, accuracy: 0.05, "\(size)：四角透明")
            let right = try XCTUnwrap(rep.colorAt(x: size * 64 / 100, y: size / 2))
            XCTAssertGreaterThan(right.redComponent, 0.8, "\(size)：右键是白的")
        }
    }
}
