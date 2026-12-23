// 量候选条的开销（RemoteIme --bar-test，用法在 clients/macos/README.md 第 5 节）：每种样子显示、收起很多次，
// 量从要显示到露出来多久；再各停几秒，量系统画屏幕的 WindowServer、这个程序和显卡忙不忙。
// 停着的时候背后放一块一直在滚的文字：背后不动时系统不用重画，玻璃和纯色都不花什么，动起来才比得出差别。
// 用的就是平时的候选条面板和服务端的页面，另开一个进程，不影响正在用的输入法，不改任何设置。

import Cocoa
import RemoteImeCore
import RemoteImeUI

enum BarTest {
    private static let shows = 30
    private static let rest: TimeInterval = 5

    static func run() -> Never {
        NSApplication.shared.setActivationPolicy(.accessory)
        guard let ws = URL(string: Settings.serverURL), let page = Display.barPageURL(webSocket: ws),
              let screen = NSScreen.main?.visibleFrame else { fail("没有屏幕，或者服务端地址不对：\(Settings.serverURL)") }
        print("大约 \(Int(rest * 5) + 10) 秒，屏幕中间会闪候选条，先别动电脑。")
        let plain = CandidatePanel(), active = CandidatePanel(activeGlass: true)
        for p in [plain, active] {
            p.load(page)
            guard wait(5, until: { p.ready }) else { fail("候选条页面打不开：\(page)。服务端在跑吗？") }
        }
        let moving = movingText(around: NSPoint(x: screen.midX, y: screen.midY))
        let at = NSRect(x: screen.midX - 150, y: screen.midY, width: 2, height: 18)
        var rows = [["样子", "露出来（毫秒，中间值）", "最慢", "WindowServer", "RemoteIme", "显卡"]]
        rows.append(["没显示", "", ""] + load())
        for (name, panel, skin) in [("macOS", plain, "macos"), ("液态玻璃", plain, "glass"), ("液态玻璃，边缘有亮光", active, "glass")] {
            if skin == "glass" && !CandidatePanel.glassAvailableNow {
                rows.append([name, "这里用不了玻璃（要 macOS 26 以上，并且没开“减弱透明度”）", "", "", "", ""])
                continue
            }
            var times: [Double] = []
            for i in 0..<shows {
                let start = ProcessInfo.processInfo.systemUptime
                panel.show(payload: payload(skin, i), below: at)
                guard wait(2, until: { panel.visible }) else { fail("候选条没有露出来") }
                // 第一次要建玻璃、取样式，单独算不出规律，不计
                if i > 0 { times.append((ProcessInfo.processInfo.systemUptime - start) * 1000) }
                pump(0.05)
                panel.hide()
                pump(0.05)
            }
            times.sort()
            panel.show(payload: payload(skin, 0), below: at)
            pump(0.5)
            rows.append([name, String(format: "%.0f", times[times.count / 2]), String(format: "%.0f", times.last ?? 0)] + load())
            panel.hide()
        }
        rows.append(["玻璃收起以后", "", ""] + load())
        for r in rows { print(r.joined(separator: " | ")) }
        moving.orderOut(nil)
        print("后三列是候选条停着、背后文字一直在滚的 \(Int(rest)) 秒里的平均，和“没显示”那行比：")
        print("前两个是占一个 CPU 核的百分比，显卡是全机的忙碌程度。平时背后不动，比这里省。")
        exit(0)
    }

