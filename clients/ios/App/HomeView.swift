// 首页：选连哪台电脑、怎么打开键盘、去测试页。

import RemoteImeMobile
import SwiftUI

struct HomeView: View {
    let store: SharedStore
    @StateObject private var computers: Computers
    @State private var keyPreview: Bool
    @State private var corrects: Bool
    @State private var inline: Bool
    @State private var onPhone: Bool
    /// 空的是和电脑一样
    @State private var offlineScheme: String
    @State private var computerConfig: ComputerConfig?
    @Environment(\.scenePhase) private var phase
    @State private var deviceName: String
    @State private var form: ComputerForm?
    @State private var renaming: Computer?
    @State private var newName = ""
    @State private var deleting: Computer?

    init(store: SharedStore, computers: @autoclosure @escaping () -> Computers) {
        self.store = store
        let s = store.settings
        _keyPreview = State(initialValue: s.keyPreview ?? true)
        _corrects = State(initialValue: s.corrects)
        _inline = State(initialValue: s.inline)
        _onPhone = State(initialValue: s.convertsOnPhone)
        _offlineScheme = State(initialValue: s.offlineScheme ?? "")
        _computerConfig = State(initialValue: ComputerConfig(store.computerConfig))
        _deviceName = State(initialValue: s.deviceName.isEmpty ? UIDevice.current.name : s.deviceName)
        _computers = StateObject(wrappedValue: computers())
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    ForEach(computers.list) { row($0) }
                    if !computers.isFull {
                        Button { form = ComputerForm(computers) } label: { Label("添加电脑", systemImage: "plus") }
                    }
                } header: {
                    Text("电脑")
                } footer: {
                    if computers.isFull {
                        Text("最多记 \(ServerSettings.maxComputers) 台。要加别的，先删掉一台。")
                    } else if computers.list.isEmpty {
                        Text("先在电脑上用 pnpm server --remote 启动服务端。")
                    } else {
                        Text("点一台就切过去，键盘跟着换。")
                    }
                }
                Section {
                    Toggle("手机自己转换", isOn: $onPhone)
                        .onChange(of: onPhone) { _, new in store.change { $0.onPhone = new } }
                    if onPhone {
                        Picker("双拼方案", selection: $offlineScheme) {
                            Text("和电脑一样").tag("")
                            ForEach(schemes, id: \.id) { Text($0.name).tag($0.id) }
                        }
                        .onChange(of: offlineScheme) { _, new in store.change { $0.offlineScheme = new.isEmpty ? nil : new } }
                    }
                } header: {
                    Text("连不上电脑时")
                } footer: {
                    Text(onPhone
                        ? "键盘弹出来先用手机自己的，马上能打，连上电脑就换过去；右上角的点，紫色是手机自己，绿色是电脑。学到的词连上以后交给电脑，电脑上的每天取一次。整句小模型是 VimeML（GPL-3.0）。"
                        : "只用电脑转换，没连上就打不了中文。")
                }
                Section {
                    Text("1. 设置 > 通用 > 键盘 > 键盘 > 添加新键盘，选 remote-ime")
                    Text("2. 再点进 remote-ime，打开“允许完全访问”。不打开，键盘不能联网，打不了中文")
                    Button("打开设置") { UIApplication.shared.open(URL(string: UIApplication.openSettingsURLString)!) }
                } header: {
                    Text("打开键盘")
                } footer: {
                    Text("系统会提醒“完全访问”能让键盘把打的字传出去。remote-ime 只传给上面打勾的那台电脑，不记录打过的字，只记学到的词。")
                }
                Section {
                    Picker("显示在", selection: $inline) {
                        Text("输入框里").tag(true)
                        Text("键盘上方").tag(false)
                    }
                    .onChange(of: inline) { _, new in store.change { $0.inlineSegment = new } }
                } header: {
                    Text("没上屏的字")
                } footer: {
                    Text("在输入框里，键盘矮一行，改前面的词要按住空格挪光标过去。在键盘上方，可以直接点那个词。用电脑的键盘打字时总是在键盘上方。")
                }
                Section {
                    Toggle("按着时放大显示字符", isOn: $keyPreview)
                        .onChange(of: keyPreview) { _, new in store.change { $0.keyPreview = new } }
                    Toggle("纠正按偏的键", isOn: $corrects)
                        .onChange(of: corrects) { _, new in store.change { $0.correctsTouch = new } }
                    if corrects { NavigationLink("按一遍，量手往哪边偏") { HabitsView(store: store) } }
                } header: {
                    Text("按键")
                } footer: {
                    Text("手指按偏到旁边的键上时，看整句通不通，猜出本来要按哪个。改错了，点“改法”那一行的第一个就换回照按的。打字时不记录手指按在哪里。")
                }
                Section {
                    TextField("这台手机的名字", text: $deviceName)
                        // 不告诉键盘：不然每打一个字它就重连一次。它下次弹出来自己会读
                        .onChange(of: deviceName) { _, new in
                            var s = store.settings
                            s.deviceName = new
                            try? store.save(s)
                        }
                } header: {
                    Text("这台手机的名字")
                } footer: {
                    Text("用电脑的键盘往这台手机上打字时，在电脑的“远程打字”网页上选这个名字。改了以后，键盘下次弹出来才换。")
                }
                Section { NavigationLink("测试页") { TestView(store: store) } }
            }
            .navigationTitle("remote-ime")
            .onChange(of: phase) { _, new in if new == .active { computerConfig = ComputerConfig(store.computerConfig) } }
        }
        .sheet(item: $form) { ComputerFormView(form: $0) }
        .alert("改名字", isPresented: shown($renaming), presenting: renaming) { computer in
            TextField("电脑的名字", text: $newName)
            Button("取消", role: .cancel) {}
            Button("确认") { computers.rename(computer.id, newName) }
        } message: { _ in
            Text("空着就用电脑自己的名字，下次连上时填上。")
        }
        .alert("删除“\(deleting?.title ?? "")”？", isPresented: shown($deleting), presenting: deleting) { computer in
            Button("取消", role: .cancel) {}
            Button("确认", role: .destructive) { withAnimation { computers.delete(computer.id) } }
        } message: { _ in
            Text("地址和密码一起删掉。以后要用，得重新填一遍、核对指纹。")
        }
    }

    /// 选过的自定义方案，电脑上后来删了也列着，免得选项里没有它；这时照默认的转
    private var schemes: [(id: String, name: String)] {
        let all = ComputerConfig.choices(computerConfig)
        return offlineScheme == "custom" && !all.contains { $0.id == "custom" } ? all + [(id: "custom", name: "自定义（电脑上没有了）")] : all
    }

    private func row(_ computer: Computer) -> some View {
        let isCurrent = computer.id == computers.current
        return HStack(spacing: 12) {
            Button { computers.select(computer.id) } label: {
                HStack(spacing: 12) {
                    Image(systemName: "checkmark").fontWeight(.semibold).foregroundStyle(.tint).opacity(isCurrent ? 1 : 0)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(computer.title).foregroundStyle(Color.primary)
                        Text(computer.address).font(.footnote).foregroundStyle(Color.secondary)
                        if isCurrent { StatusView(status: computers.status).font(.footnote) }
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .accessibilityAddTraits(isCurrent ? .isSelected : [])
            Menu {
                Button("改名字", systemImage: "pencil") { rename(computer) }
                Button("改地址和密码", systemImage: "network") { form = ComputerForm(computers, editing: computer) }
                Button("删除", systemImage: "trash", role: .destructive) { deleting = computer }
            } label: {
                Image(systemName: "info.circle").font(.title3).frame(width: 36, height: 36).contentShape(Rectangle())
            }
            .accessibilityLabel("管理 \(computer.title)")
        }
        // 一行里有两个能点的，不加这个，点哪里都算两个一起点
        .buttonStyle(.borderless)
        .swipeActions(allowsFullSwipe: false) {
            // 不写 role: .destructive：写了，还没确认这一行就先滑走了
            Button("删除") { deleting = computer }.tint(.red)
        }
    }

    private func rename(_ computer: Computer) {
        newName = computer.name
        renaming = computer
    }

    private func shown<T>(_ item: Binding<T?>) -> Binding<Bool> {
        Binding { item.wrappedValue != nil } set: { if !$0 { item.wrappedValue = nil } }
    }
}

/// 现在用的那台连得怎么样。
private struct StatusView: View {
    let status: Computers.Status

    var body: some View {
        switch status {
        case .unknown: EmptyView()
        case .working: Text("正在连…").foregroundStyle(Color.secondary)
        case let .connected(ms): Text("连上了，用了 \(Int(ms.rounded())) 毫秒").foregroundStyle(.green)
        case let .failed(why): Text(why).foregroundStyle(.red)
        }
    }
}

/// 添加一台，或者改地址和密码：连上了才存，自己关掉。
private struct ComputerFormView: View {
    @ObservedObject var form: ComputerForm
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("地址，如 192.168.1.5", text: $form.address)
                        .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                    SecureField("服务端密码", text: $form.password)
                } footer: {
                    Text("电脑上用 pnpm server --remote 启动，终端里和设置页“高级”里写着地址。第一次连接会问能不能访问本地网络，要允许。")
                }
                .disabled(isBusy)
                if form.step != .editing { Section { step } }
            }
            .navigationTitle(form.editing.map { "改“\($0.title)”" } ?? "添加电脑")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { close() } }
                ToolbarItem(placement: .confirmationAction) { Button("连接") { form.connect() }.disabled(isBusy) }
            }
        }
        .onChange(of: form.step) { _, step in if step == .done { close() } }
        .onDisappear { form.cancel() }
    }

    /// 先清空密码框再关：不然系统会问要不要存到“密码”App，我们自己已经存在钥匙串了
    private func close() {
        form.password = ""
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { dismiss() }
    }

    /// 正在连、等着核对指纹时不让改：核对的要是刚才填的那个地址
    private var isBusy: Bool { if case .confirm = form.step { return true } else { return form.isWorking } }

    @ViewBuilder private var step: some View {
        switch form.step {
        case .editing, .done: EmptyView()
        case let .working(what):
            HStack { ProgressView(); Text(what) }
        case let .confirm(fingerprint, changed):
            VStack(alignment: .leading, spacing: 10) {
                if changed {
                    Text("证书和这台电脑以前的不一样。你没有换过证书、也没有换电脑的话，不要继续。").foregroundStyle(.red)
                }
                Text("和电脑上设置页“高级”里的证书指纹对一下，每一组都要一样：")
                VStack(alignment: .leading) {
                    ForEach(Fingerprint.lines(fingerprint), id: \.self) { Text($0) }
                }
                .font(.system(.footnote, design: .monospaced))
                HStack {
                    Button("一样") { form.accept() }.buttonStyle(.borderedProminent)
                    Button("不一样", role: .destructive) { form.reject() }.buttonStyle(.bordered)
                }
            }
        case let .failed(why):
            Label(why, systemImage: "xmark.circle").foregroundStyle(.red)
        }
    }
}
