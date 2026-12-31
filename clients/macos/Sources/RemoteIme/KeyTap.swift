// 键盘拦截（docs/architecture.md 第 2 节、1.2 第 3 个 PR；第 0 步第二轮实测）：CGEventTap。
// 有段时把带 ⌘ ⌥ ⌃ 的键先截下来交给段（KeyName.shouldIntercept），应用的菜单和终端拿不到；
// 没有段时什么都不截，原样放行。这样 M- 才能用 ⌘（配置 macosMeta 默认 command）。
// 远程打字时（Typing.swift）例外：正在替网页收键，没有段也截，修饰键的变化也看。
// 切换中英用的是右 ⌘、右 ⌥ 时（ToggleKey），还靠它看见中间有没有按别的键，只记什么时候按的，照样放行。
//
// 要两个权限：“输入监控”，以及 macOS 27.0–27.2 的 Device Control and Data Access
// （27.3 起叫 System & App Protection Override，以前叫“辅助功能”）。拿不到时拦截不开，M- 自动改用 ⌥。
// 有没有权限以拦截开不开得起来为准，系统的检查可能是过时的（TapAccess）。
// 拦截还开着时收回权限，整个系统的键盘鼠标可能卡住（有开发者报告），所以每秒查一次权限，没了就先拆掉拦截；
// 但检查过时的话就发现不了，所以文档里仍然要求先结束输入法再收回。
// 重新编译后签名变了，系统可能照样说有权限、拦截也建得起来，按键却到不了拦截（真机上遇到过）：
// 输入法收到键时看拦截刚才见没见过（TapHealth），连着几次没见过就算“聋”，M- 退回 ⌥，菜单写明要删掉权限重加。

import Cocoa
import ApplicationServices
import RemoteImeCore
import RemoteImeSystem

final class KeyTap {
    enum Status: String {
        case notStarted, running, noPermission, failed, stopped
        /// 拦截建起来了，但收不到按键（多半是重新编译后旧的权限对新程序不算数）
        case deaf
    }

    private(set) var status: Status = .notStarted
    /// 有没有段（有段时才截）
    var hasSegment: () -> Bool = { false }
    /// 截下的键交给段；返回 true 表示吃掉
    var onKey: (KeyInput) -> Bool = { _ in false }
    /// 要不要报告看见的键（切换中英用的是右 ⌘、右 ⌥ 时）
    var watchKeys: () -> Bool = { false }
    /// 看见了一个键（不管截不截）：什么时候按的
    var onSeen: (TimeInterval) -> Void = { _ in }
    /// 每个键先问远程打字要不要；返回 true 表示截下送走了
    var onTyping: (KeyInput, TimeInterval) -> Bool = { _, _ in false }
    /// 修饰键变了：现在按着哪些、变的是哪个
    var onFlags: (KeyMods, UInt16, TimeInterval) -> Void = { _, _, _ in }
    /// 拦截开了或停了
    var onStatus: ((Status) -> Void)?

    private var tap: CFMachPort?
    private var source: CFRunLoopSource?
    private var watchdog: Timer?
    private var health = TapHealth()
    private var gate = TapGate()

    /// 拦截建起来了（不管收不收得到键）
    var running: Bool { tap != nil }
    /// 拦截在正常工作：M- 可以用 ⌘
    var working: Bool { status == .running }

    /// 系统的三个检查现在各说什么（可能是启动时的结果，见 TapAccess）。
    static var access: TapAccess {
        TapAccess(listen: CGPreflightListenEventAccess(), post: CGPreflightPostEventAccess(), ax: AXIsProcessTrusted())
    }

    /// 向系统申请权限：系统会弹框，并把输入法加进“隐私与安全性”里对应的列表（列表名在 macOS 27 改了，不用自己找）。
    static func requestPermission() {
        if !CGPreflightListenEventAccess() { _ = CGRequestListenEventAccess() }
        if !CGPreflightPostEventAccess() { _ = CGRequestPostEventAccess() }
    }

