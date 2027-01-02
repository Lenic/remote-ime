// 首页点进去的各项设置，一页一件事。改了马上存，键盘跟着换。

import RemoteImeMobile
import SwiftUI

/// 几页共用的：现在的设置，键盘设好了没有。
final class SettingsModel: ObservableObject {
    let store: SharedStore
    @Published private(set) var settings: ServerSettings
    @Published private(set) var setup: KeyboardSetup
    @Published private(set) var computerConfig: ComputerConfig?

    init(_ store: SharedStore) {
        self.store = store
        settings = store.settings
        setup = .current(store)
        computerConfig = ComputerConfig(store.computerConfig)
    }

    /// 键盘、系统设置都可能在外面改了，回到前台时重读
    func refresh() {
        settings = store.settings
        setup = .current(store)
        computerConfig = ComputerConfig(store.computerConfig)
    }

    func binding<T>(_ get: KeyPath<ServerSettings, T>, _ set: @escaping (inout ServerSettings, T) -> Void) -> Binding<T> {
        Binding { self.settings[keyPath: get] } set: { new in
            self.store.change { set(&$0, new) }
            self.settings = self.store.settings
        }
    }

    var deviceName: String { settings.deviceName.isEmpty ? UIDevice.current.name : settings.deviceName }

    /// 不告诉键盘：不然每打一个字它就重连一次。它下次弹出来自己会读
    func rename(_ name: String) {
        var s = store.settings
        s.deviceName = name
        try? store.save(s)
        settings = store.settings
    }
}

struct SegmentSettingsView: View {
    @ObservedObject var model: SettingsModel

    var body: some View {
        Form {
            Section {
                Picker("显示在", selection: model.binding(\.inline) { $0.inlineSegment = $1 }) {
                    choice("输入框里", "键盘矮一行。改前面的词，按住空格把光标挪过去").tag(true)
                    choice("键盘上方", "可以直接点要改的那个词").tag(false)
                }
                .pickerStyle(.inline).labelsHidden()
            } footer: {
                Text("横屏和用电脑的键盘打字时，总是放在键盘里。")
            }
        }
        .navigationTitle("没上屏的字")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func choice(_ name: String, _ what: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(name)
            Text(what).font(.footnote).foregroundStyle(.secondary)
        }
    }
}

struct KeySettingsView: View {
    @ObservedObject var model: SettingsModel

    var body: some View {
        Form {
            Section {
                Toggle("按着时放大显示字符", isOn: model.binding(\.showsPreview) { $0.keyPreview = $1 })
            }
            Section {
                Toggle("纠正按偏的键", isOn: model.binding(\.corrects) { $0.correctsTouch = $1 })
                if model.settings.corrects {
                    NavigationLink("按一遍，量手往哪边偏") { HabitsView(store: model.store) }
                }
            } footer: {
                Text("手指按偏到旁边的键上时，看整句通不通，猜出本来要按哪个。改错了，点“改法”那一行的第一个就换回照按的。打字时不记录手指按在哪里。")
            }
        }
        .navigationTitle("按键")
        .navigationBarTitleDisplayMode(.inline)
    }
}

struct OfflineSettingsView: View {
    @ObservedObject var model: SettingsModel

    var body: some View {
        let on = model.settings.convertsOnPhone
        Form {
            Section {
                Toggle("手机自己转换", isOn: model.binding(\.convertsOnPhone) { $0.onPhone = $1 })
            } footer: {
                Text(on
                    ? "键盘弹出来先用手机自己的，马上能打，连上电脑就换过去。学到的词连上以后交给电脑，电脑上的每天取一次。"
                    : "只用电脑转换，没连上就打不了中文。")
            }
            if on {
                Section {
                    Picker("双拼方案", selection: model.binding(\.offlineScheme) { $0.offlineScheme = $1 }) {
                        Text("和电脑一样").tag(String?.none)
                        ForEach(schemes, id: \.id) { Text($0.name).tag(String?.some($0.id)) }
                    }
                } footer: {
                    Text("只在手机自己转换时用。连着电脑时，照电脑上设置页里选的。")
                }
                Section("键盘右上角的点") {
                    dot(.green, "电脑在转换")
                    dot(.purple, "手机自己在转换，点一下重连电脑")
                }
            }
        }
        .navigationTitle("连不上电脑时")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func dot(_ color: Color, _ text: String) -> some View {
        HStack(spacing: 12) {
            Circle().fill(color).frame(width: 9, height: 9).accessibilityHidden(true)
            Text(text)
        }
    }

    /// 选过的自定义方案，电脑上后来删了也列着，免得选项里没有它；这时照默认的转
    private var schemes: [(id: String, name: String)] {
        let all = ComputerConfig.choices(model.computerConfig)
        return model.settings.offlineScheme == "custom" && !all.contains { $0.id == "custom" } ? all + [(id: "custom", name: "自定义（电脑上没有了）")] : all
    }
}

struct DeviceNameView: View {
    @ObservedObject var model: SettingsModel
    @State private var name: String

    init(model: SettingsModel) {
        self.model = model
        _name = State(initialValue: model.deviceName)
    }

    var body: some View {
        Form {
            Section {
                TextField(UIDevice.current.name, text: $name)
                    .submitLabel(.done)
                    .onChange(of: name) { _, new in model.rename(new) }
            } footer: {
                Text("用电脑的键盘往这台手机上打字时，在电脑的“远程打字”网页上选这个名字。空着就用手机自己的。改了以后，键盘下次弹出来才换。")
            }
        }
        .navigationTitle("这台手机的名字")
        .navigationBarTitleDisplayMode(.inline)
    }
}
