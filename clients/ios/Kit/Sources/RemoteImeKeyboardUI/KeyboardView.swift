// 键盘的样子和触摸。上面三行一直留着，有没有候选高度都一样：
//
//   可能转错的词的改法（ChangesRow），右边是状态点（StatusDot）；iOS 26 起键盘上面两个角是圆的，两头让开
//   没上屏的字（或者没连上的原因）：点一个词去改它，点后面的空白回到段尾（SegmentRow）
//   候选，滑一下翻一页；最右边是撤销（CandidateRow）
//   四行按键：字母、123、符号三页，大小、颜色、按下时放大的样子照 iOS 自带的键盘
//
// 内嵌时没上屏的字在输入框里，上面少中间那一行；没连上的原因写在候选那一行。
//
// 横屏时按键分在左右两边，上面三行搬到两边中间，和普通模式一样；没有内嵌（KeyLayout.swift）。
//
// 接收电脑的按键时（keysHidden），按键收起来，上面三行换成 macOS 悬浮条的先后，高度也不变：
//
//   没上屏的字，右边是状态点     ┃ 键盘：放出按键
//   候选，带数字，右边写第几页   ┃
//   可能转错的词的改法，带数字   ┃ 上屏
//
// 触摸自己管，不用按钮：两个拇指交替很快时，后一个键按下就算前一个键打完了；键之间的缝归最近的键。
// 换页键按下就换；按着不放滑到一个符号上再松手，打出它、回到字母页。
// 按着一个符号停住，出它的二级符号（VariantsView），照自带的键盘；滑过来停住的也算：
//
//   按着 ──停够 holdDelay──▶ 选着：横着滑选哪个，松手打出它
//    ▲                        │
//    └──── 往下滑离开这个键 ────┘  回到出来以前，手指还按着，可以接着滑去别的键，再停住又会出来
//
// 按住空格不放，左右滑挪光标；滑到屏幕边上停住，就一直往那边挪。

#if os(iOS)
import RemoteImeCore
import RemoteImeMobile
import UIKit

public final class KeyboardView: UIView {
    /// 按键收起来时的高度：三行，上下各留 rowsInset
    public static let receivingHeight: CGFloat = threeRows + rowsInset * 2
    static let rowsInset: CGFloat = 4
    /// 按键收起来时右边两个键的宽、离屏幕边多远（让开圆角）、离左边多远
    static let sideWidth: CGFloat = 58, sideInset: CGFloat = 10, sideGap: CGFloat = 8
    /// 三行各多高：只比字高一点，字号不缩小。按键上面放大的字母要 50 点，内嵌时两行加起来不能再矮了
    static let changesHeight: CGFloat = 20
    static let segmentHeight: CGFloat = 28
    static let candidateHeight: CGFloat = 34
    /// 最上面那行两头各空多少：圆角的半径约 27 点
    static let cornerInset: CGFloat = 28

    public var onKey: ((KeyAction) -> Void)?
    /// 按键收起来、放出来，高度变了
    public var onResize: (() -> Void)?
    /// 现在该多高
    public func height(width: CGFloat) -> CGFloat {
        keysHidden ? KeyboardView.receivingHeight : KeyboardView.height(width: width, inline: inline)
    }
    /// 按键都在时多高
    public static func height(width: CGFloat, inline: Bool) -> CGFloat {
        keysTop(inline: inline, split: KeyLayout.isSplit(width: width)) + KeyLayout.height(width: width)
    }
    /// 换键盘的地球键，由外壳接上系统的动作；系统自己画了就不放
    public let globe = UIButton(type: .system)
    /// 按着字母、符号时在上面放大显示
    public var showsPreview = true
    /// 按键时带上手指也可能想按的别的键，让引擎纠正；关掉就是照按的
    public var corrects = true
    /// 手一直往哪边偏，纠正时照它算
    public var habits = TouchHabits()
    /// 打出一个字母时，手指落在哪（KeyLayout 的坐标）；滑过去选的没有。只给 App 的“按一遍”用，键盘里不接
    public var onLanding: ((CGPoint, KeyLayout) -> Void)?

    private let changes = ChangesRow()
    private let segment = SegmentRow()
    private let bar = CandidateRow()
    private let dot = StatusDot()
    private let popup = KeyPopup()
    private let variantsView = VariantsView()
    /// 接收时放出、收起手机上的按键
    let keysButton = UIButton(type: .system)
    /// 按键收起来时的上屏键
    let commitButton = UIButton(type: .system)
    private let showsGlobe: Bool
    private var keysHidden = false
    private var receiving = false
    /// 没上屏的字在输入框里，不画那一行
    private var inline: Bool
    private var layoutKeys: KeyLayout?
    private var caps: [KeyCap] = []
    private var english = false
    private var semicolon = true
    private var page = KeyLayout.Page.letters

    /// 大写：按一下只管下一个字母，连按两下锁住，按着时打的都是
    enum Shift { case off, once, locked }
    private(set) var shift = Shift.off
    private var shiftedAt: TimeInterval = -.infinity
    /// 这次按着 Shift 时打过字母了：松手就回到小写
    private var shiftUsed = false

