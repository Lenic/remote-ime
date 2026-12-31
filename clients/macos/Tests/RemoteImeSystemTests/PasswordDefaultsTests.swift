import XCTest
@testable import RemoteImeSystem

final class PasswordDefaultsTests: XCTestCase {
    private let suite = "remote-ime.password-defaults-tests"
    private var defaults: UserDefaults!

    override func setUp() {
        defaults = UserDefaults(suiteName: suite)
        defaults.removePersistentDomain(forName: suite)
    }

    override func tearDown() {
        defaults.removePersistentDomain(forName: suite)
    }

    func testOnePasswordPerServer() {
        let p = PasswordDefaults(defaults)
        let here = "ws://127.0.0.1:17321"
        let there = "wss://example.com:17321"
        XCTAssertNil(p.password(for: here))
        p.set("a", for: here)
        p.set("b", for: there)
        XCTAssertEqual(p.password(for: here), "a")
        XCTAssertEqual(p.password(for: there), "b")
        p.set("a2", for: here)
        XCTAssertEqual(p.password(for: here), "a2")
        XCTAssertEqual(p.password(for: there), "b", "改一个不动另一个")
        // 另开一份看到的是同一份（命令行存的，输入法读得到）
        XCTAssertEqual(PasswordDefaults(UserDefaults(suiteName: suite)!).password(for: here), "a2")

        p.set("", for: here)
        XCTAssertNil(p.password(for: here))
        p.set(nil, for: there)
        XCTAssertNil(defaults.object(forKey: PasswordDefaults.key), "都删了就不留空字典")
    }
}
