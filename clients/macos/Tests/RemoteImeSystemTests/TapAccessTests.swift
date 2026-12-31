// 键盘拦截的权限：缺哪一个怎么写、什么时候试着开。系统实际怎么答，只能在真的 Mac 上看。

import XCTest
@testable import RemoteImeSystem

final class TapAccessTests: XCTestCase {
    func os(_ major: Int, _ minor: Int) -> OperatingSystemVersion {
        OperatingSystemVersion(majorVersion: major, minorVersion: minor, patchVersion: 1)
    }
    let none = TapAccess(listen: false, post: false, ax: false)
    let all = TapAccess(listen: true, post: true, ax: true)

    func testMissingNamesTheSwitch() throws {
        XCTAssertEqual(none.missing, [.inputMonitoring, .control])
        XCTAssertEqual(all.missing, [])
        XCTAssertNil(all.missingLine(os(27, 2)))
        let onlyListen = TapAccess(listen: true, post: false, ax: false)
        XCTAssertEqual(onlyListen.missing, [.control])
        let line = try XCTUnwrap(onlyListen.missingLine(os(27, 2)))
        XCTAssertTrue(line.hasPrefix("缺：Device Control and Data Access；"), line)
        let noListen = try XCTUnwrap(TapAccess(listen: false, post: true, ax: true).missingLine(os(27, 2)))
        XCTAssertTrue(noListen.hasPrefix("缺：输入监控（Input Monitoring）；"), noListen)
        // 同一个开关只过了一半
        let half = try XCTUnwrap(TapAccess(listen: true, post: false, ax: true).missingLine(os(27, 2)))
        XCTAssertTrue(half.contains("还不能截键"), half)
    }

    /// 开关的名字跟着系统版本走。
    func testNamesByVersion() {
        XCTAssertEqual(TapAccess.Switch.control.name(os(15, 7)), "辅助功能（Accessibility）")
        XCTAssertEqual(TapAccess.Switch.control.name(os(26, 4)), "辅助功能（Accessibility）")
        XCTAssertEqual(TapAccess.Switch.control.name(os(27, 0)), "Device Control and Data Access")
        XCTAssertEqual(TapAccess.Switch.control.name(os(27, 2)), "Device Control and Data Access")
        XCTAssertEqual(TapAccess.Switch.control.name(os(27, 3)), "System & App Protection Override")
        XCTAssertEqual(TapAccess.Switch.control.name(os(28, 0)), "System & App Protection Override")
        XCTAssertFalse(TapAccess.deafLine(os(27, 2)).contains("Choose Apps"))
        XCTAssertTrue(TapAccess.deafLine(os(27, 3)).contains("Choose Apps"))
        XCTAssertTrue(TapAccess.deafLine(os(28, 0)).contains("Choose Apps"))
    }

    /// 检查说没有也隔几秒试一次（检查可能是过时的）；说有就马上试。
    func testTriesEvenWhenChecksSayNo() {
        var g = TapGate()
        XCTAssertTrue(g.shouldTry(none, at: 0))
        XCTAssertFalse(g.shouldTry(none, at: 1))
        XCTAssertFalse(g.shouldTry(none, at: 2))
        XCTAssertTrue(g.shouldTry(none, at: 3))
        XCTAssertTrue(g.shouldTry(all, at: 4))
    }

    /// 检查一直说没有、拦截却开成了：不能当成权限被收回。说过有、又变成没有才是。
    func testRevokedOnlyWhenItWasGranted() {
        var g = TapGate()
        g.opened(none)
        XCTAssertFalse(g.revoked(none))
        XCTAssertFalse(g.revoked(all), "后来说有了")
        XCTAssertFalse(g.revoked(all))
        XCTAssertTrue(g.revoked(TapAccess(listen: true, post: true, ax: false)))
        // 拆掉重开：从头算
        g.opened(none)
        XCTAssertFalse(g.revoked(none))
    }
}
