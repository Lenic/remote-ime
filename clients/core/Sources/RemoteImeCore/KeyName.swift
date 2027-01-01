// 按键名：把 macOS 的按键（键码、字符、修饰键）写成键位表用的 Emacs kbd 写法（M-f、C-g、M-S-d、<left>、SPC），
// 再按“修饰键 + 基本键”和键位表比较（和 Emacs 客户端一样，见 docs/architecture.md 1.1 第 3 条）。
//
// macOS 其他应用里 M- 对应的修饰键是配置项 macosMeta（command 或 option，docs/architecture.md 第 2、9 节）。
// 另一个修饰键（不当 M- 的那个）写成 Emacs 的 s-（⌘）或 A-（⌥），不在键位表里，段里不起作用。
// 带修饰键时基本键按键码认，不按字符认：⌥ 会把字母变成特殊字符或死键（⌥N 变成 ˜），⌃ 会变成控制字符。
// 键码表是美式（ANSI）键盘的物理位置。

import Foundation

public struct KeyMods: OptionSet, Hashable, Sendable {
    public let rawValue: Int
    public init(rawValue: Int) { self.rawValue = rawValue }
    public static let shift = KeyMods(rawValue: 1)
    public static let control = KeyMods(rawValue: 2)
    public static let option = KeyMods(rawValue: 4)
    public static let command = KeyMods(rawValue: 8)
}

public enum MetaKey: String, Sendable {
    case command, option
}

/// 一次按键，从 NSEvent 取：键码、characters（带 Shift、按当前键盘布局）、修饰键。
public struct KeyInput: Equatable, Sendable {
    public var keyCode: UInt16
    public var characters: String?
    public var mods: KeyMods

    public init(keyCode: UInt16, characters: String?, mods: KeyMods) {
        self.keyCode = keyCode
        self.characters = characters
        self.mods = mods
    }
}

/// 一个按键：修饰键（C M S s A）加基本键（a、1、SPC、<left> 这样）。printable 是输入到段里的字符。
public struct KeyPress: Equatable, Sendable {
    public var mods: Set<Character>
    public var base: String
    /// 不带 C- M- s- A- 时能直接输入的字符（字母带上大小写，空格是 " "）；没有就是 nil
    public var printable: String?
    /// 紧接着上一个键按的数字（FastDigit）；跟着键一起排队，发给服务端
    var unseen = false
    /// 屏幕上的键（手机）直接说是哪个段内操作，不查键位表：键位表是给实体键盘用的，用户可能改过
    public var op: String?
    /// 点了第几个候选、改法、单元（op 是 pick、toggleChange、toWord 时）
    public var target: Target?
    /// 键上写的就是这个字（手机的 123 页）：数字永远是数字，半角符号不换成全角，没有段时也不开段
    public var literal = false
    /// 手指落点旁边的另一个键，跟着键发给服务端
    public var also: [AlsoKey] = []
    /// 别的电脑转来的（远程打字）
    public internal(set) var remote = false

    public struct Target: Equatable, Sendable {
        /// 从 1 开始
        public var index: Int
        /// 点的时候看到的字；单元是它的双拼键，没有时是字
        public var text: String
    }

    public init(mods: Set<Character>, base: String, printable: String? = nil, op: String? = nil) {
        self.mods = mods
        self.base = base
        self.printable = printable
        self.op = op
    }

    /// 点了现在这一页的第 index 个候选（从 1 开始），上面写着 text。
    public static func pick(_ index: Int, text: String) -> KeyPress {
        tap("pick", index, text)
    }

    /// 点了第 index 处可能转错的词（从 1 开始），上面写着 text。
    public static func toggleChange(_ index: Int, text: String) -> KeyPress {
        tap("toggleChange", index, text)
    }

    /// 点了段里的第 index 个单元（从 1 开始）。
    public static func toWord(_ index: Int, unit: Unit) -> KeyPress {
        tap("toWord", index, unit.identity)
    }

    private static func tap(_ op: String, _ index: Int, _ text: String) -> KeyPress {
        var p = KeyPress(mods: [], base: "<\(op)>", op: op)
        p.target = Target(index: index, text: text)
        return p
    }

    var isDigit: Bool { printable.map { "0"..."9" ~= $0 } ?? false }

    /// Emacs 的写法，修饰键按 C M S s A 的顺序：M-S-d、C-g、<left>、a、A（大写字母直接写）。
    public var name: String {
        if let p = printable, mods.isSubset(of: ["S"]), p != " " { return p }
        var s = ""
        for m in "CMSsA" where mods.contains(m) { s += "\(m)-" }
        return s + base
    }

