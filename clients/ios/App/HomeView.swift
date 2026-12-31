// 首页：连接电脑、怎么打开键盘、去测试页。

import RemoteImeMobile
import SwiftUI

struct HomeView: View {
    let store: SharedStore
    @StateObject private var setup: ServerSetup
    @State private var keyPreview: Bool

    init(store: SharedStore, setup: @autoclosure @escaping () -> ServerSetup) {
        self.store = store
        _keyPreview = State(initialValue: store.settings.keyPreview ?? true)
        _setup = StateObject(wrappedValue: setup())
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("地址，如 192.168.1.5", text: $setup.address)
                        .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                    SecureField("服务端密码", text: $setup.password)
                    TextField("这台手机的名字", text: $setup.deviceName)
                    Button("连接") { setup.connect() }.disabled(isWorking)
                    StepView(setup: setup)
                } header: {
                    Text("电脑上的服务端")
                } footer: {
                    Text("电脑上用 pnpm server --remote 启动，终端里和设置页“高级”里写着地址。第一次连接会问能不能访问本地网络，要允许。")
                }
                Section {
                    Text("1. 设置 > 通用 > 键盘 > 键盘 > 添加新键盘，选 remote-ime")
                    Text("2. 再点进 remote-ime，打开“允许完全访问”。不打开，键盘不能联网，打不了中文")
                    Button("打开设置") { UIApplication.shared.open(URL(string: UIApplication.openSettingsURLString)!) }
                } header: {
                    Text("打开键盘")
                } footer: {
                    Text("系统会提醒“完全访问”能让键盘把打的字传出去。remote-ime 只传给你上面填的这台电脑，不记录打过的字。")
                }
                Section("按键") {
                    Toggle("按着时放大显示字符", isOn: $keyPreview)
                        .onChange(of: keyPreview) { _, new in store.change { $0.keyPreview = new } }
                }
                Section { NavigationLink("测试页") { TestView(store: store) } }
            }
            .navigationTitle("remote-ime")
        }
    }

    private var isWorking: Bool { if case .working = setup.step { return true } else { return false } }
}

/// 连到哪一步了；要核对指纹时在这里核对。
private struct StepView: View {
    @ObservedObject var setup: ServerSetup

    var body: some View {
        switch setup.step {
        case .editing:
            if setup.fingerprint != nil { Label("核对过证书", systemImage: "checkmark.seal").foregroundStyle(.secondary) }
        case let .working(what):
            HStack { ProgressView(); Text(what) }
        case let .confirm(fingerprint, changed):
            VStack(alignment: .leading, spacing: 10) {
                if changed {
                    Text("证书和以前认过的不一样。你没有换过证书的话，不要继续。").foregroundStyle(.red)
                }
                Text("和电脑上设置页“高级”里的证书指纹对一下，每一组都要一样：")
                VStack(alignment: .leading) {
                    ForEach(Fingerprint.lines(fingerprint), id: \.self) { Text($0) }
                }
                .font(.system(.footnote, design: .monospaced))
                HStack {
                    Button("一样") { setup.accept() }.buttonStyle(.borderedProminent)
                    Button("不一样", role: .destructive) { setup.reject() }.buttonStyle(.bordered)
                }
            }
        case let .failed(why):
            Label(why, systemImage: "xmark.circle").foregroundStyle(.red)
        case let .connected(ms):
            Label("连上了，用了 \(Int(ms.rounded())) 毫秒", systemImage: "checkmark.circle").foregroundStyle(.green)
        }
    }
}
