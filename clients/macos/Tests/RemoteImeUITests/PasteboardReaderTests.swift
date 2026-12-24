// 读剪贴板：用自己建的剪贴板，不动系统的。系统的那个只在 CI 上读，顺便记下这个版本的系统问不问。

import AppKit
import RemoteImeCore
import XCTest
@testable import RemoteImeUI

final class PasteboardReaderTests: XCTestCase {
    private func read(_ reader: PasteboardReader, timeout: TimeInterval = 5) -> ClipboardContent? {
        var got: ClipboardContent?
        reader.read {
            XCTAssertTrue(Thread.isMainThread)
            got = $0
        }
        let end = Date().addingTimeInterval(timeout)
        while got == nil && Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.005)) }
        return got
    }

    func testTextOnly() {
        let board = NSPasteboard.withUniqueName()
        defer { board.releaseGlobally() }
        let reader = PasteboardReader(board)
        XCTAssertEqual(read(reader), .noText, "空的")
        board.clearContents()
        board.setString("第一行\n第二行", forType: .string)
        XCTAssertEqual(read(reader), .text("第一行\n第二行"))
        board.clearContents()
        board.setData(Data([1, 2, 3]), forType: .png)
        XCTAssertEqual(read(reader), .noText, "图片")
        board.clearContents()
        board.writeObjects([URL(fileURLWithPath: "/tmp/a.txt") as NSURL])
        board.setString("a.txt", forType: .string)
        XCTAssertEqual(read(reader), .noText, "文件，带着文件名的文字")
        board.clearContents()
        board.writeObjects([URL(string: "https://example.com/a")! as NSURL])
        board.setString("https://example.com/a", forType: .string)
        XCTAssertEqual(read(reader), .text("https://example.com/a"), "网址不是文件")
    }

    func testSecondReadWhileReadingIsBusy() {
        let board = NSPasteboard.withUniqueName()
        defer { board.releaseGlobally() }
        board.clearContents()
        board.setString("x", forType: .string)
        let reader = PasteboardReader(board)
        var got: [ClipboardContent] = []
        reader.read { got.append($0) }
        reader.read { got.append($0) }
        XCTAssertEqual(got, [.busy], "读不在主线程上等，第二次马上回")
        let end = Date().addingTimeInterval(5)
        while got.count < 2 && Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.005)) }
        XCTAssertEqual(got, [.busy, .text("x")])
    }

    func testSystemPasteboardOnCI() throws {
        guard ProcessInfo.processInfo.environment["CI"] == "true" else { throw XCTSkip("只在 CI 上读系统的剪贴板") }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString("remote-ime", forType: .string)
        let reader = PasteboardReader()
        let before = reader.access
        let start = Date()
        let got = read(reader, timeout: 3)
        // 自己写进去的自己读，系统可能本来就放行，所以只记下来，不当成别的应用复制的也这样
        print("系统剪贴板：读前 \(String(describing: before))，\(String(describing: got))，\(Int(Date().timeIntervalSince(start) * 1000)) 毫秒，读后 \(String(describing: reader.access))")
        XCTAssertEqual(got, .text("remote-ime"))
    }
}