    /// 和键位表里的一个键（Emacs 写法）是不是同一个键。
    public func matches(_ kbd: String) -> Bool {
        let k = KeyName.parse(kbd)
        return k.mods == mods && k.base == base
    }
}

public enum KeyName {
    /// 不是字符的键：回车、Tab、空格、退格、方向键等。
    public static let special: [UInt16: String] = [
        36: "RET", 76: "RET", 48: "TAB", 49: "SPC", 51: "DEL", 117: "<delete>", 53: "<escape>",
        123: "<left>", 124: "<right>", 125: "<down>", 126: "<up>",
        116: "<prior>", 121: "<next>", 115: "<home>", 119: "<end>",
    ]

    /// 美式键盘上字符键的键码 → 不带 Shift 时的字符。
    public static let ansi: [UInt16: String] = [
        0: "a", 1: "s", 2: "d", 3: "f", 4: "h", 5: "g", 6: "z", 7: "x", 8: "c", 9: "v", 11: "b", 12: "q", 13: "w",
        14: "e", 15: "r", 16: "y", 17: "t", 18: "1", 19: "2", 20: "3", 21: "4", 22: "6", 23: "5", 24: "=", 25: "9",
        26: "7", 27: "-", 28: "8", 29: "0", 30: "]", 31: "o", 32: "u", 33: "[", 34: "i", 35: "p", 37: "l", 38: "j",
        39: "'", 40: "k", 41: ";", 42: "\\", 43: ",", 44: "/", 45: "n", 46: "m", 47: ".", 50: "`",
    ]

    /// 按 macosMeta 把一次按键写成 KeyPress；认不出的键（死键没有字符、功能键）返回 nil。
    public static func describe(_ input: KeyInput, meta: MetaKey) -> KeyPress? {
        var mods = Set<Character>()
        if input.mods.contains(.control) { mods.insert("C") }
        let metaHeld = meta == .command ? input.mods.contains(.command) : input.mods.contains(.option)
        if metaHeld { mods.insert("M") }
        if meta == .option && input.mods.contains(.command) { mods.insert("s") }
        if meta == .command && input.mods.contains(.option) { mods.insert("A") }
        let shift = input.mods.contains(.shift)

        if let base = special[input.keyCode] {
            if shift { mods.insert("S") }
            return KeyPress(mods: mods, base: base, printable: base == "SPC" && mods.isEmpty ? " " : nil)
        }
        if mods.isEmpty {
            // 不带 ⌃ ⌘ ⌥（或只带 Shift）：用应用给的字符，大小写、键盘布局都对
            guard let c = input.characters, c.count == 1, let ch = c.first, isPrintable(ch) else { return nil }
            let s = String(ch)
            let lower = s.lowercased()
            // 大写字母记成 S- 加小写（和 Emacs 写法 M-S-d 一样比较）；Shift 打出的符号（! ? 等）就是这个字符本身
            if s != lower { return KeyPress(mods: ["S"], base: lower, printable: s) }
            return KeyPress(mods: [], base: s, printable: s)
        }
        // 带修饰键：按键码认
        guard let base = ansi[input.keyCode] else { return nil }
        if shift { mods.insert("S") }
        return KeyPress(mods: mods, base: base)
    }

    /// 能输入的字符：不是控制字符，也不是方向键这类功能键的私用区字符（U+F700 起）。
    static func isPrintable(_ ch: Character) -> Bool {
        guard let u = ch.unicodeScalars.first else { return false }
        if u.properties.generalCategory == .control { return false }
        if (0xF700...0xF8FF).contains(u.value) { return false }
        return true
    }

    /// 远程打字转来的键，照自己的键盘上按的写成 KeyPress。
    static func remote(_ kbd: String) -> KeyPress {
        let (mods, base) = parse(kbd)
        var press = KeyPress(mods: mods, base: base)
        if kbd == "SPC" { press.printable = " " } else if kbd.count == 1 { press.printable = kbd }
        press.remote = true
        return press
    }

    /// 解析 Emacs 写法：M-S-d → (M S, d)；M-D 也是 (M S, d)；<left>、SPC 原样。
    public static func parse(_ kbd: String) -> (mods: Set<Character>, base: String) {
        var mods = Set<Character>()
        var rest = Substring(kbd)
        while rest.count > 2, let m = rest.first, "ACHMSs".contains(m), rest.dropFirst().first == "-" {
            mods.insert(m)
            rest = rest.dropFirst(2)
        }
        var base = String(rest)
        if base.count == 1, base != base.lowercased() {
            mods.insert("S")
            base = base.lowercased()
        }
        return (mods, base)
    }
}

// MARK: - 键盘拦截

