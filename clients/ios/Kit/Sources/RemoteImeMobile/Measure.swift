// 测试页要的数字：按键来回用时、键盘进程占的内存。只有数字，不知道按的是什么键。

import Foundation
#if os(iOS)
import os
#endif

/// 最近一些按键的来回用时，分成网络用的和服务端算的，好看出慢在哪。
public struct RoundTrips {
    public struct Stats: Codable, Equatable, Sendable {
        public var medianMs = 0.0
        public var p95Ms = 0.0
        public var maxMs = 0.0
        public init() {}

        init(_ values: [Double]) {
            guard !values.isEmpty else { return }
            let sorted = values.sorted()
            /// 不超过它的正好占这么多
            func at(_ share: Double) -> Double { sorted[max(0, Int((share * Double(sorted.count)).rounded(.up)) - 1)] }
            medianMs = at(0.5)
            p95Ms = at(0.95)
            maxMs = sorted.last!
        }
    }

    public struct Summary: Codable, Equatable, Sendable {
        public var count = 0
        public var total = Stats()
        /// 服务端旧、没说自己算了多久时是 nil
        public var network: Stats?
        public var server: Stats?
        /// 只算打完一个字的那些键：只有这时才要转换。chars 是一共，convert 是转换算了多久；0.14 存下的没有
        public var chars: Stats?
        public var convert: Stats?
        /// 超过 100 毫秒的有几次
        public var slow = 0
        /// 其中多半时间花在网络上的
        public var slowByNetwork = 0
        public init() {}
    }

    public static let limit = 500
    static let slowMs = 100.0
    private var recent: [(total: Double, server: Double?, char: Bool)] = []

    public init() {}

    /// server 是服务端说自己算了多久；char 是这个键打完了一个字。
    public mutating func add(_ seconds: TimeInterval, server: TimeInterval? = nil, char: Bool = false) {
        recent.append((seconds * 1000, server.map { min($0, seconds) * 1000 }, char))
        if recent.count > RoundTrips.limit { recent.removeFirst() }
    }

    public var summary: Summary {
        var s = Summary()
        s.count = recent.count
        s.total = Stats(recent.map(\.total))
        let split = recent.compactMap { r in r.server.map { (server: $0, network: r.total - $0, total: r.total) } }
        if !split.isEmpty {
            s.server = Stats(split.map(\.server))
            s.network = Stats(split.map(\.network))
        }
        let chars = recent.filter(\.char)
        if !chars.isEmpty { s.chars = Stats(chars.map(\.total)) }
        let converted = chars.compactMap(\.server)
        if !converted.isEmpty { s.convert = Stats(converted) }
        s.slow = recent.filter { $0.total > RoundTrips.slowMs }.count
        s.slowByNetwork = split.filter { $0.total > RoundTrips.slowMs && $0.network > $0.server }.count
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
        // 系统记着这个进程最高到过多少，一秒看一次会漏掉中间的
        m.peak = max(peak, m.used, status == KERN_SUCCESS ? Double(info.ledger_phys_footprint_peak) / 1_048_576 : 0)
        #if os(iOS)
        let left = os_proc_available_memory()
        m.left = left > 0 ? Double(left) / 1_048_576 : nil
        #endif
        return m
    }
}