    /// 一根手指按着哪个键；松手（或者按了下一个键）才算
    private struct Press {
        var id: ObjectIdentifier
        var key: Int
        var kind: KeyLayout.Key.Kind
        /// 手指也可能想按的别的键；滑到别的键上的是看准了的，没有
        var also: [AlsoKey] = []
        /// 落在哪；滑到别的键上的没有
        var landing: CGPoint?
        /// 是从换页键上滑过来的
        var fromPageKey = false
        var fired = false
    }
    private var presses: [Press] = []
    private var repeatTimer: Timer?
    /// 每根手指现在的横坐标：二级符号出来时从这里数
    private var lastX: [ObjectIdentifier: CGFloat] = [:]

    /// 等着看是不是停住了：哪根手指，从哪里、哪个键算起
    private struct Hold {
        var id: ObjectIdentifier
        var key: Int
        var at: CGPoint
    }
    private var hold: Hold?
    private var holdTimer: Timer?
    /// 二级符号出来了，正在选
    private struct Choice {
        var id: ObjectIdentifier
        var variants: Variants
        /// 出来时手指在哪，从这里数挪了几格
        var from: CGFloat
        var cell: CGFloat
        /// 手指低过这里就是离开了
        var bottom: CGFloat
        var index: Int
    }
    private var choice: Choice?
    static let holdDelay: TimeInterval = 0.5
    /// 手指挪了这么远就不算停住，重新数
    static let holdSlack: CGFloat = 8

    /// 按着空格的那根手指。按够时间就变成挪光标，松手不再打出空格
    private struct Slide {
        var id: ObjectIdentifier
        var x: CGFloat
        /// 上一次挪光标时手指在哪；nil 是还没按够时间
        var from: CGFloat?
    }
    private var slide: Slide?
    private var slideTimer: Timer?
    private var isMovingCursor: Bool { slide?.from != nil }
    static let slideDelay: TimeInterval = 0.4
    /// 手指滑多远挪一个字
    static let slideStep: CGFloat = 9
    /// 离屏幕边多近算停在边上，停在那里隔多久挪一个字
    static let slideEdge: CGFloat = 28, slideRepeat: TimeInterval = 0.05

