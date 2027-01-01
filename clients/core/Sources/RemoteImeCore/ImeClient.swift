// macOS 和 iOS 客户端共用的状态机：照命令行模拟客户端（tools/src/cli/client.ts）和 Emacs 客户端的分工来
// （docs/architecture.md 第 2、3、6 节），不碰 AppKit，方便写测试。
//
//   截键    handle() 当场回答“这个键我要不要”（输入法的回调不能等服务端）：有段时所有键都截下；
//           没有段时只有中文状态下的小写字母和标点、英文段开启键（反引号）开启一段，其余原样放行；
//           没连上时一律放行（按键原样当英文输入）
//   占位    普通模式（全局选了普通，或者应用在 panelApps 里，终端都在）里段画在悬浮条里，但终端里没有标记文字时，很多终端（Ghostty、iTerm2 等）把输入法吃掉的键照样收走。
//           所以有段时应用里一直有一个占位，每次都在 handle() 返回之前当场放好（等服务端回来就晚了，那个键已经漏了）
//   排队    截下的键排着，一次只有一个请求在路上：上一个回复回来之前后面的键先等着
//   副本    最近一次收到的段状态；断线时回车按副本上屏，单按 C-g 丢掉，其他键不起作用，
//           重连后 seg.resume 接着编辑；服务端说没有这一段时用副本重建一次，还不行就按显示的文字上屏
//   计时    连按两次 C-g / Esc（doubleCancelMs）在客户端算，按截下那一刻的时间；只动候选条的那一下（dismiss）不算
//   数字    紧接着上一个键按的数字带 unseen 告诉服务端：照打，不选候选（FastDigit.swift）
//   心跳    每 heartbeatMs 发 ping，连续 heartbeatMisses 次没回、或者按了键 keyTimeoutMs 还没回复，就判定断开
//   中英    没有段时的中英状态按应用记（app.focus 问服务端这个应用进入时是什么，单按 Shift 切换时 app.lang 告诉它；
//           切换键能在设置页换成别的，认键在外壳和 KeyName.swift，这里只管切）；
//           段里单按 Shift、或者按键位表里 toggleLang 的键（默认 M-j）只切这一段（seg.op toggleLang，光标左边的字母
//           要不要转成中文由服务端定），不改应用的状态；段的语言还会跟着光标走，全由服务端定，这里照回复里的显示
//   网站    浏览器里按域名记，不按应用（focus(page:in:)，外壳读到了就告诉这里）；地址栏、没有域名的页面、
//           读不到网址时从英文开始，切了只管这一会儿，不记。
//           还没读到时先用这个浏览器上次在的网站，这时按 Shift 切换，等知道是哪个网站再记到它名下
//   提示    “现在打字母会是什么”（shownLang）变了就在光标旁提示：手动切换马上提示；移动、删除、段尾空格、段开始和结束
//           带来的变化先等 hintDelay，这期间又变回去就不提示，连着移动时不会一路闪
//   上下文  开段时读不到光标前文字，就发 lastCommit：上次提交的那段还有几个字在光标前（只按过 ← → 和段尾的退格时还算数，
//           点了鼠标、按了别的键、换了应用就不算了，docs/architecture.md 6.2）
//   屏幕键盘 手机上的键直接说是哪个操作（KeyPress.op），点的是哪个候选、改法、词按看到的认（target）；
//           “撤销一步”连点两下就是撤两步，不会变成取消整段，取消另有自己的操作
//           断线、收起键盘时，还没有结果的键还给外壳（onUnsent），连上再按顺序重新发；不设 onUnsent 就按上面“副本”的规则
//   粘贴    段里按键位表里 paste 的键（⌃V ⌃Y ⌘V）：让外壳去读剪贴板（系统可能弹窗问，不能在这里等），后面的键先排着，
//           读回来再发 seg.paste。超过 pasteWait 还没读回来、后面又有键在等，就不等它了，这一次不粘
//   终端    上屏的文字里的换行、Tab（只有粘贴的内容里才有）换成空格，免得命令马上执行（Clip.forTerminal）
//   撤回    上屏后 undoWindowMs 内连按退格，发 commit.undo 告诉服务端从末尾删了几个字（撤掉那部分学习）
//   接收    别的电脑往这台设备上打字（docs/architecture.md 3.4，现在只有手机）：转来的键从 onRemoteKey 交给外壳，和自己
//           键盘上按的一样走 handle()。时刻换算成这边的（每一次的第一个键定下差多少），C-g 连按、快数字照按下的间隔算；
//           断线算结束，段留着，重连后服务端会再说一次开始
//   失焦    系统要输入法结束这一段（点了别处、换了应用）：马上按显示的文字上屏，再让服务端提交这一段（学习），
//           服务端回的上屏文字不再用

import Foundation

/// 段所在的地方：一个文本框（IMK 的一个 client）。外壳实现，测试里是假的。
public protocol SegmentOwner: AnyObject {
    /// 光标前最多 max 个字；读不到返回 nil，读到了但光标前没有字返回空串
    func contextBefore(max: Int) -> String?
    /// 段画在悬浮条里时（普通模式），在应用里放一个占位的标记文字（Display.panelPlaceholder），让它知道正在输入。
    /// 只在 panelMode 时调；上屏（insert）和清段（clear）时占位跟着没了
    func hold()
    /// 画段（marked text）和候选条；段画在悬浮条里时只画悬浮条，应用里的占位归 hold() 管
    func show(_ state: SegmentState, config: Config)
    /// 清掉段，不上屏
    func clear()
    /// 上屏（同时清掉段）
    func insert(_ text: String)
}

public enum Link: String, Equatable, Sendable {
    case connecting, online, offline
}

public final class ImeClient {
    public struct Options {
        /// 客户端版本，hello 里带上：Info.plist 里写的那个
        public var version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
        /// 客户端的名字，hello 里带上
        public var name = "macos"
        /// 能替这台电脑上远程打字的网页收键（TypingCapture）
        public var capturesTyping = false
        /// 会接收别的电脑转来的键；每次连的时候问一遍，名字可能改了。nil 是不会接收
        public var device: (() -> RemoteDevice)?
        /// 没设密码、密码不对时，告诉人去哪里填
        public var whereToSet = "在输入法菜单里选“设置服务端…”"
        /// 断线后重连的间隔，之后一直用最后一个
        public var reconnectDelays: [TimeInterval] = [0.5, 1, 2, 4, 8]
        /// 不是手动切换的中英变化，过多久还没变回去才提示
        public var hintDelay: TimeInterval = 0.12
        /// 剪贴板多久还没读回来，就不让后面的键再等
        public var pasteWait: TimeInterval = 1
        public init() {}
    }

