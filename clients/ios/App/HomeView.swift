// 首页：键盘设好了没有、连哪台电脑，下面是各项设置和“关于”的入口。设置的内容在 SettingsViews.swift。

import RemoteImeMobile
import SwiftUI

struct HomeView: View {
    @StateObject private var model: SettingsModel
    @StateObject private var computers: Computers
    @StateObject private var prompts = ComputerPrompts()
    @Environment(\.scenePhase) private var phase

    init(store: SharedStore, computers: @autoclosure @escaping () -> Computers) {
        _model = StateObject(wrappedValue: SettingsModel(store))
        _computers = StateObject(wrappedValue: computers())
    }

    var body: some View {
        NavigationStack {
            Form {
                Section { NavigationLink { SetupView(model: model) } label: { SetupCard(setup: model.setup) } }
                ComputersSection(computers: computers, prompts: prompts)
                Section("键盘") {
                    NavigationLink { SegmentSettingsView(model: model) } label: {
                        SettingsRow("没上屏的字", "character.cursor.ibeam", .blue, value: model.settings.inline ? "输入框里" : "键盘上方")
                    }
                    NavigationLink { KeySettingsView(model: model) } label: { SettingsRow("按键", "keyboard", .gray) }
                    // 和键盘上的状态点一样，紫色是手机自己转换
                    NavigationLink { OfflineSettingsView(model: model) } label: {
                        SettingsRow("连不上电脑时", "iphone", .purple, value: model.settings.convertsOnPhone ? "手机自己转换" : "不转换")
                    }
                    NavigationLink { DeviceNameView(model: model) } label: {
                        SettingsRow("这台手机的名字", "tag.fill", .orange, value: model.deviceName)
                    }
                }
                Section {
                    NavigationLink { PrivacyView() } label: { SettingsRow("隐私", "hand.raised.fill", .blue) }
                    NavigationLink { AboutView(store: model.store) } label: { SettingsRow("关于", "info", .gray, value: AppInfo.version) }
                }
            }
            .navigationTitle("remote-ime")
            .onAppear { model.refresh() }
            .onChange(of: phase) { _, new in if new == .active { model.refresh() } }
        }
        .modifier(ComputerDialogs(computers: computers, prompts: prompts))
    }
}

/// 首页最上面：设好了没有，点进去是怎么设。
private struct SetupCard: View {
    let setup: KeyboardSetup

    var body: some View {
        HStack(spacing: 14) {
            Logo(size: 54)
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.headline)
                Text(detail).font(.subheadline).foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 6)
        .accessibilityElement(children: .combine)
    }

    private var title: String {
        switch setup {
        case .notAdded: return "先打开键盘"
        case .notSeen: return "还差一步"
        case .ready: return "键盘可以用了"
        }
    }

    private var detail: String {
        switch setup {
        case .notAdded: return "在系统设置里加上它，两步就好"
        case .notSeen: return "允许完全访问，再打几个字试试"
        case .ready: return "在输入框里按住地球键，选 remote-ime"
        }
    }
}

/// 设置 App 那样的一行：彩色小图标、名字、右边灰色的现在的值。
struct SettingsRow: View {
    private let title: String, symbol: String, color: Color, value: String?

    init(_ title: String, _ symbol: String, _ color: Color, value: String? = nil) {
        (self.title, self.symbol, self.color, self.value) = (title, symbol, color, value)
    }

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: symbol)
                .font(.system(size: 15, weight: .medium)).foregroundStyle(.white)
                .frame(width: 29, height: 29)
                .background(color.gradient, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                .accessibilityHidden(true)
            LabeledContent { if let value = value { Text(value).lineLimit(1) } } label: { Text(title) }
        }
    }
}

/// App 图标的图形：并排两个键帽，左空右实。尺寸和颜色照 tools/src/macos-icon.ts。
struct Logo: View {
    let size: CGFloat

    var body: some View {
        let unit = size / 32
        HStack(spacing: 2 * unit) {
            RoundedRectangle(cornerRadius: 2.5 * unit).strokeBorder(.white, lineWidth: 1.5 * unit).frame(width: 9 * unit, height: 12 * unit)
            RoundedRectangle(cornerRadius: 2.5 * unit).fill(.white).frame(width: 9 * unit, height: 12 * unit)
        }
        .frame(width: size, height: size)
        .background(
            LinearGradient(colors: [Color(red: 0.294, green: 0.569, blue: 1), Color(red: 0.11, green: 0.353, blue: 0.894)], startPoint: .top, endPoint: .bottom),
            in: RoundedRectangle(cornerRadius: size * 0.225, style: .continuous)
        )
        .accessibilityHidden(true)
    }
}
