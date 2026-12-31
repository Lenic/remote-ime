// 测试页要的数字：按键来回用时、键盘进程占的内存。只有数字，不知道按的是什么键。

import Foundation
#if os(iOS)
import os
#endif

/// 最近一些按键的来回用时。
public struct RoundTrips {
    public struct Summary: Codable, Equatable, Sendable {
        public var count = 0
        public var medianMs = 0.0
        public var p95Ms = 0.0
        public var maxMs = 0.0
        /// 超过 100 毫秒的有几次
        public var slow = 0
        public init() {}
    }

    public static let limit = 500
    private var recent: [Double] = []

    public init() {}

    public mutating func add(_ seconds: TimeInterval) {
        recent.append(seconds * 1000)
        if recent.count > RoundTrips.limit { recent.removeFirst() }
    }

    public var summary: Summary {
        var s = Summary()
        guard !recent.isEmpty else { return s }
        let sorted = recent.sorted()
        /// 不超过它的正好占这么多
        func at(_ share: Double) -> Double { sorted[max(0, Int((share * Double(sorted.count)).rounded(.up)) - 1)] }
        s.count = sorted.count
        s.medianMs = at(0.5)
        s.p95Ms = at(0.95)
        s.maxMs = sorted.last!
        s.slow = sorted.filter { $0 > 100 }.count
        return s
    }
}

/// 这个进程占的内存，单位 MB。系统按 used 算有没有超过上限，超了就把键盘关掉。
public struct MemoryUse: Codable, Equatable, Sendable {
    public var used = 0.0
    public var peak = 0.0
    /// 离上限还有多少；模拟器和 Mac 上没有上限，是 nil
    public var left: Double?

    public init() {}

    /// 现在的；peak 接着上次的往上记。
    public func now() -> MemoryUse {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
        let status = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count) }
        }
        var m = self
        if status == KERN_SUCCESS { m.used = Double(info.phys_footprint) / 1_048_576 }
        m.peak = max(peak, m.used)
        #if os(iOS)
        let left = os_proc_available_memory()
        m.left = left > 0 ? Double(left) / 1_048_576 : nil
        #endif
        return m
    }
}