    /// inline 先照设置的来，免得弹出来以后再变高变矮
    public init(showsGlobe: Bool, inline: Bool = false) {
        self.showsGlobe = showsGlobe
        self.inline = inline
        super.init(frame: CGRect(x: 0, y: 0, width: 390, height: KeyboardView.keysTop(inline: inline) + KeyLayout.height(width: 390)))
        isMultipleTouchEnabled = true
        // 完全透明的地方，系统不把触摸交给键盘扩展：点在键缝、段后面的空白会没反应。铺一层看不出来的底色
        backgroundColor = UIColor(white: 0.5, alpha: 0.01)
        globe.isHidden = !showsGlobe
        globe.setImage(UIImage(systemName: "globe"), for: .normal)
        globe.tintColor = .label
        globe.accessibilityLabel = "下一个键盘"
        segment.onTap = { [weak self] in self?.onKey?($0) }
        bar.onTap = { [weak self] in self?.onKey?($0) }
        changes.onTap = { [weak self] in self?.onKey?($0) }
        dot.onTap = { [weak self] in self?.onKey?(.callComputer) }
        commitButton.setTitle("上屏", for: .normal)
        let sideKeys: [(UIButton, KeyAction)] = [(keysButton, .showKeys), (commitButton, .commit)]
        for (b, key) in sideKeys {
            b.titleLabel?.font = .systemFont(ofSize: 16)
            b.tintColor = .label
            b.layer.cornerRadius = 8.5
            b.isHidden = true
            b.addAction(UIAction { [weak self] _ in self?.onKey?(key) }, for: .touchUpInside)
        }
        commitButton.backgroundColor = KeyColors.letter
        keysButton.setPreferredSymbolConfiguration(UIImage.SymbolConfiguration(pointSize: 14), forImageIn: .normal)
        for v in [changes, segment, dot, bar, globe, keysButton, commitButton, popup, variantsView] { addSubview(v) }
        popup.isHidden = true
        variantsView.isHidden = true
        segment.isHidden = noSegmentRow
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    // MARK: - 显示

    public func show(_ s: SegmentSnapshot, status: EngineStatus) {
        dot.show(s.freshness, calling: s.calling)
        nothingTyped = s.isEmpty
        setLook(receiving: s.receiving, keysHidden: s.keysHidden, inline: s.inline)
        if case let .unavailable(why) = status {
            changes.show([])
            if s.isEmpty {
                explain(why, then: s.english || s.keysHidden ? "" : "现在按字母直接打成英文；要打中文，先换别的键盘", s)
            } else {
                // 有段时原因写在候选那一行：没连上，候选点了也没用
                segment.show(s)
                bar.show(s, note: "\(why)。点“上屏”照看到的放进去")
            }
        } else {
            // 人刚点了状态点，等着看结果：先写这个，几秒就没了
            if s.notice.isEmpty { changes.show(s.changes, numbered: s.receiving) } else { changes.message(s.notice) }
            segment.show(s)
            bar.show(s)
        }
        // 有键按着时先不换，免得手指底下的键变了；下一次显示时再换
        if s.semicolonKey != semicolon, presses.isEmpty {
            semicolon = s.semicolonKey
            layOutKeys()
        }
        if s.scheme != scheme {
            scheme = s.scheme
            caps.forEach { $0.setScheme(scheme) }
        }
        if s.english != english {
            english = s.english
            if page != .letters { layOutKeys() }
            caps.forEach { $0.setEnglish(english) }
        }
    }

    /// 还没设好，用不了：写一句话。
    public func message(_ text: String, inline: Bool = false) {
        setLook(receiving: false, keysHidden: false, inline: inline)
        changes.show([])
        explain(text)
        dot.show(.unset)
    }

    /// 没有段、又用不了时写为什么：原因写在字的那一行，要怎么办写在候选那一行。内嵌时没有字的那一行，
    /// 原因长，占候选那一行，要怎么办写在它上面。
    private func explain(_ why: String, then what: String = "", _ s: SegmentSnapshot = SegmentSnapshot()) {
        if noSegmentRow { changes.message(what) } else { segment.message(why) }
        bar.show(s, note: noSegmentRow ? why : what)
    }

    /// 按键收起来、放出来，段的那一行要不要。正按着的都不算了：手指底下的东西已经换了。
    private func setLook(receiving: Bool, keysHidden: Bool, inline: Bool) {
        guard receiving != self.receiving || keysHidden != self.keysHidden || inline != self.inline else { return }
        let resized = keysHidden != self.keysHidden || inline != self.inline
        self.receiving = receiving
        self.keysHidden = keysHidden
        self.inline = inline
        segment.isHidden = noSegmentRow
        keysButton.isHidden = !receiving
        commitButton.isHidden = !keysHidden
        keysButton.setTitle(keysHidden ? "键盘" : nil, for: .normal)
        keysButton.setImage(keysHidden ? nil : UIImage(systemName: "keyboard.chevron.compact.down"), for: .normal)
        keysButton.accessibilityLabel = keysHidden ? "显示按键" : "收起按键"
        keysButton.backgroundColor = keysHidden ? KeyColors.other : .clear
        if resized {
            cancelTouches()
            layOutKeys()
            onResize?()
        }
        setNeedsLayout()
    }

    private func hideKeysIfNeeded() {
        caps.forEach { $0.isHidden = keysHidden }
        globe.isHidden = !showsGlobe || keysHidden
    }

    public override func layoutSubviews() {
        super.layoutSubviews()
        let w = bounds.width
        let turned = KeyLayout.isSplit(width: laidOutWidth) != split && laidOutWidth > 0
        if turned { cancelTouches() } // 屏幕转了，手指底下的键都换了
        segment.isHidden = noSegmentRow
        // 没连上时的说明；横屏中间窄，字再小一些、多一行
        let narrow = split && !keysHidden
        for n in [segment.note, bar.note] {
            n.numberOfLines = narrow ? 3 : 2
            n.font = .systemFont(ofSize: narrow ? 10.5 : 11.5)
        }
        if keysHidden { layOutRows(w) } else if split { layOutMiddle(w) } else { layOutTop(w) }
        if w > 0, laidOutWidth != w { layOutKeys() }
    }

    /// 横屏，按键分在左右两边
    private var split: Bool { KeyLayout.isSplit(width: bounds.width) }
    /// 横屏总有没上屏的字那一行
    private var noSegmentRow: Bool { inline && !split }

    /// 横屏：三行在左右两块键的中间，先后和普通模式一样，每一行和旁边的键对齐。
    private func layOutMiddle(_ w: CGFloat) {
        guard let m = KeyLayout.middle(width: w) else { return }
        let h = m.height / 3
        dot.frame = CGRect(x: m.maxX - StatusDot.width, y: 0, width: StatusDot.width, height: h)
        keysButton.frame = CGRect(x: dot.frame.minX - 4 - 40, y: 0, width: 40, height: h)
        let x = m.minX + CandidateRow.side
        changes.frame = CGRect(x: x, y: 0, width: max(0, (receiving ? keysButton.frame : dot.frame).minX - 8 - x), height: h)
        segment.frame = CGRect(x: m.minX, y: h, width: m.width, height: h)
        bar.frame = CGRect(x: m.minX, y: h * 2, width: m.width, height: h)
    }

    /// 只有三行：段、候选、改法，和 macOS 的悬浮条一样；右边是“键盘”和“上屏”。
    private func layOutRows(_ w: CGFloat) {
        let side = w - KeyboardView.sideInset - KeyboardView.sideWidth, room = max(0, side - KeyboardView.sideGap)
        let top = KeyboardView.rowsInset, all = KeyboardView.threeRows, gap: CGFloat = 6
        let half = (all - gap) / 2
        keysButton.frame = CGRect(x: side, y: top, width: KeyboardView.sideWidth, height: half)
        commitButton.frame = CGRect(x: side, y: top + half + gap, width: KeyboardView.sideWidth, height: half)
        dot.frame = CGRect(x: room - StatusDot.width, y: top, width: StatusDot.width, height: KeyboardView.segmentHeight)
        // 最上面一行挨着圆角：字从圆角以外开始
        let x = KeyboardView.cornerInset - SegmentRow.margin
        segment.frame = CGRect(x: x, y: top, width: max(0, dot.frame.minX - 4 - x), height: KeyboardView.segmentHeight)
        bar.frame = CGRect(x: 0, y: segment.frame.maxY, width: room, height: KeyboardView.candidateHeight)
        changes.frame = CGRect(x: CandidateRow.side, y: bar.frame.maxY, width: max(0, room - CandidateRow.side), height: KeyboardView.changesHeight)
    }

    private func layOutTop(_ w: CGFloat) {
        let inset = KeyboardView.cornerInset, top = KeyboardView.changesHeight
        dot.frame = CGRect(x: w - inset - StatusDot.width, y: 0, width: StatusDot.width, height: top)
        keysButton.frame = CGRect(x: dot.frame.minX - 4 - 40, y: 0, width: 40, height: top)
        changes.frame = CGRect(x: inset, y: 0, width: max(0, (receiving ? keysButton.frame : dot.frame).minX - 8 - inset), height: top)
        segment.frame = CGRect(x: 0, y: top, width: w, height: KeyboardView.segmentHeight)
        bar.frame = CGRect(x: 0, y: inline ? top : segment.frame.maxY, width: w, height: KeyboardView.candidateHeight)
    }

    private func layOutKeys() {
        guard bounds.width > 0 else { return }
        laidOutWidth = bounds.width
        endChoosing()
        let l = KeyLayout(width: laidOutWidth, globe: showsGlobe, page: page, english: english, semicolon: semicolon)
        layoutKeys = l
        caps.forEach { $0.removeFromSuperview() }
        caps = l.keys.map { key in
            let cap = KeyCap(key.kind, small: split)
            cap.frame = key.frame.offsetBy(dx: 0, dy: keysTop)
            cap.setEnglish(english)
            cap.setShift(shift)
            cap.setScheme(scheme)
            cap.isBlank = isMovingCursor
            insertSubview(cap, belowSubview: globe)
            if key.kind == .globe { globe.frame = cap.frame }
            return cap
        }
        hideKeysIfNeeded()
        // 换页前按着的还记着原来的位置，已经算过的不再管
        presses.removeAll { $0.fired && !$0.fromPageKey }
        stopRepeating()
    }

    private func turn(to page: KeyLayout.Page) {
        guard page != self.page else { return }
        self.page = page
        layOutKeys()
    }

    private var laidOutWidth: CGFloat = 0
    /// 空格上写的双拼方案
    private var scheme = ""
    static let threeRows = changesHeight + segmentHeight + candidateHeight
    static func keysTop(inline: Bool, split: Bool = false) -> CGFloat { split ? 0 : inline ? changesHeight + candidateHeight : threeRows }
    /// 按键从多高开始
    var keysTop: CGFloat { KeyboardView.keysTop(inline: inline, split: split) }

    // MARK: - 触摸

    /// 没有没上屏的字：状态点旁边都是空的
    private var nothingTyped = true

    /// 状态点很小，旁边空着的地方也算它的：右边到圆角为止；没有字时再往左、往下多一些，有字时那里是改法和撤销。
    var dotArea: CGRect {
        let f = dot.frame, left: CGFloat = nothingTyped ? 24 : 8, down: CGFloat = nothingTyped ? 10 : 0
        let right = split || keysHidden ? f.maxX : bounds.width
        return CGRect(x: f.minX - left, y: f.minY, width: right - f.minX + left, height: f.height + down)
    }

    public override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        if dot.canTap, !isHidden, isUserInteractionEnabled, dotArea.contains(point) { return dot }
        return super.hitTest(point, with: event)
    }

