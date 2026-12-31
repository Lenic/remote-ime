import XCTest
@testable import RemoteImeSystem

final class TapHealthTests: XCTestCase {
    func testDeafAfterMissesAndRecovers() {
        var h = TapHealth()
        // 拦截正常：每个键拦截先见到，输入法后见到
        for i in 0..<10 {
            let t = Double(i)
            XCTAssertFalse(h.tapSaw(at: t))
            XCTAssertFalse(h.imeSaw(at: t + 0.01))
        }
        XCTAssertFalse(h.deaf)
        // 拦截收不到了：输入法连着 3 次收到键，拦截都没见过
        XCTAssertFalse(h.imeSaw(at: 20))
        XCTAssertFalse(h.imeSaw(at: 21))
        XCTAssertTrue(h.imeSaw(at: 22), "第 3 次变成聋")
        XCTAssertTrue(h.deaf)
        XCTAssertFalse(h.imeSaw(at: 23), "已经是聋的，不再报变化")
        // 权限重加以后拦截又见到键
        XCTAssertTrue(h.tapSaw(at: 30))
        XCTAssertFalse(h.deaf)
    }

    func testOneMissIsNotDeaf() {
        var h = TapHealth()
        h.tapSaw(at: 0)
        XCTAssertFalse(h.imeSaw(at: 5))
        h.tapSaw(at: 6)
        XCTAssertFalse(h.imeSaw(at: 6.1))
        XCTAssertFalse(h.imeSaw(at: 10))
        XCTAssertFalse(h.imeSaw(at: 11))
        XCTAssertFalse(h.deaf, "中间见到过就重新数")
    }
}
