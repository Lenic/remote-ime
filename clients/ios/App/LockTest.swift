// 锁屏测试：从点“开始”（最后一次碰屏幕）起，看多久以后离开前台。键盘那边收到信号后自己打字（KeyboardSession.swift）。
//
// App 分不清是自己锁屏还是人切走了，只有设了锁屏密码时，锁屏后系统会说“数据要锁上了”，收到了才说是锁屏。

import Combine
import RemoteImeMobile
import UIKit

final class LockTest: ObservableObject {
    static let limit = 120

    @Published private(set) var running = false
    @Published private(set) var elapsed = 0
    @Published private(set) var result: String?

    private var began = Date()
    private var leftAfter: Int?
    private var timer: Timer?
    private var watching: Set<AnyCancellable> = []

    init() {
        let center = NotificationCenter.default
        center.publisher(for: UIApplication.willResignActiveNotification).sink { [weak self] _ in self?.left() }.store(in: &watching)
        center.publisher(for: UIApplication.protectedDataWillBecomeUnavailableNotification).sink { [weak self] _ in
            guard let self = self, let s = self.leftAfter else { return }
            self.result = "\(s) 秒后锁屏了"
        }.store(in: &watching)
        center.publisher(for: UIApplication.didBecomeActiveNotification).sink { [weak self] _ in self?.leftAfter = nil }.store(in: &watching)
    }

    func start() {
        UIApplication.shared.isIdleTimerDisabled = false
        began = Date()
        elapsed = 0
        leftAfter = nil
        result = nil
        running = true
        // 等键盘弹出来
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in if self?.running == true { Signal.lockTestStart.post() } }
        timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
            guard let self = self else { return }
            self.elapsed = Int(Date().timeIntervalSince(self.began))
            if self.elapsed >= LockTest.limit { self.end("\(LockTest.limit) 秒没有锁屏") }
        }
    }

    func stop() {
        if running { end("自己停的，\(elapsed) 秒里没有锁屏") }
    }

    private func left() {
        guard running else { return }
        let s = Int(Date().timeIntervalSince(began))
        end("\(s) 秒后离开了这一页，没切走的话就是锁屏了")
        leftAfter = s
    }

    private func end(_ text: String) {
        timer?.invalidate()
        timer = nil
        running = false
        result = text
        Signal.lockTestStop.post()
    }
}
