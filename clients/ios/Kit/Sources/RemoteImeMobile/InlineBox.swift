// 内嵌时往输入框里放字：没上屏的带着标记，上屏就是把标记去掉。普通模式时没有带标记的字，照原样转给输入框。
// 下面说的都在模拟器里试过，试了哪些版本和哪些框见 docs/architecture.md 1.4 第 36 条。
//
// 带标记的字就是上屏时会有的字，没有给人看的符号：没上屏就点了别的框、点了 App 自己的“发送”，
// 系统当场把字留下、发出去，键盘来不及换。
//
// 一轮里只改一次：同一轮里连着改标记、去标记、插字，输入框会先插字，再只做最后一次改标记，前面上屏的那几个字就没了。
// 所以动了标记以后，后面的都等到下一轮，按顺序来。
//
// 点一下输入框，带标记的字会整个消失，系统也不告诉键盘。每次放的都是整段，所以再按一个键就全部回来，不丢也不重复。
// 框里原来就没有别的字时，这和点了“发送”分不出来，当作发出去了，不再回来：重复发一遍更常见。
//
// 点了“发送”以后，“信息”有时把字发出去了，系统却把带标记的又留在框里：框不空，前后的字也没变。这时只有一个通知能看出来，
// 见 RemoteEngine.boxChanged。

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
    /// 放了以后看到过框里有字。刚放进去那一会儿读到的可能还是空的，不能当成被拿走了
    private var seen = false

    private enum Write {
        case mark(String, Int)
        case commit(String)
        /// 删掉刚放进这个框的空格：这时可能已经换了框
        case erase(TextDocument)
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
            case .delete, .erase: return text.map { String($0.dropLast()) }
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

    /// App 把字拿走了，系统却没说：看到过有字，现在框里空了。
    var isTaken: Bool {
        guard !marked.isEmpty, let now = document?.place else { return false }
        if now.hasText { seen = true }
        return seen && !now.hasText
    }

    /// 还是那个框，开始放时光标前后有字，现在都没了，带标记的却还在：别的字发出去了，这些是系统留下的。
    var isLeftover: Bool {
        guard !marked.isEmpty, let now = document?.place, let place = place, now.box == place.box else { return false }
        return now.hasText && now.before == nil && now.after == nil && (place.before != nil || place.after != nil)
    }

    /// 带标记的字已经发出去了，框里留下的这份不要了：换成一个空格上屏，下一轮再删掉。
    /// 不能直接换成空的：框看着空了，“信息”里却还记着原来的字，下一条打什么，发出去的都是上一条。
    func wipe() {
        queue = []
        guard !marked.isEmpty, let document = document else { return }
        add(.commit(" "))
        add(.erase(document))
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
        let unmarks = !marked.isEmpty
        if unmarks { document?.unmark() }
        queue = []
        marked = ""
        cursor = 0
        if unmarks { wait() }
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
            if marked.isEmpty {
                place = document?.place
                seen = false
            }
            put(text, cursor: at)
            _ = isTaken // 看到有字了就记下来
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
        case let .erase(from): from.deleteBackward()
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
