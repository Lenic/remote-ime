// 手机自己转换：服务端的引擎和会话（Engine/main.ts 打成的 engine.js）在 JavaScriptCore 里跑，整句小模型用 VimeML。
// LocalTransport 装成一条连着电脑的连接，键盘的其他部分不知道有什么不同。整个进程一个引擎，键盘收起再弹出不用重开。
//
//   js     引擎，一条自己的队列
//   model  VimeML，另一条：它算着的时候引擎还能动，到了时间上限先出引擎的结果
//
// 学到的词存在键盘自己的文件夹里，不放共用的那个：键盘被挂起时还锁着共用文件夹里的文件，系统会把它关掉。
// 连着电脑时用不到，unload() 整个放掉，下次要用再开。

import Foundation
import JavaScriptCore
import RemoteImeCore

public final class LocalEngine {
    /// 数据放在哪，打包时放进键盘的（Engine/build.mjs）；没放就是 nil，不能自己转换
    public struct Files {
        public var script, dict, model, vocab: URL
        public init(script: URL, dict: URL, model: URL, vocab: URL) { (self.script, self.dict, self.model, self.vocab) = (script, dict, model, vocab) }
        public static func bundled(_ bundle: Bundle = .main) -> Files? {
            guard let s = bundle.url(forResource: "engine", withExtension: "js"), let d = bundle.url(forResource: "sysdict", withExtension: "db"),
                  let m = bundle.url(forResource: "vime", withExtension: "bin"), let v = bundle.url(forResource: "vime-vocab", withExtension: "json")
            else { return nil }
            return Files(script: s, dict: d, model: m, vocab: v)
        }
    }

    /// 测试页要的数字，毫秒。
    public struct Numbers: Codable, Equatable, Sendable {
        /// 引擎、模型各自打开用了多久；模型没打开时是 nil
        public var engineMs = 0.0
        public var modelMs: Double?
        /// 模型每次打分
        public var scores = RoundTrips.Stats()
        public var asked = 0
        /// 等到时间上限还没算完、先出引擎结果的有几次
        public var late = 0
        public var problem = ""
        public init() {}
    }

    private let files: Files
    /// 学到的词放在哪个文件夹；nil 是只放在内存里
    private let words: URL?
    /// 引擎打不开：别再用它。只在主线程上碰
    public private(set) var isBroken = false
    /// 有没有学了还没交给电脑的，变了就在主线程上说一声
    public var onUnsent: ((Bool) -> Void)?
    private let js = DispatchQueue(label: "remote-ime.js", qos: .userInteractive)
    private let model = DispatchQueue(label: "remote-ime.model", qos: .userInteractive)
    // 下面几样只在 js 队列上碰
    private var context: JSContext?
    private var api: JSValue?
    private let sql = SqliteBridge()
    private var timers: [Int32: DispatchWorkItem] = [:]
    private var nextTimer: Int32 = 1
    private var failure: String?
    private var config: (computer: String, scheme: String) = ("", "")
    private var requests: ((String, @escaping (String?) -> Void) -> Void)?
    private var synced: ((String?) -> Void)?
    private var took: [Double] = []
    private var counted = Numbers()
    fileprivate weak var transport: LocalTransport?
    /// 只在 model 队列上碰
    private var vime: VimeModel?

    public init(files: Files, words: URL? = nil) { (self.files, self.words) = (files, words) }