    // ---- 给外壳看的状态 ----
    public private(set) var link: Link = .offline
    /// 最近一条提示（出错、断线、断线时切中英等）
    public private(set) var notice = ""
    /// 为什么没连上（没设密码、密码不对、连不上服务端……）；连上或正在连时是空的。
    /// 和 notice 分开：断线时按 Shift 之类的提示不会把真正的原因盖掉
    public private(set) var offlineReason = ""
    /// 上一次为什么没连上，不带“几秒后重连”；重连的时候还留着，连上了才清掉
    public private(set) var failure = ""
    /// 没连上时会不会自己接着试；密码不对这种要人来改的不会
    public var retrying: Bool { !stopped }
    public private(set) var config = Config()
    /// 这台电脑的网页上有人在远程打字：打到哪台设备上；没有、断线时是 nil
    public private(set) var typingTo: String? { didSet { if typingTo != oldValue { onTyping?(typingTo) } } }
    public var onTyping: ((String?) -> Void)?
    /// 截下、送走了还没回话的键
    private var typingSent: [(seq: Int, at: TimeInterval)] = []
    /// 正在接收哪台电脑的按键；没有、断线时是 nil
    public private(set) var receivingFrom: String?
    /// 转来一个键：外壳交给 handle(_:owner:at:)，它不要的自己做；C-\ 是切换中英
    public var onRemoteKey: ((KeyPress, _ at: TimeInterval) -> Void)?
    /// 那边不打了（断线不算）
    public var onRemoteStop: (() -> Void)?
    /// 转来的键，轮到时段已经没了、又不是字（回车以后马上按的退格）：外壳自己做
    public var onLateRemoteKey: ((KeyPress) -> Void)?
    /// 那边的时刻加上它就是这边的
    private var remoteOffset: TimeInterval?
    /// 换算出来和现在差这么多，就是那边换了一种算法（网页和 macOS 客户端各数各的），重新定
    private static let remoteDrift: TimeInterval = 5
    /// 服务端现在的候选条页面是哪一版（hello.ok 带来），旧服务端没有；外壳据此决定要不要重新加载页面
    public private(set) var barVersion: String?
    /// 连着的电脑叫什么（hello.ok 带来），旧服务端没有
    public private(set) var computerName: String?
    /// 前台应用（bundle id）；外壳在应用切换时调 focus(app:)
    public private(set) var currentApp: String?
    /// 前台应用的名字，随 app.focus 告诉服务端，设置页里显示用
    private var currentAppName: String?
    /// 每个应用现在的中英状态（服务端为准，app.focus 的回复填进来）
    private var appModes: [String: Lang] = [:]
    /// 还不知道前台应用时的中英状态
    private var globalMode: Lang = .zh

    /// 没有段时的中英状态按什么记
    private enum Spot: Equatable {
        /// 不是浏览器：按应用记
        case app
        /// 浏览器里的网站：按域名记
        case site(String)
        /// 浏览器里的地址栏，和没有域名、读不到网址的页面：进来时是英文，切了不记
        case addressBar, plain
    }

    /// 每个浏览器现在（或者离开时）在哪
    private var spots: [String: Spot] = [:]
    /// 每个域名的中英状态，几个浏览器共用（服务端为准）
    private var siteModes: [String: Lang] = [:]
    /// 地址栏和没有域名的页面现在的，换个地方就回到英文
    private var plainMode: Lang = .en
    /// 外壳正在读现在是哪个网站，spots 里的可能已经不对了
    private var readingPage = false
    /// 正在读的时候按了切换键：想要的语言，知道是哪个网站后记到它名下
    private var wanted: Lang?
    /// 进了浏览器，等知道是哪个网站再提示中英
    private var hintAfterPage = false

    /// 手机：光标在网址、邮箱的框里时从英文开始，在里面切了只管这个框，不改平时的状态。
    private var fieldMode: Lang?

    /// 光标进了一个输入框；english 是网址、邮箱这种。
    public func enterField(english: Bool) {
        fieldMode = english ? .en : nil
        langMayHaveChanged()
    }

    private var spot: Spot { currentApp.flatMap { spots[$0] } ?? .app }

    /// 没有段时的中英状态：前台应用的，浏览器里是现在这个网站的；服务端还没回时按“第一次进入是英文”。
    public internal(set) var mode: Lang {
        get {
            if let f = fieldMode { return f }
            if let w = wanted { return w }
            switch spot {
            case .app: return currentApp.map { appModes[$0] ?? .en } ?? globalMode
            case let .site(host): return siteModes[host] ?? .en
            case .addressBar, .plain: return plainMode
            }
        }
        set { setMode(newValue) }
    }

    /// 切成 lang，记下来的那些告诉服务端。
    private func setMode(_ lang: Lang) {
        if fieldMode != nil {
            fieldMode = lang
            return
        }
        switch spot {
        case .app:
            guard let app = currentApp else {
                globalMode = lang
                return
            }
            appModes[app] = lang
            queue.append(.appLang(app, site: nil, lang))
        case let .site(host):
            siteModes[host] = lang
            queue.append(.appLang(currentApp!, site: host, lang))
        case .addressBar, .plain:
            plainMode = lang
        }
    }

    /// 现在打字母会是什么：有段时是段的语言，没有段时是应用的状态。
    public var shownLang: Lang { seg?.state.lang ?? mode }

    /// 前台应用是不是普通模式：段画在自己的悬浮条里，应用里只放一个占位，不放未确认的文字。
    /// 设置里全局选了普通（segmentDisplay），或者应用在始终用普通模式的名单里（panelApps，默认是终端）。
    public var panelMode: Bool {
        config.segmentDisplay == "panel" || currentApp.map { config.panelApps.contains($0) } ?? false
    }

    /// 前台应用是不是终端：上屏的换行要换成空格。名单里的都算，除非是自己加的、又说明了不是终端（微信这类）。
    private var inTerminal: Bool {
        guard let app = currentApp, config.panelApps.contains(app) else { return false }
        return Config.defaultPanelApps.contains(app) || !config.notTerminals.contains(app)
    }

    /// 读不到光标前文字时用的上次提交的那段：还剩 len 个字，光标前有其中 keep 个。
    public private(set) var lastCommit: (keep: Int, len: Int)?
    /// 上屏后退格撤回学习：最近一次服务端提交的段、上屏了几个字、删了几个、上次按退格（或上屏）的时刻
    /// sizes 是还没删掉的每个字有几个码点，按应用里一次退格删掉的算（一个 emoji 算一个字）；deleted 按服务端的数法（码点）
    private var undo: (segId: String, sizes: [Int], deleted: Int, at: TimeInterval)?
    /// 上次提交的每个字有几个 Unicode 码点（❤️ 是 2 个）：lastCommit 按字数，发给服务端时换成码点数。
    /// 只记这个，不留文字：里面可能有粘贴的密码。
    private var lastSizes: [Int] = []

    /// 要在光标旁短暂提示一下中英状态：shownLang 变了、按了切换键、换了应用、连上或断开了。
    public var onHint: ((Lang, Link) -> Void)?
    /// 要在光标旁短暂写一句话：没粘贴成的原因
    public var onMessage: ((String) -> Void)?
    /// 上次看到的 shownLang（变了要更新菜单栏图标）
    private var seenLang: Lang = .zh
    /// 上次提示的是什么
    private var hintedLang: Lang?
    private var hintTimer: Cancellable?
    /// 强制 M- 用哪个修饰键；nil 时按配置 macosMeta。键盘拦截没在跑时外壳设成 ⌥：
    /// 那时 ⌘ 组合键大多到不了输入法（第 0 步），所以拿不到拦截权限时 M- 自动改用 ⌥
    public var metaOverride: MetaKey? = .option
    /// 连接状态或提示变了
    public var onChange: (() -> Void)?
    /// 一个按键的回复到了：从发出去到收到用了多久，其中服务端算了多久（秒），不算前面排队的时间。旧服务端不说算了多久
    public var onKeyReply: ((_ total: TimeInterval, _ server: TimeInterval?, _ char: Bool) -> Void)?