    public override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        segment.settle()
        for t in touches { down(ObjectIdentifier(t), at: t.location(in: self)) }
    }

    public override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        for t in touches { move(ObjectIdentifier(t), to: t.location(in: self)) }
    }

    public override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        for t in touches { up(ObjectIdentifier(t)) }
    }

    public override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        for t in touches { cancel(ObjectIdentifier(t)) }
    }

    /// 键盘收起来：按着的都不算了，下次从字母页开始。
    public func cancelTouches() {
        presses = []
        lastX = [:]
        endChoosing()
        endSlide()
        turn(to: .letters)
        popup.hide()
        set(.off)
        stopRepeating()
        refresh()
    }

    private func key(at p: CGPoint) -> Int? {
        layoutKeys?.nearest(CGPoint(x: p.x, y: p.y - keysTop))
    }

    func down(_ id: ObjectIdentifier, at p: CGPoint) {
        guard !keysHidden, p.y >= keysTop, !isMovingCursor else { return } // 正在挪光标，别的手指碰到不算
        // 横屏时点在中间三行的空白上：不算旁边的键
        if KeyLayout.middle(width: bounds.width)?.contains(p) == true { return }
        for i in presses.indices { fire(i) } // 可能换了页，所以先算完上一个，再看按的是哪个
        guard let k = key(at: p), let l = layoutKeys, l.keys[k].kind != .globe else { return }
        lastX[id] = p.x
        let kind = l.keys[k].kind
        let landing = CGPoint(x: p.x, y: p.y - keysTop)
        var press = Press(id: id, key: k, kind: kind, also: corrects ? l.also(landing, pressed: k, habits: habits[split: l.isSplit]) : [], landing: landing)
        UIDevice.current.playInputClick()
        switch kind {
        case let .page(to):
            turn(to: to)
            press.fromPageKey = true
            press.key = key(at: p) ?? k
            presses.append(press)
        case .shift:
            press.fired = true
            presses.append(press)
            pressShift()
        case .delete:
            presses.append(press)
            fire(presses.count - 1) // 删除键按下就删，按着不放一直删
            repeatTimer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: false) { [weak self] _ in
                self?.repeatTimer = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in self?.onKey?(.delete) }
            }
        case .space:
            presses.append(press)
            slide = Slide(id: id, x: p.x)
            slideTimer?.invalidate()
            slideTimer = Timer.scheduledTimer(withTimeInterval: KeyboardView.slideDelay, repeats: false) { [weak self] _ in self?.beginMovingCursor() }
        default:
            presses.append(press)
        }
        watchHold(id, at: p)
        refresh()
    }

    // MARK: 二级符号

    /// 手指按下、挪动时调：停在有二级符号的键上就开始数时间，换了键、挪远了重新数，离开了不数。
    private func watchHold(_ id: ObjectIdentifier, at p: CGPoint) {
        guard let press = presses.first(where: { $0.id == id }) else { return }
        guard !press.fired, case let .symbol(c) = press.kind, key(at: p) == press.key, Variants.of(c, english: english) != nil else {
            if hold?.id == id { stopHold() }
            return
        }
        if let h = hold, h.id == id, h.key == press.key, hypot(p.x - h.at.x, p.y - h.at.y) <= KeyboardView.holdSlack { return }
        stopHold()
        hold = Hold(id: id, key: press.key, at: p)
        holdTimer = Timer.scheduledTimer(withTimeInterval: KeyboardView.holdDelay, repeats: false) { [weak self] _ in self?.beginChoosing() }
    }

    private func stopHold() {
        holdTimer?.invalidate()
        holdTimer = nil
        hold = nil
    }

    private func beginChoosing() {
        guard let h = hold, let press = presses.first(where: { $0.id == h.id }), !press.fired, press.key == h.key,
              case let .symbol(c) = press.kind, let v = Variants.of(c, english: english), caps.indices.contains(h.key) else { return stopHold() }
        stopHold()
        let key = caps[press.key].frame
        var (panel, cell) = v.frame(over: key, width: bounds.width)
        // 第一行键的上面放不下这么高的，就矮一些：超出键盘的上边会被系统切掉
        // 横屏时第一行键的上面没有地方，就盖在这一行上：键上写的那个在手指底下，别的露在两边
        if panel.minY < 0 { panel = CGRect(x: panel.minX, y: 0, width: panel.width, height: max(panel.maxY, 40)) }
        // 键下面的缝归这个键一半，和按键时一样
        choice = Choice(id: h.id, variants: v, from: lastX[h.id] ?? h.at.x, cell: cell, bottom: key.maxY + 5.5, index: v.base)
        variantsView.show(v, panel: panel, cell: cell)
        refresh()
    }

    /// 正在选的那根手指挪了。返回 false 是已经离开，这一下照平常的滑动算。
    private func choose(at p: CGPoint) -> Bool {
        guard var c = choice else { return false }
        guard p.y <= c.bottom else {
            endChoosing()
            return false
        }
        c.index = c.variants.index(moved: p.x - c.from, cell: c.cell)
        choice = c
        variantsView.select(c.index)
        return true
    }

    private func endChoosing() {
        stopHold()
        choice = nil
        variantsView.isHidden = true
    }

    private func beginMovingCursor() {
        // 又按了别的键的，空格已经打出去了
        guard let s = slide, let i = presses.firstIndex(where: { $0.id == s.id }), !presses[i].fired else { return endSlide() }
        presses[i].fired = true
        slide?.from = s.x
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        caps.forEach { $0.isBlank = true }
        refresh()
    }

    private func moveCursor(to x: CGFloat) {
        slide?.x = x
        guard let from = slide?.from else { return }
        let steps = Int((x - from) / KeyboardView.slideStep)
        if steps != 0 {
            slide?.from = from + CGFloat(steps) * KeyboardView.slideStep
            onKey?(.move(steps))
        }
        // 屏幕不够宽：停在边上接着挪，一次就能到头
        let edge = x < KeyboardView.slideEdge ? -1 : x > bounds.width - KeyboardView.slideEdge ? 1 : 0
        if edge == 0 {
            slideTimer?.invalidate()
            slideTimer = nil
        } else if slideTimer?.isValid != true {
            slideTimer = Timer.scheduledTimer(withTimeInterval: KeyboardView.slideRepeat, repeats: true) { [weak self] _ in self?.onKey?(.move(edge)) }
        }
    }

    private func endSlide() {
        slideTimer?.invalidate()
        slideTimer = nil
        slide = nil
        caps.forEach { $0.isBlank = false }
    }

    /// 按着滑到别的字母、符号上，松手时算那个。
    func move(_ id: ObjectIdentifier, to p: CGPoint) {
        if slide?.id == id { return moveCursor(to: p.x) }
        lastX[id] = p.x
        if choice?.id == id, choose(at: p) { return }
        slideOver(id, to: p)
        watchHold(id, at: p)
        refresh()
    }

    private func slideOver(_ id: ObjectIdentifier, to p: CGPoint) {
        guard let i = presses.firstIndex(where: { $0.id == id }), !presses[i].fired, let keys = layoutKeys?.keys,
              presses[i].fromPageKey || presses[i].kind.isCharacter, let k = key(at: p), k != presses[i].key else { return }
        // 从换页键上滑出来的，路过别的键时不亮；滑回去松手就只是换页
        guard keys[k].kind.isCharacter || presses[i].fromPageKey else { return }
        presses[i].key = k
        presses[i].kind = keys[k].kind
        presses[i].also = []
        presses[i].landing = nil
    }

    func up(_ id: ObjectIdentifier) {
        guard let i = presses.firstIndex(where: { $0.id == id }) else { return }
        if presses[i].kind == .shift, shiftUsed, shift == .once { set(.off) }
        fire(i)
        cancel(id)
    }

    private func cancel(_ id: ObjectIdentifier) {
        lastX[id] = nil
        if choice?.id == id || hold?.id == id { endChoosing() }
        if slide?.id == id { endSlide() }
        if let i = presses.firstIndex(where: { $0.id == id }) {
            if presses[i].kind == .delete { stopRepeating() }
            presses.remove(at: i)
        }
        refresh() // 打完换了页的，已经不在里面了，放大的那个字也要收起来
    }

    private func fire(_ i: Int) {
        guard presses.indices.contains(i), !presses[i].fired else { return }
        presses[i].fired = true
        let press = presses[i]
        switch press.kind {
        case let .letter(c):
            if let p = press.landing, let l = layoutKeys { onLanding?(p, l) }
            if shift != .off, c != ";" {
                onKey?(.letter(c.uppercased()))
                if presses.contains(where: { $0.kind == .shift }) { shiftUsed = true } else if shift == .once { set(.off) }
            } else {
                onKey?(.letter(c, also: press.also))
            }
        case let .symbol(c):
            // 选了二级符号的打出它；回不回字母页看键上写的那个
            let chosen = choice.flatMap { $0.id == press.id ? $0.variants.items[$0.index] : nil }
            if chosen != nil { endChoosing() }
            onKey?(.symbol(chosen ?? c))
            if press.fromPageKey || KeyLayout.returnsToLetters(c, english: english) { turn(to: .letters) }
        case .space where !press.fromPageKey:
            onKey?(.space)
            turn(to: .letters)
        case .delete where !press.fromPageKey: onKey?(.delete)
        case .commit where !press.fromPageKey: onKey?(.commit)
        case .lang where !press.fromPageKey: onKey?(.toggleLang)
        default: break // Shift 和换页按下时就做了；从换页键滑到这些键上不算
        }
    }

    private func pressShift() {
        let now = ProcessInfo.processInfo.systemUptime
        set(shift == .once && now - shiftedAt < 0.3 ? .locked : shift == .off ? .once : .off)
        shiftedAt = now
        shiftUsed = false
    }

    private func set(_ s: Shift) {
        shift = s
        caps.forEach { $0.setShift(s) }
    }

    private func stopRepeating() {
        repeatTimer?.invalidate()
        repeatTimer = nil
    }

    /// 按着的键变色，字母在上面放大显示。
    private func refresh() {
        let held = Set(presses.map(\.key))
        for (i, cap) in caps.enumerated() { cap.isDown = held.contains(i) }
        if choice == nil, showsPreview, let last = presses.last, !last.fired, last.kind.isCharacter, caps.indices.contains(last.key) {
            popup.show(caps[last.key].text, over: caps[last.key].frame, in: bounds, aside: split)
        } else if choice == nil, showsPreview, presses.last?.fired ?? true {
            popup.hideSoon()
        } else {
            popup.hide()
        }
    }
}

