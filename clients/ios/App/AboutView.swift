// “关于”和“隐私”：版本、源代码、测试页，和打进 App 的别人的数据、代码（App/credits.json）。

import RemoteImeMobile
import SwiftUI

enum AppInfo {
    static let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
    static let source = "https://github.com/Lenic/remote-ime"
}

struct AboutView: View {
    let store: SharedStore

    var body: some View {
        Form {
            Section {
                VStack(spacing: 8) {
                    Logo(size: 84)
                    Text("remote-ime").font(.title2.bold())
                    Text("双拼整句输入法").foregroundStyle(.secondary)
                    Text("版本 \(AppInfo.version)").font(.footnote).foregroundStyle(.secondary).textSelection(.enabled)
                }
                .frame(maxWidth: .infinity)
                .listRowBackground(Color.clear)
            }
            Section {
                WebLink("使用说明", "\(AppInfo.source)/blob/main/clients/ios/README.md#2-怎么打字")
                WebLink("更新记录", "\(AppInfo.source)/blob/main/CHANGELOG.md")
                WebLink("反馈问题", "\(AppInfo.source)/issues")
            }
            Section {
                WebLink("源代码", AppInfo.source)
                NavigationLink("开源许可") { CreditsView() }
            } footer: {
                Text("remote-ime 自己的代码以 MIT 协议发布。词库、模型和用到的库来自别人，照各自的许可证，列在“开源许可”里。")
            }
            Section {
                NavigationLink("测试页") { TestView(store: store) }
            } footer: {
                Text("量连接、按键快慢和内存，出了问题时看。\n\n© 2026 Lenic")
            }
        }
        .navigationTitle("关于")
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// 用浏览器打开的一行。
private struct WebLink: View {
    private let title: String, url: URL?

    init(_ title: String, _ url: String) { self.init(title, URL(string: url)) }
    init(_ title: String, _ url: URL?) { (self.title, self.url) = (title, url) }

    var body: some View {
        if let url = url {
            Link(destination: url) {
                HStack {
                    Text(title).foregroundStyle(Color.primary)
                    Spacer()
                    Image(systemName: "arrow.up.right").font(.footnote.weight(.semibold)).foregroundStyle(Color(.tertiaryLabel)).accessibilityHidden(true)
                }
            }
        }
    }
}

struct CreditsView: View {
    private let credits = Bundle.main.url(forResource: "credits", withExtension: "json")
        .flatMap { try? Credit.load(Data(contentsOf: $0)) } ?? []

    var body: some View {
        Form {
            section("词库和模型", .data)
            section("代码", .code)
        }
        .navigationTitle("开源许可")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func section(_ title: String, _ kind: Credit.Kind) -> some View {
        Section(title) {
            ForEach(credits.filter { $0.kind == kind }) { credit in
                NavigationLink { CreditView(credit: credit) } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(credit.name)
                        Text("\(credit.use)\n\(credit.license)").font(.footnote).foregroundStyle(.secondary)
                    }
                }
            }
        }
    }
}

private struct CreditView: View {
    let credit: Credit

    var body: some View {
        Form {
            Section {
                LabeledContent("作者", value: credit.author)
                LabeledContent("用在", value: credit.use)
                LabeledContent("许可证", value: credit.license)
            }
            if let changes = credit.changes { Section("我们改了什么") { Text(changes) } }
            if let sources = credit.sources {
                Section("训练数据来自") {
                    ForEach(sources, id: \.self) { source in
                        VStack(alignment: .leading, spacing: 4) {
                            WebLink(source.name, source.url)
                            Text(source.note).font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                }
            }
            Section {
                WebLink("主页", credit.url)
                WebLink("许可证网页", credit.licenseURL)
                if let text = Credit.licenseText(credit.id) {
                    NavigationLink("许可证全文") { LicenseTextView(text: text) }
                }
            }
        }
        .navigationTitle(credit.name)
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct LicenseTextView: View {
    private let paragraphs: [String]

    /// 原文一行八十个字符，手机上放不下，会断得很碎：一段里的换行改成空格，字不动
    init(text: String) {
        paragraphs = text.replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "(?<=[^\n]{50})\n *(?=[A-Za-z(\"])", with: " ", options: .regularExpression)
            .components(separatedBy: "\n\n")
    }

    var body: some View {
        ScrollView {
            // 一段一段地画：GPL 有七百行，一整块会卡
            LazyVStack(alignment: .leading, spacing: 10) {
                ForEach(Array(paragraphs.enumerated()), id: \.offset) { Text($0.element) }
            }
            .font(.footnote)
            .textSelection(.enabled)
            .padding()
        }
        .navigationTitle("许可证全文")
        .navigationBarTitleDisplayMode(.inline)
    }
}

struct PrivacyView: View {
    var body: some View {
        Form {
            Section("打的字去哪") {
                Text("按键只发给你选的那台电脑，由它转成汉字。连接是加密的，只认你核对过指纹的证书。")
                Text("没连电脑时，全在手机上转换。除了你选的电脑，不连别的地方。")
                Text("打过的字不存，也不写日志。没有统计，没有广告。")
            }
            Section("存在手机上的") {
                Text("学到的词，用来越打越准。连上电脑以后和那台电脑互相同步。")
                Text("电脑的名字、地址和证书指纹。密码在系统的钥匙串里，不进备份。")
                Text("“按一遍”量出来的每个键平均偏多少，不传给电脑。")
            }
        }
        .navigationTitle("隐私")
        .navigationBarTitleDisplayMode(.inline)
    }
}
