// 键盘的样子和触摸。上面两行一直留着，有没有候选高度都一样：
//
//   没上屏的字（或者没连上的原因）
//   候选，左右滑翻页
//   四行按键，大小、颜色、按下时放大的样子照 iOS 自带的键盘
//
// 触摸自己管，不用按钮：两个拇指交替很快时，后一个键按下就算前一个键打完了；键之间的缝归最近的键。

#if os(iOS)
import RemoteImeMobile
import UIKit

public final class KeyboardView: UIView {
    public static let height = segmentHeight + candidateHeight + KeyLayout.height
    static let segmentHeight: CGFloat = 34
    static let candidateHeight: CGFloat = 42

    public var onKey: ((KeyAction) -> Void)?
    /// 换键盘的地球键，由外壳接上系统的动作；系统自己画了就不放
    public let globe = UIButton(type: .system)

    private let segment = UILabel()
    private let bar = CandidateRow()
    private let popup = KeyPopup()
    private var layoutKeys: KeyLayout?
    private var caps: [KeyCap] = []
    private var english = false

    /// 一根手指按着哪个键；松手（或者按了下一个键）才算
    private struct Press {
        var id: ObjectIdentifier
        var key: Int
        var fired = false
    }
    private var presses: [Press] = []
    private var repeatTimer: Timer?

    public init(showsGlobe: Bool) {
        super.init(frame: CGRect(x: 0, y: 0, width: 390, height: KeyboardView.height))
        isMultipleTouchEnabled = true
        globe.isHidden = !showsGlobe
        globe.setImage(UIImage(systemName: "globe"), for: .normal)
        globe.tintColor = .label
        globe.accessibilityLabel = "下一个键盘"
        segment.lineBreakMode = .byTruncatingHead
        segment.accessibilityIdentifier = "segment"
        bar.onPick = { [weak self] in self?.onKey?(.pick($0, $1)) }
        bar.onPage = { [weak self] in self?.onKey?($0) }
        for v in [segment, bar, globe, popup] { addSubview(v) }
        popup.isHidden = true
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    // MARK: - 显示

    public func show(_ s: SegmentSnapshot, status: EngineStatus) {
        if s.isEmpty, case let .unavailable(why) = status {
            message(why)
        } else {
            segment.numberOfLines = 1
            segment.attributedText = KeyboardView.text(s)
        }
        bar.show(s)
        if s.english != english {
            english = s.english
            caps.forEach { $0.setEnglish(english) }
        }
    }

    /// 在字的那一行写一句话。
    public func message(_ text: String) {
        segment.numberOfLines = 2
        segment.attributedText = NSAttributedString(string: text, attributes: [
            .font: UIFont.systemFont(ofSize: 12), .foregroundColor: UIColor.secondaryLabel,
        ])
    }

    /// 没锁定的字细下划线，锁定的粗，和 macOS 的悬浮条一样；光标画成一条竖线。
    static func text(_ s: SegmentSnapshot) -> NSAttributedString {
        let out = NSMutableAttributedString()
        let font = UIFont.systemFont(ofSize: 19)
        func add(_ text: String, _ more: [NSAttributedString.Key: Any]) {
            out.append(NSAttributedString(string: text, attributes: [.font: font, .foregroundColor: UIColor.label].merging(more) { $1 }))
        }
        let caret: () -> Void = { if !s.isEmpty { add("|", [.foregroundColor: UIColor.tintColor]) } }
        for (i, p) in s.parts.enumerated() {
            if p.separated { add("ˌ", [.foregroundColor: UIColor.tertiaryLabel]) }
            if i == s.cursor { caret() }
            add(p.text, [.underlineStyle: (p.locked ? NSUnderlineStyle.thick : .single).rawValue, .underlineColor: UIColor.secondaryLabel])
        }
        if !s.waiting.isEmpty { add(s.waiting, [.foregroundColor: UIColor.secondaryLabel]) }
        if s.cursor >= s.parts.count { caret() }
        return out
    }

    public override func layoutSubviews() {
        super.layoutSubviews()
        let w = bounds.width
        segment.frame = CGRect(x: 12, y: 0, width: w - 24, height: KeyboardView.segmentHeight)
        bar.frame = CGRect(x: 0, y: KeyboardView.segmentHeight, width: w, height: KeyboardView.candidateHeight)
        guard w > 0, layoutKeys == nil || caps.first?.superview == nil || laidOutWidth != w else { return }
        laidOutWidth = w
        let l = KeyLayout(width: w, globe: !globe.isHidden)
        layoutKeys = l
        caps.forEach { $0.removeFromSuperview() }
        caps = l.keys.map { key in
            let cap = KeyCap(key.kind)
            cap.frame = key.frame.offsetBy(dx: 0, dy: KeyboardView.keysTop)
            cap.setEnglish(english)
            insertSubview(cap, belowSubview: globe)
            if key.kind == .globe { globe.frame = cap.frame }
            return cap
        }
    }

    private var laidOutWidth: CGFloat = 0
    static let keysTop = segmentHeight + candidateHeight

    // MARK: - 触摸

    public override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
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

    /// 键盘收起来：按着的都不算了。
    public func cancelTouches() {
        presses = []
        stopRepeating()
        refresh()
    }

    private func key(at p: CGPoint) -> Int? {
        layoutKeys?.nearest(CGPoint(x: p.x, y: p.y - KeyboardView.keysTop))
    }

    func down(_ id: ObjectIdentifier, at p: CGPoint) {
        guard p.y >= KeyboardView.keysTop, let k = key(at: p), let kind = layoutKeys?.keys[k].kind, kind != .globe else { return }
        for i in presses.indices { fire(i) }
        presses.append(Press(id: id, key: k))
        UIDevice.current.playInputClick()
        if kind == .delete {
            fire(presses.count - 1) // 删除键按下就删，按着不放一直删
            repeatTimer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: false) { [weak self] _ in
                self?.repeatTimer = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in self?.onKey?(.delete) }
            }
        }
        refresh()
    }

    /// 按着滑到别的字母上，松手时算那个字母。
    func move(_ id: ObjectIdentifier, to p: CGPoint) {
        guard let i = presses.firstIndex(where: { $0.id == id }), !presses[i].fired, let keys = layoutKeys?.keys,
              case .letter = keys[presses[i].key].kind, let k = key(at: p), k != presses[i].key, case .letter = keys[k].kind else { return }
        presses[i].key = k
        refresh()
    }

    func up(_ id: ObjectIdentifier) {
        guard let i = presses.firstIndex(where: { $0.id == id }) else { return }
        fire(i)
        cancel(id)
    }

    private func cancel(_ id: ObjectIdentifier) {
        guard let i = presses.firstIndex(where: { $0.id == id }) else { return }
        if layoutKeys?.keys[presses[i].key].kind == .delete { stopRepeating() }
        presses.remove(at: i)
        refresh()
    }

    private func fire(_ i: Int) {
        guard !presses[i].fired, let kind = layoutKeys?.keys[presses[i].key].kind else { return }
        presses[i].fired = true
        switch kind {
        case let .letter(c): onKey?(.letter(c))
        case .space: onKey?(.space)
        case .delete: onKey?(.delete)
        case .commit: onKey?(.commit)
        case .lang: onKey?(.toggleLang)
        case .globe: break
        }
    }

    private func stopRepeating() {
        repeatTimer?.invalidate()
        repeatTimer = nil
    }

    /// 按着的键变色，字母在上面放大显示。
    private func refresh() {
        let held = Set(presses.map(\.key))
        for (i, cap) in caps.enumerated() { cap.isDown = held.contains(i) }
        if let last = presses.last, !last.fired, let key = layoutKeys?.keys[last.key], case let .letter(c) = key.kind {
            popup.show(c, over: caps[last.key].frame, in: bounds)
        } else {
            popup.isHidden = true
        }
    }
}

