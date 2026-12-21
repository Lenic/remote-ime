// 客户端状态机要的两样外部东西，做成协议方便测试：
//   Transport  一条 WebSocket 连接（真的是 WebSocketTransport，测试里是假的）
//   Scheduler  时间和计时器（真的在主队列上跑，测试里手动拨时间）
// 所有回调都在主线程（主队列）上调用，状态机不加锁。

import Foundation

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
    private var session: URLSession?
    private var task: URLSessionWebSocketTask?
    private var closed = false

    public init(url: URL) {
        self.url = url
    }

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
            DispatchQueue.main.async { self?.finish("发送失败：\(error.localizedDescription)") }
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
                    self.finish(error.localizedDescription)
                @unknown default:
                    self.receive()
                }
            }
        }
    }

    private func finish(_ why: String) {
        guard !closed else { return }
        closed = true
        task?.cancel(with: .goingAway, reason: nil)
        session?.invalidateAndCancel()
        task = nil
        session = nil
        onClose?(why)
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
        finish(error?.localizedDescription ?? "连接结束")
    }
}