    /// 断了、停下时，还没有结果的键（路上的和排着的，按先后）还给外壳，由它排着，连上再重新按。
    /// 只有这几个键的段也收回，重新按的时候再开。不设的话按断线的规则处理：回车上屏，C-g 丢掉，别的不起作用
    public var onUnsent: (([(press: KeyPress, at: TimeInterval)]) -> Void)?

    /// 收到的整份配置（hello.ok、config 那一帧的原文）：手机存下来，没连上时自己转换也照它
    public var onConfig: ((String) -> Void)?

    /// 和按键无关的一问一答（手机的词库）：message 是不带 seq 的 JSON 对象。断了回 nil。
    public func exchange(_ message: String, _ done: @escaping (String?) -> Void) {
        guard link == .online else { return done(nil) }
        seq += 1
        exchanges[seq] = done
        transport?.send("{\"seq\":\(seq)," + message.dropFirst())
    }

    private var exchanges: [Int: (String?) -> Void] = [:]

    private func dropExchanges() {
        let all = exchanges.values
        exchanges = [:]
        all.forEach { $0(nil) }
    }

    /// 最早那个还没有结果的键是什么时候按的
    public var waitingSince: TimeInterval? {
        if let p = pending { return p.press?.at ?? p.at }
        for case let .key(_, _, at, _) in queue { return at }
        return nil
    }

    /// 按了、还没收到结果的字，按先后：在路上的和排着的。at 是按下的时刻
    public var unanswered: [(text: String, at: TimeInterval)] {
        // 转来的空格、数字可能是选候选的，不是要打的字
        let picking = seg?.state.candidates != nil
        func typed(_ p: KeyPress, _ at: TimeInterval) -> (String, TimeInterval)? {
            if p.remote, opOf(p) != nil || picking && !p.unseen && p.isDigit { return nil }
            return p.op == nil ? p.printable.map { ($0, at) } : nil
        }
        let sent = pending?.press.flatMap { typed($0.key, $0.at) }
        return [sent].compactMap { $0 } + queue.compactMap { if case let .key(p, _, at, _) = $0 { return typed(p, at) } else { return nil } }
    }

    private struct Seg {
        var id: String
        weak var owner: SegmentOwner?
        var state: SegmentState
        var context: String?
        /// 已经用副本重建过一次（服务端又说没有这一段时就按显示的上屏）
        var resumed = false
        /// 开段的消息还没发出去
        var started = false
        var lang: Lang
        var keys: String?
        /// keys 那个键还可能是哪几个键
        var also: [AlsoKey] = []
        /// 读不到光标前文字时发的 lastCommit
        var lastCommit: Int?
        /// 开段时是终端：上屏时可能已经换了应用，所以记在段里
        var terminal: Bool
    }

    private enum Action {
        /// 截下的键：属于哪一段、截下的时刻、在哪个文本框
        case key(KeyPress, segId: String, at: TimeInterval, owner: SegmentOwner)
        /// 等剪贴板读回来（clips[id]）再粘贴
        case paste(Int, segId: String, at: TimeInterval, owner: SegmentOwner)
        /// 失焦时已经按显示的上屏了，让服务端提交这一段（学习），回的文字不用
        case detachedCommit(segId: String)
        /// 段里单按 Shift
        case toggleSeg(segId: String)
        /// 问服务端这个应用（浏览器里的这个网站）进入时是中文还是英文。site 是空串：在浏览器里，但不在哪个网站上
        case appFocus(String, site: String?, name: String?)
        /// 告诉服务端这个应用（这个网站）现在是中文还是英文
        case appLang(String, site: String?, Lang)
        /// 上屏后按退格撤回学习
        case commitUndo(segId: String, deleted: Int)
    }

    private struct Pending {
        var seq: Int
        var at: TimeInterval
        /// 是不是按键（只有按键按 keyTimeoutMs 判断断开）
        var key: Bool
        /// 段里按了切换键：回复回来时不管语言变没变都马上提示一下
        var toggle = false
        /// 是哪个键、什么时候按的
        var press: (key: KeyPress, at: TimeInterval)?
    }

    private let makeTransport: () -> Transport
    private let password: () -> String?
    /// 读剪贴板：马上返回，读完在主线程回
    private let clipboard: (@escaping (ClipboardContent) -> Void) -> Void
    private let scheduler: Scheduler
    private let options: Options

    private var transport: Transport?
    private var seg: Seg?
    private var queue: [Action] = []
    private var pending: Pending?
    private var seq = 0
    private var nextSegId = 1
    /// 读回来还没轮到的剪贴板内容；排着的 paste 没了就扔掉
    private var clips: [Int: ClipboardContent] = [:]
    private var nextClip = 1
    private var lastUndoLockAt: TimeInterval = -.infinity
    private var fastDigit = FastDigit()
    /// 上一个放给应用的键是数字（读不到光标前文字时，判断数字后面的 . , : 要不要原样输入）
    private var lastPassedDigit = false
    private var resuming = false
    private var pingOutstanding = false
    private var missed = 0
    private var timers: [Cancellable] = []
    private var reconnectTimer: Cancellable?
    private var reconnectIndex = 0
    /// 密码错、协议版本不对、没设密码：不再自动重连，等 reconnect()
    private var stopped = true
    /// 正在处理排队的键（drain 里再调 drain 时不重入）
    private var draining = false

    public init(transport: @escaping () -> Transport, password: @escaping () -> String?,
                clipboard: @escaping (@escaping (ClipboardContent) -> Void) -> Void = { $0(.noText) },
                scheduler: Scheduler = MainScheduler(), options: Options = Options()) {
        self.clipboard = clipboard
        self.makeTransport = transport
        self.password = password
        self.scheduler = scheduler
        self.options = options
    }

    /// 现在 M- 用哪个修饰键。
    public var meta: MetaKey {
        metaOverride ?? (config.macosMeta == "option" ? .option : .command)
    }

    /// 有没有段（给外壳决定要不要截组合键、要不要提交）。
    public var hasSegment: Bool { seg != nil }

    /// 当前段的状态（测试和调试用）。
    public var segmentState: SegmentState? { seg?.state }

    /// 排着的键都处理完了、没有在等的回复（测试用）。
    public var idle: Bool { pending == nil && queue.isEmpty }

    // MARK: - 连接

    /// 开始连接（或者改了密码、地址后重来）：断开旧连接，马上重连。
    public func reconnect() {
        stopped = false
        reconnectIndex = 0
        reconnectTimer?.cancel()
        reconnectTimer = nil
        if let t = transport {
            transport = nil
            t.close()
        }
        clearTimers()
        stopTyping()
        link = .offline
        handBack()
        pending = nil
        resuming = false
        connect()
    }