enum KeyColors {
    static func dynamic(_ light: UIColor, _ dark: UIColor) -> UIColor { UIColor { $0.userInterfaceStyle == .dark ? dark : light } }
    static let letter = dynamic(.white, UIColor(white: 1, alpha: 0.3))
    static let other = dynamic(UIColor(red: 0.67, green: 0.69, blue: 0.74, alpha: 1), UIColor(white: 1, alpha: 0.13))
    static let popup = dynamic(.white, UIColor(white: 0.42, alpha: 1))
    static let shadow = dynamic(UIColor(white: 0, alpha: 0.3), UIColor(white: 0, alpha: 0.5))
}

/// 一个键。
final class KeyCap: UIView {
    private let kind: KeyLayout.Key.Kind
    private let label = UILabel()
    private var isLight: Bool {
        switch kind {
        case .letter, .space: return true
        default: return false
        }
    }

    /// 按着时：字母键、空格变暗，别的变亮，和自带键盘一样反过来
    var isDown = false {
        didSet { if isDown != oldValue { backgroundColor = isDown == isLight ? KeyColors.other : KeyColors.letter } }
    }

    init(_ kind: KeyLayout.Key.Kind) {
        self.kind = kind
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        backgroundColor = isLight ? KeyColors.letter : KeyColors.other
        layer.cornerRadius = 5
        layer.shadowOpacity = 1
        layer.shadowRadius = 0
        layer.shadowOffset = CGSize(width: 0, height: 1)
        label.textAlignment = .center
        label.font = .systemFont(ofSize: 16)
        addSubview(label)
        isAccessibilityElement = true
        accessibilityTraits = .keyboardKey
        switch kind {
        case let .letter(c):
            label.text = c
            label.font = .systemFont(ofSize: 25, weight: .light)
        case .space: label.text = "空格"
        case .commit: label.text = "上屏"
        case .delete:
            let icon = NSTextAttachment(image: UIImage(systemName: "delete.left")!.withTintColor(.label))
            label.attributedText = NSAttributedString(attachment: icon)
            accessibilityLabel = "删除"
        case .lang, .globe: break
        }
        if accessibilityLabel == nil { accessibilityLabel = label.text }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    func setEnglish(_ english: Bool) {
        guard kind == .lang else { return }
        label.text = english ? "英" : "中"
        accessibilityLabel = english ? "英文，切换到中文" : "中文，切换到英文"
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        label.frame = bounds
        layer.shadowPath = UIBezierPath(roundedRect: bounds, cornerRadius: 5).cgPath
        layer.shadowColor = KeyColors.shadow.resolvedColor(with: traitCollection).cgColor
    }
}

/// 按着字母时上面放大的那个字母。
final class KeyPopup: UIView {
    private let label = UILabel()

