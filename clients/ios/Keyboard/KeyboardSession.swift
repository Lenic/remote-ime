// 整个键盘进程一份：转换引擎、连接设置，和报给测试页的数字。

import Network
import RemoteImeKeyboardUI
import RemoteImeMobile
import UIKit

final class KeyboardSession {
    static let shared = KeyboardSession()

    private let store = SharedStore.appGroup()
    private let passwords = SharedStore.groupID().map(KeychainPassword.init(group:))
    private var settings = ServerSettings()
    private lazy var engine = RemoteEngine(
        transport: { [unowned self] in
            // 没设好时不会 start，这里的地址只是占位
            let computer = settings.computer ?? Computer(address: "", fingerprint: "")
            return computer.transport(computer.url ?? URL(string: "wss://127.0.0.1:1")!, settings.network)
        },
        password: { [unowned self] in settings.current.flatMap { passwords?.password(for: $0) } },
        device: { [unowned self] in settings.device(id: deviceID, fallback: UIDevice.current.name) },
        phone: { [unowned self] in usableLocal.map { LocalTransport($0) } },
        hasComputer: { [unowned self] in settings.url != nil }
    )
    /// 手机自己转换；数据没打进来就没有（Engine/build.mjs）
    private lazy var local: LocalEngine? = LocalEngine.Files.bundled().map { files in
        let e = LocalEngine(files: files, words: LocalEngine.ownFolder())
        e.onUnsent = { [weak self] in self?.words.unsent = $0 }
        return e
    }
    /// 现在能用的：开关开着，也没有坏
    private var usableLocal: LocalEngine? {
        guard settings.convertsOnPhone, let e = local, !e.isBroken else { return nil }
        return e
    }
    /// 连着电脑、稳定了这么久，就把手机上的引擎放掉，省内存
    private static let unloadAfter: TimeInterval = 5
    /// 从什么时候起连着电脑；这次连上以后对过词库没有、正在对、引擎放掉了没有
    private var onComputerSince: Date?
    private var wordsTried = false, wordsBusy = false, unloaded = false
    /// 记在键盘自己的设置里
    private var words: WordSync = UserDefaults.standard.data(forKey: "words").flatMap { try? JSONDecoder().decode(WordSync.self, from: $0) } ?? WordSync() {
        didSet { if words != oldValue { UserDefaults.standard.set(try? JSONEncoder().encode(words), forKey: "words") } }
    }
    /// 有没有地方可以转换：手机自己，或者连过的电脑
    private var ready: Bool { settings.url != nil || usableLocal != nil }
    private lazy var deviceID = store?.deviceID() ?? UUID().uuidString
    private weak var view: KeyboardView?
    private var document: TextDocument?
    private var report = KeyboardReport()
    private var timer: Timer?
    private var inEnglishField = false
    /// 键盘开着时看着网络：Wi-Fi 回来了马上重连，不等下一次
    private var path: NWPathMonitor?
    private lazy var lockTest = LockTestTyper(engine: engine) { [weak self] in self?.document }

    /// 横屏时按键分在两边，没上屏的字总是放在中间，不放进输入框
    var split = false {
        didSet { if split != oldValue { engine.inline = settings.inline && !split } }
    }
    /// 没上屏的字放不放进输入框；没开“完全访问”读不到设置，照默认的
    var inline: Bool { (store?.settings ?? ServerSettings()).inline && !split }

    private init() {
        report.version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        let last = store?.report
        engine.semicolonKey = last?.semicolonKey ?? true
        engine.scheme = last?.scheme ?? ""
        engine.onComputerConfig = { [weak self] raw in
            guard let self = self, let store = self.store else { return }
            if store.computerConfig != raw { store.computerConfig = raw }
            self.configureLocal()
        }
        engine.onChange = { [weak self] in self?.render() }
        Signal.settings.observe { [weak self] in
            guard let self = self, self.view != nil else { return }
            self.connect()
        }
        Signal.resetCounts.observe { [weak self] in
            self?.engine.resetRoundTrips()
            self?.usableLocal?.resetNumbers()
        }
        Signal.lockTestStart.observe { [weak self] in if self?.view != nil { self?.lockTest.start() } }
        Signal.lockTestStop.observe { [weak self] in self?.lockTest.stop() }
    }

