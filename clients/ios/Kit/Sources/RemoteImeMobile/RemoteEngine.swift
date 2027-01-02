// 转换交给电脑上的服务端；没连上时交给手机自己（Local/）。发键、断线、重连都用两个客户端共用的状态机（ImeClient），
// 这里多管这几件事：
//
//   手机和电脑两条线路，状态机只认一条：弹出来先用手机自己的，马上能打；同时在后台连电脑（Standby），连好了、
//   手上这段打完了才换：停了 switchAfter，或者开始打下一段，就换过去。电脑断了，状态机照断线重连的规矩换到手机这条，打到一半的段接着打。
//   手机不能自己转换时（关掉了、没打开）只有电脑一条，下面几条说的“没连上”就是这时候
//
//   没连上时按的键先排着（held），照字母显示在键盘上方，连上再按顺序发。不能像 macOS 那样当英文放出去：
//   键盘每次弹出来都要重连，开头的一两个字母会变成英文。只有点了“上屏”，才照看到的放进输入框
//
//   连着时断了：路上的、排着的键也收回到 held，连上重新发，一个不丢
//
//   过了 offlineAfter 还没连上，就算“没连上”：没有段时字母照英文进输入框（键盘上写着原因），有段或者有排着的键时接着排
//
//   状态点：等了 busyAfter 还没有结果是“在等”，没连上是“没连上”
//
//   连着时按了字母，过一会儿（echoDelay）还没有结果，就先把字母显示出来，结果到了再换成汉字
//
//   连着时没有段的键（空格、回车、英文状态的字母）直接进输入框
//
//   别的电脑转来的键（远程打字）当成自己键盘上按的，和手机上按的排在一起、先后不乱；那边不打了，没上屏的段照显示的上屏。
//   中间断了，段和还没有结果的键都留着，连上接着打。
//   接收时手机上的按键收起来（snapshot.keysHidden），停下、断开 keysBackAfter 以后才放出来：切去看一眼别的窗口、
//   断一下马上连上，键盘不会跟着一高一矮。要在手机上打字，点“键盘”马上放出来，一直到这次接收结束

import Foundation
import RemoteImeCore

public final class RemoteEngine: KeyboardEngine {
    /// 没连上时最多替人排几个键，再多就不收
    static let maxHeld = 100
    /// 按下以后等多久还没有结果，就先显示字母。平常二十毫秒上下就回来，不会闪
    static let echoDelay: TimeInterval = 0.05
    /// 等多久还没有结果，状态点就转圈；多久还没连上，就说没连上。
    /// 开着低电量模式时 95% 的键在 0.163 秒以内，原来的 0.15 秒会老是闪
    static let busyAfter: TimeInterval = 0.5
    static let offlineAfter: TimeInterval = 1
    /// 不接收了以后，过多久放出按键
    static let keysBackAfter: TimeInterval = 3
    /// 不让 Wi-Fi 睡着：最后一个键以后再管这么久，每隔这么久发一个小包
    static let awakeFor: TimeInterval = 1.5
    static let awakeEvery: TimeInterval = 0.04
    /// 最后一个键以后停这么久才从手机换到电脑：刚上屏又退格，还要告诉学了它的那一边
    static let switchAfter: TimeInterval = 1
    /// 手机自己在转换时，没连上电脑隔多久再试。试完这几次就停，省电：换了网、重新弹出来、点了状态点再从头来。
    /// 密码输错太多次被锁了，试得慢些
    static let callAgain: [TimeInterval] = [0.5, 1, 2, 5, 15, 30]
    static let callAgainLocked: TimeInterval = 30
    /// 点了状态点没连上，原因写多久
    static let noticeFor: TimeInterval = 4
    /// 像是点了“发送”，等 App 做完要多久才动框：隔 0.03 秒以内会让“信息”下一条发不出去，0.1 秒起就没事，留一点余量
    static let sentAfter: TimeInterval = 0.15