    init() {
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        backgroundColor = KeyColors.popup
        layer.cornerRadius = 9
        layer.shadowOpacity = 0.25
        layer.shadowRadius = 4
        layer.shadowOffset = CGSize(width: 0, height: 1)
        label.textAlignment = .center
        label.font = .systemFont(ofSize: 36, weight: .light)
        addSubview(label)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    func show(_ letter: String, over key: CGRect, in bounds: CGRect) {
        label.text = letter
        let w = key.width * 1.6
        frame = CGRect(x: min(max(2, key.midX - w / 2), bounds.width - w - 2), y: key.minY - 56, width: w, height: 54)
        label.frame = self.bounds
        isHidden = false
    }
}

/// 候选那一行：点一下选中，左右滑翻页。
final class CandidateRow: UIView {
    var onPick: ((Int, String) -> Void)?
    var onPage: ((KeyAction) -> Void)?
    private let stack = UIStackView()
    private(set) var buttons: [UIButton] = []
    private var shown = SegmentSnapshot()

    init() {
        super.init(frame: .zero)
        stack.distribution = .fillProportionally
        stack.spacing = 2
        addSubview(stack)
        for (direction, action) in [(UISwipeGestureRecognizer.Direction.left, KeyAction.pageNext), (.right, .pagePrev)] {
            let swipe = PageSwipe(target: self, action: #selector(swiped))
            swipe.direction = direction
            swipe.page = action
            addGestureRecognizer(swipe)
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    private final class PageSwipe: UISwipeGestureRecognizer { var page = KeyAction.pageNext }

    @objc private func swiped(_ g: UISwipeGestureRecognizer) {
        guard let page = (g as? PageSwipe)?.page, page == .pageNext ? shown.hasNext : shown.hasPrevious else { return }
        onPage?(page)
    }

    func show(_ s: SegmentSnapshot) {
        guard s.candidates != shown.candidates || s.highlight != shown.highlight else {
            shown = s
            return
        }
        shown = s
        while buttons.count < s.candidates.count {
            let b = UIButton(type: .custom)
            b.tag = buttons.count
            b.setTitleColor(.label, for: .normal)
            b.titleLabel?.font = .systemFont(ofSize: 20)
            b.titleLabel?.adjustsFontSizeToFitWidth = true
            b.titleLabel?.minimumScaleFactor = 0.6
            b.contentHorizontalAlignment = .center
            b.layer.cornerRadius = 7
            b.addAction(UIAction { [weak self, weak b] _ in
                guard let self = self, let b = b, self.shown.candidates.indices.contains(b.tag) else { return }
                self.onPick?(b.tag, self.shown.candidates[b.tag])
            }, for: .touchUpInside)
            buttons.append(b)
            stack.addArrangedSubview(b)
        }
        for (i, b) in buttons.enumerated() {
            b.isHidden = i >= s.candidates.count
            guard !b.isHidden else { continue }
            b.setTitle(s.candidates[i], for: .normal)
            b.backgroundColor = i == s.highlight ? KeyColors.letter : .clear
        }
        setNeedsLayout()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        // 候选少时靠左，不拉满一整行
        let count = max(shown.candidates.count, 1)
        let room = bounds.width - 12
        let wanted = shown.candidates.reduce(CGFloat(count * 2)) { $0 + CGFloat($1.count) * 21 + 26 }
        stack.frame = CGRect(x: 6, y: 3, width: min(room, wanted), height: bounds.height - 6)
    }
}
#endif
