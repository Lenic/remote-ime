// App 首页和“开源许可”用到的判断。

import RemoteImeMobile
import XCTest

final class AppPagesTests: XCTestCase {
    func testKeyboardSetup() {
        let id = "com.example.Ime.Keyboard", others = ["zh_Hans-Pinyin@sw=Pinyin-Simplified", "emoji@sw=Emoji"]
        func setup(_ keyboards: [String]?, seen: Bool) -> KeyboardSetup { KeyboardSetup(keyboards: keyboards, id: id, seen: seen) }
        XCTAssertEqual(setup(others, seen: false), .notAdded)
        XCTAssertEqual(setup(others, seen: true), .notAdded, "用过，后来从系统里删掉了")
        XCTAssertEqual(setup(others + [id], seen: false), .notSeen)
        XCTAssertEqual(setup(others + [id], seen: true), .ready)
        XCTAssertEqual(setup(nil, seen: false), .notSeen)
        XCTAssertEqual(setup(nil, seen: true), .ready, "读不到列表，不要一直说没设好")
    }

    /// 清单写错一个字，App 里“开源许可”就是空的
    func testCredits() throws {
        // 在模拟器里也读得到：它能看 Mac 上的文件
        let file = URL(fileURLWithPath: #filePath).appendingPathComponent("../../../../App/credits.json").standardizedFileURL
        let all = try Credit.load(Data(contentsOf: file))
        XCTAssertEqual(Set(all.map(\.id)).count, all.count)
        XCTAssertTrue(Set(all.map(\.id)).isSuperset(of: ["wanxiang", "vimeml", "librime"]))
        for c in all {
            for url in [c.url, c.licenseURL] + (c.sources ?? []).map(\.url) { XCTAssertEqual(url.scheme, "https", c.name) }
            for text in [c.name, c.author, c.use, c.license] { XCTAssertFalse(text.isEmpty, c.id) }
        }
        // VimeML 的许可证要求 App 里写出训练数据的来源
        XCTAssertEqual(all.first { $0.id == "vimeml" }?.sources?.count, 2)
    }
}
