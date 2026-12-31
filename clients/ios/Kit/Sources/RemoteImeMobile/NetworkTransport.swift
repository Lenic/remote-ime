// 用 Network 框架连的 WebSocket，和 RemoteImeCore 的 WebSocketTransport 用法一样。
// URLSession 在键盘里连不上时换它：不受 App Transport Security 管，没有本地网络权限时也说得清楚。

import Foundation
import Network
import RemoteImeCore
import Security

public final class NetworkTransport: Transport {
    public var onOpen: (() -> Void)?
    public var onText: ((String) -> Void)?
    public var onClose: ((String) -> Void)?

    private let url: URL
    private let verify: (Data) -> Bool
    private var connection: NWConnection?
    private var refused = false
    private var opened = false
    private var closed = false

    public init(url: URL, verify: @escaping (Data) -> Bool) {
        self.url = url
        self.verify = verify
    }

    public func connect() {
        let tls = NWProtocolTLS.Options()
        sec_protocol_options_set_verify_block(tls.securityProtocolOptions, { [weak self] _, trust, done in
            guard let self = self else { return done(false) }
            // 只看证书本身，不看谁签发的、写着什么名字、过没过期
            let chain = SecTrustCopyCertificateChain(sec_trust_copy_ref(trust).takeRetainedValue()) as? [SecCertificate]
            let ok = chain?.first.map { self.verify(SecCertificateCopyData($0) as Data) } ?? false
            if !ok { self.refused = true }
            done(ok)
        }, .main)
        let tcp = NWProtocolTCP.Options()
        tcp.noDelay = true
        let parameters = NWParameters(tls: tls, tcp: tcp)
        let ws = NWProtocolWebSocket.Options()
        ws.autoReplyPing = true
        ws.maximumMessageSize = 1 << 20
        parameters.defaultProtocolStack.applicationProtocols.insert(ws, at: 0)
        let c = NWConnection(to: .url(url), using: parameters)
        connection = c
        c.stateUpdateHandler = { [weak self] state in
            guard let self = self, !self.closed else { return }
            switch state {
            case .ready:
                self.opened = true
                self.receive()
                self.onOpen?()
            case let .waiting(error), let .failed(error):
                // waiting 是系统等着网络变好再试；这里不等，由状态机按自己的间隔重连
                self.finish(self.describe(error))
            default:
                break
            }
        }
        c.start(queue: .main)
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in
            guard let self = self, !self.opened else { return }
            self.finish(WebSocketTransport.describe(URLError(.timedOut), url: self.url))
        }
    }

    public func send(_ text: String) {
        let context = NWConnection.ContentContext(identifier: "text", metadata: [NWProtocolWebSocket.Metadata(opcode: .text)])
        connection?.send(content: Data(text.utf8), contentContext: context, completion: .contentProcessed { [weak self] error in
            guard let self = self, let error = error else { return }
            self.finish("发送失败：\(self.describe(error))")
        })
    }

    public func close() {
        closed = true
        guard let c = connection else { return }
        connection = nil
        guard opened else { return c.cancel() }
        // 先说一声再断，服务端的日志里才是正常断开
        let bye = NWProtocolWebSocket.Metadata(opcode: .close)
        bye.closeCode = .protocolCode(.normalClosure)
        c.send(content: nil, contentContext: .init(identifier: "close", metadata: [bye]), completion: .contentProcessed { _ in c.cancel() })
    }

    private func receive() {
        connection?.receiveMessage { [weak self] data, context, _, error in
            guard let self = self, !self.closed else { return }
            if let error = error { return self.finish(self.describe(error)) }
            let ws = context?.protocolMetadata(definition: NWProtocolWebSocket.definition) as? NWProtocolWebSocket.Metadata
            if ws?.opcode == .close || (data == nil && ws == nil) { return self.finish("连接关闭") }
            if ws?.opcode == .text || ws?.opcode == .binary { self.onText?(String(decoding: data ?? Data(), as: UTF8.self)) }
            self.receive()
        }
    }

    private func finish(_ reason: String) {
        guard !closed else { return }
        closed = true
        connection?.cancel()
        connection = nil
        onClose?(refused ? WebSocketTransport.refusedCertificate : reason)
    }

    private func describe(_ error: NWError) -> String {
        if #available(macOS 14.2, *), connection?.currentPath?.unsatisfiedReason == .localNetworkDenied {
            return "没允许 remote-ime 访问本地网络"
        }
        switch error {
        case let .posix(code):
            return WebSocketTransport.describe(NSError(domain: NSPOSIXErrorDomain, code: Int(code.rawValue)), url: url)
        case .tls:
            return "和 \(url.host ?? "?") 的加密连接没建起来"
        default:
            return "\(error.localizedDescription)"
        }
    }
}
