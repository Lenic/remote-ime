// “按一遍”的首页：为什么要按、开始，按过以后画出每个键平均落在哪、哪几个容易按偏，能清掉。

import RemoteImeMobile
import SwiftUI

struct HabitsView: View {
    let store: SharedStore
    @State private var habits: TouchHabits
    private let script: Practice.Script?
    @State private var isPracticing = false
    @State private var isClearing = false
    @State private var problem = ""

    init(store: SharedStore) {
        self.store = store
        _habits = State(initialValue: store.habits)
        script = Bundle.main.url(forResource: "practice", withExtension: "js")
            .flatMap { Practice.Script.load($0, computer: store.computerConfig, scheme: store.settings.offlineScheme ?? "") }
    }

    var body: some View {
        Form {
            Section {
                if let script = script {
                    Button(habits.isEmpty ? "开始" : "再按一遍") { isPracticing = true }
                    LabeledContent("要打", value: "\(script.sentences.count) 句，\(script.sentences.reduce(0) { $0 + $1.text.count }) 个字")
                    LabeledContent("双拼方案", value: script.scheme)
                } else {
                    Text("挑句子的脚本没打进来：照 clients/ios/README.md 重新装一次。").foregroundStyle(.red)
                }
                if !problem.isEmpty { Text(problem).foregroundStyle(.red) }
            } footer: {
                Text("照着打一遍，量出每个键你平均偏多少，纠正按偏的键时照它算。像平时那样拿着手机、平时多快就多快，不用对准。竖着、横着分开量：开始以后把手机横过来，量的就是横屏。没量过的那一种照旧纠正。")
            }
            if !habits.upright.isEmpty { section("竖屏", habits.upright, width: 390) }
            if !habits.sideways.isEmpty { section("横屏", habits.sideways, width: 724) }
            if !habits.isEmpty {
                Section {
                    Button("清掉", role: .destructive) { isClearing = true }
                } footer: {
                    Text("只存着每个键按过几次、平均偏多少，不存打了什么、先后，也不传给电脑。再按一遍会和以前的一起平均；换了手机壳、拿法，先清掉再按。")
                }
            }
        }
        .navigationTitle("按一遍")
        .navigationBarTitleDisplayMode(.inline)
        .fullScreenCover(isPresented: $isPracticing) {
            if let script = script {
                PracticeView(script: script, settings: store.settings) { split, new in
                    var all = store.habits
                    all[split: split].add(new)
                    save(all)
                }
            }
        }
        .alert("清掉量好的？", isPresented: $isClearing) {
            Button("取消", role: .cancel) {}
            Button("确认", role: .destructive) { save(TouchHabits()) }
        } message: {
            Text("竖屏、横屏的都清掉，以后纠正时当你的手不偏。")
        }
    }

    private func save(_ new: TouchHabits) {
        do {
            try store.save(new)
            problem = ""
        } catch {
            problem = "没存成：\(error.localizedDescription)"
        }
        habits = store.habits
    }

    private func section(_ title: String, _ hold: TouchHabits.Hold, width: CGFloat) -> some View {
        let layout = KeyLayout(width: width, globe: false, semicolon: script?.semicolon ?? true), leanings = hold.leanings(layout)
        return Section {
            HabitsPicture(layout: layout, width: width, hold: hold)
                .listRowInsets(EdgeInsets(top: 10, leading: 8, bottom: 10, trailing: 8))
            if leanings.isEmpty {
                Text("没有哪个键明显按偏")
            } else {
                ForEach(leanings.prefix(6), id: \.key) { k in
                    LabeledContent(k.key.uppercased(), value: describe(k))
                }
            }
        } header: {
            Text("\(title)，按过 \(hold.count) 次")
        } footer: {
            Text(leanings.isEmpty ? "圆点是平均落在的地方。" : "圆点是平均落在的地方，红的容易按偏。上面列的是偏得最多的几个。")
        }
    }

    /// iPhone 上一点约六分之一毫米
    private func describe(_ k: TouchHabits.Hold.Leaning) -> String {
        func part(_ v: Double, _ less: String, _ more: String) -> String? {
            let mm = (abs(v) / 6 * 10).rounded() / 10
            return mm < 0.5 ? nil : "偏\(v < 0 ? less : more) \(mm.formatted(.number.precision(.fractionLength(1)))) 毫米"
        }
        return [part(k.x, "左", "右"), part(k.y, "上", "下")].compactMap { $0 }.joined(separator: "，")
    }
}

/// 缩小的键盘，每个按过的键上一个圆点。
private struct HabitsPicture: View {
    let layout: KeyLayout
    let width: CGFloat
    let hold: TouchHabits.Hold

    var body: some View {
        let height = layout.rowHeight * 3, red = Set(hold.leanings(layout).map(\.key))
        Canvas { c, size in
            c.scaleBy(x: size.width / width, y: size.width / width)
            for key in layout.keys {
                guard case let .letter(letter) = key.kind else { continue }
                c.fill(Path(roundedRect: key.frame, cornerRadius: 6), with: .color(Color(.tertiarySystemFill)))
                c.draw(Text(letter.uppercased()).font(.system(size: 13)).foregroundStyle(Color.secondary), at: CGPoint(x: key.frame.minX + 9, y: key.frame.minY + 10))
            }
            for p in hold.points(layout) {
                let to = CGPoint(x: p.at.x, y: p.at.y), color = red.contains(p.key) ? Color.red : Color.accentColor
                var line = Path()
                line.move(to: p.center)
                line.addLine(to: to)
                c.stroke(line, with: .color(color.opacity(0.5)), lineWidth: 2)
                c.fill(Path(ellipseIn: CGRect(x: to.x - 4, y: to.y - 4, width: 8, height: 8)), with: .color(color))
            }
        }
        .aspectRatio(width / height, contentMode: .fit)
        .accessibilityHidden(true)
    }
}
