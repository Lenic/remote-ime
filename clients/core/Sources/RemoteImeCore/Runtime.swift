// 客户端状态机要的两样外部东西，做成协议方便测试：
//   Transport  一条 WebSocket 连接（真的是 WebSocketTransport，测试里是假的）
//   Scheduler  时间和计时器（真的在主队列上跑，测试里手动拨时间）
// 所有回调都在主线程（主队列）上调用，状态机不加锁。

import Foundation
import Security

public protocol Transport: AnyObject {
    /// 连上了（这时发 hello）
    var onOpen: (() -> Void)? { get set }
    /// 收到一帧文字
    var onText: ((String) -> Void)? { get set }
    /// 断开或连不上，带原因；之后这个 Transport 不再用
    var onClose: ((String) -> Void)? { get set }
    func connect()
    func send(_ text: String)
    func close()
}

public protocol Cancellable: AnyObject {
    func cancel()
}

public protocol Scheduler: AnyObject {
    /// 单调时间，秒
    func now() -> TimeInterval
    func after(_ seconds: TimeInterval, _ block: @escaping () -> Void) -> Cancellable
    func every(_ seconds: TimeInterval, _ block: @escaping () -> Void) -> Cancellable
}

/// 在主队列上跑的计时器。
public final class MainScheduler: Scheduler {
    public init() {}

    public func now() -> TimeInterval { ProcessInfo.processInfo.systemUptime }

    public func after(_ seconds: TimeInterval, _ block: @escaping () -> Void) -> Cancellable {
        let item = DispatchWorkItem(block: block)
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: item)
        return WorkItemToken(item)
    }

    public func every(_ seconds: TimeInterval, _ block: @escaping () -> Void) -> Cancellable {
        let timer = DispatchSource.makeTimerSource(queue: .main)
        timer.schedule(deadline: .now() + seconds, repeating: seconds, leeway: .milliseconds(10))
        timer.setEventHandler(handler: block)
        timer.resume()
        return TimerToken(timer)
    }

    private final class WorkItemToken: Cancellable {
        let item: DispatchWorkItem
        init(_ item: DispatchWorkItem) { self.item = item }
        func cancel() { item.cancel() }
    }

    private final class TimerToken: Cancellable {
        let timer: DispatchSourceTimer
        init(_ timer: DispatchSourceTimer) { self.timer = timer }
        func cancel() { timer.cancel() }
    }
}

/// URLSession 的 WebSocket。回调都转到主队列。
public final class WebSocketTransport: NSObject, Transport, URLSessionWebSocketDelegate {
    public var onOpen: (() -> Void)?
    public var onText: ((String) -> Void)?
    public var onClose: ((String) -> Void)?

    private let url: URL
    /// 按指纹认证书（docs/architecture.md 7.2）；nil 时照系统的规则
    private let verify: ((_ certificate: Data) -> Bool)?
    /// 证书没认过，finish 时用这个原因
    private var refused = false
    private var session: URLSession?
    private var task: URLSessionWebSocketTask?
    private var closed = false

    /// verify 拿到服务端的证书（DER），返回认不认。在发任何内容以前问，不认就断开。
    public init(url: URL, verify: ((_ certificate: Data) -> Bool)? = nil) {
        self.url = url
        self.verify = verify
    }

    /// 没认证书时 onClose 给的原因
    public static let refusedCertificate = "证书的指纹对不上"

    public func connect() {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 5
        let session = URLSession(configuration: config, delegate: self, delegateQueue: OperationQueue.main)
        self.session = session
        let task = session.webSocketTask(with: url)
        task.maximumMessageSize = 1 << 20
        self.task = task
        task.resume()
        receive()
    }

    public func send(_ text: String) {
        task?.send(.string(text)) { [weak self] error in
            guard let error = error else { return }
            DispatchQueue.main.async {
                guard let self = self else { return }
                self.finish("发送失败：\(WebSocketTransport.describe(error, url: self.url))")
            }
        }
    }

    public func close() {
        closed = true
        task?.cancel(with: .normalClosure, reason: nil)
        session?.invalidateAndCancel()
        task = nil
        session = nil
    }

    /// 测试用：像网断了一样断开（会回调 onClose）。
    func dropForTesting() {
        task?.cancel(with: .goingAway, reason: nil)
    }