    /// 停下：断开、不再重连（输入法退出时）。
    public func stop() {
        stopped = true
        reconnectTimer?.cancel()
        reconnectTimer = nil
        clearTimers()
        let t = transport
        transport = nil
        t?.close()
        stopTyping()
        link = .offline
        handBack()
        changed()
    }

    /// 正等着下一次重连的话，不等了，马上试（网络回来了、人又开始打字）。
    public func retryNow() {
        guard let t = reconnectTimer else { return }
        t.cancel()
        reconnectTimer = nil
        connect()
    }

    /// 发一个很小的包，让手机的 Wi-Fi 别睡。
    public func nudge() {
        if link == .online { sendRaw(.ping) }
    }

    /// 还没有结果的键还给外壳，见 onUnsent。
    private func handBack() {
        guard let give = onUnsent else { return }
        var keys = [pending?.press].compactMap { $0.map { (press: $0.key, at: $0.at) } }
        queue.removeAll {
            guard case let .key(press, _, at, _) = $0 else { return false }
            keys.append((press, at))
            return true
        }
        pending = nil
        if let s = seg, s.state.units.isEmpty {
            seg = nil
            s.owner?.clear()
        }
        if !keys.isEmpty { give(keys) }
    }

    private func connect() {
        guard !stopped else { return }
        guard let pw = password(), !pw.isEmpty else {
            stopped = true
            link = .offline
            offlineReason = "还没设密码：\(options.whereToSet)"
            failure = offlineReason
            notice = offlineReason
            changed()
            return
        }
        link = .connecting
        notice = ""
        offlineReason = ""
        changed()
        let t = makeTransport()
        transport = t
        t.onOpen = { [weak self, weak t] in
            guard let self = self, let t = t, t === self.transport else { return }
            self.sendRaw(.hello(password: pw, clientVersion: self.options.version, client: self.options.name,
                                capture: self.options.capturesTyping, device: self.options.device?()))
        }
        t.onText = { [weak self, weak t] text in
            guard let self = self, let t = t, t === self.transport else { return }
            guard let m = try? ServerMessage.decodeTimed(Data(text.utf8)) else { return }
            if let s = m.message.seq, let done = self.exchanges.removeValue(forKey: s) { return done(text) }
            switch m.message {
            case .helloOk, .config: self.onConfig?(text)
            default: break
            }
            self.receive(m.message, serverMs: m.ms)
        }
        t.onClose = { [weak self, weak t] why in
            guard let self = self, let t = t, t === self.transport else { return }
            self.goOffline(why)
        }
        t.connect()
    }

    private func clearTimers() {
        for t in timers { t.cancel() }
        timers = []
    }

    /// 断开了：不能再截键，截下也没处送；也收不到别的电脑转来的了。
    private func stopTyping() {
        dropExchanges()
        receivingFrom = nil
        typingSent = []
        typingTo = nil
    }

    private func goOffline(_ why: String) {
        let t = transport
        transport = nil
        t?.close()
        clearTimers()
        stopTyping()
        let wasOnline = link == .online
        link = .offline
        failure = why
        handBack()
        pending = nil
        resuming = false
        if wasOnline { hintNow() }
        if stopped {
            changed()
        } else {
            let delays = options.reconnectDelays
            let delay = delays[min(reconnectIndex, delays.count - 1)]
            reconnectIndex += 1
            notice = "\(why)，\(delay) 秒后重连"
            offlineReason = notice
            reconnectTimer = scheduler.after(delay) { [weak self] in
                self?.reconnectTimer = nil
                self?.connect()
            }
            changed()
        }
        // 断开前排着的键按断线的规则处理（回车按副本上屏、C-g 取消、其余不起作用），不悄悄丢掉
        drain()
    }

    private func startTimers() {
        clearTimers()
        let hb = TimeInterval(config.heartbeatMs) / 1000
        timers.append(scheduler.every(hb) { [weak self] in
            guard let self = self else { return }
            if self.pingOutstanding {
                self.missed += 1
                if self.missed >= self.config.heartbeatMisses {
                    self.goOffline("连续 \(self.missed) 次心跳没有回复")
                    return
                }
            }
            self.pingOutstanding = true
            self.sendRaw(.ping)
        })
        let kt = TimeInterval(config.keyTimeoutMs) / 1000
        timers.append(scheduler.every(max(0.05, kt / 4)) { [weak self] in
            guard let self = self else { return }
            let waiting = [self.pending.flatMap { $0.key ? $0.at : nil }, self.typingSent.first?.at].compactMap { $0 }.min()
            if let at = waiting, self.scheduler.now() - at > kt {
                self.goOffline("按键 \(self.config.keyTimeoutMs) 毫秒没有回复")
            }
        })
    }

    @discardableResult
    private func sendRaw(_ m: ClientMessage) -> Int {
        seq += 1
        transport?.send(m.json(seq: seq))
        return seq
    }

    private func request(_ m: ClientMessage, key: Bool) {
        let s = sendRaw(m)
        pending = Pending(seq: s, at: scheduler.now(), key: key)
    }

    // MARK: - 远程打字

    /// 告诉服务端真的在截键了没有，没有时网页自己收。
    public func captureTyping(_ on: Bool) {
        if link == .online { sendRaw(.typingCapture(on: on)) }
    }

    /// 截下的键（KeyName.typing 的写法）送给服务端；at 是按下的时刻，秒。
    public func sendTyping(_ key: String, at: TimeInterval) {
        guard link == .online else { return }
        typingSent.append((sendRaw(.typingKey(key, at: (at * 1000).rounded())), scheduler.now()))
    }

    private var online: Bool { link == .online && !resuming }

    // MARK: - 收消息

    /// 这个键是不是一个字的最后一键：只有这时才要转换。
    private static func finishesChar(_ press: KeyPress?, _ m: ServerMessage) -> Bool {
        guard let press = press, press.op == nil, press.printable != nil, case let .segState(_, _, state) = m,
              state.cursor > 0, state.units.indices.contains(state.cursor - 1) else { return false }
        return ["hanzi", "raw"].contains(state.units[state.cursor - 1].kind)
    }

