// 手机自己转换时，在后台先把电脑连好、登录好，等着换过去（docs/architecture.md 1.5）。
//
// 换过去时它就是状态机的新连接：登录的那一问一答早就做完了，原样再放一遍，所以一下就连上，打字的人感觉不到。
// 等着的时候服务端推来的（有人要远程打字、配置改了）也先留着，换过去以后按顺序补上。

import Foundation
import RemoteImeCore

final class Standby: Transport {
    static let pingEvery: TimeInterval = 2
    /// 从开始连到登录好最多等多久。网刚断时连接可能既不成也不报错，不能一直等
    static let loginWithin: TimeInterval = 6
    var onOpen: (() -> Void)?
    var onText: ((String) -> Void)?
    var onClose: ((String) -> Void)?

    /// 登录好了，可以换了；又有新消息时也叫一声
    var onReady: (() -> Void)?
    /// 没连上，或者等着的时候断了。code 是服务端不让登录的原因
    var onFail: ((_ why: String, _ code: String?) -> Void)?

    private let inner: Transport
    private let hello: String
    private let scheduler: Scheduler
    private var answer: String?
    private var later: [String] = []
    private var ping: Cancellable?
    private var limit: Cancellable?
    private var unanswered = 0
    private var taken = false, ended = false
    var isReady: Bool { answer != nil && !ended }
    /// 有人在电脑上要往这台手机打字
    private(set) var isReceiving = false

    init(_ inner: Transport, hello: String, scheduler: Scheduler) {
        (self.inner, self.hello, self.scheduler) = (inner, hello, scheduler)
    }

    func call() {
        inner.onOpen = { [weak self] in self.map { $0.inner.send($0.hello) } }
        inner.onText = { [weak self] in self?.received($0) }
        inner.onClose = { [weak self] why in
            guard let self = self else { return }
            if self.taken { self.onClose?(why) } else { self.fail(why, nil) }
        }
        limit = scheduler.after(Standby.loginWithin) { [weak self] in self?.fail("电脑没有回应", nil) }
        inner.connect()
    }

    private struct Head: Decodable { var type: String; var code: String?; var message: String? }

    private func received(_ text: String) {
        if taken { onText?(text); return }
        guard !ended, let m = try? JSONDecoder().decode(Head.self, from: Data(text.utf8)) else { return }
        switch m.type {
        case "hello.ok":
            limit?.cancel()
            answer = text
            ping = scheduler.every(Standby.pingEvery) { [weak self] in
                guard let self = self else { return }
                self.unanswered += 1
                if self.unanswered > 2 { return self.fail("连着的电脑没有回应", nil) }
                self.inner.send("{\"type\":\"ping\",\"seq\":0}")
            }
            onReady?()
        case "hello.err":
            fail(m.message ?? "登录失败", m.code ?? "")
        case "pong":
            unanswered = 0
        default:
            if m.type == "remote.start" { isReceiving = true }
            if m.type == "remote.stop" { isReceiving = false }
            later.append(text)
            if answer != nil { onReady?() }
        }
    }

    private func fail(_ why: String, _ code: String?) {
        guard !ended else { return }
        close()
        onFail?(why, code)
    }

    // MARK: - 换过去以后

    func connect() {
        taken = true
        ping?.cancel()
        onOpen?()
    }

    func send(_ text: String) {
        guard let a = answer else { return inner.send(text) }
        // 状态机的第一句是登录
        answer = nil
        onText?(a)
        let all = later
        later = []
        all.forEach { onText?($0) }
    }

    func close() {
        ended = true
        ping?.cancel()
        limit?.cancel()
        inner.close()
    }
}