    public var onChange: (() -> Void)?
    /// 换了输入框的，内嵌的段留在原来那个里面
    public var document: TextDocument? {
        get { box.document }
        set {
            guard newValue !== box.document else { return }
            let hadText = !box.marked.isEmpty
            leave(writing: false)
            box.document = newValue
            // 系统有时在同一个框里重建键盘：带标记的还在，不去掉的话，下一段会把它换掉。真换了框就什么都不会发生
            if hadText { newValue?.unmark() }
        }
    }
    /// 内嵌：没上屏的字放在输入框里。接收电脑的按键时不管它，总是画在键盘上
    public var inline = false {
        didSet { if inline != oldValue { changed() } }
    }
    /// 从弹出来到能打字用了多久（秒）
    public private(set) var connectTime: TimeInterval?
    public private(set) var roundTrips = RoundTrips()
    /// 手机自己转换时的
    public private(set) var phoneTrips = RoundTrips()
    /// 现在是手机自己在转换
    public private(set) var onPhone = false
    /// 手机自己转换时，为什么没连上电脑；正在连、连上了是空的
    public private(set) var computerProblem = ""
    /// 电脑给的整份配置（那一帧的原文）
    public var onComputerConfig: ((String) -> Void)?
    /// 打字时不让 Wi-Fi 睡着
    public var keepAwake = false
    /// 放不放分号键。没连上时照上次的，免得每次弹出来都跳一下；键盘存着它，进程没了再开时交回来
    public var semicolonKey = true
    /// 双拼方案的名字，写在空格上；和 semicolonKey 一样，没连上时照上次的
    public var scheme = ""

    private let computerLine: () -> Transport
    private let phoneLine: () -> Transport?
    private let hasComputer: () -> Bool
    private let password: () -> String?
    private let options: ImeClient.Options
    /// 状态机要连的下一条线路
    private final class Line { var next: Transport?; var pick: () -> Void = {} }
    private let line = Line()
    /// 在后台连电脑
    private var standby: Standby?
    private var callTimer: Cancellable?
    private var calls = 0
    /// 试够次数停下了，不是要人来改的那种
    private var gaveUp = false
    /// 人点了状态点，等着这一次连得上连不上
    private var asked = false
    private var notice = ""
    private var noticeTimer: Cancellable?
    /// 弹出来了、还没收起
    private var running = false
    private var pressedAt: TimeInterval = -.infinity
    private var switchTimer: Cancellable?

    private let client: ImeClient
    private let scheduler: Scheduler
    private let box: InlineBox
    /// 没上屏的字像是发出去了，等着清掉框里留下的那份
    private var sentTimer: Cancellable?
    /// 等的时候按的打字键，清掉以后再打
    private var afterSent: [KeyAction] = []
    /// 段的字已经在输入框里了，不用再插
    private var inPlace = false
    /// 上次照看到的上屏是什么时候：在那以前按的都在里面了，断线收回来的不再重来
    private var shownAt: TimeInterval = -.infinity
    private var held: [Held] = []
    /// 现在的段里有电脑转来的键：那边不打了要上屏。手机上自己打的不动
    private var remoteTyped = false
    /// 正在接收，刚停下、刚断的那一会儿也算；人点了“键盘”，要手机上的按键
    private var receiving = false, keysWanted = false
    /// 停下以后等着放出按键
    private var receivingEnds: Cancellable?
    private var state: SegmentState?
    private var startedAt: TimeInterval?
    /// 从什么时候起没连着；因为按键没有回复才断的，从按那个键算起
    private var downSince: TimeInterval?
    /// 键盘正在收起来或者重新弹出来
    private var switching = false
    private var retriedAt: TimeInterval = -.infinity
    /// 上次把排着的键发出去是什么时候
    private var flushedAt: TimeInterval = -.infinity
    private var awakeUntil: TimeInterval = 0
    private var awakeTimer: Cancellable?

    /// 排着的键：手机上按的，或者电脑转来的
    private enum Held {
        case touch(KeyAction)
        case remote(KeyPress, at: TimeInterval)

        var text: String? {
            switch self {
            case let .touch(key): return RemoteEngine.text(key)
            case let .remote(press, _): return press.printable
            }
        }
    }