    private func receive(_ m: ServerMessage, serverMs: Double?) {
        switch m {
        case let .helloOk(_, _, _, barVersion, computer, config):
            self.barVersion = barVersion
            computerName = computer
            self.config = config
            link = .online
            notice = ""
            offlineReason = ""
            failure = ""
            missed = 0
            pingOutstanding = false
            reconnectIndex = 0
            startTimers()
            changed()
            hintNow()
            // 连上后先告诉服务端前台是哪个应用（重连后服务端那边的连接是新的）
            if let app = currentApp { queue.insert(focusAction(app), at: 0) }
            // 重连：把副本发回去接着编辑；开段的消息还没发出去的段按正常开段（排着的键里）；
            // 开段的回复没等到就断了的段（还没有任何单元）：服务端那边没有它，重新开
            if let s = seg, s.started {
                if s.state.units.isEmpty { sendStart(s) } else { resume() }
            }
            drain()
            return
        case let .helloErr(code, message):
            if code == "locked_out" {
                // 过一会儿就好，照样自动重连：输错的可能是本机别的客户端或设置页
                goOffline("密码输错次数太多，服务端暂时不让登录")
                return
            }
            stopped = true
            switch code {
            case "bad_password": notice = "密码不对：\(options.whereToSet)"
            case "bad_version": notice = "和服务端的协议版本不一样，客户端和服务端要用同一版代码：\(message)"
            default: notice = "登录失败：\(message)"
            }
            offlineReason = notice
            failure = notice
            let t = transport
            transport = nil
            t?.close()
            clearTimers()
            pending = nil
            link = .offline
            changed()
            drain()
            return
        case .pong:
            pingOutstanding = false
            missed = 0
            return
        case let .typingStart(to):
            typingTo = to
            return
        case .typingStop:
            typingTo = nil
            return
        case let .remoteStart(from):
            receivingFrom = from
            remoteOffset = nil
            changed()
            return
        case let .remoteKey(key, at):
            guard receivingFrom != nil else { return }
            let now = scheduler.now(), there = at / 1000
            if remoteOffset.map({ abs(there + $0 - now) > ImeClient.remoteDrift }) ?? true { remoteOffset = now - there }
            onRemoteKey?(KeyName.remote(key), there + remoteOffset!)
            return
        case .remoteStop:
            receivingFrom = nil
            onRemoteStop?()
            changed()
            return
        case let .ack(s) where typingSent.contains { $0.seq == s }:
            typingSent.removeAll { $0.seq <= s }
            return
        case let .config(c):
            let restart = c.heartbeatMs != config.heartbeatMs || c.keyTimeoutMs != config.keyTimeoutMs
            config = c
            if restart && link == .online { startTimers() }
            changed()
            return
        case let .appLang(nil, app, site, lang):
            // 设置页改了前台这个应用、这个网站的设置，服务端主动推的
            entered(app, site: site, lang)
            drain()
            return
        default:
            break
        }
        guard let s = m.seq, let p = pending, s == p.seq else { return } // 过期的回复丢掉
        let toggled = p.toggle
        pending = nil
        if p.key { onKeyReply?(scheduler.now() - p.at, serverMs.map { $0 / 1000 }, ImeClient.finishesChar(p.press?.key, m)) }
        resuming = false
        switch m {
        case let .segState(_, segId, state):
            if seg?.id == segId {
                seg!.state = state
                seg!.resumed = false
                seg!.owner?.show(state, config: config)
                // 先画段再提示，提示放在新的光标旁；不是手动切换的变化由 drain() 末尾的 langMayHaveChanged() 管
                if toggled { hintNow() }
            }
        case let .segCommitted(_, segId, text):
            if let cur = seg, cur.id == segId {
                seg = nil
                committed(put(text, of: cur), segId: segId)
            }
        case let .segCancelled(_, segId):
            if let cur = seg, cur.id == segId {
                seg = nil
                cur.owner?.clear()
            }
        case let .error(_, segId, code, message):
            onError(code: code, message: message, segId: segId)
        case let .appLang(_, app, site, lang):
            // app.focus 的回复：这个应用、这个网站进入时的中英状态
            entered(app, site: site, lang)
        default:
            break
        }
        drain()
    }

    private func onError(code: String, message: String, segId: String?) {
        let segErr = code == "no_segment" || code == "bad_resume"
        guard let cur = seg, segId == cur.id, segErr else {
            // 失焦时提交的那段服务端已经没有了：不用管
            if segErr && segId != seg?.id { return }
            notice = "服务端：\(message)"
            changed()
            return
        }
        if code == "no_segment" && !cur.resumed {
            seg!.resumed = true
            // 出错那个键之后排着的键是照旧的显示按的，丢掉
            dropQueued(cur.id)
            notice = "服务端没有这一段，用副本重建"
            changed()
            resume()
            return
        }
        seg = nil
        dropQueued(cur.id)
        committed(put(shownText(cur), of: cur), segId: nil)
        notice = "服务端没法接着编辑这一段（\(message)），已按显示的文字上屏"
        changed()
    }

    /// 把副本整份发回去，让服务端重建这一段。
    private func resume() {
        guard let s = seg else { return }
        resuming = true
        request(.segResume(segId: s.id, state: s.state, context: s.context), key: true)
    }

    // MARK: - 按键

    /// 外壳收到一个键：当场回答要不要（true 表示输入法截下，应用收不到）。
    public func handle(_ input: KeyInput, owner: SegmentOwner) -> Bool {
        guard let press = KeyName.describe(input, meta: meta) else {
            holdInApp()
            return seg != nil // 认不出的键：有段时也截下（段里不起作用），没段时放行
        }
        return handle(press, owner: owner)
    }

    /// at 是什么时候按的，转来的键才要给。
    public func handle(_ press: KeyPress, owner: SegmentOwner, at: TimeInterval? = nil) -> Bool {
        if let cur = seg, cur.owner !== owner {
            // 段在别的文本框里（系统没来得及让它结束）：先按显示的把那段提交掉
            commitComposition(owner: cur.owner)
        }
        let now = at ?? scheduler.now()
        if let cur = seg {
            var press = press
            let op = opOf(press)
            let typed = op == nil && press.mods.isSubset(of: ["S"]) ? press.printable : nil
            press.unseen = typed != nil && press.isDigit && fastDigit.isFast(at: now)
            if op != nil || typed != nil { // 不起作用的键不算
                fastDigit.note(at: now, browse: op.map { ImeClient.browseOps.contains($0) } ?? false)
            }
            if op == "paste" && link == .online {
                readClipboard(segId: cur.id, at: now, owner: owner)
            } else {
                queue.append(.key(press, segId: cur.id, at: now, owner: owner))
            }
            drain()
            holdInApp()
            return true
        }
        guard let start = startKind(press), !literalAfterDigit(press, owner: owner) else {
            passedThrough(press, at: now)
            return false
        }
        openSegment(owner: owner, lang: start)
        fastDigit.note(at: now)
        queue.append(.key(press, segId: seg!.id, at: now, owner: owner))
        drain()
        return true
    }

    /// 键盘拦截截下的键（有段时带修饰键的键）：交给有段的那个文本框。返回 true 表示吃掉，应用收不到。
    public func handleIntercepted(_ input: KeyInput) -> Bool {
        guard let owner = seg?.owner else { return false }
        return handle(input, owner: owner)
    }

    /// 中文状态下会变成全角标点的半角键（和服务端 server/src/segment/punct.ts 的表一致；反斜杠、反引号不在里面，
    /// - * # + = % & @ | ~ 中文状态下也是半角，没有段时直接给应用，需求第 7 节）。
    public static let punctKeys: Set<String> = [
        "'", "\"", "_", "^", "]", "[", "?", ">", "<", ";", ":", "/", ".", ",", ")", "(", "$", "!", "}", "{",
    ]

