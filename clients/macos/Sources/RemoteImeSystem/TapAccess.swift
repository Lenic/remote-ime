// 键盘拦截的权限：系统的三个检查各说了什么、缺哪一个、什么时候试着开拦截、什么时候该拆掉。
//
// 三个检查（CGPreflightListenEventAccess 等）不能当准：程序启动时没有权限的话，之后在系统设置里打开了，
// 正在跑的程序查到的可能一直是“没有”，要重新启动才变（有人在 macOS 27.2 上实测；开拦截本身不用重启就能成功）。
// 原来只看检查，说没有就不去开，所以给了权限也一直写“没有权限”。现在隔几秒就直接试着开一次，开成了就是有权限。

import Foundation

public struct TapAccess: Equatable, Sendable {
    /// CGPreflightListenEventAccess：“输入监控”
    public var listen: Bool
    /// CGPreflightPostEventAccess：截下按键，和下面那个在同一个开关里
    public var post: Bool
    /// AXIsProcessTrusted：以前叫“辅助功能”
    public var ax: Bool

    public init(listen: Bool, post: Bool, ax: Bool) {
        self.listen = listen
        self.post = post
        self.ax = ax
    }

    public var all: Bool { listen && post && ax }

    /// “隐私与安全性”里的两个开关
    public enum Switch: Equatable, Sendable {
        case inputMonitoring, control

        /// 在这个版本的系统里叫什么。macOS 27 改了两次名字。
        public func name(_ os: OperatingSystemVersion) -> String {
            switch self {
            case .inputMonitoring: return "输入监控（Input Monitoring）"
            case .control:
                if os.majorVersion < 27 { return "辅助功能（Accessibility）" }
                if os.majorVersion == 27 && os.minorVersion < 3 { return "Device Control and Data Access" }
                return "System & App Protection Override"
            }
        }

        /// 系统设置里那一页的地址。
        public var settingsURL: URL {
            let page = self == .inputMonitoring ? "Privacy_ListenEvent" : "Privacy_Accessibility"
            return URL(string: "x-apple.systempreferences:com.apple.preference.security?\(page)")!
        }
    }

    /// 缺哪几个开关。
    public var missing: [Switch] {
        var r: [Switch] = []
        if !listen { r.append(.inputMonitoring) }
        if !post || !ax { r.append(.control) }
        return r
    }

    /// 没有权限时菜单里写的那一行。
    public func missingLine(_ os: OperatingSystemVersion) -> String? {
        guard !missing.isEmpty else { return nil }
        var s = "缺：" + missing.map { $0.name(os) }.joined(separator: "、")
        // 同一个开关管两个检查，只过了一个时写明，免得看着开关开着却说没有
        if post != ax { s += post ? "（只认了截键）" : "（还不能截键）" }
        return s + "；已经打开了就选“重新启动输入法”"
    }

    /// 拦截开起来了却收不到按键时怎么办。
    public static func deafLine(_ os: OperatingSystemVersion) -> String {
        let name = Switch.control.name(os)
        let base = "到 \(Switch.inputMonitoring.name(os)) 和 \(name) 里把 remote-ime 删掉重加"
        guard os.majorVersion > 27 || (os.majorVersion == 27 && os.minorVersion >= 3) else { return base }
        return base + "，后一个要选 Override System Protections，不能选 Choose Apps"
    }
}

/// 什么时候试着开拦截、什么时候当作权限被收回。
public struct TapGate: Sendable {
    /// 检查说没有权限时，隔多久还是试一次（秒）
    public var retry: TimeInterval = 3

    private var lastTry: TimeInterval = -.infinity
    /// 开着期间三个检查各自说过“有”没有
    private var seen = TapAccess(listen: false, post: false, ax: false)

    public init() {}

    /// 拦截没开时：现在要不要试着开。
    public mutating func shouldTry(_ access: TapAccess, at now: TimeInterval) -> Bool {
        guard access.all || now - lastTry >= retry else { return false }
        lastTry = now
        return true
    }

    /// 拦截开成了。
    public mutating func opened(_ access: TapAccess) { seen = access }

    /// 拦截开着时：权限是不是被收回了。只认“说过有、现在说没有”；一直说没有的可能是过时的结果，不算。
    public mutating func revoked(_ access: TapAccess) -> Bool {
        if (seen.listen && !access.listen) || (seen.post && !access.post) || (seen.ax && !access.ax) { return true }
        seen = access
        return false
    }
}