    /// transport 连电脑；phone 是手机自己转换的线路，现在不能就给 nil；hasComputer 是设好电脑了没有。
    /// device 是这台手机的编号和名字：给了就能接收别的电脑转来的按键
    public init(transport: @escaping () -> Transport, password: @escaping () -> String?, device: (() -> RemoteDevice)? = nil,
                phone: @escaping () -> Transport? = { nil }, hasComputer: @escaping () -> Bool = { true },
                scheduler: Scheduler = MainScheduler()) {
        var options = ImeClient.Options()
        options.name = "ios"
        options.reconnectDelays = [0.1, 0.5, 1]
        options.device = device
        options.whereToSet = "打开 remote-ime 这个 App 填"
        self.scheduler = scheduler
        box = InlineBox(scheduler: scheduler)
        (computerLine, phoneLine, self.hasComputer, self.password, self.options) = (transport, phone, hasComputer, password, options)
        // 状态机每次连都先问密码、再要连接：问密码时就定下走哪条
        client = ImeClient(transport: { [line] in line.next ?? transport() }, password: { [line] in
            line.pick()
            return line.next == nil ? password() : "-"
        }, scheduler: scheduler, options: options)
        line.pick = { [weak self] in self?.pickLine() }
        client.onChange = { [weak self] in self?.clientChanged() }
        client.onKeyReply = { [weak self] in
            guard let self = self else { return }
            if self.onPhone { self.phoneTrips.add($0, server: $1, char: $2) } else { self.roundTrips.add($0, server: $1, char: $2) }
        }
        client.onConfig = { [weak self] in
            guard let self = self, !self.onPhone else { return }
            self.onComputerConfig?($0)
        }
        client.onUnsent = { [weak self] in self?.takeBack($0) }
        client.onRemoteKey = { [weak self] in self?.remoteKey($0, at: $1) }
        client.onRemoteStop = { [weak self] in self?.remoteStopped() }
        client.onLateRemoteKey = { [weak self] in self?.passThrough($0) }
    }

    public var status: EngineStatus {
        if client.link == .online { return .ready }
        return offline ? .unavailable(client.failure.isEmpty ? "正在连电脑，还没有回应" : client.failure) : .connecting
    }

    /// 可以说“没连上”了：断了一会儿，或者不会自己再试
    private var offline: Bool {
        client.link != .online && (!client.retrying || waited(downSince, RemoteEngine.offlineAfter))
    }

    private func waited(_ since: TimeInterval?, _ time: TimeInterval) -> Bool {
        since.map { scheduler.now() - $0 >= time - 0.001 } ?? false
    }

    private var freshness: SegmentSnapshot.Freshness {
        if offline { return .offline }
        return waited(client.link == .online ? client.waitingSince : downSince, RemoteEngine.busyAfter) ? .waiting : onPhone ? .phone : .latest
    }

    public var snapshot: SegmentSnapshot {
        var s = SegmentSnapshot()
        s.english = client.shownLang == .en
        s.semicolonKey = semicolonKey
        s.scheme = scheme
        s.freshness = freshness
        s.calling = asked
        s.notice = notice
        s.receiving = receiving
        s.keysHidden = receiving && !keysWanted
        s.inline = showsInline
        if sentTimer != nil { return s } // 像是发出去了：候选马上收起来，框里的等一会儿再清
        s.waiting = late + held.compactMap(\.text).joined()
        guard let state = state else { return s }
        s.parts = state.units.map { .init($0.display, locked: $0.locked, separated: $0.sep == true, converted: $0.keys != nil) }
        s.cursor = state.cursor
        s.picking = state.picking == true
        s.changes = (state.changes ?? []).map { .init($0.text, applied: $0.applied == true, digit: $0.digit) }
        if let bar = state.candidates {
            s.candidates = bar.items.map(\.text)
            s.highlight = bar.items.indices.contains(bar.highlight) ? bar.highlight : nil
            s.hasPrevious = bar.page > 0
            s.hasNext = bar.page + 1 < bar.pages
            if bar.pages > 1 { s.page = "\(bar.page + 1)/\(bar.pages)" }
        }
        return s
    }

    /// 按了一会儿还没有结果的字母。排着的时候已经显示过的，发出去以后接着显示，不闪一下。
    private var late: String {
        let before = scheduler.now() - RemoteEngine.echoDelay + 0.001
        return client.unanswered.prefix { $0.at <= max(before, flushedAt) }.map(\.text).joined()
    }

    // MARK: - 内嵌

    private var showsInline: Bool { inline && !receiving }

