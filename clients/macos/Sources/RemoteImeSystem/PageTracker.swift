// 什么时候去读浏览器现在在哪个网站上（PageFinder 管怎么读）。
//
//   触发    输入法激活、浏览器通知焦点或标题变了、打字时上次读过了 staleAfter
//   不挤    一次只读一回，两回之间至少隔 gap（有的网页每秒改好几次标题）；读的时候又变了，读完再读一回
//   再读    Chrome 的窗口要等页面加载完才换上新网址，所以变了以后过一会儿再看两次（recheck）
//   过期    读到一半换了应用，结果丢掉
//
// 读在后台线程，这里和回调都在主线程；浏览器卡住时只是晚一点知道，不会卡住打字。

import Foundation
import RemoteImeCore

public final class PageTracker {
    /// 在后台读一次，读完在主线程回。
    public typealias Read = (_ app: String, _ pid: Int32, _ done: @escaping (PageFocus) -> Void) -> Void

    static let gap: TimeInterval = 0.05
    static let recheck: [TimeInterval] = [0.5, 2]
    static let staleAfter: TimeInterval = 1

    /// 开始读了：结果回来之前，现在的网站不一定还对
    public var onStart: ((_ app: String) -> Void)?
    public var onResult: ((_ app: String, PageFocus) -> Void)?

    private let read: Read
    private let scheduler: Scheduler
    private var target: (app: String, pid: Int32)?
    /// 每次换应用加一：对不上的结果是上一个应用的
    private var session = 0
    private var reading = false
    /// 还要再读一回：读的时候又变了，或者离上一回太近、排着
    private var again = false
    private var active = false
    private var lastRead: TimeInterval = -.infinity
    private var timers: [Cancellable] = []

    public init(scheduler: Scheduler = MainScheduler(), read: @escaping Read) {
        self.scheduler = scheduler
        self.read = read
    }

    /// 输入法在这个浏览器里激活了（切到这个应用，或者换了文本框）。
    public func activate(app: String, pid: Int32) {
        if target?.app != app || target?.pid != pid {
            leave()
            target = (app, pid)
        }
        active = true
        changed()
    }

    /// 输入法在这里停用了（焦点离开了文本框、换了输入法）：先不看，等再激活。
    public func deactivate() {
        active = false
        cancelTimers()
    }

    /// 前台换成了别的应用。
    public func leave() {
        deactivate()
        target = nil
        session += 1
        reading = false
        again = false
        lastRead = -.infinity
    }

    /// 浏览器里有东西变了，可能换了网站。
    public func changed() {
        guard active else { return }
        cancelTimers()
        timers = Self.recheck.map { t in scheduler.after(t) { [weak self] in self?.start() } }
        start()
    }

    /// 在浏览器里按了键：很久没读过就顺便读一次，免得漏掉了通知。
    public func keyPressed() {
        guard active, !reading, scheduler.now() - lastRead > Self.staleAfter else { return }
        start()
    }

    private func start() {
        guard active, let t = target else { return }
        guard !reading else {
            again = true
            return
        }
        let wait = lastRead + Self.gap - scheduler.now()
        if wait > 0 {
            guard !again else { return }
            again = true
            timers.append(scheduler.after(wait) { [weak self] in
                self?.again = false
                self?.start()
            })
            return
        }
        reading = true
        let s = session
        onStart?(t.app)
        read(t.app, t.pid) { [weak self] focus in
            guard let self = self, s == self.session else { return }
            self.reading = false
            self.lastRead = self.scheduler.now()
            // 没权限时再读也一样，等下次激活
            if focus == .denied { self.cancelTimers() }
            self.onResult?(t.app, focus)
            guard self.again else { return }
            self.again = false
            if focus != .denied { self.start() }
        }
    }

    private func cancelTimers() {
        for t in timers { t.cancel() }
        timers = []
        if !reading { again = false }
    }
}