extension KeyLayout.Key.Kind {
    /// 按着能滑到别的上面、放大显示的
    var isCharacter: Bool {
        switch self {
        case .letter, .symbol: return true
        default: return false
        }
    }
}

enum KeyColors {
    /// iOS 26 起自带键盘的功能键和字母键一样是白的，圆角大一些，没有阴影
    static let modern = { if #available(iOS 26, *) { return true } else { return false } }()
    static func dynamic(_ light: UIColor, _ dark: UIColor) -> UIColor { UIColor { $0.userInterfaceStyle == .dark ? dark : light } }
    /// 深色的是在 iOS 27.3 上照自带键盘量的；iOS 26 以前字母键比功能键亮
    static let letter = dynamic(.white, UIColor(white: 1, alpha: modern ? 0.16 : 0.3))
    static let other = dynamic(UIColor(red: 0.67, green: 0.69, blue: 0.74, alpha: 1), UIColor(white: 1, alpha: 0.13))
    /// iOS 26 起按着的键：浅色的变暗，深色的变亮
    static let down = dynamic(UIColor(red: 0.67, green: 0.69, blue: 0.74, alpha: 1), UIColor(white: 1, alpha: 0.44))
    static let popup = dynamic(.white, UIColor(white: 0.42, alpha: 1))
    static let chosen = dynamic(UIColor(white: 0, alpha: 0.11), UIColor(white: 1, alpha: 0.25))
    static let shadow = dynamic(UIColor(white: 0, alpha: 0.3), UIColor(white: 0, alpha: 0.5))
}

/// 一个键。
final class KeyCap: UIView {
    private let kind: KeyLayout.Key.Kind
    private let label = UILabel()
    /// 空格右下角的小字：现在的双拼方案
    private let note = UILabel()
    private var isLight: Bool {
        switch kind {
        case .letter, .symbol, .space: return true
        default: return KeyColors.modern
        }
    }