    /// 放进输入框的字。没上屏就点 App 自己的“发送”，框里有什么就发出去什么，所以只放上屏时会有的字：
    /// 不像 macOS 那样括起锁定的词、画分隔符。按了一会儿还没有结果的字母在光标那里。
    private var look: (text: String, cursor: Int) {
        // 英文段刚打开、还没有内容：只有引导符
        if let s = state, s.units.isEmpty, let leader = s.leader { return (leader, leader.utf16.count) }
        return plain(late + held.compactMap(\.text).joined())
    }

    /// 照看到的上屏时该有的字：刚按下、还没显示的字母也算上。
    private var plainText: String { plain(client.unanswered.map(\.text).joined() + held.compactMap(\.text).joined()).text }

    /// waiting 放在光标那里，光标在它后面
    private func plain(_ waiting: String) -> (text: String, cursor: Int) {
        let units = state?.units.map(\.text) ?? [], at = min(max(0, state?.cursor ?? 0), units.count)
        let before = units[..<at].joined() + waiting
        return (before + units[at...].joined(), before.utf16.count)
    }

    private func changed() {
        // 像是发出去了、App 还没做完时不动框，迟到的结果也不放进去
        if sentTimer == nil {
            let shown = showsInline ? look : ("", 0)
            box.mark(shown.0, cursor: shown.1)
        }
        onChange?()
        switchWhenIdle()
    }

    /// 照看到的上屏，一次放进去；服务端还连着的话照样学。
    private func commitShown(writing: Bool = true) {
        let text = plainText
        held = []
        inPlace = true
        client.commitComposition(owner: self)
        inPlace = false
        shownAt = scheduler.now()
        state = nil
        if writing { box.commit(text) }
    }

    /// 键盘收起来、换了输入框：没上屏的字留在原来的框里，就是上屏了。和 macOS 点了别处一样，不带到下一个框里。
    private func leave(writing: Bool) {
        guard showsInline else { return }
        if finishSent() { return } // 刚发出去就收键盘、换框：留下的那份不能再上屏一遍
        if client.hasSegment || !held.isEmpty { commitShown(writing: writing) }
        if writing { box.flush() }
        box.letGo()
        client.cursorMoved()
    }

    /// 系统说输入框里变了。自己放带标记的字，系统不会说；弹出来那一下会说，这时还没有带标记的字。
    /// 所以有带标记的字时来了通知，就是 App 动过框。看得出变了的马上放手；看不出的，是“信息”把字发出去了、
    /// 系统又把带标记的留在框里（docs/architecture.md 1.4 第 36 条）。通知会连着来两次，等它做完再清掉留下的。
    public func boxChanged() {
        guard showsInline, !box.marked.isEmpty else { return }
        if box.isElsewhere, !box.isLeftover {
            sentTimer?.cancel()
            sentTimer = nil
            leave(writing: false)
            changed()
            typeAfterSent()
        } else if sentTimer == nil {
            sentTimer = scheduler.after(RemoteEngine.sentAfter) { [weak self] in
                guard let self = self else { return }
                if !self.finishSent() { self.changed() } // 等的时候转了横屏，字不在框里了：照样显示
                self.typeAfterSent()
            }
            onChange?()
        }
    }

    private func typeAfterSent() {
        let keys = afterSent
        afterSent = []
        keys.forEach(press)
    }

    /// 等着清掉的马上清掉：那一段当作上屏了，照样学。
    @discardableResult
    private func finishSent() -> Bool {
        guard let timer = sentTimer else { return false }
        timer.cancel()
        sentTimer = nil
        guard showsInline, !box.marked.isEmpty else { return false }
        if client.hasSegment || !held.isEmpty { commitShown(writing: false) }
        box.wipe()
        client.cursorMoved()
        changed()
        return true
    }

    /// 没上屏的字已经被 App 拿走了（点了“发送”）：当作上屏了，不再放一遍。
    private func letGoIfTaken() -> Bool {
        guard showsInline, box.isTaken else { return false }
        leave(writing: false)
        changed()
        return true
    }

    public func start() {
        startedAt = scheduler.now()
        connectTime = nil
        running = true
        hangUp()
        switching = true
        client.reconnect()
        switching = false
        down(since: scheduler.now())
    }

    public func stop() {
        leave(writing: true)
        afterSent = []
        startedAt = nil
        running = false
        hangUp()
        switching = true
        client.stop()
        switching = false
    }

