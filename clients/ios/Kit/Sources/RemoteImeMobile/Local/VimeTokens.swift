// VimeML 的分词：SentencePiece 的 Unigram，挑总分最高的切法；字表里没有的字拆成 UTF-8 字节。

import Foundation

struct VimeTokens {
    static let bos: Int32 = 2, eos: Int32 = 3
    private let ids: [String: Int32]
    private let scores: [Float]
    private let bytes: [Int32]
    private let longest: Int
    private let unknown: Float

    init(_ data: Data) throws {
        struct File: Decodable { let texts: [String], scores: [Float], types: [Int] }
        let f = try JSONDecoder().decode(File.self, from: data)
        var ids: [String: Int32] = [:], longest = 1, lowest = Float.infinity, bytes = [Int32](repeating: 1, count: 256)
        for (i, text) in f.texts.enumerated() {
            switch f.types[i] {
            case 1:
                ids[text] = Int32(i)
                longest = max(longest, text.unicodeScalars.count)
                lowest = min(lowest, f.scores[i])
            case 6: // <0xE4>
                bytes[Int(text.dropFirst(3).dropLast(), radix: 16)!] = Int32(i)
            default: break
            }
        }
        (self.ids, self.scores, self.bytes, self.longest, unknown) = (ids, f.scores, bytes, longest, lowest - 10)
    }

    func encode(_ text: String) -> [Int32] {
        // 它用 ▁ 代表空格
        let chars = text.unicodeScalars.map { $0 == " " ? "\u{2581}" as Unicode.Scalar : $0 }
        guard !chars.isEmpty else { return [] }
        var best = [Float](repeating: -.infinity, count: chars.count + 1), from = [(at: Int, id: Int32)](repeating: (0, -1), count: chars.count + 1)
        best[0] = 0
        for i in 0..<chars.count {
            var piece = String.UnicodeScalarView(), single = false
            for j in i..<min(chars.count, i + longest) {
                piece.append(chars[j])
                guard let id = ids[String(piece)] else { continue }
                if j == i { single = true }
                let s = best[i] + scores[Int(id)]
                if s > best[j + 1] { (best[j + 1], from[j + 1]) = (s, (i, id)) }
            }
            if !single, best[i] + unknown > best[i + 1] { (best[i + 1], from[i + 1]) = (best[i] + unknown, (i, -1)) }
        }
        var out: [[Int32]] = [], i = chars.count
        while i > 0 {
            let f = from[i]
            out.append(f.id >= 0 ? [f.id] : String(chars[f.at]).utf8.map { bytes[Int($0)] })
            i = f.at
        }
        return out.reversed().flatMap { $0 }
    }
}
