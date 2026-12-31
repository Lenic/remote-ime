// 用真的辅助功能接口（AX）看浏览器：读焦点在哪个网站上（PageFinder），收“焦点变了、标题变了”的通知。
//
// 读和登记通知都要等浏览器回，全放在一条后台队列里；通知在主线程收，只用来触发下一次读。
// 要的是键盘拦截已经在用的“辅助功能”权限。有没有权限以读不读得到为准，系统的检查可能是旧的（TapAccess）。

import ApplicationServices
import Foundation
import RemoteImeCore
import RemoteImeSystem

public final class BrowserPages {
    /// 每问一次最多等多久、读一次总共最多多久（秒）
    public static let callTimeout: Float = 0.25
    public static let totalTimeout: TimeInterval = 0.6

    /// 浏览器里焦点或标题变了（主线程）
    public var onChange: (() -> Void)?

    private let queue = DispatchQueue(label: "remote-ime.browser", qos: .userInitiated)
    private let totalTimeout: TimeInterval
    // 下面几个只在 queue 里用
    private var observer: AXObserver?
    private var observedPid: Int32 = 0
    /// 登记过标题通知的窗口
    private var window: AXUIElement?

    /// 平时用默认的限时；只有测试会放宽（CI 的机器忙起来，读一次常常超过 0.6 秒）。
    public init(callTimeout: Float = BrowserPages.callTimeout, totalTimeout: TimeInterval = BrowserPages.totalTimeout) {
        self.totalTimeout = totalTimeout
        // 对整个系统的元素设，这个进程里所有的 AX 调用都用它
        AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), callTimeout)
    }

    /// 后台读一次，读完在主线程回。
    public func read(pid: Int32, _ done: @escaping (PageFocus) -> Void) {
        queue.async {
            let focus = Self.find(pid: pid, totalTimeout: self.totalTimeout)
            DispatchQueue.main.async { done(focus) }
            if focus == .denied { self.forget() } else { self.observe(pid) }
        }
    }

    /// 后台问一次：有焦点的元素是不是网页里 id 叫这个的那个，是就回它在屏幕哪里（从主屏幕左上角往下量），主线程回。
    public func box(pid: Int32, id: String, _ done: @escaping (CGRect?) -> Void) {
        queue.async {
            let rect = Self.findBox(pid: pid, id: id)
            DispatchQueue.main.async { done(rect) }
        }
    }

    static func findBox(pid: Int32, id: String) -> CGRect? {
        func get(_ e: AXUIElement, _ name: String) -> CFTypeRef? {
            var v: CFTypeRef?
            return AXUIElementCopyAttributeValue(e, name as CFString, &v) == .success ? v : nil
        }
        let app = AXUIElementCreateApplication(pid)
        _ = get(app, kAXRoleAttribute) // Chrome 和 Firefox 有人问这个才打开辅助功能（PageFinder）
        guard let f = get(app, kAXFocusedUIElementAttribute), CFGetTypeID(f) == AXUIElementGetTypeID() else { return nil }
        let e = f as! AXUIElement
        guard get(e, "AXDOMIdentifier") as? String == id, let frame = get(e, "AXFrame"),
              CFGetTypeID(frame) == AXValueGetTypeID() else { return nil }
        var rect = CGRect.zero
        return AXValueGetValue(frame as! AXValue, .cgRect, &rect) && !rect.isEmpty ? rect : nil
    }

    /// 离开了浏览器：不再收它的通知。
    public func stop() {
        queue.async { self.forget() }
    }

    /// 读一次；会等，只能在后台调。
    static func find(pid: Int32, totalTimeout: TimeInterval) -> PageFocus {
        let deadline = ProcessInfo.processInfo.systemUptime + totalTimeout
        return PageFinder.find(app: Element(AXUIElementCreateApplication(pid))) {
            ProcessInfo.processInfo.systemUptime > deadline
        }
    }

    // MARK: - 通知

    private func observe(_ pid: Int32) {
        let app = AXUIElementCreateApplication(pid)
        if observer == nil || observedPid != pid {
            forget()
            var made: AXObserver?
            let callback: AXObserverCallback = { _, _, _, refcon in
                guard let refcon = refcon else { return }
                Unmanaged<BrowserPages>.fromOpaque(refcon).takeUnretainedValue().onChange?()
            }
            guard AXObserverCreate(pid, callback, &made) == .success, let o = made else { return }
            observer = o
            observedPid = pid
            // 页面加载完的通知不是每个浏览器都有，登记不上就算了
            for name in [kAXFocusedUIElementChangedNotification, kAXFocusedWindowChangedNotification, kAXTitleChangedNotification, "AXLoadComplete"] {
                add(name, to: app)
            }
            CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(o), .commonModes)
        }
        // 有的浏览器只在窗口上发标题通知
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(app, kAXFocusedWindowAttribute as CFString, &value) == .success,
              let v = value, CFGetTypeID(v) == AXUIElementGetTypeID() else { return }
        let now = v as! AXUIElement
        if let old = window, CFEqual(old, now) { return }
        if let old = window, let o = observer { AXObserverRemoveNotification(o, old, kAXTitleChangedNotification as CFString) }
        window = now
        add(kAXTitleChangedNotification, to: now)
    }

    private func add(_ name: String, to element: AXUIElement) {
        guard let o = observer else { return }
        AXObserverAddNotification(o, element, name as CFString, Unmanaged.passUnretained(self).toOpaque())
    }

    private func forget() {
        // 摘掉以后系统不再往这边送通知
        if let o = observer { CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(o), .commonModes) }
        observer = nil
        observedPid = 0
        window = nil
    }

    // MARK: - 元素

    private struct Element: AXNode {
        let ref: AXUIElement
        init(_ ref: AXUIElement) { self.ref = ref }

        func read(_ names: [String]) throws -> [String: AXAttribute] {
            var out: [String: AXAttribute] = [:]
            // 一个一个问：一次问几个（AXUIElementCopyMultipleAttributeValues）时，Safari 的网页读不出来
            //（CI 上开真的 Safari 试出来的；多半因为网页在另一个进程里）
            for name in names {
                var value: CFTypeRef?
                let err = AXUIElementCopyAttributeValue(ref, name as CFString, &value)
                switch err {
                case .success: break
                case .apiDisabled: throw AXReadError.denied
                case .cannotComplete, .invalidUIElement:
                    // 没权限时有的系统也说“没做完”
                    throw AXIsProcessTrusted() ? AXReadError.noAnswer : AXReadError.denied
                default: continue // 没有这个属性
                }
                guard let v = value else { continue }
                if CFGetTypeID(v) == AXUIElementGetTypeID() {
                    out[name] = .node(Element(v as! AXUIElement))
                } else if let s = v as? String {
                    out[name] = .text(s)
                } else if let u = v as? URL {
                    out[name] = .text(u.absoluteString)
                } else if let a = v as? [String] {
                    out[name] = .texts(a)
                }
            }
            return out
        }
    }
}