    public func networkIsBack() {
        client.retryNow()
        // 网络换了，正连到一半的那次多半走的是原来的网，不等它超时；已经连好的不动，断没断它自己会发现
        if standby.map({ !$0.isReady }) ?? (callTimer != nil || gaveUp) { callAfresh() }
    }

    /// 从头来一轮：马上连，没连上再试那几次。
    private func callAfresh() {
        standby?.close()
        standby = nil
        calls = 0
        callComputer()
    }

    /// 人点了状态点。手机自己在转换时在后台连，不耽误打字；手机转换不了时本来就一直在试，只是不等下一次。
    private func callNow() {
        guard running else { return }
        if onPhone {
            guard !asked, standby?.isReady != true else { return }
            tell("")
            guard hasComputer() else { return tell("还没添加电脑：打开 remote-ime 这个 App") }
            asked = true
            callAfresh()
            changed()
        } else if client.link != .online {
            // 密码不对这种不会自己再试的，也照人说的试一次
            if client.retrying { client.retryNow() } else { client.reconnect() }
            down(since: scheduler.now())
            changed()
        }
    }

    /// 点状态点的结果：没连上就写几秒原因，连上了是空的。
    private func tell(_ why: String) {
        asked = false
        notice = why
        noticeTimer?.cancel()
        noticeTimer = why.isEmpty ? nil : scheduler.after(RemoteEngine.noticeFor) { [weak self] in self?.tell("") }
        changed()
    }

    public func resetRoundTrips() { (roundTrips, phoneTrips) = (RoundTrips(), RoundTrips()) }

    // MARK: - 手机和电脑两条线路

    private func pickLine() {
        if let s = standby, s.isReady {
            standby = nil
            (line.next, onPhone) = (s, false)
            return
        }
        line.next = phoneLine()
        onPhone = line.next != nil
        if onPhone { callComputer() } else { hangUp() }
    }

    /// 在后台连电脑。
    private func callComputer() {
        callTimer?.cancel()
        callTimer = nil
        gaveUp = false
        guard running, onPhone, standby == nil, hasComputer() else { return }
        guard let pw = password(), !pw.isEmpty else {
            computerProblem = "还没设密码：\(options.whereToSet)"
            if asked { tell(computerProblem) }
            return
        }
        let hello = ClientMessage.hello(password: pw, clientVersion: options.version, client: options.name, device: options.device?())
        let s = Standby(computerLine(), hello: hello.json(seq: 0), scheduler: scheduler)
        standby = s
        s.onReady = { [weak self] in
            self?.calls = 0
            self?.computerProblem = ""
            if self?.asked == true { self?.tell("") }
            self?.switchWhenIdle()
        }
        s.onFail = { [weak self] why, code in
            guard let self = self else { return }
            self.standby = nil
            self.computerProblem = code == "bad_password" ? "密码不对：\(self.options.whereToSet)" : why
            if self.asked { self.tell(self.computerProblem) }
            // 要人来改的不再试，下次弹出来、改了设置再说
            if why == WebSocketTransport.refusedCertificate || code.map({ $0 != "locked_out" && $0 != "timeout" }) ?? false { return }
            guard self.calls < RemoteEngine.callAgain.count else { return self.gaveUp = true }
            let wait = code == "locked_out" ? RemoteEngine.callAgainLocked : RemoteEngine.callAgain[self.calls]
            self.calls += 1
            self.callTimer = self.scheduler.after(wait) { [weak self] in self?.callComputer() }
        }
        s.call()
    }

    private func hangUp() {
        standby?.close()
        standby = nil
        callTimer?.cancel()
        callTimer = nil
        switchTimer?.cancel()
        switchTimer = nil
        calls = 0
        gaveUp = false
        computerProblem = ""
        asked = false
        notice = ""
        noticeTimer?.cancel()
        noticeTimer = nil
    }

    /// 电脑连好了：手上没有在打的就换过去。电脑上有人要往这里打字时马上换，打到一半的段带过去接着打。
    private func switchWhenIdle() {
        guard let s = standby, s.isReady, onPhone, switchTimer == nil else { return }
        guard s.isReceiving || (!client.hasSegment && held.isEmpty && client.idle) else { return }
        let wait = s.isReceiving ? 0 : max(0, pressedAt + RemoteEngine.switchAfter - scheduler.now())
        switchTimer = scheduler.after(wait) { [weak self] in
            guard let self = self else { return }
            self.switchTimer = nil
            guard let s = self.standby, s.isReady else { return }
            let idle = !self.client.hasSegment && self.held.isEmpty && self.client.idle
            let quiet = self.scheduler.now() - self.pressedAt >= RemoteEngine.switchAfter - 0.001
            if s.isReceiving || idle && quiet { self.client.reconnect() } else { self.switchWhenIdle() }
        }
    }

