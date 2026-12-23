// 边打边出的候选条什么时候显示（docs/requirements.md 第 6 节“停下来才显示”，docs/architecture.md 4.6）：
// 停下打字 delay 秒才显示，接着打就收起；翻看候选的键（C-f 等）马上叫出来。高亮了的、光标左移以后的不等。
// 按键时没看见它，就在消息里带 unseen 告诉服务端：数字照打、C-g 直接撤销锁定。
//
// 全是按键那一刻的事，和段开没开、键排没排着队无关：段换了一个，停顿照样从最后一个键算起。

import Foundation

final class BarPause {
    /// 候选条冒出来以后这么久之内按的键不算看见了它：人来不及反应，多半是正好接着打字。
    static let grace: TimeInterval = 0.2

    /// 停下打字多久才显示（配置 candidateDelayMs）；0 是一直显示
    var delay: TimeInterval = 0
    /// 停够了：候选条可以显示了
    var onDue: (() -> Void)?

    private let scheduler: Scheduler
    private var timer: Cancellable?
    private var due = false
    private var called = false
    /// 候选条从什么时候开始显示着；没在显示是 nil
    private var shownAt: TimeInterval?

    init(scheduler: Scheduler) {
        self.scheduler = scheduler
    }

    /// 现在该显示的候选条：还在等停顿时是 nil。
    func visible(_ bar: CandidateBar?) -> CandidateBar? {
        guard let bar = bar else { return nil }
        return bar.highlight < 0 && delay > 0 && !due && !called ? nil : bar
    }

    /// 候选条刚显示出来时记下时刻。收到新的段状态、停够了、按了键以后都要调。
    func note(_ bar: CandidateBar?) {
        if visible(bar) == nil {
            shownAt = nil
        } else if shownAt == nil {
            shownAt = scheduler.now()
        }
    }

    /// 现在按键的人看没看见边打边出的候选条。
    func unseen(_ bar: CandidateBar?) -> Bool {
        if delay <= 0 || called { return false }
        guard let bar = visible(bar), let at = shownAt else { return true }
        return bar.highlight < 0 && scheduler.now() - at < BarPause.grace
    }

    /// 按了一个键：接着打字（browse 是 false）就重新等停顿，翻看候选的键马上叫出来。
    func touch(browse: Bool) {
        timer?.cancel()
        timer = nil
        due = false
        called = browse
        guard !browse, delay > 0 else { return }
        timer = scheduler.after(delay) { [weak self] in
            guard let self = self else { return }
            self.timer = nil
            self.due = true
            self.onDue?()
        }
    }
}
