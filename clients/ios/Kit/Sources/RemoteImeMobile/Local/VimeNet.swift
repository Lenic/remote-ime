// VimeML 的计算，用 Accelerate 直接算：几种转法的开头大多一样，每个词算过一次就存着，按一个键只算新的几个。
// 做法和服务端的 rerank/char-lm.ts 一样。结构照它公开的说明：RMSNorm、SwiGLU、学习式位置、输入输出共用词表。
//
// 存放的位置（slot）：0..<上文长度 是上文，后面是各种转法分叉出来的词。一个词看得到上文的前 head 个，加上自己这一支的。

import Accelerate
import Foundation

final class VimeNet {
    static let positions = 128
    private static let layers = 9, heads = 6, each = 64, width = 384, wide = 960, vocab = 12288
    private static let context = 96, slots = context + 512

    /// 权重文件映射进内存：只读的页系统随时能收回，不算键盘占的
    private let file: Data
    /// 压成 INT8 的矩阵：每 32 个数共用一个比例。算到它时才展开成浮点数，用完就盖掉，不占 80 MB
    private struct Matrix {
        static let block = 32
        var scales: UnsafePointer<Float>, small: UnsafePointer<Int8>

        /// 从第 from 个数起展开 count 个，都是 32 的倍数
        func expand(from: Int, count: Int, to out: UnsafeMutablePointer<Float>) {
            let s = scales + from / Matrix.block
            let a = UnsafeRawPointer(small + from).assumingMemoryBound(to: SIMD32<Int8>.self)
            let o = UnsafeMutableRawPointer(out).assumingMemoryBound(to: SIMD32<Float>.self)
            for i in 0..<count / Matrix.block { o[i] = SIMD32<Float>(a[i]) * s[i] }
        }
    }
    private struct Layer { var norm1: UnsafePointer<Float>, qkv, out: Matrix, norm2: UnsafePointer<Float>, gate, up, down: Matrix }
    private let embedding, position: Matrix
    private let lastNorm: UnsafePointer<Float>
    /// 展开的放这里，放得下最大的那个（qkv）
    private let room: UnsafeMutablePointer<Float>
    private static let roomSize = 3 * width * width
    private let layer: [Layer]

    private let keys, values, hidden: UnsafeMutablePointer<Float>
    private var total = [Float](repeating: 0, count: VimeNet.slots)
    private var contextIds: [Int32] = []
    private struct Node: Hashable { var parent: Int, head: Int, id: Int32 }
    private var nodes: [Node: Int] = [:]
    private var paths: [Int: [Int]] = [:]
    private var used = VimeNet.context

    private struct Row { var id: Int32, position: Int, slot: Int, head: Int, path: [Int] }

    init(weights: URL) throws {
        file = try Data(contentsOf: weights, options: .alwaysMapped)
        let w = VimeNet.width, f = VimeNet.wide, L = VimeNet.layers
        // 先是所有的浮点数，再是所有的整数（Engine/build.mjs）
        let weights = (VimeNet.vocab + VimeNet.positions) * w + L * (4 * w * w + 3 * f * w)
        let floats = weights / Matrix.block + (2 * L + 1) * w
        guard file.count == floats * 4 + weights else { throw CocoaError(.fileReadCorruptFile) }
        let base = file.withUnsafeBytes { $0.baseAddress! }
        var p = base.assumingMemoryBound(to: Float.self), q = (base + floats * 4).assumingMemoryBound(to: Int8.self)
        func norm() -> UnsafePointer<Float> { defer { p += w }; return p }
        func matrix(_ n: Int) -> Matrix {
            defer { p += n / Matrix.block; q += n }
            return Matrix(scales: p, small: q)
        }
        embedding = matrix(VimeNet.vocab * w)
        position = matrix(VimeNet.positions * w)
        layer = (0..<L).map { _ in
            Layer(norm1: norm(), qkv: matrix(3 * w * w), out: matrix(w * w), norm2: norm(), gate: matrix(f * w), up: matrix(f * w), down: matrix(w * f))
        }
        lastNorm = norm()
        // 用到哪才真的占到哪
        func pages(_ n: Int) -> UnsafeMutablePointer<Float> { mmap(nil, n * 4, PROT_READ | PROT_WRITE, MAP_ANON | MAP_PRIVATE, -1, 0)!.bindMemory(to: Float.self, capacity: n) }
        keys = pages(VimeNet.layers * VimeNet.slots * w)
        values = pages(VimeNet.layers * VimeNet.slots * w)
        hidden = pages(VimeNet.slots * w)
        room = pages(VimeNet.roomSize)
    }

    deinit {
        munmap(keys, VimeNet.layers * VimeNet.slots * VimeNet.width * 4)
        munmap(values, VimeNet.layers * VimeNet.slots * VimeNet.width * 4)
        munmap(hidden, VimeNet.slots * VimeNet.width * 4)
        munmap(room, VimeNet.roomSize * 4)
    }