    /// 和电脑一问一答，见 ImeClient.exchange；手机自己在转换时回 nil
    public func exchange(_ message: String, _ done: @escaping (String?) -> Void) {
        if onPhone { done(nil) } else { client.exchange(message, done) }
    }

    /// 没连着了：到时间把状态点换掉。
    private func down(since: TimeInterval) {
        downSince = since
        for t in [RemoteEngine.busyAfter, RemoteEngine.offlineAfter] {
            _ = scheduler.after(max(0, since + t - scheduler.now())) { [weak self] in
                if let self = self, self.downSince == since { self.changed() }
            }
        }
    }

    public func enterField(english: Bool) {
        client.enterField(english: english)
        changed()
    }

    public func press(_ key: KeyAction) {
        if key == .callComputer { return callNow() }
        // 打字的键算新的一段；上屏、删除、选候选这些是冲着已经发出去的那段按的，不做
        let isNew: Bool
        switch key {
        case .letter, .symbol, .toggleLang, .showKeys: isNew = true
        default: isNew = false
        }
        if sentTimer != nil {
            if isNew { afterSent.append(key) }
            return
        }
        // 点了“发送”，系统不一定告诉键盘，所以每次按键也看
        if letGoIfTaken(), !isNew { return }
        // 电脑已经连好了：新的一段从第一个键起就用电脑的
        if case .letter = key, onPhone, let s = standby, s.isReady, !client.hasSegment, held.isEmpty, client.idle {
            switchTimer?.cancel()
            switchTimer = nil
            client.reconnect()
        }
        pressedAt = scheduler.now()
        if key == .showKeys {
            keysWanted = receiving && !keysWanted
            changed()
            return
        }
        if held.isEmpty, !client.hasSegment { remoteTyped = false }
        if client.link == .online && held.isEmpty {
            send(key)
            sent()
        } else {
            hold(key)
            // 人又开始打字了就马上试，不等下一次；最多一秒一次
            if scheduler.now() - retriedAt >= 1 {
                retriedAt = scheduler.now()
                client.retryNow()
            }
        }
        changed()
    }

    /// 发了一个键：过一会儿还没有结果就先显示字母，再久就转圈。
    private func sent() {
        if !client.unanswered.isEmpty {
            _ = scheduler.after(RemoteEngine.echoDelay) { [weak self] in
                if let self = self, !self.late.isEmpty { self.changed() }
            }
        }
        if client.waitingSince != nil {
            _ = scheduler.after(RemoteEngine.busyAfter) { [weak self] in
                if let self = self, self.client.link == .online, self.freshness == .waiting { self.changed() }
            }
        }
        stayAwake()
    }

    // MARK: - 别的电脑转来的键

    private func remoteKey(_ press: KeyPress, at: TimeInterval) {
        flush() // 刚连上，手机上按的还排着：排在它们后面
        remoteTyped = true
        send(press, at: at)
        sent()
        changed()
    }

    private func remoteStopped() {
        flush()
        // 排在已经收到的键后面
        if remoteTyped, client.hasSegment { send(.commit) }
        remoteTyped = false
    }

    private func send(_ press: KeyPress, at: TimeInterval) {
        if press.name == KeyName.toggle { return client.toggleLang() }
        if !client.handle(press, owner: self, at: at) { passThrough(press) }
    }

    /// 没有段时：打字、删字、换行、左右挪一个字；别的（上下、Tab、快捷键）手机上没有对应的，不管。
    private func passThrough(_ press: KeyPress) {
        if let c = press.printable { return passThrough(.symbol(c)) }
        guard press.mods.isEmpty else { return }
        switch press.base {
        case "DEL": passThrough(.delete)
        case "RET": passThrough(.commit)
        case "<left>": passThrough(.move(-1))
        case "<right>": passThrough(.move(1))
        default: break
        }
    }

    // MARK: - 没连上时

