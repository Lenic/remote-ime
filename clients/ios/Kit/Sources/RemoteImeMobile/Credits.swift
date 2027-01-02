// App 里“开源许可”列的：打进 App 和键盘的别人的数据和代码。清单是 App/credits.json，手写的；
// 许可证全文由 Engine/build.mjs 放进 App/Local/license-<id>.txt，打进去的包没有列在清单里，那个脚本会报错。

import Foundation

public struct Credit: Decodable, Identifiable, Hashable, Sendable {
    public enum Kind: String, Decodable, Sendable { case data, code }

    /// 它自己也要署名的来源，比如模型的训练数据
    public struct Source: Decodable, Hashable, Sendable {
        public let name: String
        public let note: String
        public let url: URL
    }

    public let id: String
    public let kind: Kind
    public let name: String
    public let author: String
    /// 用在哪
    public let use: String
    /// 我们改了什么；nil 是没改
    public let changes: String?
    public let url: URL
    public let license: String
    public let licenseURL: URL
    public let sources: [Source]?

    public static func load(_ data: Data) throws -> [Credit] { try JSONDecoder().decode([Credit].self, from: data) }

    /// 许可证全文；没跑过 Engine/build.mjs 就没有
    public static func licenseText(_ id: String, _ bundle: Bundle = .main) -> String? {
        bundle.url(forResource: "license-\(id)", withExtension: "txt").flatMap { try? String(contentsOf: $0, encoding: .utf8) }
    }
}