extension KeyName {
    /// 带修饰键时系统自己要用、有段时也不截的键：切换应用（⌘Tab）、切换窗口（⌘`）、
    /// 切换输入法和 Spotlight（带修饰键的空格）、截屏（⇧⌘3 到 ⇧⌘6）。
    public static func isSystemShortcut(keyCode: UInt16, mods: KeyMods) -> Bool {
        switch keyCode {
        case 48, 50, 49: return true // Tab ` Space
        case 20, 21, 23, 22: return mods.contains(.command) && mods.contains(.shift) // 3 4 5 6
        default: return false
        }
    }

    /// 键盘拦截要不要截下这个键（docs/architecture.md 1.2 第 3 个 PR）：只在有段时、只截带 ⌘ ⌥ ⌃ 的键
    /// （不带修饰键的键输入法本来就收得到），系统自己的快捷键放行。截下的键直接交给段，应用收不到。
    public static func shouldIntercept(keyCode: UInt16, mods: KeyMods, hasSegment: Bool) -> Bool {
        guard hasSegment, !mods.intersection([.command, .option, .control]).isEmpty else { return false }
        return !isSystemShortcut(keyCode: keyCode, mods: mods)
    }
}

// MARK: - 切换中英的键

/// 切换中英的键（配置 macosToggleKey）：单按一个修饰键。
/// 只有 Shift 加字母一定会送到输入法；⌘ ⌥ 加字母多半先被应用拿走，输入法只看到按下和松开，
/// 会把 ⌘C 当成单按 ⌘。所以右 ⌘、右 ⌥ 要靠键盘拦截看见中间按的键，拦截没在跑时退回单按 Shift。
public enum ToggleKey: String, CaseIterable, Sendable {
    case shift
    case leftShift = "left-shift"
    case rightShift = "right-shift"
    case rightCommand = "right-command"
    case rightOption = "right-option"

    var mod: KeyMods {
        switch self {
        case .shift, .leftShift, .rightShift: return .shift
        case .rightCommand: return .command
        case .rightOption: return .option
        }
    }

    /// 只认这一个键码；nil 是左右都算
    var keyCode: UInt16? {
        switch self {
        case .shift: return nil
        case .leftShift: return 56
        case .rightShift: return 60
        case .rightCommand: return 54
        case .rightOption: return 61
        }
    }

    public var needsTap: Bool { mod != .shift }

    /// 现在能用的：要键盘拦截的键，拦截没在跑时换成单按 Shift。
    public func usable(tapWorking: Bool) -> ToggleKey { needsTap && !tapWorking ? .shift : self }

    /// 菜单里的写法
    public var label: String {
        switch self {
        case .shift: return "Shift"
        case .leftShift: return "左 Shift"
        case .rightShift: return "右 Shift"
        case .rightCommand: return "右 ⌘"
        case .rightOption: return "右 ⌥"
        }
    }
}

/// 认“单按一下切换键”（需求第 8 节）：只按下它、中间没按别的键、没加别的修饰键就松开。
/// 外壳把修饰键变化（不含 Caps Lock）和每次按键喂进来。
public struct ModifierTap: Sendable {
    /// 单按哪个键算
    public var key: ToggleKey = .shift
    /// 从什么时候按着的；nil 是这一次已经不算了
    private var since: TimeInterval?
    private var prev: KeyMods = []
    /// 最近按过的键、点过的鼠标（输入法自己收不到的）是什么时候
    private var others: [TimeInterval] = []

    public init() {}

    /// 修饰键变了：现在按着哪些、变的是哪个键、什么时候。返回 true 表示刚刚单按了一下。
    /// 只有从什么都没按到只按它才开始算；中间加过别的修饰键，要全松开后重来。
    public mutating func flagsChanged(_ mods: KeyMods, keyCode: UInt16, at now: TimeInterval) -> Bool {
        defer { prev = mods }
        let right = key.keyCode == nil || key.keyCode == keyCode
        if mods == key.mod {
            if prev.isEmpty {
                since = right ? now : nil
            } else if !right {
                since = nil // 左右两个一起按
            }
            return false
        }
        defer { since = nil }
        guard mods.isEmpty, let from = since else { return false }
        return !others.contains { $0 >= from && $0 <= now }
    }

    /// 输入法收到了一个键（Shift 按着的时候打大写字母不算单按）。
    public mutating func keyDown() {
        since = nil
    }

    /// 输入法收不到、从别处看见的：拦截看见的键、点了鼠标。它们和修饰键变化走的不是一条路，
    /// 先后可能颠倒（应用正忙时修饰键的变化晚到），所以记下时刻，松开时再看是不是夹在中间。
    public mutating func sawOther(at time: TimeInterval) {
        others.append(time)
        if others.count > 32 { others.removeFirst() }
    }
}