    func show(_ view: KeyboardView, document: TextDocument, fullAccess: Bool) {
        self.view = view
        self.document = document
        engine.document = document
        view.onKey = { [weak self] in self?.engine.press($0) }
        guard fullAccess, store != nil else {
            engine.stop()
            view.message(fullAccess
                ? "读不到共用文件夹：重新装一次 remote-ime"
                : "还没有“完全访问”，连不上电脑。在 设置 > 通用 > 键盘 > 键盘 > remote-ime 里打开“允许完全访问”", inline: inline)
            view.onKey = nil
            return
        }
        connect()
        watchNetwork()
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
            self?.lookAfterPhone()
            self?.save()
        }
    }

    /// 光标进了哪种输入框（弹出来时、键盘没收起就换了一个框时）。网址和邮箱从英文开始。
    func field(_ type: UIKeyboardType?, isNew: Bool) {
        let english = type == .URL || type == .emailAddress
        guard isNew || english != inEnglishField else { return }
        inEnglishField = english
        engine.enterField(english: english)
    }

    func boxChanged() { engine.boxChanged() }

    /// 收起来了。新的键盘已经弹出来时（换了输入框），旧的收起不算。
    func hide(_ old: KeyboardView) {
        guard view === old else { return }
        lockTest.stop()
        engine.stop()
        path?.cancel()
        path = nil
        timer?.invalidate()
        timer = nil
        save()
        view = nil
        document = nil
    }

    private func watchNetwork() {
        path?.cancel()
        let p = NWPathMonitor()
        p.pathUpdateHandler = { [weak self] in if $0.status == .satisfied { self?.engine.networkIsBack() } }
        p.start(queue: .main)
        path = p
    }

    private func connect() {
        settings = store?.settings ?? ServerSettings()
        view?.showsPreview = settings.keyPreview ?? true
        if corrects != settings.corrects { engine.resetRoundTrips() } // 开着、关着的分开数
        corrects = settings.corrects
        view?.corrects = corrects
        view?.habits = store?.habits ?? TouchHabits()
        engine.inline = settings.inline && !split
        let awake = settings.keepAwake ?? false
        if awake != engine.keepAwake { engine.resetRoundTrips() } // 开着、关着的分开数
        engine.keepAwake = awake
        guard ready else {
            engine.stop()
            view?.message("还没连过电脑：打开 remote-ime 这个 App，点“添加电脑”", inline: inline)
            return
        }
        configureLocal()
        onComputerSince = nil
        engine.start()
        if !settings.convertsOnPhone, localOpened { local?.unload() }
        localOpened = settings.convertsOnPhone
    }

    /// 上次是不是在纠正按偏的键
    private var corrects = true

    /// 手机自己的引擎可能开着（没开过就不用为了放掉它去建一个）
    private var localOpened = false

    private func configureLocal() {
        usableLocal?.configure(computer: store?.computerConfig ?? "", scheme: settings.offlineScheme ?? "")
    }

    /// 每秒看一次。连着电脑时：要对词库就在后台对一次，这次没成下次连上再试；稳定了就把手机上的引擎放掉。
    private func lookAfterPhone() {
        guard engine.status == .ready, !engine.onPhone, let local = usableLocal else {
            (onComputerSince, unloaded) = (nil, false)
            return
        }
        let now = Date()
        if onComputerSince == nil { (onComputerSince, wordsTried, unloaded) = (now, false, false) }
        guard !wordsBusy else { return }
        let computer = settings.current, due = words.isDue(computer, now: now)
        if !wordsTried, due || words.unsent {
            (wordsTried, wordsBusy, unloaded) = (true, true, false)
            local.sync(full: due, request: { [weak self] text, answer in
                if let e = self?.engine { e.exchange(text, answer) } else { answer(nil) }
            }, done: { [weak self] problem in
                guard let self = self else { return }
                self.wordsBusy = false
                self.words.problem = problem ?? ""
                if problem == nil, due { (self.words.at, self.words.computer) = (now, computer) }
            })
        } else if !unloaded, now.timeIntervalSince(onComputerSince ?? now) >= KeyboardSession.unloadAfter {
            unloaded = true
            local.unload()
        }
    }

    private func render() {
        guard ready else { return }
        var status = engine.status
        // 有好几台时写明是哪台没连上：可能是换了地方，忘了切
        if case let .unavailable(why) = status, settings.computers.count > 1, let computer = settings.computer {
            status = .unavailable("\(computer.title)：\(why)")
        }
        view?.show(engine.snapshot, status: status)
    }

    private func save() {
        report.at = Date()
        report.network = settings.network
        report.online = engine.status == .ready
        if case let .unavailable(why) = engine.status { report.reason = why } else { report.reason = "" }
        report.onPhone = engine.onPhone
        report.computerProblem = engine.computerProblem
        report.phoneKeys = settings.convertsOnPhone ? engine.phoneTrips.summary : nil
        report.words = settings.convertsOnPhone ? words : nil
        if let local = usableLocal { local.numbers { [weak self] in self?.report.local = $0 } } else if !settings.convertsOnPhone { report.local = nil }
        if !ready { report.reason = "还没添加电脑" }
        report.connectMs = engine.connectTime.map { $0 * 1000 }
        report.keys = engine.roundTrips.summary
        report.memory = report.memory.now()
        report.semicolonKey = engine.semicolonKey
        report.scheme = engine.scheme
        try? store?.save(report)
    }
}

/// 锁屏测试时装作在接收电脑的按键：每 0.4 秒替人按一个键，手不碰屏幕。
/// 打的是固定的几个字母，打完就删掉，不上屏，服务端也就不会学；另外往输入框里放一个点再删掉，和真的接收时一样有字进出。
private final class LockTestTyper {
    private let engine: KeyboardEngine
    private let document: () -> TextDocument?
    private var timer: Timer?
    private var step = 0

    init(engine: KeyboardEngine, document: @escaping () -> TextDocument?) {
        self.engine = engine
        self.document = document
    }

    func start() {
        guard timer == nil, engine.snapshot.isEmpty else { return }
        step = 0
        timer = Timer.scheduledTimer(withTimeInterval: 0.4, repeats: true) { [weak self] _ in self?.tick() }
    }

    func stop() {
        guard timer != nil else { return }
        timer?.invalidate()
        timer = nil
        // 打到一半的删干净：最多两个字
        for _ in 0..<4 where !engine.snapshot.isEmpty { engine.press(.delete) }
    }

    private func tick() {
        // 要一直停在中文；切到英文时字母会直接进输入框
        guard engine.status == .ready, !engine.snapshot.english else { return }
        let keys: [KeyAction] = [.letter("n"), .letter("i"), .letter("h"), .letter("k")]
        if step < keys.count {
            engine.press(keys[step])
            step += 1
        } else if !engine.snapshot.isEmpty {
            engine.press(.delete)
        } else {
            step = 0
            document()?.insert("·")
            document()?.deleteBackward()
        }
    }
}