    /// 换上文：前面一样的留着。
    func read(_ ids: [Int32]) {
        guard ids != contextIds else { return }
        let same = zip(ids, contextIds).prefix { $0 == $1 }.count
        contextIds = ids
        forget()
        run((same..<ids.count).map { Row(id: ids[$0], position: $0, slot: $0, head: $0 + 1, path: []) })
    }

    private func forget() {
        nodes = [:]
        paths = [:]
        used = VimeNet.context
    }

    /// 每一句（连上文）里，上文后面那些词的概率加起来，减去上文里没用上的那几个词的。太长时是 nil。
    func scores(_ sentences: [[Int32]]) -> [Double]? {
        guard sentences.allSatisfy({ $0.count <= VimeNet.positions }) else { return nil }
        return plan(sentences) ?? { forget(); return plan(sentences) }()
    }

    /// 放不下时是 nil
    private func plan(_ sentences: [[Int32]]) -> [Double]? {
        var rows: [Row] = [], steps: [[(slot: Int, id: Int32)]] = []
        for s in sentences {
            let head = zip(s, contextIds).prefix { $0 == $1 }.count
            var at = head - 1, parent = -1, mine: [(Int, Int32)] = []
            for i in head..<max(head, s.count) {
                mine.append((at, s[i]))
                guard i + 1 < s.count else { break }
                let key = Node(parent: parent, head: head, id: s[i])
                if let slot = nodes[key] { at = slot } else {
                    guard used < VimeNet.slots else { return nil }
                    let path = (paths[parent] ?? []) + [used]
                    rows.append(Row(id: s[i], position: i, slot: used, head: head, path: path))
                    nodes[key] = used
                    paths[used] = path
                    at = used
                    used += 1
                }
                parent = at
            }
            steps.append(mine)
            // 上文末尾没用上的
            steps[steps.count - 1] += (head..<max(head, contextIds.count)).map { (-$0, contextIds[$0]) }
        }
        run(rows)
        return steps.map { $0.reduce(0) { sum, s in s.slot < 0 ? sum - log(-s.slot - 1, s.id) : sum + log(s.slot, s.id) } }
    }

    /// 存在 slot 的词后面接 id 的概率
    private func log(_ slot: Int, _ id: Int32) -> Double {
        var d: Float = 0
        embedding.expand(from: Int(id) * VimeNet.width, count: VimeNet.width, to: room)
        vDSP_dotpr(hidden + slot * VimeNet.width, 1, room, 1, &d, vDSP_Length(VimeNet.width))
        return Double(d - total[slot])
    }

    /// out = scale · a × bᵀ，a 有 n 行，b 有 m 行，每行 k 个
    private static func gemm(_ n: Int, _ m: Int, _ k: Int, _ scale: Float, _ a: UnsafePointer<Float>, _ na: Int, _ b: UnsafePointer<Float>, _ nb: Int,
                             _ out: UnsafeMutablePointer<Float>, _ no: Int) {
        cblas_sgemm(CblasRowMajor, CblasNoTrans, CblasTrans, Int32(n), Int32(m), Int32(k), scale, a, Int32(na), b, Int32(nb), 0, out, Int32(no))
    }

    private func multiply(_ x: [Float], _ w: Matrix, _ n: Int, from: Int, to: Int) -> [Float] {
        w.expand(from: 0, count: from * to, to: room)
        return [Float](unsafeUninitializedCapacity: n * to) { out, count in
            VimeNet.gemm(n, to, from, 1, x, from, room, from, out.baseAddress!, to)
            count = n * to
        }
    }

    private static func norm(_ x: [Float], _ scale: UnsafePointer<Float>, _ n: Int) -> [Float] {
        var out = x
        out.withUnsafeMutableBufferPointer { o in
            for r in 0..<n {
                let p = o.baseAddress! + r * width
                var m: Float = 0
                vDSP_measqv(p, 1, &m, vDSP_Length(width))
                var s = 1 / (m + 1e-5).squareRoot()
                vDSP_vsmul(p, 1, &s, p, 1, vDSP_Length(width))
                vDSP_vmul(p, 1, scale, 1, p, 1, vDSP_Length(width))
            }
        }
        return out
    }

    private func run(_ rows: [Row]) {
        // 一次最多这么多个，中间结果占的内存就有个上限；前面的先算，后面的看得到
        for i in stride(from: 0, to: rows.count, by: 48) { some(Array(rows[i..<min(rows.count, i + 48)])) }
    }