    var text: String { label.text ?? "" }

    /// 按着时，和自带键盘一样：iOS 26 起见 KeyColors.down；以前字母键、空格变暗，别的变亮
    var isDown = false {
        didSet { if isDown != oldValue { backgroundColor = isDown && KeyColors.modern ? KeyColors.down : isDown == isLight ? KeyColors.other : KeyColors.letter } }
    }

    /// 正在挪光标：键上不写字
    var isBlank = false {
        didSet { (label.isHidden, note.isHidden) = (isBlank, isBlank) }
    }

    private static let radius: CGFloat = KeyColors.modern ? 8.5 : 5
    /// 自带键盘的小写字母不在键的正中间，往上一点；大写小几号，底边和小写对齐（都是在 iOS 27.3 上量的）
    private static let letterLift: CGFloat = 0.6
    private let small: Bool
    private static func icon(_ name: String) -> NSAttributedString {
        let icon = NSMutableAttributedString(attachment: NSTextAttachment(image: UIImage(systemName: name)!.withTintColor(.label)))
        icon.addAttribute(.font, value: UIFont.systemFont(ofSize: 19), range: NSRange(location: 0, length: icon.length)) // 图标跟着字号变大小
        return icon
    }

    /// small：横屏的键矮，字小一点
    init(_ kind: KeyLayout.Key.Kind, small: Bool = false) {
        self.kind = kind
        self.small = small
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        backgroundColor = isLight ? KeyColors.letter : KeyColors.other
        layer.cornerRadius = KeyCap.radius
        layer.shadowOpacity = KeyColors.modern ? 0 : 1
        layer.shadowRadius = 0
        layer.shadowOffset = CGSize(width: 0, height: 1)
        label.textAlignment = .center
        label.font = .systemFont(ofSize: 18)
        addSubview(label)
        isAccessibilityElement = true
        accessibilityTraits = .keyboardKey
        switch kind {
        case let .letter(c):
            label.text = c
            label.font = letterFont(upper: false)
        case let .symbol(c):
            label.text = c == "——" ? "—" : c == "……" ? "…" : c
            label.font = .systemFont(ofSize: small ? 20 : 22)
        case .page(.numbers): label.text = "123"
        case .page(.symbols):
            label.text = "#+="
            label.font = .systemFont(ofSize: 14)
        case .shift: accessibilityLabel = "大写"
        case .space:
            accessibilityLabel = "空格"
            note.font = .systemFont(ofSize: 11)
            note.textColor = .secondaryLabel
            note.textAlignment = .right
            addSubview(note)
        case .commit: label.text = "上屏"
        case .delete:
            label.attributedText = KeyCap.icon("delete.left")
            accessibilityLabel = "删除"
        case .lang, .globe, .page(.letters): break
        }
        if accessibilityLabel == nil { accessibilityLabel = label.text }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    func setEnglish(_ english: Bool) {
        switch kind {
        case .lang:
            // 现在是哪个，哪个大而深
            let text = NSMutableAttributedString()
            for (word, on) in [("中", !english), ("/", false), ("英", english)] {
                text.append(NSAttributedString(string: word, attributes: [
                    .font: UIFont.systemFont(ofSize: on ? 17 : 12, weight: on ? .medium : .regular),
                    .foregroundColor: on ? UIColor.label : UIColor.secondaryLabel,
                ]))
            }
            label.attributedText = text
            accessibilityLabel = english ? "英文，切换到中文" : "中文，切换到英文"
        case .page(.letters):
            label.text = english ? "ABC" : "拼音"
            label.font = .systemFont(ofSize: 16)
            accessibilityLabel = label.text
        default: break
        }
    }

    func setScheme(_ name: String) {
        if case .space = kind { note.text = name }
    }

    func setShift(_ s: KeyboardView.Shift) {
        switch kind {
        case let .letter(c):
            let upper = s != .off && c.uppercased() != c // 分号没有大写，不变小
            label.text = upper ? c.uppercased() : c
            label.font = letterFont(upper: upper)
            setNeedsLayout()
        case .shift:
            let name = s == .off ? "shift" : s == .once ? "shift.fill" : "capslock.fill"
            label.attributedText = KeyCap.icon(name)
            accessibilityValue = s == .off ? "关" : s == .once ? "下一个字母" : "锁住"
        default: break
        }
    }

    private func letterFont(upper: Bool) -> UIFont { .systemFont(ofSize: small ? (upper ? 19 : 22) : upper ? 22 : 25) }

    /// 字的底边离键的正中间多远
    private static func baseline(_ font: UIFont) -> CGFloat { (font.ascender + font.descender) / 2 }

    override func layoutSubviews() {
        super.layoutSubviews()
        if case .letter = kind {
            let lower = KeyCap.baseline(letterFont(upper: false)) - KeyCap.letterLift
            label.frame = bounds.offsetBy(dx: 0, dy: lower - KeyCap.baseline(label.font))
        } else { label.frame = bounds }
        // 和自带键盘写语言的地方一样；名字长的截短
        note.frame = CGRect(x: bounds.midX, y: bounds.maxY - 18, width: max(0, bounds.width / 2 - 8), height: 14)
        layer.shadowPath = UIBezierPath(roundedRect: bounds, cornerRadius: KeyCap.radius).cgPath
        layer.shadowColor = KeyColors.shadow.resolvedColor(with: traitCollection).cgColor
    }
}

/// 按着字母时上面放大的那个字母。
final class KeyPopup: UIView {
    /// 松手以后再留多久：自带的中文、英文键盘都是这样，按得久不久都一样（2026-12-31 录屏量的）
    static let linger: TimeInterval = 0.04
    private let label = UILabel()
    private var timer: Timer?