    /// again 是断线时收回来的：是连着的时候按的，不当英文放出去。
    private func hold(_ key: KeyAction, again: Bool = false) {
        // 没有在打的中文：和键盘没有服务端时一样，直接进输入框
        let nothing = held.isEmpty && !client.hasSegment
        switch key {
        case .letter where nothing && (client.mode == .en || offline && !again):
            passThrough(key)
        case .symbol where nothing:
            passThrough(key)
        case .letter, .symbol,
             .space where !nothing:
            if held.count < RemoteEngine.maxHeld { held.append(.touch(key)) }
            flush()
        case .cancel:
            held = []
            if client.hasSegment { send(key) }
        case .delete where !held.isEmpty, .undo where !held.isEmpty:
            held.removeLast()
        case .commit where !nothing:
            if showsInline { return commitShown() }
            // 照看到的上屏：先是段的副本，再是排着的字母
            client.commitComposition(owner: self)
            let text = held.compactMap(\.text).joined()
            held = []
            if !text.isEmpty { box.insert(text) }
        case .space where nothing, .delete where nothing, .commit where nothing:
            passThrough(key)
        case .move where nothing:
            client.cursorMoved()
            passThrough(key)
        case .toggleLang:
            client.toggleLang() // 没连上时不起作用
        default:
            break // 选候选、点词、撤销，还有挪光标、删段里的字：连上再说
        }
    }

    /// 断了、收起来时还没有结果的键：照没连上时按的处理。
    private func takeBack(_ keys: [(press: KeyPress, at: TimeInterval)]) {
        if !switching, let first = keys.first { down(since: first.at) }
        let later = held
        held = []
        for k in keys {
            if !k.press.remote, k.at <= shownAt { continue }
            if k.press.remote {
                // 收起来时的回车和下面的“上屏”一样不要；别的原样重来，C-g、选候选的数字也在内
                if switching, k.press.base == "RET" { continue }
                if held.count < RemoteEngine.maxHeld { held.append(.remote(k.press, at: k.at)) }
                continue
            }
            guard let action = RemoteEngine.typedAction(k.press) else { continue }
            // 键盘在收起来，这时往输入框里放字靠不住：段留着，下次弹出来再点上屏
            if switching, action == .commit { continue }
            hold(action, again: true)
        }
        held += later
    }

    /// 重新按有意义的键；选候选、点词这些是照当时看到的点的，不重来。
    private static func typedAction(_ p: KeyPress) -> KeyAction? {
        switch p.op {
        case nil: return p.printable.map { p.literal ? .symbol($0) : .letter($0, also: p.also) }
        case "space": return .space
        case "deleteLeft": return .delete
        case "commit": return .commit
        default: return nil
        }
    }

    /// 连上了：排着的按顺序发。
    private func flush() {
        guard client.link == .online, !held.isEmpty else { return }
        flushedAt = scheduler.now()
        while client.link == .online, !held.isEmpty {
            switch held.removeFirst() {
            case let .touch(key): send(key)
            case let .remote(press, at): send(press, at: at)
            }
        }
    }

    private func updateReceiving() {
        if client.receivingFrom != nil {
            receivingEnds?.cancel()
            receivingEnds = nil
            receiving = true
        } else if receiving, receivingEnds == nil {
            receivingEnds = scheduler.after(RemoteEngine.keysBackAfter) { [weak self] in
                guard let self = self else { return }
                self.receivingEnds = nil
                self.receiving = false
                self.keysWanted = false
                self.changed()
            }
        }
    }

    private func clientChanged() {
        updateReceiving()
        if client.link == .online {
            downSince = nil
            updateScheme()
            if let at = startedAt {
                connectTime = scheduler.now() - at
                startedAt = nil
            }
            if !held.isEmpty {
                // 等状态机把登录这一步做完（有段时要先发回去接着编辑），再发排着的键
                _ = scheduler.after(0) { [weak self] in
                    self?.flush()
                    self?.changed()
                }
            }
        } else if downSince == nil {
            down(since: scheduler.now())
        }
        changed()
    }

    /// 正打着的段还按原来的方案转，等它没了再换。旧服务端不说：放着，多一个键不碍事，少了打不出“行”。
    private func updateScheme() {
        guard client.link == .online, state == nil, held.isEmpty else { return }
        semicolonKey = client.config.semicolonKey ?? true
        scheme = client.config.scheme ?? ""
    }

