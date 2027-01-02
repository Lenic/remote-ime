// 键盘的界面和“谁来转换”之间的约定。界面只认“一段现在是什么样”（SegmentSnapshot），不管是电脑上的服务端
// 算的还是手机自己算的，只有状态点的颜色不同。

import Foundation
import RemoteImeCore

/// 键盘上按了什么。
public enum KeyAction: Equatable, Sendable {
    /// also 是手指也可能想按的别的键
    case letter(String, also: [AlsoKey] = [])
    /// 123 页和符号页上的：键上写什么就是什么，数字不会选候选
    case symbol(String)
    case space, delete, commit, toggleLang
    /// 点了这一页的第几个候选（从 0 开始）和上面写的字
    case pick(Int, String)
    case pageNext, pagePrev
    /// 点了可能转错的词的第几处改法（从 0 开始）和上面写的字：换上去，再点换回来
    case change(Int, String)
    /// 点了段里的第几个字（从 0 开始）：光标到这个词前面，出它的候选
    case word(Int)
    /// 点了段后面的空白：光标回到段尾
    case end
    /// 按住空格左右滑：光标挪几个字，负数往左。有段时在段里挪，没有段时挪输入框的
    case move(Int)
    /// 撤销一步、取消整段
    case undo, cancel
    /// 接收电脑的按键时，把手机上的按键放出来，再点收回去；接收不断
    case showKeys
    /// 点了状态点：马上再连一次电脑
    case callComputer
}

/// 一段现在是什么样。
public struct SegmentSnapshot: Equatable, Sendable {
    public struct Part: Equatable, Sendable {
        public var text: String
        public var locked: Bool
        /// 前面画词间的分隔符
        public var separated: Bool
        /// 转换出来的字，和前面的字可能是一个词
        public var converted: Bool
        public init(_ text: String, locked: Bool = false, separated: Bool = false, converted: Bool = true) {
            self.text = text
            self.locked = locked
            self.separated = separated
            self.converted = converted
        }
    }

    public var parts: [Part] = []
    /// 光标在第几个 part 前面
    public var cursor = 0
    /// 正在给光标右边的词选候选
    public var picking = false
    /// 按了、还没有结果的键（没连上，或者等了一会儿还没回来），照字母显示在光标那里
    public var waiting = ""
    public var candidates: [String] = []
    /// 高亮第几个候选（从 0 开始）
    public var highlight: Int?
    /// 前后还有没有候选
    public var hasPrevious = false, hasNext = false
    /// 第几页、共几页，写成 2/9；只有一页时是空的
    public var page = ""
    /// 可能转错的词的改法
    public var changes: [Change] = []
    public var english = false
    /// 字母页放不放分号键：双拼方案拿它当编码才放
    public var semicolonKey = true
    /// 现在的双拼方案叫什么，写在空格上；不知道时是空的
    public var scheme = ""
    public var freshness = Freshness.latest
    /// 点了状态点，正在连电脑：紫点外面转一圈，照样能打字
    public var calling = false
    /// 点了状态点没连上，为什么；写几秒就没了
    public var notice = ""
    /// 正在接收电脑的按键，刚停下的几秒也算：候选和改法前面写上电脑上按哪个数字
    public var receiving = false
    /// 接收时手机上的按键收起来，只留段、候选、改法三行
    public var keysHidden = false
    /// 内嵌：没上屏的字在输入框里，键盘上不留那一行
    public var inline = false

    /// 状态点：显示的是最新的结果，电脑算的、手机自己算的；还在等；没连上，手机自己也转换不了；
    /// 还没设好（没有地址、没开完全访问，引擎不会给这个）
    public enum Freshness: Sendable { case latest, phone, waiting, offline, unset }

    public struct Change: Equatable, Sendable {
        public var text: String
        /// 已经换上去了
        public var applied: Bool
        /// 在电脑的键盘上按哪个数字换；是服务端算的
        public var digit: Int
        public init(_ text: String, applied: Bool = false, digit: Int = 0) {
            self.text = text
            self.applied = applied
            self.digit = digit
        }
    }

    public init() {}

    public var isEmpty: Bool { parts.isEmpty && waiting.isEmpty }

    /// 正在选的那个词是哪几个 part
    public var pickedWord: Range<Int>? {
        guard picking, parts.indices.contains(cursor) else { return nil }
        return cursor..<wordEnd(cursor)
    }

    /// 一个词一个词地分开；标点、英文字母各算各的
    public var words: [Range<Int>] {
        var out: [Range<Int>] = []
        var i = 0
        while i < parts.count {
            out.append(i..<wordEnd(i))
            i = out.last!.upperBound
        }
        return out
    }

    private func wordEnd(_ i: Int) -> Int {
        var end = i + 1
        while parts[i].converted, end < parts.count, parts[end].converted, !parts[end].separated { end += 1 }
        return end
    }
}

public enum EngineStatus: Equatable, Sendable {
    case ready
    /// 刚弹出来、刚断，还没到说“连不上”的时候
    case connecting
    /// 现在转换不了，写着原因
    case unavailable(String)
}

/// 光标所在的输入框。
public protocol TextDocument: AnyObject {
    func insert(_ text: String)
    func deleteBackward()
    /// 光标挪几个字，负数往左
    func moveCursor(_ by: Int)
    /// 光标在哪
    var place: Place { get }
    /// 把还没上屏的字放进去，带着标记，换掉原来带标记的；cursor 是光标在里面的第几个 UTF-16 单位
    func mark(_ text: String, cursor: Int)
    /// 去掉标记，字留下，就是普通的字了
    func unmark()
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
    /// 网络变好了：没连上的马上再试
    func networkIsBack()
    /// 输入框里自己变了，不是键盘改的：人点了别处、换了框、App 改了字
    func boxChanged()
    /// 光标进了一个输入框；english 是网址、邮箱这种，从英文开始
    func enterField(english: Bool)
}