    /// 键盘自己的文件夹，没有就建一个。
    public static func ownFolder() -> URL? {
        guard let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else { return nil }
        let dir = base.appendingPathComponent("words")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    /// 在主线程上回答；引擎正忙着打开或者合词库时要等一会儿，所以不直接返回
    public func numbers(_ done: @escaping (Numbers) -> Void) {
        js.async { [self] in
            counted.scores = RoundTrips.Stats(took)
            let n = counted
            DispatchQueue.main.async { done(n) }
        }
    }

    public func resetNumbers() {
        js.async { [self] in
            took = []
            (counted.asked, counted.late) = (0, 0)
        }
    }

    fileprivate func connect(_ t: LocalTransport) {
        js.async { [self] in
            transport = t
            if context == nil { start() }
            if !modelAsked, failure == nil { loadModel() }
            let failure = failure
            DispatchQueue.main.async { [self] in
                if let why = failure {
                    isBroken = true
                    t.closed("手机自己转换出错：\(why)")
                } else { t.opened() }
            }
        }
    }

    fileprivate func receive(_ text: String) {
        js.async { [self] in api?.invokeMethod("receive", withArguments: [text]) }
    }

    fileprivate func disconnect(_ t: LocalTransport) {
        js.async { [self] in
            guard transport === t else { return }
            transport = nil
            api?.invokeMethod("close", withArguments: [])
        }
    }

    /// 照电脑上的配置转换。computer 是 hello.ok 或 config 那一帧的原文，没连过是空的；scheme 是没连上时另选的方案，空的是和电脑一样。
    /// 正在打的段不变，下一段起用新的。
    public func configure(computer: String, scheme: String) {
        js.async { [self] in
            guard config != (computer, scheme) else { return }
            config = (computer, scheme)
            api?.invokeMethod("configure", withArguments: [computer, scheme])
        }
    }

    /// 和连着的电脑对一次词库：交出自己学的；full 时再取回电脑那边的。request 是和电脑的一问一答，在主线程上调。
    /// 完了在主线程上说为什么没成，成了是 nil。
    public func sync(full: Bool, request: @escaping (String, @escaping (String?) -> Void) -> Void, done: @escaping (String?) -> Void) {
        js.async { [self] in
            if context == nil { start() }
            let finish = { (why: String?) in DispatchQueue.main.async { done(why) } }
            if let why = failure { return finish(why) }
            guard synced == nil else { return finish("正在同步") }
            (requests, synced) = (request, finish)
            api?.invokeMethod("sync", withArguments: [full])
        }
    }

    /// 全放掉：引擎、词库、模型。学到的先写好。
    public func unload() {
        js.async { [self] in
            guard context != nil, transport == nil, synced == nil else { return }
            api?.invokeMethod("shut", withArguments: [])
            timers.values.forEach { $0.cancel() }
            timers = [:]
            (api, context, failure) = (nil, nil, nil)
            sql.closeAll()
            modelAsked = false
            counted.modelMs = nil
            opened += 1
            model.async { self.vime = nil }
        }
    }

    /// 让打开模型；引擎为了对词库打开时不用它
    private var modelAsked = false
    /// 第几次打开：放掉以后，那以前开始打开的模型不算
    private var opened = 0

    private func start() {
        let t0 = DispatchTime.now()
        guard let c = JSContext() else { return failure = "JavaScriptCore 打不开" }
        c.exceptionHandler = { [weak self] _, error in
            let why = error?.toString() ?? "?"
            self?.counted.problem = why
            if self?.context == nil { self?.failure = self?.failure ?? why } // 打开时出的错才算打不开
            NSLog("[remote-ime] 本机引擎出错：%@ %@", why, error?.objectForKeyedSubscript("stack")?.toString() ?? "")
        }
        install(c)
        sql.install(in: c)
        do { c.evaluateScript(try String(contentsOf: files.script, encoding: .utf8), withSourceURL: files.script) } catch { failure = error.localizedDescription }
        api = c.objectForKeyedSubscript("remoteIme")
        api?.invokeMethod("open", withArguments: [files.dict.deletingLastPathComponent().path, words?.path ?? ""])
        api?.invokeMethod("configure", withArguments: [config.computer, config.scheme])
        context = c
        counted.engineMs = since(t0)
    }

    private func since(_ t: DispatchTime) -> Double { Double(DispatchTime.now().uptimeNanoseconds - t.uptimeNanoseconds) / 1e6 }

    private func loadModel() {
        modelAsked = true
        let turn = opened
        model.async { [self] in
            let t0 = DispatchTime.now()
            do {
                let m = try VimeModel(weights: files.model, vocab: files.vocab)
                _ = m.scores("", ["你好", "拟好"]) // 第一次特别慢，先跑掉
                vime = m
                let ms = since(t0)
                js.async {
                    guard turn == self.opened else { return }
                    self.counted.modelMs = ms
                    self.api?.invokeMethod("modelReady", withArguments: [true])
                }
            } catch {
                let why = "VimeML 打不开：\(error.localizedDescription)"
                js.async { self.counted.problem = why }
            }
        }
    }

    private func install(_ c: JSContext) {
        func put(_ name: String, _ f: Any) { c.setObject(f, forKeyedSubscript: name as NSString) }
        let log: @convention(block) () -> Void = {
            NSLog("[remote-ime] %@", (JSContext.currentArguments() as? [JSValue] ?? []).map { $0.toString() }.joined(separator: " "))
        }
        put("console", ["log": log, "warn": log, "error": log])
        let now: @convention(block) () -> Double = { ProcessInfo.processInfo.systemUptime * 1000 }
        put("performance", ["now": now])
        let set: @convention(block) (JSValue, Double, JSValue) -> Int32 = { [weak self] f, ms, arg in
            guard let self = self else { return 0 }
            let id = self.nextTimer
            self.nextTimer += 1
            let item = DispatchWorkItem { [weak self] in
                self?.timers[id] = nil
                f.call(withArguments: [arg])
            }
            self.timers[id] = item
            self.js.asyncAfter(deadline: .now() + max(0, ms) / 1000, execute: item)
            return id
        }
        put("setTimeout", set)
        let clear: @convention(block) (JSValue) -> Void = { [weak self] id in
            if id.isNumber { self?.timers.removeValue(forKey: id.toInt32())?.cancel() }
        }
        put("clearTimeout", clear)
        let send: @convention(block) (String) -> Void = { [weak self] text in
            let t = self?.transport
            DispatchQueue.main.async { t?.received(text) }
        }
        put("nativeSend", send)
        let record: @convention(block) (Double, Bool) -> Void = { [weak self] _, late in if late { self?.counted.late += 1 } }
        put("nativeRecord", record)
        let score: @convention(block) (Int32, String, [String]) -> Void = { [weak self] id, context, texts in
            self?.model.async { [weak self] in
                guard let self = self else { return }
                let t0 = DispatchTime.now(), out = self.vime?.scores(context, texts), ms = self.since(t0)
                self.js.async {
                    if !texts.isEmpty, out != nil {
                        self.counted.asked += 1
                        self.took.append(ms)
                        if self.took.count > RoundTrips.limit { self.took.removeFirst() }
                    }
                    self.api?.invokeMethod("scored", withArguments: [id, out ?? NSNull()])
                }
            }
        }
        put("nativeScore", score)
        let request: @convention(block) (Int32, String) -> Void = { [weak self] id, text in
            guard let self = self, let ask = self.requests else { return }
            DispatchQueue.main.async {
                ask(text) { [weak self] answer in
                    self?.js.async { self?.api?.invokeMethod("answered", withArguments: [id, answer ?? NSNull()]) }
                }
            }
        }
        put("nativeRequest", request)
        let synced: @convention(block) (JSValue) -> Void = { [weak self] why in
            guard let self = self else { return }
            let done = self.synced
            (self.requests, self.synced) = (nil, nil)
            done?(why.isString ? why.toString() : nil)
        }
        put("nativeSynced", synced)
        let unsent: @convention(block) (Bool) -> Void = { [weak self] on in DispatchQueue.main.async { self?.onUnsent?(on) } }
        put("nativeUnsent", unsent)
        let problem: @convention(block) (String) -> Void = { [weak self] why in self?.counted.problem = why }
        put("nativeProblem", problem)
    }
}

/// 装成一条连接：发出去的交给 LocalEngine，它回的从这里出来。
public final class LocalTransport: Transport {
    public var onOpen: (() -> Void)?
    public var onText: ((String) -> Void)?
    public var onClose: ((String) -> Void)?
    private let engine: LocalEngine
    private var isClosed = false

    public init(_ engine: LocalEngine) { self.engine = engine }
    public func connect() { engine.connect(self) }
    public func send(_ text: String) { engine.receive(text) }
    public func close() {
        isClosed = true
        engine.disconnect(self)
    }
    fileprivate func opened() { if !isClosed { onOpen?() } }
    fileprivate func received(_ text: String) { if !isClosed { onText?(text) } }
    fileprivate func closed(_ why: String) {
        guard !isClosed else { return }
        isClosed = true
        onClose?(why)
    }
}
