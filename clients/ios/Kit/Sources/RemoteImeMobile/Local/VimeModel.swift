// VimeML（GPL-3.0，https://huggingface.co/Voltline/vimeml-tiny-zh-v1）：接在上文后面，几种转法各有多顺。
//
// 上文和转法合起来分词，所以接头的地方可能和单独的上文分得不一样：从第一个不一样的词算起，再减掉上文那几个词的分，
// 这样不同批次的分数能放在一起比。上文里的每一行各自是一句（BOS 一行 EOS），和它训练时一样。

import Foundation

final class VimeModel {
    /// 上文最多几个词；上文和转法合起来不能超过 128
    static let contextTokens = 80
    private let tokens: VimeTokens
    private let net: VimeNet

    init(weights: URL, vocab: URL) throws {
        tokens = try VimeTokens(Data(contentsOf: vocab))
        net = try VimeNet(weights: weights)
    }

    /// 上文分成：前面几行的词、最后一行的文字
    private func split(_ context: String) -> (before: [Int32], line: String, lineTokens: [Int32]) {
        var lines = context.components(separatedBy: "\n")
        var line = String(lines.removeLast().suffix(90)), mine = tokens.encode(line)
        while mine.count > VimeModel.contextTokens - 1 {
            line = String(line.dropFirst(10))
            mine = tokens.encode(line)
        }
        let before = lines.filter { !$0.isEmpty }.flatMap { [VimeTokens.bos] + tokens.encode($0) + [VimeTokens.eos] }
        return (before.suffix(VimeModel.contextTokens - 1 - mine.count) + [VimeTokens.bos], line, mine)
    }

    /// 总概率的自然对数，和 texts 一一对应；有一种太长时是 nil。texts 是空的就只把上文算好。
    func scores(_ context: String, _ texts: [String]) -> [Double]? {
        let c = split(context)
        net.read(c.before + c.lineTokens)
        return net.scores(texts.map { c.before + tokens.encode(c.line + $0) })
    }
}
