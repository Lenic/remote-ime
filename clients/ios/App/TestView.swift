// 测试页：在真手机上试的三件事。只显示数字；框里打的字只在这一页，离开就没了，不存也不记。

import Combine
import RemoteImeMobile
import SwiftUI

struct TestView: View {
    let store: SharedStore
    @State private var typed = ""
    @State private var report: KeyboardReport?
    @State private var network: NetworkKind
    @State private var keepAwake: Bool
    @State private var corrects: Bool
    @State private var lowPower = ProcessInfo.processInfo.isLowPowerModeEnabled
    @StateObject private var lock = LockTest()
    @FocusState private var typing: Bool
    private let tick = Timer.publish(every: 1, on: .main, in: .common).autoconnect()

    init(store: SharedStore) {
        self.store = store
        _network = State(initialValue: store.settings.network)
        _keepAwake = State(initialValue: store.settings.keepAwake ?? false)
        _corrects = State(initialValue: store.settings.corrects)
        _report = State(initialValue: store.report)
    }

    /// 键盘每秒报一次；3 秒内报过就是正开着
    private var live: Bool { report.map { Date().timeIntervalSince($0.at) < 3 } ?? false }

    var body: some View {
        Form {
            Section {
                TextField("点这里，切到 remote-ime 键盘打字", text: $typed, axis: .vertical).lineLimit(1...3).focused($typing)
            } footer: {
                Text(live ? "键盘开着，下面的数字每秒更新" : "键盘没开着（或者没有“完全访问”），下面是上一次的数字")
            }
            Section("1. 键盘连电脑") {
                row("结果", report.map(result))
                row("弹出来到能打字", ms(report?.connectMs))
                Picker("网络接口", selection: $network) {
                    Text("URLSession").tag(NetworkKind.urlSession)
                    Text("Network").tag(NetworkKind.network)
                }
                .onChange(of: network) { _, new in store.change { $0.network = new } }
            }
            Section {
                if lock.running {
                    row("没碰屏幕", "\(lock.elapsed) 秒")
                    Button("停止") { lock.stop() }
                } else {
                    Button("开始") {
                        typing = true
                        lock.start()
                    }
                }
                if let result = lock.result { Text(result) }
            } header: {
                Text("2. 不碰屏幕会不会锁屏")
            } footer: {
                Text("先切到 remote-ime 键盘、停在中文，再点开始，然后两分钟不要碰手机。键盘会自己打字、删掉，和接收电脑按键时一样。先看一眼 设置 > 显示与亮度 > 自动锁定 是多久：比两分钟长的话，没锁不说明问题。")
            }
            Section {
                let keys = report?.keys
                row("按了几个键", keys.map { "\($0.count)" })
                stats("一共", keys.flatMap { $0.count > 0 ? $0.total : nil })
                stats("网络", keys?.network)
                stats("服务端算", keys?.server)
                stats("打完一个字", keys?.chars)
                stats("其中转换", keys?.convert)
                row("超过 100 毫秒", keys.map { "\($0.slow) 次" + ($0.network != nil && $0.slow > 0 ? "，\($0.slowByNetwork) 次慢在网络" : "") })
                row("纠正按偏的键", corrects ? "开着" : "关着")
                row("低电量模式", lowPower ? "开着" : "关着")
                Toggle("打字时不让 Wi-Fi 睡着", isOn: $keepAwake)
                    .onChange(of: keepAwake) { _, new in store.change { $0.keepAwake = new } }
                Button("从零数起") { Signal.resetCounts.post() }
            } header: {
                Text("3. 按键来回")
            } footer: {
                Text("三个数是：一半在多少以内 / 95% 在多少以内 / 最慢。从发出去到收到结果，最近 \(RoundTrips.limit) 个键；锁屏测试自己打的也算在里面。要比开关哪个好：开着、关着各打一两百个键，换开关时会自己从零数起（“按键”里的“纠正按偏的键”也是）；开关低电量模式以后，点一下“从零数起”。网络和服务端分不出来时，是电脑上的服务端太旧（要 0.12.0）。")
            }
            if let local = report?.local {
                Section("4. 手机自己转换") {
                    row("按了几个键", report?.phoneKeys.map { "\($0.count)" })
                    stats("每个键", report?.phoneKeys.flatMap { $0.count > 0 ? $0.total : nil })
                    stats("打完一个字", report?.phoneKeys?.chars)
                    row("打开引擎", ms(local.engineMs))
                    row("打开模型", local.modelMs.flatMap(ms) ?? "还没开好")
                    row("模型打分几次", "\(local.asked)")
                    stats("每次打分", local.asked > 0 ? local.scores : nil)
                    row("没等到模型", "\(local.late) 次")
                    if !local.problem.isEmpty { Text(local.problem).foregroundStyle(.red) }
                    if let words = report?.words {
                        row("和电脑对词库", words.at.map { $0.formatted(date: .abbreviated, time: .shortened) } ?? "还没对过")
                        row("学了还没交给电脑的", words.unsent ? "有" : "没有")
                        if !words.problem.isEmpty { Text("上次没对成：\(words.problem)").foregroundStyle(.red) }
                    }
                }
            }
            Section("键盘进程的内存") {
                row("现在", mb(report?.memory.used))
                row("最多", mb(report?.memory.peak))
                row("离上限还有", mb(report?.memory.left))
            }
        }
        .navigationTitle("测试页")
        .navigationBarTitleDisplayMode(.inline)
        // 键盘自己收不起来，要页面给办法。滚动时不收：要开着键盘看下面的数字；往下拖到键盘上才收
        .scrollDismissesKeyboard(.interactively)
        .toolbar { if typing { Button("收起键盘") { typing = false } } }
        .onReceive(tick) { _ in
            report = store.report
            lowPower = ProcessInfo.processInfo.isLowPowerModeEnabled
        }
        .onDisappear { lock.stop() }
    }

    private func result(_ r: KeyboardReport) -> String {
        guard r.online else { return r.reason.isEmpty ? "没连着" : r.reason }
        guard r.onPhone == true else { return "连上了" }
        let why = r.computerProblem ?? ""
        return why.isEmpty ? "手机自己在转换" : "手机自己在转换。电脑：\(why)"
    }

    private func row(_ name: String, _ value: String?) -> some View {
        LabeledContent(name, value: value ?? "—").monospacedDigit()
    }

    private func stats(_ name: String, _ s: RoundTrips.Stats?) -> some View {
        row(name, s.map { "\(Int($0.medianMs.rounded())) / \(Int($0.p95Ms.rounded())) / \(Int($0.maxMs.rounded())) 毫秒" })
    }

    private func ms(_ v: Double?) -> String? { v.map { "\(Int($0.rounded())) 毫秒" } }
    private func mb(_ v: Double?) -> String? { v.map { String(format: "%.1f MB", $0) } }
}