    /// 候选条背后一块一直上下滚的文字。
    private static func movingText(around p: NSPoint) -> NSWindow {
        let size = NSSize(width: 640, height: 240)
        let w = NSPanel(contentRect: NSRect(x: p.x - size.width / 2, y: p.y - size.height / 2, width: size.width, height: size.height),
                        styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        w.level = .floating
        w.hidesOnDeactivate = false
        w.backgroundColor = .textBackgroundColor
        let view = NSView(frame: NSRect(origin: .zero, size: size))
        view.wantsLayer = true
        view.layer?.masksToBounds = true
        let text = NSTextField(wrappingLabelWithString: String(repeating: "液态玻璃背后滚动的文字 text behind the glass ", count: 60))
        text.frame = NSRect(x: 0, y: -size.height, width: size.width, height: size.height * 3)
        text.wantsLayer = true
        view.addSubview(text)
        w.contentView = view
        w.orderFrontRegardless()
        let scroll = CABasicAnimation(keyPath: "transform.translation.y")
        scroll.fromValue = -size.height
        scroll.toValue = size.height
        scroll.duration = 4
        scroll.autoreverses = true
        scroll.repeatCount = .infinity
        text.layer?.add(scroll, forKey: "scroll")
        return w
    }

    private static func payload(_ skin: String, _ i: Int) -> String {
        var config = Config()
        config.barSkin = skin
        let words = ["实时", "internal", "是", "时", "事实", "试试"]
        // 每次的字数不一样，大小跟着变，和平时打字一样
        let items = words.prefix(3 + i % 4).map { CandidateItem(text: $0) }
        let state = SegmentState(units: [], cursor: 0, lang: .zh,
                                 candidates: CandidateBar(items: items, page: 0, pages: 3, highlight: 0), text: "")
        return Display.barPayload(state, config: config) ?? "{}"
    }

    /// 停几秒，返回 [WindowServer, 本进程, 显卡] 的平均占用。
    private static func load() -> [String] {
        pump(0.5)
        let server = cpuSeconds(of: "WindowServer"), own = ownSeconds(), start = ProcessInfo.processInfo.systemUptime
        var gpu: [Double] = []
        for _ in 0..<5 {
            pump(rest / 5)
            if let g = gpuBusy() { gpu.append(g) }
        }
        let took = ProcessInfo.processInfo.systemUptime - start
        func percent(_ a: Double?, _ b: Double?) -> String {
            guard let a = a, let b = b else { return "量不到" }
            return String(format: "%.1f%%", (b - a) / took * 100)
        }
        return [percent(server, cpuSeconds(of: "WindowServer")), percent(own, ownSeconds()),
                gpu.isEmpty ? "量不到" : String(format: "%.0f%%", gpu.reduce(0, +) / Double(gpu.count))]
    }

    private static func ownSeconds() -> Double {
        var u = rusage()
        getrusage(RUSAGE_SELF, &u)
        func s(_ t: timeval) -> Double { Double(t.tv_sec) + Double(t.tv_usec) / 1e6 }
        return s(u.ru_utime) + s(u.ru_stime)
    }

    /// 一个系统进程一共用了多少秒 CPU，从 ps 的 [[时:]分:]秒 里算。
    private static func cpuSeconds(of name: String) -> Double? {
        guard let line = output("/bin/ps", ["-axo", "time=,comm="])?.split(separator: "\n").first(where: { $0.hasSuffix("/" + name) }),
              let time = line.split(separator: " ").first else { return nil }
        return time.split(separator: ":").reduce(0) { $0 * 60 + (Double($1) ?? 0) }
    }

    /// 显卡现在的忙碌程度；没有这一项的显卡（虚拟机）是 nil。
    private static func gpuBusy() -> Double? {
        guard let text = output("/usr/sbin/ioreg", ["-r", "-d", "1", "-c", "IOAccelerator"]),
              let key = text.range(of: "\"Device Utilization %\"=") else { return nil }
        return Double(text[key.upperBound...].prefix { $0.isNumber })
    }

    private static func output(_ path: String, _ args: [String]) -> String? {
        let p = Process(), pipe = Pipe()
        p.executableURL = URL(fileURLWithPath: path)
        p.arguments = args
        p.standardOutput = pipe
        guard (try? p.run()) != nil else { return nil }
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        return String(decoding: data, as: UTF8.self)
    }

    private static func pump(_ seconds: TimeInterval) {
        RunLoop.main.run(until: Date().addingTimeInterval(seconds))
    }

    private static func wait(_ seconds: TimeInterval, until cond: () -> Bool) -> Bool {
        let end = Date().addingTimeInterval(seconds)
        while !cond() && Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.001)) }
        return cond()
    }

    private static func fail(_ why: String) -> Never {
        print(why)
        exit(1)
    }
}
