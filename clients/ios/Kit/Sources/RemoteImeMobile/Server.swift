// 连哪台电脑、怎么认它（docs/architecture.md 7.2）：只比证书的 SHA-256 指纹，在发密码以前比。

import CryptoKit
import Foundation
import RemoteImeCore

/// 局域网连接的默认端口，和 server/src/net/server.ts 的 DEFAULT_REMOTE_PORT 一致。
public let defaultRemotePort = 17323

public struct InvalidAddress: Error, Equatable {
    public let message: String
}

public enum ServerAddress {
    /// 填的地址变成 wss:// 的网址：只写 IP 或主机名也行，端口默认 17323；从浏览器里抄来的 https://…/web/… 也认。
    public static func parse(_ text: String) -> Result<URL, InvalidAddress> {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return .failure(.init(message: "还没填地址")) }
        guard let c = URLComponents(string: text.contains("://") ? text : "wss://\(text)"), let host = c.host, !host.isEmpty else {
            return .failure(.init(message: "地址看不懂，应该像 192.168.1.5"))
        }
        guard ["wss", "https"].contains(c.scheme?.lowercased()) else {
            return .failure(.init(message: "只能加密连接：地址以 wss:// 开头，或者只写 IP"))
        }
        var out = URLComponents()
        out.scheme = "wss"
        out.host = host
        out.port = c.port ?? defaultRemotePort
        out.path = "/"
        return out.url.map(Result.success) ?? .failure(.init(message: "地址看不懂，应该像 192.168.1.5"))
    }
}

public enum Fingerprint {
    /// 证书（DER）的 SHA-256，写成 AB:CD:…，和服务端的终端、设置页里一样。
    public static func of(_ certificate: Data) -> String {
        SHA256.hash(data: certificate).map { String(format: "%02X", $0) }.joined(separator: ":")
    }

    /// 分成几行给人核对，每行 8 组。
    public static func lines(_ fingerprint: String) -> [String] {
        let parts = fingerprint.split(separator: ":")
        return stride(from: 0, to: parts.count, by: 8).map { parts[$0..<min($0 + 8, parts.count)].joined(separator: ":") }
    }
}

/// 用哪套网络接口。键盘里连局域网没有人试过，两套都做上，测试页里能换着试。
public enum NetworkKind: String, Codable, CaseIterable, Sendable {
    /// URLSession 的 WebSocket，和 macOS 客户端一样
    case urlSession
    /// 更底层的 Network 框架，不受 App Transport Security 管
    case network

    public func transport(_ url: URL, verify: @escaping (Data) -> Bool) -> Transport {
        switch self {
        case .urlSession: return WebSocketTransport(url: url, verify: verify)
        case .network: return NetworkTransport(url: url, verify: verify)
        }
    }
}

/// 看一眼服务端的证书：拿到指纹就断开，什么都不发。
public final class CertificateProbe {
    private var transport: Transport?
    private var found: String?

    public init() {}

    /// 在主线程回一次：指纹，或者为什么没拿到。
    public func run(_ url: URL, kind: NetworkKind, done: @escaping (Result<String, ProbeError>) -> Void) {
        let t = kind.transport(url) { [weak self] certificate in
            self?.found = Fingerprint.of(certificate)
            return false
        }
        transport = t
        t.onClose = { [weak self] why in
            guard let self = self, self.transport != nil else { return }
            self.transport = nil
            done(self.found.map(Result.success) ?? .failure(ProbeError(message: why)))
        }
        t.connect()
    }
}

public struct ProbeError: Error, Equatable {
    public let message: String
}
