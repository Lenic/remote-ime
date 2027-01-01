// “按一遍”的全屏页：上面是要打的句子，下面是真的键盘，大小、离屏幕底边多远都和平时一样，不然量出来的不是平时的手。
// 不转换，也不进输入框：知道每一下该按哪个键，离得不太远就算打对，往下走。

import RemoteImeKeyboardUI
import RemoteImeMobile
import SwiftUI

struct PracticeView: View {
    let script: Practice.Script
    let settings: ServerSettings
    /// 全部打完：横屏的是 true，每个键平均偏多少
    let onDone: (Bool, TouchHabits.Hold) -> Void
    @State private var practice: Practice
    /// 刚才那一下离得太远，没算
    @State private var missed = false
    @Environment(\.dismiss) private var dismiss

    init(script: Practice.Script, settings: ServerSettings, onDone: @escaping (Bool, TouchHabits.Hold) -> Void) {
        (self.script, self.settings, self.onDone) = (script, settings, onDone)
        _practice = State(initialValue: Practice(script))
    }

    var body: some View {
        GeometryReader { g in
            let safe = g.safeAreaInsets, full = g.size.width + safe.leading + safe.trailing
            let wide = KeyLayout.isSplit(width: full)
            // 系统放键盘的地方：有刘海的，竖屏下面留一条给地球键和话筒，横屏两边让开
            let side: CGFloat = wide && safe.leading > 0 ? 75 : 0, under: CGFloat = wide ? safe.bottom : safe.bottom > 0 ? 75 : 0
            VStack(spacing: 0) {
                text(wide: wide).frame(maxWidth: .infinity, maxHeight: .infinity)
                PracticeKeyboard(script: script, settings: settings, globe: safe.bottom == 0, onLanding: land, onDelete: delete)
                    .frame(width: full - side * 2, height: KeyboardView.height(width: full - side * 2, inline: settings.inline))
                    .padding(.bottom, under)
                    .frame(width: full)
                    .background(Color(.secondarySystemBackground))
            }
            .frame(width: full, height: g.size.height + safe.bottom)
            .offset(x: -safe.leading)
            // 转了屏，前后量的不是同一种拿法，重来
            .onChange(of: wide) { _, _ in (practice, missed) = (Practice(script), false) }
        }
        .background(Color(.systemBackground))
    }

    private func text(wide: Bool) -> some View {
        let place = practice.place, sentence = script.sentences[place.sentence]
        let typed = place.keys / 2, chars = Array(sentence.text)
        return VStack(spacing: wide ? 6 : 16) {
            HStack {
                Button("退出") { dismiss() }
                Spacer()
                Text("第 \(place.sentence + 1) 句，共 \(script.sentences.count) 句").foregroundStyle(.secondary).monospacedDigit()
            }
            ProgressView(value: practice.progress)
            Spacer(minLength: 0)
            chars.indices.reduce(Text("")) { all, i in
                all + Text(String(chars[i])).foregroundStyle(i < typed ? Color.secondary : .primary).underline(i == typed, color: .accentColor)
            }
            .font(.system(size: wide ? 26 : 32, weight: .medium))
            .accessibilityIdentifier("sentence")
            // 下一句先露出来，打完这句不用停
            Text(place.sentence + 1 < script.sentences.count ? script.sentences[place.sentence + 1].text : " ")
                .foregroundStyle(.tertiary)
            // 一直占着一行，免得出来、消失时句子跳
            Text(missed ? "离得太远，没算。这里该按 \(practice.next?.uppercased() ?? "")" : place.keys % 2 == 1 ? "还差一个键" : " ")
                .font(.footnote).foregroundStyle(missed ? Color.orange : .secondary)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, wide ? 75 : 20)
        .padding(.top, 12)
    }

    private func land(_ p: CGPoint, _ layout: KeyLayout) {
        guard !practice.isDone else { return }
        missed = !practice.tap(p, layout)
        guard practice.isDone else { return }
        onDone(layout.isSplit, practice.result)
        dismiss()
    }

    private func delete() {
        missed = false
        practice.back()
    }
}

/// 真的键盘，只报手指落在哪。
private struct PracticeKeyboard: UIViewRepresentable {
    let script: Practice.Script
    let settings: ServerSettings
    let globe: Bool
    let onLanding: (CGPoint, KeyLayout) -> Void
    let onDelete: () -> Void

    func makeUIView(context: Context) -> KeyboardView {
        let view = KeyboardView(showsGlobe: globe, inline: settings.inline)
        var s = SegmentSnapshot()
        (s.semicolonKey, s.scheme, s.inline, s.freshness) = (script.semicolon, script.scheme, settings.inline, .unset)
        view.show(s, status: .ready)
        view.corrects = false
        view.showsPreview = settings.keyPreview ?? true
        // 靠近屏幕边缘的触摸，系统会先扣下来看是不是边缘手势；和键盘外壳一样关掉
        DispatchQueue.main.async { view.window?.gestureRecognizers?.forEach { $0.delaysTouchesBegan = false } }
        return view
    }

    func updateUIView(_ view: KeyboardView, context: Context) {
        view.onLanding = onLanding
        view.onKey = { if $0 == .delete { onDelete() } }
    }
}