    // MARK: - 连着时

    /// 手机的 Wi-Fi 一闲下来就睡，回来的包要等它醒，一下多出 0.1 秒：打字的时候不停发小包，不让它睡。
    private func stayAwake() {
        guard keepAwake, !onPhone else { return }
        awakeUntil = scheduler.now() + RemoteEngine.awakeFor
        guard awakeTimer == nil else { return }
        awakeTimer = scheduler.every(RemoteEngine.awakeEvery) { [weak self] in
            guard let self = self else { return }
            if self.client.link == .online, self.scheduler.now() < self.awakeUntil { return self.client.nudge() }
            self.awakeTimer?.cancel()
            self.awakeTimer = nil
        }
    }

    private func send(_ key: KeyAction) {
        if case .toggleLang = key { return client.toggleLang() }
        if case let .move(n) = key { return move(n) }
        guard let press = keyPress(key) else { return }
        switch key {
        case .letter, .symbol, .space, .delete, .commit:
            if !client.handle(press, owner: self) { passThrough(key) }
        default:
            // 只对段起作用的
            if client.hasSegment { _ = client.handle(press, owner: self) }
        }
    }

    /// 一个字一个字地挪：服务端只有左移、右移一个字的操作。
    private func move(_ n: Int) {
        for _ in 0..<abs(n) {
            // 已经到头了就不发，手指还在往外滑时不白跑
            if let s = state, client.waitingSince == nil, n < 0 ? s.cursor == 0 : s.cursor >= s.units.count { return }
            let press = KeyPress(mods: [], base: n < 0 ? "<left>" : "<right>", op: n < 0 ? "left" : "right")
            if !client.handle(press, owner: self) { box.moveCursor(n < 0 ? -1 : 1) }
        }
    }

    /// 没有段时键盘自己做的事。
    private func passThrough(_ key: KeyAction) {
        switch key {
        case .delete: box.deleteBackward()
        case .commit: box.insert("\n")
        case let .move(n): box.moveCursor(n)
        default: RemoteEngine.text(key).map { box.insert($0) }
        }
    }

    private static func text(_ key: KeyAction) -> String? {
        switch key {
        case let .letter(c, _), let .symbol(c): return c
        case .space: return " "
        default: return nil
        }
    }

    private func keyPress(_ key: KeyAction) -> KeyPress? {
        switch key {
        case let .letter(c, also):
            var p = KeyPress(mods: [], base: c, printable: c)
            p.also = also
            return p
        case let .symbol(c):
            var p = KeyPress(mods: [], base: c, printable: c)
            p.literal = true
            return p
        case .space: return KeyPress(mods: [], base: "SPC", printable: " ", op: "space")
        case .delete: return KeyPress(mods: [], base: "DEL", op: "deleteLeft")
        case .commit: return KeyPress(mods: [], base: "RET", op: "commit")
        case let .pick(i, text): return .pick(i + 1, text: text)
        case let .change(i, text): return .toggleChange(i + 1, text: text)
        case let .word(i): return state.flatMap { $0.units.indices.contains(i) ? .toWord(i + 1, unit: $0.units[i]) : nil }
        case .end: return KeyPress(mods: [], base: "<end>", op: "end")
        case .undo: return KeyPress(mods: [], base: "<undo>", op: "undoLock")
        case .cancel: return KeyPress(mods: [], base: "<cancel>", op: "cancel")
        case .pageNext: return KeyPress(mods: [], base: "<next>", op: "pageNext")
        case .pagePrev: return KeyPress(mods: [], base: "<prior>", op: "pagePrev")
        case .toggleLang: return KeyPress(mods: [], base: "<lang>", op: "toggleLang")
        case .move, .showKeys, .callComputer: return nil // 见 move()、press()
        }
    }
}

extension RemoteEngine: SegmentOwner {
    public func contextBefore(max: Int) -> String? { box.before.map { String($0.suffix(max)) } }

    /// 段画在键盘上方时，输入框里什么都不放，也不用占位
    public func hold() {}

    public func show(_ state: SegmentState, config: Config) {
        self.state = state
        changed()
    }

    public func clear() {
        state = nil
        updateScheme()
        changed()
    }

    public func insert(_ text: String) {
        state = nil
        updateScheme()
        if inPlace { return }
        box.commit(text)
        changed()
    }
}