    /// 没有段时这个键会不会开一段，开的话是什么语言。
    /// 中文状态下的标点也走这条路（需求第 7 节：出全角）：发给服务端换成全角，服务端马上让它上屏，
    /// 不会留在段里（2026-12-25 改，原来逗号、引号会留下来等着接着打）。没等它上屏就打的字进新的一段。
    private func startKind(_ press: KeyPress) -> Lang?? {
        guard online, !press.literal, let ch = press.printable else { return nil }
        if press.mods.isEmpty && ch == config.englishKey { return .some(.en) }
        guard mode == .zh else { return nil }
        if press.mods.isEmpty, ch.count == 1, let c = ch.unicodeScalars.first, ("a"..."z").contains(c) { return .some(nil) }
        // 标点：Shift 打出的（! ? : " 等）也算
        if press.mods.isSubset(of: ["S"]), ImeClient.punctKeys.contains(ch) { return .some(nil) }
        return nil
    }

    /// 没有段时，数字后面的 . , : 原样输入（3.14、1,000、10:30），不开段。段里的规则更细（逗号、冒号看左右两边，
    /// 句号再按一次换成“。”），但没有段时数字和标点已经进了应用，不一定改得回来（需求第 7 节）。
    /// 光标前读不到时，看上一个放给应用的键是不是数字。
    private func literalAfterDigit(_ press: KeyPress, owner: SegmentOwner) -> Bool {
        guard let ch = press.printable, [".", ",", ":"].contains(ch) else { return false }
        if let before = owner.contextBefore(max: 1) {
            return before.last.map { $0.isASCII && $0.isNumber } ?? false
        }
        return lastPassedDigit
    }

    /// 在本地开一段（开段的消息排在键里发），这样后面的键马上就算“有段”，不会漏给应用。
    private func openSegment(owner: SegmentOwner, lang: Lang?) {
        let id = "s\(nextSegId)"
        nextSegId += 1
        let context = owner.contextBefore(max: config.contextChars)
        seg = Seg(id: id, owner: owner, state: SegmentState(lang: lang ?? .zh), context: context, lang: lang ?? .zh, keys: nil,
                  lastCommit: context == nil ? lastCommit.map { lastSizes.prefix($0.keep).reduce(0, +) } : nil, terminal: inTerminal)
        lastCommit = nil
        undo = nil
        lastUndoLockAt = -.infinity
        holdInApp() // 要在读完光标前的文字之后
    }

    /// 段 s 的文字上屏，返回真正上屏的（终端里换行、Tab 换成了空格，字数不变）。
    private func put(_ text: String, of s: Seg) -> String {
        let text = s.terminal ? Clip.forTerminal(text) : text
        s.owner?.insert(text)
        return text
    }

    /// 段画在悬浮条里时，把应用里的占位放好。开段时放一次；段里每个键再放一次，因为有的终端会自己清掉
    /// （kitty 收到退格、Esc 时先清掉标记文字，再把键交给输入法）。
    private func holdInApp() {
        if panelMode { seg?.owner?.hold() }
    }

    // MARK: - 粘贴

    /// 去读剪贴板，在队里占好位置：按下时剪贴板里是什么就粘什么，后面打的字排在它后面。
    private func readClipboard(segId: String, at: TimeInterval, owner: SegmentOwner) {
        let id = nextClip
        nextClip += 1
        queue.append(.paste(id, segId: segId, at: at, owner: owner))
        clipboard { [weak self] content in
            guard let self = self, self.waitsFor(id) else { return } // 不等它了，或者段已经没了
            self.clips[id] = content
            self.drain()
        }
        if clips[id] == nil, waitsFor(id) {
            _ = scheduler.after(options.pasteWait) { [weak self] in self?.drain() }
        }
    }

    private func waitsFor(_ id: Int) -> Bool {
        queue.contains { if case .paste(id, _, _, _) = $0 { return true } else { return false } }
    }

    /// 轮到粘贴了。返回 false 表示剪贴板还没读回来，后面的先等着。
    private func handlePaste(_ id: Int, segId: String, at: TimeInterval, owner: SegmentOwner) -> Bool {
        guard let content = clips.removeValue(forKey: id) else {
            // 系统可能正弹窗问：后面没有别的事就一直等它，有的话最多等 pasteWait
            guard !queue.isEmpty, scheduler.now() - at >= options.pasteWait else {
                queue.insert(.paste(id, segId: segId, at: at, owner: owner), at: 0)
                return false
            }
            say("剪贴板没读出来，这次没粘贴")
            return true
        }
        guard case let .text(raw) = content else {
            switch content {
            case .denied: say("没读到剪贴板，多半是没有权限，看输入法菜单")
            case .busy: say("系统还在等你回答能不能读剪贴板")
            default: say("剪贴板里没有文字")
            }
            return true
        }
        let text = Clip.clean(raw)
        guard !text.isEmpty else { return true }
        guard let cur = seg, cur.id == segId else {
            // 按下时有段，轮到时已经上屏了（比如句号后面马上粘贴）：直接放进应用
            if seg == nil {
                owner.insert(inTerminal ? Clip.forTerminal(text) : text)
                cursorMoved()
            }
            return true
        }
        guard online, cur.started else { return true } // 刚断线：和别的键一样不起作用
        let used = cur.state.units.reduce(0) { $1.kind == "paste" ? $0 + $1.text.unicodeScalars.count : $0 }
        let n = text.unicodeScalars.count
        guard used + n <= Clip.maxChars else {
            say(used == 0 ? "有 \(n) 字，太长了，没粘贴（最多 \(Clip.maxChars)）" : "加上已经粘的超过 \(Clip.maxChars) 字，没粘贴")
            return true
        }
        lastUndoLockAt = -.infinity
        request(.segPaste(segId: segId, text: text), key: true)
        return true
    }

    private func say(_ message: String) {
        notice = message
        changed()
        onMessage?(message)
    }

    /// 翻看候选的键：后面紧接着按的数字也是选
    private static let browseOps: Set<String> = ["candNext", "candPrev", "pageNext", "pagePrev"]

    // MARK: - 中英文

    /// 服务端说这个应用、这个网站现在是中文还是英文。问了以后又按了切换键、还没告诉服务端的，以按的为准。
    private func entered(_ app: String, site: String?, _ lang: Lang) {
        let toggled = queue.contains {
            if case let .appLang(a, s, _) = $0 { return s == site && (s != nil || a == app) }
            return false
        }
        if toggled { return }
        if let site = site {
            // 变了由 drain() 末尾的 langMayHaveChanged() 提示
            siteModes[site] = lang
            return
        }
        let before = appModes[app]
        appModes[app] = lang
        if app == currentApp && before != lang {
            changed()
            if seg == nil { hintNow() }
        }
    }

    /// 前台应用换了（外壳在输入法激活、应用切换时调）：按本地记的状态先显示，再问服务端。
    /// browser：是浏览器，外壳接着会去读是哪个网站，用 focus(page:in:) 告诉这里。
    public func focus(app: String, name: @autoclosure () -> String? = nil, browser: Bool = false) {
        guard app != currentApp else { return }
        currentApp = app
        currentAppName = name()
        if browser && spots[app] == nil { spots[app] = .plain }
        plainMode = .en
        readingPage = false
        wanted = nil
        hintAfterPage = browser
        // 换了应用：上次提交的那段不再当上下文，也不再撤回学习
        lastCommit = nil
        undo = nil
        if online {
            queue.append(focusAction(app))
            drain()
        }
        changed()
        if seg == nil && !browser { hintNow() }
    }

