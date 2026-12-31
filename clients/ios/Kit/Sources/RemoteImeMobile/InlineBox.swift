// 内嵌时往输入框里放字：没上屏的带着标记，上屏就是把标记去掉。普通模式时没有带标记的字，照原样转给输入框。
// 下面说的都在模拟器里试过，试了哪些版本和哪些框见 docs/architecture.md 1.4 第 36 条。
//
// 带标记的字里有给人看的符号：括着锁定的词的 ‹›、词之间的分隔符。上屏、收起键盘时先换成干净的，再去掉标记。
// 没上屏就点了别的框、点了 App 自己的“发送”，系统当场把字留下，来不及换，符号也跟着留下。
//
// 一轮里只改一次：同一轮里连着改标记、去标记、插字，输入框会先插字，再只做最后一次改标记，前面上屏的那几个字就没了。
// 所以动了标记以后，后面的都等到下一轮，按顺序来。
//
// 点一下输入框，带标记的字会整个消失，系统也不告诉键盘。每次放的都是整段，所以再按一个键就全部回来，不丢也不重复。

import Foundation
import RemoteImeCore

/// 光标在哪：前后的字、哪一个框。前后的字里不算带标记的。
public struct Place: Equatable, Sendable {
    /// 读不到是 nil，光标前没有字也是 nil
    public var before: String?
    public var after: String?
    /// 框里有没有字，带标记的也算
    public var hasText: Bool
    /// 系统给每个框的编号，不一定有
    public var box: UUID?

    public init(before: String?, after: String? = nil, hasText: Bool, box: UUID? = nil) {
        (self.before, self.after, self.hasText, self.box) = (before, after, hasText, box)
    }

    /// 空的框知道前面什么都没有，和读不到不一样
    var context: String? { before ?? (hasText ? nil : "") }
}

final class InlineBox {
    weak var document: TextDocument?
    private let scheduler: Scheduler
    /// 输入框里带标记的，和光标在里面的位置
    private(set) var marked = ""
    private var cursor = 0
    /// 开始放带标记的字时光标在哪
    private var place: Place?

    private enum Write {
        case mark(String, Int)
        case commit(String)
        case insert(String)
        case delete
        case move(Int)
    }

    private var queue: [Write] = []
    /// 这一轮已经动过标记了，后面的要等下一轮
    private var used = false

    init(scheduler: Scheduler) { self.scheduler = scheduler }

    /// 光标前面、不算没上屏的字；排着还没放进去的也算上。
    var before: String? {
        queue.reduce(document?.place.context) { text, write in
            switch write {
            case .mark: return text
            case let .commit(s), let .insert(s): return text.map { $0 + s }
            case .delete: return text.map { String($0.dropLast()) }
            case .move: return nil
            }
        }
    }

    /// 没上屏的字现在是这些；空的就是没有了。
    func mark(_ text: String, cursor: Int) {
        if case .mark? = queue.last { queue.removeLast() }
        if queue.isEmpty, text == marked, cursor == self.cursor { return }
        // 清掉要等一轮：断线收回按键时，清掉以后马上又有字，直接换过去就不会闪
        if text.isEmpty { wait() }
        add(.mark(text, cursor))
    }

    /// 上屏：换掉没上屏的字。
    func commit(_ text: String) {
        if case .mark? = queue.last { queue.removeLast() } // 还没放进去的那次不用做了
        add(.commit(text))
    }

    func insert(_ text: String) { add(.insert(text)) }
    func deleteBackward() { add(.delete) }
    func moveCursor(_ by: Int) { add(.move(by)) }

    /// 有带标记的字时，输入框里自己变了：光标到了别处、换了一个框，或者 App 把字拿走了（比如点了发送）。
    var isElsewhere: Bool {
        guard !marked.isEmpty, let now = document?.place, let place = place else { return false }
        // 有带标记的字，框里却是空的，就是被拿走了；原来就是空的框，只有这样看得出来
        let moved = (now.before, now.after) != (place.before, place.after)
        let another = now.box != nil && place.box != nil && now.box != place.box
        return !now.hasText || moved || another
    }

    /// 排着的不等了，马上做完：键盘要收起来了。
    func flush() {
        while !queue.isEmpty {
            used = false
            run(queue.removeFirst())
        }
    }

    /// 带标记的字不管了：留在哪个框里就归哪个框。还在这个框里的，去掉标记。
    func letGo() {
        if !marked.isEmpty { document?.unmark() }
        queue = []
        marked = ""
        cursor = 0
    }

    private func add(_ w: Write) {
        if used { queue.append(w) } else { run(w) }
    }

    private func wait() {
        guard !used else { return }
        used = true
        _ = scheduler.after(0) { [weak self] in
            guard let self = self else { return }
            self.used = false
            while !self.used, !self.queue.isEmpty { self.run(self.queue.removeFirst()) }
        }
    }

    private func run(_ w: Write) {
        switch w {
        case let .mark(text, at):
            guard text != marked || at != cursor else { return }
            if marked.isEmpty { place = document?.place }
            put(text, cursor: at)
            if text.isEmpty {
                document?.unmark()
                wait()
            }
        case let .commit(text):
            guard !marked.isEmpty else {
                document?.insert(text)
                return
            }
            // 先换成要上屏的，再去标记。不用 insert：Flutter 写的 App 里，那样会把没上屏的也留下
            put(text, cursor: text.utf16.count)
            document?.unmark()
            marked = ""
            cursor = 0
            wait()
        case let .insert(text): document?.insert(text)
        case .delete: document?.deleteBackward()
        case let .move(n): document?.moveCursor(n)
        }
    }

    private func put(_ text: String, cursor: Int) {
        document?.mark(text, cursor: cursor)
        marked = text
        self.cursor = cursor
    }
}