    init() {
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        backgroundColor = KeyColors.popup
        layer.cornerRadius = 9
        layer.shadowOpacity = 0.25
        layer.shadowRadius = 4
        layer.shadowOffset = CGSize(width: 0, height: 1)
        label.textAlignment = .center
        label.font = .systemFont(ofSize: 36)
        addSubview(label)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    func hide() {
        timer?.invalidate()
        timer = nil
        isHidden = true
    }

    func hideSoon() {
        guard !isHidden, timer == nil else { return }
        timer = Timer.scheduledTimer(withTimeInterval: KeyPopup.linger, repeats: false) { [weak self] _ in self?.hide() }
    }

    /// aside：横屏时键的上面不够高，出在靠屏幕中间的那一边。拇指从外面伸过来，挡不到
    func show(_ letter: String, over key: CGRect, in bounds: CGRect, aside: Bool = false) {
        timer?.invalidate()
        timer = nil
        label.text = letter
        let w = key.width * 1.6
        if aside {
            frame = CGRect(x: key.midX < bounds.midX ? key.maxX + 6 : key.minX - 6 - w, y: max(0, key.maxY - 48), width: w, height: 48)
        } else {
            frame = CGRect(x: min(max(2, key.midX - w / 2), bounds.width - w - 2), y: key.minY - 56, width: w, height: 54)
        }
        label.frame = self.bounds
        isHidden = false
    }
}

/// 长按符号出来的那一排。
final class VariantsView: UIView {
    private var cells: [UILabel] = []
    private let mark = UIView()