    /// 问服务端前台应用的状态；浏览器里问的是网站的（刚进来时先当还在离开时那个网站上）。
    private func focusAction(_ app: String) -> Action {
        switch spot {
        case .app: return .appFocus(app, site: nil, name: currentAppName)
        case let .site(host): return .appFocus(app, site: host, name: nil)
        case .addressBar, .plain: return .appFocus(app, site: "", name: nil)
        }
    }

    /// 外壳开始读浏览器现在在哪个网站上，读完一定会调 focus(page:in:)。
    public func readingPage(in app: String) {
        if app == currentApp { readingPage = true }
    }

    /// 读到了浏览器现在在哪个网站上。读的时候换了应用的话不管。
    public func focus(page: PageFocus, in app: String) {
        guard app == currentApp else { return }
        readingPage = false
        let old = spot
        switch page {
        case let .site(host): spots[app] = .site(host)
        case .addressBar: spots[app] = .addressBar
        case .noSite, .denied: spots[app] = .plain
        case .elsewhere, .noAnswer: break // 看不出来：照旧
        }
        if spot != old {
            // 换了标签页或地方：上次提交的那段不在光标前了
            lastCommit = nil
            undo = nil
            plainMode = .en
            if online, case let .site(host) = spot { queue.append(.appFocus(app, site: host, name: nil)) }
        }
        if let w = wanted {
            wanted = nil
            if online { setMode(w) }
        }
        drain()
        if hintAfterPage {
            // 刚进浏览器：和换应用一样提示一下。稍等一下服务端说的这个网站的状态，免得先闪一个“英”
            hintAfterPage = false
            hintTimer?.cancel()
            hintTimer = scheduler.after(options.hintDelay) { [weak self] in
                guard let self = self, self.seg == nil else { return }
                self.hintNow()
            }
        }
        changed()
    }

    /// 现在打字母会是什么可能变了：变了就更新菜单栏图标，过一小会儿还没变回去再提示。
    private func langMayHaveChanged() {
        let lang = shownLang
        guard lang != seenLang else { return }
        seenLang = lang
        changed()
        hintTimer?.cancel()
        hintTimer = nil
        guard lang != hintedLang else { return }
        hintTimer = scheduler.after(options.hintDelay) { [weak self] in self?.hintNow() }
    }

    /// 马上提示现在的状态；还在等的那次不要了。
    private func hintNow() {
        hintTimer?.cancel()
        hintTimer = nil
        let lang = shownLang
        if lang != seenLang {
            seenLang = lang
            changed()
        }
        hintedLang = lang
        onHint?(lang, link)
    }

    /// 离开了文本框（输入法停用）：还在等的提示不出了，免得画到别的应用上。
    public func cancelHint() {
        hintTimer?.cancel()
        hintTimer = nil
    }

    /// 单按 Shift（需求第 8 节）：有段时切这一段，没有段时切应用的状态并告诉服务端。
    /// 没连上时不起作用（需求第 9 节），但也提示一下（带断开标识）。
    public func toggleLang() {
        guard online else {
            notice = "没连上服务端，切换中英不起作用"
            changed()
            hintNow()
            return
        }
        if let cur = seg {
            fastDigit.note(at: scheduler.now())
            queue.append(.toggleSeg(segId: cur.id))
            // 切成什么由服务端定（刚转成中文时再按是还原字母、仍是中文），回复回来再提示
            drain()
            return
        }
        let lang: Lang = mode == .zh ? .en : .zh
        if readingPage { wanted = lang } else { setMode(lang) }
        drain()
        changed()
        hintNow()
    }

    // MARK: - 上下文后备和撤回学习

    /// 段上屏了：记下上次提交的那段（读不到光标前文字时当上下文）；服务端学过的（segId 不是 nil）可以撤回学习。
    private func committed(_ text: String, segId: String?) {
        lastSizes = text.map { $0.unicodeScalars.count }
        let n = lastSizes.count
        lastPassedDigit = text.last.map { $0.isASCII && $0.isNumber } ?? false
        lastCommit = n > 0 ? (n, n) : nil
        undo = segId.map { (segId: $0, sizes: lastSizes, deleted: 0, at: scheduler.now()) }
    }

    /// 点了鼠标（光标可能挪到别处了）：上次提交的那段不再当上下文，也停止撤回学习。
    public func cursorMoved() {
        lastCommit = nil
        undo = nil
    }

    /// 没有段时放给应用的键：照它挪光标、删字的效果更新上次提交的那段，退格还用来撤回学习。
    private func passedThrough(_ press: KeyPress, at now: TimeInterval) {
        let plain = press.mods.isEmpty
        lastPassedDigit = plain && press.printable.map { $0.count == 1 && $0.first!.isASCII && $0.first!.isNumber } ?? false
        if plain && press.base == "DEL" {
            if let l = lastCommit {
                // 光标正好在那段末尾时这段跟着缩短；删在中间就不再用
                lastCommit = l.keep == l.len && l.keep > 1 ? (l.keep - 1, l.len - 1) : nil
            }
            if var u = undo, link == .online, now - u.at <= TimeInterval(config.undoWindowMs) / 1000, let size = u.sizes.popLast() {
                u.deleted += size
                u.at = now
                undo = u
                queue.append(.commitUndo(segId: u.segId, deleted: u.deleted))
                drain()
            } else {
                undo = nil
            }
            return
        }
        undo = nil
        if plain && press.base == "<left>", let l = lastCommit {
            lastCommit = l.keep > 1 ? (l.keep - 1, l.len) : nil
        } else if plain && press.base == "<right>", let l = lastCommit {
            lastCommit = l.keep < l.len ? (l.keep + 1, l.len) : nil
        } else {
            lastCommit = nil // 别的键：打了字、挪了行，上次提交的那段不再当上下文
        }
    }

    /// 系统要求结束这一段（失去焦点、换了文本框）：马上按显示的文字上屏；在线时再让服务端提交（学习），回的文字不用。
    public func commitComposition(owner: SegmentOwner?) {
        guard let cur = seg, owner == nil || cur.owner === owner else { return }
        var text = shownText(cur)
        seg = nil
        dropQueued(cur.id)
        text = put(text, of: cur)
        let learned = cur.started && link == .online
        committed(text, segId: learned ? cur.id : nil)
        if learned {
            queue.append(.detachedCommit(segId: cur.id))
            drain()
        }
        langMayHaveChanged()
    }