    /// 开始：马上试着开拦截；开不了就每隔几秒再试，给了权限就开。
    func start() {
        tryStart()
        watchdog?.invalidate()
        watchdog = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in self?.check() }
    }

    private func check() {
        if running {
            // 权限被收回：马上拆掉拦截，免得键盘鼠标卡住
            if gate.revoked(KeyTap.access) { stop(.noPermission) }
        } else {
            tryStart() // 给了权限就开（不用重启输入法）
        }
    }

    private func tryStart() {
        guard !running else { return }
        let access = KeyTap.access
        guard gate.shouldTry(access, at: ProcessInfo.processInfo.systemUptime) else { return }
        let mask = CGEventMask(1 << CGEventType.keyDown.rawValue | 1 << CGEventType.flagsChanged.rawValue)
        let callback: CGEventTapCallBack = { _, type, event, refcon in
            guard let refcon = refcon else { return Unmanaged.passUnretained(event) }
            return Unmanaged<KeyTap>.fromOpaque(refcon).takeUnretainedValue().handle(type: type, event: event)
        }
        guard let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .defaultTap,
                                          eventsOfInterest: mask, callback: callback,
                                          userInfo: Unmanaged.passUnretained(self).toOpaque()) else {
            set(access.all ? .failed : .noPermission)
            return
        }
        self.tap = tap
        health.reset()
        gate.opened(access)
        source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
        CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
        CGEvent.tapEnable(tap: tap, enable: true)
        set(.running)
    }

    /// 拆掉拦截（权限没了、输入法退出）。
    func stop(_ why: Status = .stopped) {
        if let tap = tap {
            CGEvent.tapEnable(tap: tap, enable: false)
            CFMachPortInvalidate(tap)
        }
        if let source = source { CFRunLoopRemoveSource(CFRunLoopGetMain(), source, .commonModes) }
        tap = nil
        source = nil
        health.reset()
        set(why)
    }

    private func set(_ s: Status) {
        guard s != status else { return }
        status = s
        onStatus?(s)
    }

    /// 输入法收到一个按键（IMK 的 handle）：拦截开着却连着几次没见过键，就算聋。
    func imeSawKey() {
        guard running else { return }
        if health.imeSaw(at: ProcessInfo.processInfo.systemUptime) { set(health.deaf ? .deaf : .running) }
    }

    /// 回调在主线程（拦截挂在主线程的事件循环上），段的处理是同步的，当场决定吃不吃。
    private func handle(type: CGEventType, event: CGEvent) -> Unmanaged<CGEvent>? {
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
            if let tap = tap { CGEvent.tapEnable(tap: tap, enable: true) }
            return Unmanaged.passUnretained(event)
        }
        guard type == .keyDown || type == .flagsChanged else { return Unmanaged.passUnretained(event) }
        let time = NSEvent(cgEvent: event)?.timestamp ?? ProcessInfo.processInfo.systemUptime
        let f = event.flags
        var mods: KeyMods = []
        if f.contains(.maskShift) { mods.insert(.shift) }
        if f.contains(.maskControl) { mods.insert(.control) }
        if f.contains(.maskAlternate) { mods.insert(.option) }
        if f.contains(.maskCommand) { mods.insert(.command) }
        let code = UInt16(truncatingIfNeeded: event.getIntegerValueField(.keyboardEventKeycode))
        if type == .flagsChanged {
            onFlags(mods, code, time)
            return Unmanaged.passUnretained(event)
        }
        if health.tapSaw(at: ProcessInfo.processInfo.systemUptime) { set(.running) }
        if watchKeys() { onSeen(time) }
        let input = KeyInput(keyCode: code, characters: NSEvent(cgEvent: event)?.characters, mods: mods)
        if onTyping(input, time) { return nil }
        guard KeyName.shouldIntercept(keyCode: code, mods: mods, hasSegment: hasSegment()) else {
            return Unmanaged.passUnretained(event)
        }
        return onKey(input) ? nil : Unmanaged.passUnretained(event)
    }
}