    init() {
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        backgroundColor = KeyColors.popup
        layer.cornerRadius = 18
        layer.shadowOpacity = 0.25
        layer.shadowRadius = 6
        layer.shadowOffset = CGSize(width: 0, height: 1)
        mark.backgroundColor = KeyColors.chosen
        mark.layer.cornerRadius = 8.5
        addSubview(mark)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    private(set) var selected = 0
    var texts: [String] { cells.map { $0.text ?? "" } }

    func show(_ v: Variants, panel: CGRect, cell: CGFloat) {
        frame = panel
        subviews.filter { $0 !== mark }.forEach { $0.removeFromSuperview() }
        cells = v.items.enumerated().map { i, text in
            let l = UILabel(frame: CGRect(x: Variants.padding + CGFloat(i) * cell, y: 10, width: cell, height: panel.height - 18))
            l.text = text
            l.textAlignment = .center
            l.font = .systemFont(ofSize: 20)
            l.adjustsFontSizeToFitWidth = true
            addSubview(l)
            if let width = v.widthMark(i) {
                let small = UILabel(frame: CGRect(x: l.frame.maxX - 11, y: 5, width: 10, height: 10))
                small.text = width
                small.font = .systemFont(ofSize: 8)
                small.textColor = .secondaryLabel
                addSubview(small)
            }
            return l
        }
        select(v.base)
        isHidden = false
    }

    func select(_ i: Int) {
        selected = i
        mark.frame = cells[i].frame.insetBy(dx: 1, dy: 0)
    }
}
#endif
