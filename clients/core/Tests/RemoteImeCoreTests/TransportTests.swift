// 连不上时菜单第一行写的原因：说成人话、告诉人该查什么。

import Darwin
import Foundation
import XCTest
@testable import RemoteImeCore

final class TransportTests: XCTestCase {
    let url = URL(string: "ws://127.0.0.1:17321")!

    func testDescribeErrors() {
        func d(_ code: Int) -> String { WebSocketTransport.describe(URLError(URLError.Code(rawValue: code)), url: url) }
        XCTAssertTrue(d(NSURLErrorCannotConnectToHost).contains("pnpm server"))
        XCTAssertTrue(d(NSURLErrorCannotConnectToHost).contains("127.0.0.1:17321"))
        XCTAssertTrue(d(NSURLErrorTimedOut).contains("超时"))
        XCTAssertTrue(d(NSURLErrorAppTransportSecurityRequiresSecureConnection).contains("wss://"))
        XCTAssertTrue(d(NSURLErrorBadServerResponse).contains("不是 remote-ime 服务端"))
        let posix = NSError(domain: NSPOSIXErrorDomain, code: Int(ECONNREFUSED))
        XCTAssertTrue(WebSocketTransport.describe(posix, url: url).contains("pnpm server"))
        // 不认识的错误照系统的说法，带上错误码
        XCTAssertTrue(d(NSURLErrorUnknown).contains("-1"))
    }

    /// 真的去连一个没人听的端口：回调的原因是“服务端没在跑？”
    func testRefusedPortSaysServerIsNotRunning() {
        // 先占一个端口再关掉，拿到一个本机上肯定没人听的端口
        let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        var addr = sockaddr_in()
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_addr.s_addr = inet_addr("127.0.0.1")
        addr.sin_port = 0
        var len = socklen_t(MemoryLayout<sockaddr_in>.size)
        withUnsafeMutablePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { p in
                _ = Darwin.bind(fd, p, len)
                _ = Darwin.getsockname(fd, p, &len)
            }
        }
        let port = UInt16(bigEndian: addr.sin_port)
        Darwin.close(fd)

        let t = WebSocketTransport(url: URL(string: "ws://127.0.0.1:\(port)")!)
        var why: String?
        t.onClose = { why = $0 }
        t.connect()
        let end = Date().addingTimeInterval(10)
        while why == nil && Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
        t.close()
        XCTAssertNotNil(why)
        XCTAssertTrue(why?.contains("服务端没在跑") == true, why ?? "")
    }
}
