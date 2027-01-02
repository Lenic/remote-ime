// 怎么打开键盘：三步，做完的打勾，最下面有一个框可以马上试。

import Combine
import RemoteImeMobile
import SwiftUI

struct SetupView: View {
    @ObservedObject var model: SettingsModel
    /// 只在这一页，离开就没了，不存也不记
    @State private var typed = ""
    @FocusState private var typing: Bool
    /// 在这一页弹出键盘，勾要自己出来
    private let tick = Timer.publish(every: 1, on: .main, in: .common).autoconnect()

    var body: some View {
        let added = model.setup != .notAdded, ready = model.setup == .ready
        Form {
            Section {
                step(1, "添加键盘", "设置 > 通用 > 键盘 > 键盘 > 添加新键盘，选 remote-ime", done: added)
                step(2, "允许完全访问", "在同一页点进 remote-ime，打开“允许完全访问”。不打开，键盘不能联网，也读不到这里的设置", done: ready)
                Button("打开设置") { UIApplication.shared.open(URL(string: UIApplication.openSettingsURLString)!) }
            } footer: {
                Text("系统会提醒“完全访问”能让键盘把打的字传出去。remote-ime 只传给你选的那台电脑，不记录打过的字，只记学到的词。")
            }
            Section {
                step(3, "试一试", "点下面的框，按住地球键，选 remote-ime", done: ready)
                TextField("在这里打几个字", text: $typed, axis: .vertical).lineLimit(1...4).focused($typing)
            } footer: {
                if !ready { Text("键盘弹出来过一次，第 2、3 步才会打勾。") }
            }
        }
        .navigationTitle("打开键盘")
        .navigationBarTitleDisplayMode(.inline)
        .scrollDismissesKeyboard(.interactively)
        .toolbar { if typing { Button("收起键盘") { typing = false } } }
        .onReceive(tick) { _ in if !ready { model.refresh() } }
    }

    private func step(_ n: Int, _ title: String, _ how: String, done: Bool) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Image(systemName: done ? "checkmark.circle.fill" : "\(n).circle")
                .font(.title3).foregroundStyle(done ? Color.green : .accentColor)
                .accessibilityLabel(done ? "做完了" : "第 \(n) 步")
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.headline)
                Text(how).font(.subheadline).foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }
}
