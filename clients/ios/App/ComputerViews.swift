// 首页的“电脑”一节：列出连过的，点一台就切过去，添加、改名字、删除；和添加用的表单。

import RemoteImeMobile
import SwiftUI

/// “电脑”一节里点出来的：表单、改名字、删除。
final class ComputerPrompts: ObservableObject {
    @Published var form: ComputerForm?
    @Published var renaming: Computer?
    @Published var newName = ""
    @Published var deleting: Computer?
}

struct ComputersSection: View {
    @ObservedObject var computers: Computers
    let prompts: ComputerPrompts

    var body: some View {
        Section {
            ForEach(computers.list) { row($0) }
            if !computers.isFull {
                Button { prompts.form = ComputerForm(computers) } label: { Label("添加电脑", systemImage: "plus") }
            }
        } header: {
            Text("电脑")
        } footer: {
            if computers.isFull {
                Text("最多记 \(ServerSettings.maxComputers) 台。要加别的，先删掉一台。")
            } else if computers.list.isEmpty {
                Text("连上自己的电脑，转得更准，学过的词也一起用。先在电脑上用 pnpm server --remote 启动服务端。")
            } else {
                Text("点一台就切过去，键盘跟着换。")
            }
        }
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
                        if isCurrent { ComputerStatusView(status: computers.status).font(.footnote) }
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .accessibilityAddTraits(isCurrent ? .isSelected : [])
            Menu {
                Button("改名字", systemImage: "pencil") { rename(computer) }
                Button("改地址和密码", systemImage: "network") { prompts.form = ComputerForm(computers, editing: computer) }
                Button("删除", systemImage: "trash", role: .destructive) { prompts.deleting = computer }
            } label: {
                Image(systemName: "info.circle").font(.title3).frame(width: 36, height: 36).contentShape(Rectangle())
            }
            .accessibilityLabel("管理 \(computer.title)")
        }
        // 一行里有两个能点的，不加这个，点哪里都算两个一起点
        .buttonStyle(.borderless)
        .swipeActions(allowsFullSwipe: false) {
            // 不写 role: .destructive：写了，还没确认这一行就先滑走了
            Button("删除") { prompts.deleting = computer }.tint(.red)
        }
    }

    private func rename(_ computer: Computer) {
        prompts.newName = computer.name
        prompts.renaming = computer
    }
}

/// 要挂在整页上：挂在 Section 上，每一行都会弹一次。
struct ComputerDialogs: ViewModifier {
    let computers: Computers
    @ObservedObject var prompts: ComputerPrompts

    func body(content: Content) -> some View {
        content
            .sheet(item: $prompts.form) { ComputerFormView(form: $0) }
            .alert("改名字", isPresented: shown($prompts.renaming), presenting: prompts.renaming) { computer in
                TextField("电脑的名字", text: $prompts.newName)
                Button("取消", role: .cancel) {}
                Button("确认") { computers.rename(computer.id, prompts.newName) }
            } message: { _ in
                Text("空着就用电脑自己的名字，下次连上时填上。")
            }
            .alert("删除“\(prompts.deleting?.title ?? "")”？", isPresented: shown($prompts.deleting), presenting: prompts.deleting) { computer in
                Button("取消", role: .cancel) {}
                Button("确认", role: .destructive) { withAnimation { computers.delete(computer.id) } }
            } message: { _ in
                Text("地址和密码一起删掉。以后要用，得重新填一遍、核对指纹。")
            }
    }

    private func shown<T>(_ item: Binding<T?>) -> Binding<Bool> {
        Binding { item.wrappedValue != nil } set: { if !$0 { item.wrappedValue = nil } }
    }
}

/// 现在用的那台连得怎么样。
struct ComputerStatusView: View {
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
struct ComputerFormView: View {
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