    private func drain() {
        guard !draining else { return }
        draining = true
        defer { draining = false }
        while pending == nil, !queue.isEmpty {
            let a = queue.removeFirst()
            switch a {
            case let .paste(id, segId, at, owner):
                if !handlePaste(id, segId: segId, at: at, owner: owner) { return }
            case let .key(press, segId, at, owner):
                handleQueued(press, segId: segId, at: at, owner: owner)
            case let .detachedCommit(segId):
                if online { request(.segOp(segId: segId, op: "commit", index: nil), key: false) }
            case let .toggleSeg(segId):
                if online, seg?.id == segId, seg!.started {
                    request(.segOp(segId: segId, op: "toggleLang", index: nil), key: true)
                    pending?.toggle = true
                } else if online, seg == nil {
                    toggleLang() // 按的时候段还没上屏完（回车后面马上按的）：当成没有段
                }
            case let .appFocus(app, site, name):
                if online { request(.appFocus(app: app, site: site, name: name), key: false) }
            case let .appLang(app, site, lang):
                if online { request(.appLang(app: app, site: site, lang: lang), key: false) }
            case let .commitUndo(segId, deleted):
                if online { request(.commitUndo(segId: segId, deleted: deleted), key: false) }
            }
        }
        langMayHaveChanged()
    }

    private func handleQueued(_ press: KeyPress, segId: String, at: TimeInterval, owner: SegmentOwner) {
        guard let cur = seg, cur.id == segId else {
            // 截下时有段，现在那段已经提交或取消了（比如回车后马上打的字）：按没有段处理
            guard seg == nil else { return }
            if let lang = startKind(press), !literalAfterDigit(press, owner: owner) {
                openSegment(owner: owner, lang: lang)
                let id = seg!.id
                // 同一段里后面排着的键跟着进新开的这一段
                queue = queue.map { a in
                    if case let .key(p, old, t, o) = a, old == segId { return .key(p, segId: id, at: t, owner: o) }
                    if case let .paste(clip, old, t, o) = a, old == segId { return .paste(clip, segId: id, at: t, owner: o) }
                    return a
                }
                handleQueued(press, segId: id, at: at, owner: owner)
            } else if let ch = press.printable, press.mods.isSubset(of: ["S"]) {
                owner.insert(ch) // 本来该给应用的字，补打进去
                passedThrough(press, at: at)
            } else if press.remote, let late = onLateRemoteKey {
                passedThrough(press, at: at)
                late(press)
            }
            return
        }
        if !cur.started {
            // 开段：这个键就是第一个键
            guard online else {
                // 开段前断了：这个键原样打进去，段丢掉
                seg = nil
                if let ch = press.printable { owner.insert(ch) }
                return
            }
            seg!.started = true
            let first = press.printable
            let isLetter = first.map { $0.count == 1 && $0.unicodeScalars.allSatisfy { ("a"..."z").contains($0) } } ?? false
            seg!.keys = cur.lang == .zh && isLetter ? first : nil
            seg!.also = press.also
            sendStart(seg!)
            if isLetter { pending?.press = (press, at) }
            // 标点开的段：开段时不带字母，标点本身等开段的回复回来后作为第一个键发（排在最前面）
            if cur.lang == .zh && !isLetter {
                queue.insert(.key(press, segId: segId, at: at, owner: owner), at: 0)
            }
            return
        }
        if online { segKey(press, segId: segId, at: at) } else { offlineSegKey(press) }
    }

    private func sendStart(_ s: Seg) {
        request(.segStart(segId: s.id, lang: s.lang == .en ? .en : nil, context: s.context, lastCommit: s.lastCommit, keys: s.keys,
                          also: s.keys == nil ? [] : s.also), key: true)
    }

    /// 丢掉排着的这一段的键和粘贴。
    private func dropQueued(_ segId: String) {
        queue.removeAll {
            switch $0 {
            case let .key(_, id, _, _): return id == segId
            case let .paste(clip, id, _, _):
                if id == segId { clips[clip] = nil }
                return id == segId
            default: return false
            }
        }
    }

    /// 段还没收到服务端的状态时，显示的就是打的字母（断线、失焦时按它上屏）。
    private func shownText(_ s: Seg) -> String {
        if !s.state.units.isEmpty { return s.state.text }
        var text = s.keys ?? ""
        // 英文段还没发开段的消息：排在最前面的是开启键（反引号），只是引导符，不上屏
        var skipLeader = s.lang == .en && !s.started
        for case let .key(p, id, _, _) in queue where id == s.id {
            if skipLeader {
                skipLeader = false
                continue
            }
            if let ch = p.printable, p.mods.isSubset(of: ["S"]) { text += ch }
        }
        return text
    }

    private func opOf(_ press: KeyPress) -> String? {
        if let op = press.op { return op }
        // 按键位表的顺序无所谓：一个键只对一个操作
        for (op, keys) in config.keymap where keys.contains(where: { press.matches($0) }) { return op }
        return nil
    }

    private func segKey(_ press: KeyPress, segId: String, at: TimeInterval) {
        let op = opOf(press)
        // 只是取消候选的高亮、收起英文候选的那一下（dismiss），不算连按两次，免得手快把整段丢掉
        // 屏幕上的键（press.op）只撤一步，取消整段是另一个操作
        if op == "undoLock", press.op == nil, seg?.state.candidates?.dismiss != true {
            if at - lastUndoLockAt <= TimeInterval(config.doubleCancelMs) / 1000 {
                lastUndoLockAt = -.infinity
                request(.segOp(segId: segId, op: "cancel", index: nil), key: true)
            } else {
                lastUndoLockAt = at
                request(.segOp(segId: segId, op: "undoLock", index: nil), key: true)
            }
            return
        }
        lastUndoLockAt = -.infinity
        if let target = press.target, let op = op {
            tap(op, target, segId: segId)
        } else if let op = op {
            request(.segOp(segId: segId, op: op, index: nil), key: true)
            if op == "toggleLang" { pending?.toggle = true }
        } else if let ch = press.printable, press.mods.isSubset(of: ["S"]) {
            request(.segKey(segId: segId, key: ch, unseen: press.unseen, literal: press.literal, also: press.also), key: true)
        }
        pending?.press = (press, at)
        // 其他键（别的快捷键）在段里不起作用
    }

    /// 点了一个候选、改法或者词。点的时候前面可能还有键没回来，轮到时已经变了：候选和改法按字找，词要还在原处，
    /// 找不到就当没点，免得选错。
    private func tap(_ op: String, _ target: KeyPress.Target, segId: String) {
        guard let state = seg?.state else { return }
        let now: [String]
        switch op {
        case "pick": now = state.candidates?.items.map(\.text) ?? []
        case "toggleChange": now = state.changes?.map(\.text) ?? []
        default: now = state.units.map(\.identity)
        }
        let same = now.indices.contains(target.index - 1) && now[target.index - 1] == target.text
        guard let i = same ? target.index - 1 : op == "toWord" ? nil : now.firstIndex(of: target.text) else { return }
        request(.segOp(segId: segId, op: op, index: i + 1), key: true)
    }

    /// 断线时有段：回车按副本原样上屏，单按一次 C-g（或 Esc）丢掉，其他键不起作用（需求 5.6）。
    private func offlineSegKey(_ press: KeyPress) {
        guard let cur = seg else { return }
        switch opOf(press) {
        case "commit":
            let text = shownText(cur)
            seg = nil
            dropQueued(cur.id)
            committed(put(text, of: cur), segId: nil) // 服务端没学，不能撤回
        case "undoLock", "cancel":
            seg = nil
            dropQueued(cur.id)
            cur.owner?.clear()
        default:
            break
        }
    }

    private func changed() {
        onChange?()
    }
}