    private func some(_ rows: [Row]) {
        typealias N = VimeNet
        let n = rows.count, w = N.width, c = contextIds.count
        var x = [Float](repeating: 0, count: n * w)
        for (r, row) in rows.enumerated() {
            embedding.expand(from: Int(row.id) * w, count: w, to: room)
            position.expand(from: row.position * w, count: w, to: room + w)
            x.withUnsafeMutableBufferPointer { vDSP_vadd(room, 1, room + w, 1, $0.baseAddress! + r * w, 1, vDSP_Length(w)) }
        }
        var weights = [Float](repeating: 0, count: n * max(c, 1)), one = [Float](repeating: 0, count: N.positions)
        for (l, layer) in layer.enumerated() {
            let qkv = multiply(N.norm(x, layer.norm1, n), layer.qkv, n, from: w, to: 3 * w)
            let k = keys + l * N.slots * w, v = values + l * N.slots * w
            var mixed = [Float](repeating: 0, count: n * w)
            qkv.withUnsafeBufferPointer { q in
                for (r, row) in rows.enumerated() {
                    memcpy(k + row.slot * w, q.baseAddress! + (r * 3 + 1) * w, w * 4)
                    memcpy(v + row.slot * w, q.baseAddress! + (r * 3 + 2) * w, w * 4)
                }
                mixed.withUnsafeMutableBufferPointer { m in
                    for h in 0..<N.heads {
                        let o = h * N.each
                        if c > 0 { N.gemm(n, c, N.each, 0.125, q.baseAddress! + o, 3 * w, k + o, w, &weights, c) }
                        for (r, row) in rows.enumerated() {
                            let many = row.head + row.path.count, mine = q.baseAddress! + r * 3 * w + o
                            weights.withUnsafeBufferPointer { a in for i in 0..<row.head { one[i] = a[r * c + i] } }
                            for (i, slot) in row.path.enumerated() {
                                var d: Float = 0
                                vDSP_dotpr(mine, 1, k + slot * w + o, 1, &d, vDSP_Length(N.each))
                                one[row.head + i] = d * 0.125
                            }
                            N.softmax(&one, many)
                            let to = m.baseAddress! + r * w + o
                            cblas_sgemv(CblasRowMajor, CblasTrans, Int32(row.head), Int32(N.each), 1, v + o, Int32(w), one, 1, 0, to, 1)
                            for (i, slot) in row.path.enumerated() { cblas_saxpy(Int32(N.each), one[row.head + i], v + slot * w + o, 1, to, 1) }
                        }
                    }
                }
            }
            vDSP_vadd(x, 1, multiply(mixed, layer.out, n, from: w, to: w), 1, &x, 1, vDSP_Length(n * w))
            let y = N.norm(x, layer.norm2, n)
            var gate = multiply(y, layer.gate, n, from: w, to: N.wide)
            let up = multiply(y, layer.up, n, from: w, to: N.wide)
            // silu(g) = g / (1 + e^-g)
            var size = Int32(gate.count), e = vDSP.negative(gate)
            vvexpf(&e, e, &size)
            vDSP.add(1, e, result: &e)
            vDSP.divide(gate, e, result: &gate)
            vDSP.multiply(gate, up, result: &gate)
            vDSP_vadd(x, 1, multiply(gate, layer.down, n, from: N.wide, to: w), 1, &x, 1, vDSP_Length(n * w))
        }
        let last = N.norm(x, lastNorm, n)
        // 后面接整个词表里每个词的分，只为了算总和。词表一次展开一段
        var all = [Float](repeating: 0, count: n * N.vocab)
        all.withUnsafeMutableBufferPointer { a in
            let some = 1024
            for from in stride(from: 0, to: N.vocab, by: some) {
                embedding.expand(from: from * w, count: some * w, to: room)
                N.gemm(n, some, w, 1, last, w, room, w, a.baseAddress! + from, N.vocab)
            }
            for (r, row) in rows.enumerated() {
                let p = a.baseAddress! + r * N.vocab
                var top: Float = 0, sum: Float = 0, size = Int32(N.vocab)
                vDSP_maxv(p, 1, &top, vDSP_Length(N.vocab))
                var minus = -top
                vDSP_vsadd(p, 1, &minus, p, 1, vDSP_Length(N.vocab))
                vvexpf(p, p, &size)
                vDSP_sve(p, 1, &sum, vDSP_Length(N.vocab))
                total[row.slot] = top + Foundation.log(sum)
            }
        }
        last.withUnsafeBufferPointer { p in for (r, row) in rows.enumerated() { memcpy(hidden + row.slot * w, p.baseAddress! + r * w, w * 4) } }
    }

    private static func softmax(_ a: inout [Float], _ n: Int) {
        a.withUnsafeMutableBufferPointer { b in
            let p = b.baseAddress!, len = vDSP_Length(n)
            var top: Float = 0, sum: Float = 0, size = Int32(n)
            vDSP_maxv(p, 1, &top, len)
            top = -top
            vDSP_vsadd(p, 1, &top, p, 1, len)
            vvexpf(p, p, &size)
            vDSP_sve(p, 1, &sum, len)
            vDSP_vsdiv(p, 1, &sum, p, 1, len)
        }
    }
}
