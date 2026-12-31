// 键盘的界面和“谁来转换”之间的约定。界面只认“一段现在是什么样”（SegmentSnapshot），不知道是远程的服务端
// 算的还是手机自己算的；现在只有远程的（RemoteEngine），以后加本机引擎时界面不用改。

import Foundation

/// 键盘上按了什么。
public enum KeyAction: Equatable, Sendable {
    case letter(String)
    case space, delete, commit, toggleLang
    /// 点了这一页的第几个候选（从 0 开始）和上面写的字
    case pick(Int, String)
    case pageNext, pagePrev
}

/// 一段现在是什么样。
public struct SegmentSnapshot: Equatable, Sendable {
    public struct Part: Equatable, Sendable {
        public var text: String
        public var locked: Bool
        /// 前面画词间的分隔符
        public var separated: Bool
        public init(_ text: String, locked: Bool = false, separated: Bool = false) {
            self.text = text
            self.locked = locked
            self.separated = separated
        }
    }

    public var parts: [Part] = []
    /// 光标在第几个 part 前面
    public var cursor = 0
    /// 按了、还没轮到转换的键（没连上时），照字母显示在最后
    public var waiting = ""
    public var candidates: [String] = []
    /// 高亮第几个候选（从 0 开始）
    public var highlight: Int?
    /// 前后还有没有候选
    public var hasPrevious = false, hasNext = false
    public var english = false

    public init() {}

    public var isEmpty: Bool { parts.isEmpty && waiting.isEmpty }
}

public enum EngineStatus: Equatable, Sendable {
    case ready
    case connecting
    /// 现在转换不了，写着原因
    case unavailable(String)
}

/// 光标所在的输入框。
public protocol TextDocument: AnyObject {
    func insert(_ text: String)
    func deleteBackward()
    /// 光标前的文字；读不到是 nil
    var before: String? { get }
}

/// 都在主线程上调。
public protocol KeyboardEngine: AnyObject {
    var snapshot: SegmentSnapshot { get }
    var status: EngineStatus { get }
    /// snapshot 或 status 变了
    var onChange: (() -> Void)? { get set }
    /// 上屏到哪里
    var document: TextDocument? { get set }
    /// 键盘弹出来、收起来
    func start()
    func stop()
    func press(_ key: KeyAction)
}