    #if os(iOS)
    static let startCommand = "pnpm server --remote"
    /// 没允许访问本地网络时，系统报的也是这个错
    static let noNetwork = "没有网络，或者没允许 remote-ime 访问本地网络"
    #else
    static let startCommand = "pnpm server"
    static let noNetwork = "没有网络"
    #endif

    /// 连不上的原因，说成人话，告诉人该查什么（菜单第一行显示）。
    public static func describe(_ error: Error, url: URL) -> String {
        let host = url.host ?? "?"
        let port = url.port.map(String.init) ?? (url.scheme == "wss" ? "443" : "80")
        let ns = error as NSError
        guard ns.domain == NSURLErrorDomain else {
            if ns.domain == NSPOSIXErrorDomain && ns.code == Int(ECONNREFUSED) {
                return "连不上 \(host):\(port)：服务端没在跑？先在终端里 \(startCommand)"
            }
            return ns.localizedDescription
        }
        switch ns.code {
        case NSURLErrorCannotConnectToHost:
            return "连不上 \(host):\(port)：服务端没在跑？先在终端里 \(startCommand)"
        case NSURLErrorTimedOut:
            return "连 \(host):\(port) 超时"
        case NSURLErrorCannotFindHost, NSURLErrorDNSLookupFailed:
            return "找不到主机 \(host)"
        case NSURLErrorNotConnectedToInternet:
            return noNetwork
        case NSURLErrorNetworkConnectionLost:
            return "连接断了"
        case NSURLErrorAppTransportSecurityRequiresSecureConnection:
            return "系统不让用不加密的 ws:// 连 \(host)（App Transport Security）：本机以外的地址要用 wss://"
        case NSURLErrorBadServerResponse:
            return "\(host):\(port) 上的不是 remote-ime 服务端（WebSocket 握手失败）"
        case NSURLErrorSecureConnectionFailed, NSURLErrorServerCertificateUntrusted,
             NSURLErrorServerCertificateHasBadDate, NSURLErrorServerCertificateHasUnknownRoot,
             NSURLErrorServerCertificateNotYetValid:
            return "和 \(host) 的加密连接没建起来（证书不对？）"
        case NSURLErrorCancelled:
            return "连接取消了"
        default:
            return "\(ns.localizedDescription)（\(ns.code)）"
        }
    }

    private func receive() {
        task?.receive { [weak self] result in
            DispatchQueue.main.async {
                guard let self = self, !self.closed else { return }
                switch result {
                case let .success(.string(text)):
                    self.onText?(text)
                    self.receive()
                case let .success(.data(data)):
                    self.onText?(String(decoding: data, as: UTF8.self))
                    self.receive()
                case let .failure(error):
                    self.finish(WebSocketTransport.describe(error, url: self.url))
                @unknown default:
                    self.receive()
                }
            }
        }
    }

    private func finish(_ reason: String) {
        guard !closed else { return }
        closed = true
        let why = refused ? WebSocketTransport.refusedCertificate : reason
        task?.cancel(with: .goingAway, reason: nil)
        session?.invalidateAndCancel()
        task = nil
        session = nil
        onClose?(why)
    }

    public func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                           completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        guard let verify = verify, challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust else {
            return completionHandler(.performDefaultHandling, nil)
        }
        // 只看证书本身，不看谁签发的、写着什么名字、过没过期
        guard let trust = challenge.protectionSpace.serverTrust,
              let leaf = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first,
              verify(SecCertificateCopyData(leaf) as Data) else {
            refused = true
            return completionHandler(.cancelAuthenticationChallenge, nil)
        }
        completionHandler(.useCredential, URLCredential(trust: trust))
    }

    public func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        guard !closed else { return }
        onOpen?()
    }

    public func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                           didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        finish("连接关闭（\(closeCode.rawValue)）")
    }

    public func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if let error = error {
            finish(WebSocketTransport.describe(error, url: url))
        } else if let http = task.response as? HTTPURLResponse, http.statusCode != 101 {
            finish("服务端回了 HTTP \(http.statusCode)，不是 WebSocket：地址里的路径或端口对吗？")
        } else {
            finish("连接结束")
        }
    }
}
