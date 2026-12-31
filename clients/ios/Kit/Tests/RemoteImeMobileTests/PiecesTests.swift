// 地址、指纹、共用文件夹、量的数字、按键的位置。

import RemoteImeCore
import XCTest
@testable import RemoteImeMobile

func tempStore() throws -> SharedStore {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("remote-ime-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return SharedStore(directory: dir)
}

final class MemoryPassword: PasswordStore {
    var password: String?
    func save(_ p: String) { password = p }
}

final class PiecesTests: XCTestCase {
    func testAddress() throws {
        for (text, want) in [
            ("192.168.1.5", "wss://192.168.1.5:17323/"), (" wss://192.168.1.5:9000 ", "wss://192.168.1.5:9000/"),
            ("mac.local", "wss://mac.local:17323/"), ("https://10.0.0.2:17323/web/settings.html", "wss://10.0.0.2:17323/"),
        ] { XCTAssertEqual(try ServerAddress.parse(text).get().absoluteString, want) }
        for bad in ["", "  ", "ws://192.168.1.5", "http://a", "wss://", "a b"] {
            if case .success = ServerAddress.parse(bad) { XCTFail("不该认：\(bad)") }
        }
    }

    func testFingerprint() {
        let f = Fingerprint.of(Data("abc".utf8))
        XCTAssertTrue(f.hasPrefix("BA:78:16:BF:8F:01:CF:EA"))
        XCTAssertEqual(Fingerprint.lines(f).count, 4)
        XCTAssertEqual(Fingerprint.lines(f).joined(separator: ":"), f)
    }

    func testStoreKeepsSettingsAndNeedsACheckedFingerprint() throws {
        let store = try tempStore()
        XCTAssertEqual(store.settings, ServerSettings())
        XCTAssertNil(store.report)
        var s = ServerSettings()
        s.address = "10.0.0.2"
        try store.save(s)
        XCTAssertNil(store.settings.url, "没核对过指纹不连")
        s.fingerprint = "AB"
        s.network = .network
        try store.save(s)
        XCTAssertEqual(store.settings, s)
        XCTAssertNotNil(store.settings.url)
        store.change { $0.keyPreview = false }
        s.keyPreview = false
        XCTAssertEqual(store.settings, s, "只改这一项")
    }

    /// 旧版本存的设置没有 keepAwake、keyPreview：读得出来，地址和指纹不丢
    func testReadsSettingsFromOlderVersions() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        try Data(#"{"address":"192.168.1.5","fingerprint":"AB","deviceName":"x","network":"urlSession"}"#.utf8)
            .write(to: dir.appendingPathComponent("settings.json"))
        XCTAssertEqual(SharedStore(directory: dir).settings.address, "192.168.1.5")
        XCTAssertNil(SharedStore(directory: dir).settings.keepAwake)
        XCTAssertNil(SharedStore(directory: dir).settings.keyPreview)
    }

    func testRoundTrips() {
        var r = RoundTrips()
        XCTAssertEqual(r.summary.count, 0)
        for i in 1...100 { r.add(Double(i) / 1000) }
        r.add(0.2)
        XCTAssertEqual(r.summary.count, 101)
        XCTAssertEqual(r.summary.total.medianMs, 51, accuracy: 0.01)
        XCTAssertEqual(r.summary.total.p95Ms, 96, accuracy: 0.01)
        XCTAssertEqual(r.summary.total.maxMs, 200, accuracy: 0.01)
        XCTAssertNil(r.summary.network, "旧服务端没说算了多久")
        XCTAssertEqual(r.summary.slow, 1)
        for _ in 0..<1000 { r.add(0.01) }
        XCTAssertEqual(r.summary.count, RoundTrips.limit)
        XCTAssertEqual(r.summary.slow, 0)
        // 分得出慢在哪：一次慢在网络，一次慢在服务端
        r.add(0.15, server: 0.01)
        r.add(0.15, server: 0.12)
        XCTAssertEqual(r.summary.slow, 2)
        XCTAssertEqual(r.summary.slowByNetwork, 1)
        XCTAssertEqual(r.summary.network!.maxMs, 140, accuracy: 0.01)
        XCTAssertEqual(r.summary.server!.maxMs, 120, accuracy: 0.01)
    }

    func testMemory() {
        let m = MemoryUse().now()
        XCTAssertGreaterThan(m.used, 1)
        XCTAssertEqual(m.used, m.peak)
        var high = m
        high.peak = 9999
        XCTAssertEqual(high.now().peak, 9999)
    }

    func testLayout() {
        for page in [KeyLayout.Page.letters, .numbers, .symbols] { for english in [false, true] {
        for (width, globe) in [(CGFloat(375), true), (393, false), (440, false)] {
            let l = KeyLayout(width: width, globe: globe, page: page, english: english)
            let letters = l.keys.compactMap { if case let .letter(c) = $0.kind { return c } else { return nil } }
            XCTAssertEqual(Set(letters).count, page == .letters ? 27 : 0, "26 个字母和分号")
            for (i, a) in l.keys.enumerated() {
                XCTAssertGreaterThanOrEqual(a.frame.minX, 0)
                XCTAssertLessThanOrEqual(a.frame.maxX, width)
                XCTAssertLessThanOrEqual(a.frame.maxY, KeyLayout.height(width: width))
                XCTAssertEqual(l.nearest(CGPoint(x: a.frame.midX, y: a.frame.midY)), i)
                for b in l.keys[(i + 1)...] { XCTAssertFalse(a.frame.intersects(b.frame), "\(a) \(b)") }
            }
            let bottom = l.keys.filter { $0.frame.minY > KeyLayout.rowHeight(width: width) * 3 }.sorted { $0.frame.minX < $1.frame.minX }.map(\.kind)
            XCTAssertEqual(bottom, (globe ? [.globe] : []) + [.lang, .page(page == .letters ? .numbers : .letters), .space, .commit])
            // 缝里归近的：q 右边一点点还是 q；最左边的边缘是 q
            let q = l.keys[0].frame
            XCTAssertEqual(l.nearest(CGPoint(x: q.maxX + 1, y: q.midY)), 0)
            XCTAssertEqual(l.nearest(CGPoint(x: 0, y: 0)), 0)
        } } }
    }

    /// 在自带键盘上量到的位置，差不到 1 点（量的时候按像素取整，圆角也让边缘差一点）
    func testSameSizesAsTheSystemKeyboard() {
        for (width, rowHeight, tall, unit, z, wide) in [(CGFloat(390), CGFloat(54), CGFloat(43), CGFloat(32.27), CGFloat(64.1), CGFloat(43.6)),
                                                        (440, 56, 45, 37.33, 71.7, 50)] {
            let l = KeyLayout(width: width, globe: false)
            func frame(_ kind: KeyLayout.Key.Kind) -> CGRect { l.keys.first { $0.kind == kind }!.frame }
            let q = frame(.letter("q")), a = frame(.letter("a"))
            XCTAssertEqual(q.minX, 6.67, accuracy: 0.1)
            XCTAssertEqual(q.width, unit, accuracy: 0.1)
            XCTAssertEqual(q.height, tall)
            XCTAssertEqual(a.minY - q.minY, rowHeight)
            XCTAssertEqual(frame(.letter("z")).minX, z, accuracy: 0.5)
            XCTAssertEqual(frame(.shift).width, wide, accuracy: 0.5)
            // 最后一行和上面的字母对齐
            XCTAssertEqual(frame(.page(.numbers)).maxX, frame(.letter("z")).maxX, accuracy: 0.01)
            XCTAssertEqual(frame(.space).minX, frame(.letter("x")).minX, accuracy: 0.01)
            XCTAssertEqual(frame(.space).maxX, frame(.letter("n")).maxX, accuracy: 0.01)
            XCTAssertEqual(frame(.commit).minX, frame(.letter("m")).minX, accuracy: 0.01)
        }
    }

    /// 不拿分号当编码的方案：第二行剩 9 个，居中；别的键不动
    func testWithoutTheSemicolonKey() {
        let with = KeyLayout(width: 440, globe: false), without = KeyLayout(width: 440, globe: false, semicolon: false)
        func frame(_ l: KeyLayout, _ c: String) -> CGRect? { l.keys.first { $0.kind == .letter(c) }?.frame }
        XCTAssertNotNil(frame(with, ";"))
        XCTAssertNil(frame(without, ";"))
        XCTAssertEqual(without.keys.count, with.keys.count - 1)
        let a = frame(without, "a")!, l = frame(without, "l")!, q = frame(without, "q")!, w = frame(without, "w")!
        XCTAssertEqual(a.minX, 440 - l.maxX, accuracy: 0.01)
        XCTAssertEqual(a.midX, (q.midX + w.midX) / 2, accuracy: 0.01)
        for k in without.keys where !"asdfghjkl".map({ .letter(String($0)) }).contains(k.kind) { XCTAssertTrue(with.keys.contains(k), "\(k)") }
        // 两头空出来的地方归 a、l
        XCTAssertEqual(without.keys[without.nearest(CGPoint(x: 1, y: a.midY))].kind, .letter("a"))
        XCTAssertEqual(without.keys[without.nearest(CGPoint(x: 439, y: a.midY))].kind, .letter("l"))
        XCTAssertEqual(KeyLayout(width: 440, globe: false, page: .numbers, semicolon: false).keys, KeyLayout(width: 440, globe: false, page: .numbers).keys)
    }

    /// 照自带的中文键盘：数字和这几个点完留着，别的回到字母页
    func testWhichSymbolsReturnToLetters() {
        func stay(_ page: KeyLayout.Page, _ english: Bool) -> String {
            KeyLayout(width: 393, globe: false, page: page, english: english).keys.compactMap {
                if case let .symbol(c) = $0.kind, !KeyLayout.returnsToLetters(c, english: english) { return c } else { return nil }
            }.joined()
        }
        XCTAssertEqual(stay(.numbers, false), "1234567890-/：￥.")
        XCTAssertEqual(stay(.symbols, false), "——～$……")
        XCTAssertFalse(stay(.numbers, true).contains("'"))
        XCTAssertTrue(stay(.numbers, true).contains(","))
    }

    func testVariants() {
        for english in [false, true] { for width in [CGFloat(375), 402, 440] { for page in [KeyLayout.Page.numbers, .symbols] {
            for k in KeyLayout(width: width, globe: false, page: page, english: english).keys {
                guard case let .symbol(c) = k.kind, let v = Variants.of(c, english: english) else { continue }
                XCTAssertEqual(v.items[v.base], c)
                XCTAssertEqual(Set(v.items).count, v.items.count, c)
                let (panel, cell) = v.frame(over: k.frame, width: width)
                XCTAssertGreaterThanOrEqual(panel.minX, 0, c)
                XCTAssertLessThanOrEqual(panel.maxX, width + 0.01, c)
                XCTAssertLessThanOrEqual(panel.maxY, k.frame.minY)
                // 键上写的那个在键的正上方，差不过半格
                XCTAssertEqual(panel.minX + Variants.padding + (CGFloat(v.base) + 0.5) * cell, k.frame.midX, accuracy: cell / 2, "\(c) \(width)")
                // 手指在屏幕里够得到每一个
                for i in v.items.indices {
                    let x = k.frame.midX + CGFloat(i - v.base) * cell
                    XCTAssertTrue(x > 0 && x < width, "\(c) \(v.items[i])")
                    XCTAssertEqual(v.index(moved: x - k.frame.midX, cell: cell), i)
                }
            }
        } } }
        XCTAssertNil(Variants.of("、", english: false))
        XCTAssertNil(Variants.of("4", english: true), "英文键盘的数字没有")
        let colon = Variants.of("：", english: false)!, slash = Variants.of("/", english: false)!
        XCTAssertEqual(colon.items.indices.map(colon.widthMark), [nil, "半"])
        XCTAssertEqual(slash.items.indices.map(slash.widthMark), [nil, "全", nil])
        XCTAssertEqual(Variants.of("￥", english: false)!.widthMark(5), "半")
    }

    func testNearbyKey() {
        let l = KeyLayout(width: 393, globe: false)
        let q = l.keys[0].frame, w = l.keys[1].frame
        XCTAssertNil(l.near(CGPoint(x: q.midX, y: q.midY), pressed: 0), "正中间：旁边的都远")
        XCTAssertEqual(l.near(CGPoint(x: (q.maxX + w.minX) / 2, y: q.midY), pressed: 0), NearKey(key: "w", gap: 0))
        let some = l.near(CGPoint(x: q.maxX - 4, y: q.midY), pressed: 0)!
        XCTAssertEqual(some.key, "w")
        XCTAssertTrue(some.gap > 0.2 && some.gap < 0.5, "\(some)")
        XCTAssertNil(l.near(.zero, pressed: l.keys.firstIndex { $0.kind == .space }!))
    }
}
