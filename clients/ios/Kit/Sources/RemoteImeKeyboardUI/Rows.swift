// 键盘上面两行：没上屏的整段和状态点，和候选。

#if os(iOS)
import CoreText
import RemoteImeMobile
import UIKit

/// 没上屏的整段。放不下时跟着光标左右滚；也能用手指左右拨着看，拨过去就停在那里，文字或光标变了才回到光标那里。
/// iOS 26 起键盘上面两个角是圆的：哪一边还有字没显示，那一边就在圆角以内淡出，不压在圆角上。
final class SegmentRow: UIScrollView {
    var onTap: ((KeyAction) -> Void)?
    private let line = UILabel()
    private let note = UILabel()
    /// 光标单独画，不当成一个字排进去：字的两边自带空隙，会看着像有空格
    let caret = UIView()
    private var shown = SegmentSnapshot()
    private var drawn = Drawn()
    private let fade = CAGradientLayer()

    static let margin: CGFloat = 12
    /// 空格比字体里的宽这么多，光标前面有没有空格一眼看得出来
    static let spaceExtra: CGFloat = 5
    /// 离屏幕边多远以内看不见、多远以外照常显示。圆角在字顶那么高的地方占 7 点左右
    static let fadeFrom: CGFloat = 10, fadeTo: CGFloat = 26
    /// 连不上的原因有两行，第一行更靠上，圆角占得更宽
    static let noteMargin: CGFloat = 20

    /// 画出来的一行字，和每个 part、光标在里面的位置
    struct Drawn {
        var text = NSMutableAttributedString()
        var parts: [NSRange] = []
        var caret = 0
    }

    init() {
        super.init(frame: .zero)
        showsHorizontalScrollIndicator = false
        // iOS 26 起，滚动区域挨着屏幕上的边时，系统会把那一边的内容弄模糊，这一行字就看不清了
        if #available(iOS 26, *) {
            for edge in [topEdgeEffect, bottomEdgeEffect, leftEdgeEffect, rightEdgeEffect] { edge.isHidden = true }
        }
        note.numberOfLines = 2
        fade.startPoint = CGPoint(x: 0, y: 0.5)
        fade.endPoint = CGPoint(x: 1, y: 0.5)
        layer.mask = fade
        accessibilityIdentifier = "segment"
        caret.backgroundColor = .tintColor
        caret.layer.cornerRadius = 1
        for v in [line, note, caret] { addSubview(v) }
        addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tapped)))
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    func show(_ s: SegmentSnapshot) {
        note.text = nil
        guard s != shown else { return }
        let moved = s.parts != shown.parts || s.cursor != shown.cursor || s.waiting != shown.waiting
        shown = s
        drawn = SegmentRow.draw(s)
        line.attributedText = drawn.text
        setNeedsLayout()
        layoutIfNeeded()
        guard moved, !isDragging else { return }
        // 光标离两边至少留这么宽，不落在淡出的地方；到头了就滚到底
        let x = SegmentRow.margin + position(drawn.caret), room = SegmentRow.fadeTo + 10
        let shift = min(max(contentOffset.x, x + room - bounds.width), x - room)
        contentOffset.x = max(0, min(shift, contentSize.width - bounds.width))
    }

    /// 写一句话。
    func message(_ text: String) {
        shown = SegmentSnapshot()
        drawn = Drawn()
        line.attributedText = nil
        note.attributedText = NSAttributedString(string: text, attributes: [
            .font: UIFont.systemFont(ofSize: 12), .foregroundColor: UIColor.secondaryLabel,
        ])
        contentOffset = .zero
        setNeedsLayout()
    }

    /// 没锁定的字细下划线，锁定的粗，和 macOS 的悬浮条一样；正在选的词有底色。光标只记位置，另外画。
    static func draw(_ s: SegmentSnapshot) -> Drawn {
        var out = Drawn()
        let font = UIFont.systemFont(ofSize: 19)
        func add(_ text: String, _ more: [NSAttributedString.Key: Any]) {
            out.text.append(NSAttributedString(string: text, attributes: [.font: font, .foregroundColor: UIColor.label].merging(more) { $1 }))
        }
        func cursor() {
            // 按了还没有结果的字母也是在光标那里打的
            if !s.waiting.isEmpty { add(s.waiting, [.foregroundColor: UIColor.secondaryLabel]) }
            out.caret = out.text.length
        }
        let picked = s.pickedWord
        for (i, p) in s.parts.enumerated() {
            if p.separated { add("ˌ", [.foregroundColor: UIColor.tertiaryLabel]) }
            if i == s.cursor { cursor() }
            let start = out.text.length
            var look: [NSAttributedString.Key: Any] = [
                .underlineStyle: (p.locked ? NSUnderlineStyle.thick : .single).rawValue, .underlineColor: UIColor.secondaryLabel,
            ]
            if picked?.contains(i) == true { look[.backgroundColor] = UIColor.tintColor.withAlphaComponent(0.18) }
            if p.text == " " { look[.kern] = spaceExtra }
            add(p.text, look)
            out.parts.append(NSRange(location: start, length: out.text.length - start))
        }
        if s.cursor >= s.parts.count { cursor() }
        return out
    }

    /// 第几个字符左边的横坐标（在 line 里）。
    private func position(_ index: Int) -> CGFloat {
        let ct = CTLineCreateWithAttributedString(drawn.text)
        // 末尾的位置，系统不算最后一个字加宽的那点
        return index == drawn.text.length ? CTLineGetTypographicBounds(ct, nil, nil, nil) : CTLineGetOffsetForStringIndex(ct, index, nil)
    }

    /// 点在 x（line 里的横坐标）是要做什么：最近的那个字，过了最后一个字就是回到段尾。
    func action(at x: CGFloat) -> KeyAction? {
        guard !shown.parts.isEmpty else { return nil }
        let spans = drawn.parts.map { (position($0.location), position($0.location + $0.length)) }
        if x > spans.last!.1 + 4 { return .end }
        func away(_ i: Int) -> CGFloat { max(spans[i].0 - x, 0, x - spans[i].1) }
        return spans.indices.min { away($0) < away($1) }.map { .word($0) }
    }

    @objc private func tapped(_ g: UITapGestureRecognizer) {
        if let a = action(at: g.location(in: line).x) { onTap?(a) }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        // UILabel 自己量的不一定算末尾的空格
        let w = max(ceil(line.intrinsicContentSize.width), ceil(position(drawn.text.length)))
        line.frame = CGRect(x: SegmentRow.margin, y: 0, width: max(0, w), height: bounds.height)
        caret.isHidden = shown.isEmpty
        let h: CGFloat = 23
        caret.frame = CGRect(x: SegmentRow.margin + position(drawn.caret) - 1, y: (bounds.height - h) / 2, width: 2, height: h)
        note.frame = CGRect(x: SegmentRow.noteMargin, y: 0, width: bounds.width - SegmentRow.noteMargin * 2, height: bounds.height)
        contentSize = CGSize(width: note.text == nil ? line.frame.maxX + SegmentRow.margin : bounds.width, height: bounds.height)
        fadeEdges()
    }

    /// 左、右边还有没有字没显示
    var more: (left: Bool, right: Bool) {
        (contentOffset.x > 0.5, contentOffset.x + bounds.width < contentSize.width - 0.5)
    }

    /// 滚的时候每一步都会重新布局，跟着更新。
    private func fadeEdges() {
        guard bounds.width > 0 else { return }
        let (left, right) = more
        let from = SegmentRow.fadeFrom / bounds.width, to = SegmentRow.fadeTo / bounds.width
        func color(_ gone: Bool) -> CGColor { UIColor(white: 0, alpha: gone ? 0 : 1).cgColor }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        fade.frame = bounds
        fade.locations = [from, to, 1 - to, 1 - from].map { NSNumber(value: Double($0)) }
        fade.colors = [color(left), color(false), color(false), color(right)]
        CATransaction.commit()
    }
}

/// 状态点：实心是最新的结果，转圈是在等，空心是没连上。在 ✕ 的正上方。
final class StatusDot: UIView {
    static let width: CGFloat = 34
    private let ring = CAShapeLayer()
    private(set) var shown = SegmentSnapshot.Freshness.latest

    init() {
        super.init(frame: .zero)
        isAccessibilityElement = true
        accessibilityIdentifier = "status"
        ring.lineWidth = 1.5
        layer.addSublayer(ring)
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (dot: StatusDot, _: UITraitCollection) in dot.draw() }
        draw()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    func show(_ f: SegmentSnapshot.Freshness) {
        guard f != shown else { return }
        shown = f
        draw()
    }

    private func draw() {
        let waiting = shown == .waiting, r: CGFloat = waiting ? 4.5 : 3.5
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        ring.path = UIBezierPath(arcCenter: .zero, radius: r, startAngle: 0, endAngle: waiting ? .pi * 1.5 : .pi * 2, clockwise: true).cgPath
        let color = UIColor.secondaryLabel.resolvedColor(with: traitCollection).cgColor
        ring.strokeColor = color
        ring.fillColor = shown == .latest ? color : nil
        CATransaction.commit()
        accessibilityLabel = ["已连上", "正在等电脑", "没连上"][shown == .latest ? 0 : waiting ? 1 : 2]
        spin(waiting)
    }

    private func spin(_ on: Bool) {
        guard on else { return ring.removeAnimation(forKey: "spin") }
        let a = CABasicAnimation(keyPath: "transform.rotation.z")
        a.toValue = CGFloat.pi * 2
        a.duration = 0.8
        a.repeatCount = .infinity
        a.isRemovedOnCompletion = false
        ring.add(a, forKey: "spin")
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        ring.position = CGPoint(x: bounds.width - 22, y: bounds.midY)
        CATransaction.commit()
    }
}

/// 候选那一行：点一下选中，左右滑翻页；接着是改法，点一下换上去，再点换回来；最右边是撤销，长按取消整段。
final class CandidateRow: UIView {
    var onTap: ((KeyAction) -> Void)?
    private(set) var candidates: [UIButton] = []
    private(set) var changes: [UIButton] = []
    let undo = UIButton(type: .system)
    private let divider = UIView()
    /// 没连上时写在候选的位置上
    let note = UILabel()
    private var shown = SegmentSnapshot()

    init() {
        super.init(frame: .zero)
        divider.backgroundColor = .separator
        note.numberOfLines = 2
        note.font = .systemFont(ofSize: 12)
        note.textColor = .secondaryLabel
        addSubview(note)
        undo.setImage(UIImage(systemName: "xmark", withConfiguration: UIImage.SymbolConfiguration(pointSize: 15)), for: .normal)
        undo.tintColor = .label
        undo.accessibilityLabel = "撤销一步，长按取消整段"
        undo.addAction(UIAction { [weak self] _ in self?.onTap?(.undo) }, for: .touchUpInside)
        undo.addGestureRecognizer(UILongPressGestureRecognizer(target: self, action: #selector(held)))
        for v in [divider, undo] {
            v.isHidden = true
            addSubview(v)
        }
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
        onTap?(page)
    }

    @objc private func held(_ g: UILongPressGestureRecognizer) {
        if g.state == .began { onTap?(.cancel) }
    }

    /// note 不是空的时候写它，候选和改法都不显示。
    func show(_ s: SegmentSnapshot, note text: String = "") {
        var s = s
        if !text.isEmpty {
            s.candidates = []
            s.changes = []
            s.highlight = nil
        }
        note.text = text
        let old = shown
        shown = s
        undo.isHidden = s.isEmpty
        guard s.candidates != old.candidates || s.highlight != old.highlight || s.changes != old.changes else { return }
        fill(&candidates, s.candidates.count, size: 20) { [weak self] i in
            guard let self = self, self.shown.candidates.indices.contains(i) else { return }
            self.onTap?(.pick(i, self.shown.candidates[i]))
        }
        for (i, text) in s.candidates.enumerated() {
            candidates[i].setTitle(text, for: .normal)
            candidates[i].backgroundColor = i == s.highlight ? KeyColors.letter : .clear
        }
        fill(&changes, s.changes.count, size: 15) { [weak self] i in
            guard let self = self, self.shown.changes.indices.contains(i) else { return }
            self.onTap?(.change(i, self.shown.changes[i].text))
        }
        for (i, c) in s.changes.enumerated() {
            changes[i].setTitle(c.text, for: .normal)
            changes[i].setTitleColor(c.applied ? .tintColor : .secondaryLabel, for: .normal)
        }
        setNeedsLayout()
    }

    /// 按钮不够就加，多的藏起来。
    private func fill(_ buttons: inout [UIButton], _ count: Int, size: CGFloat, _ tap: @escaping (Int) -> Void) {
        while buttons.count < count {
            let i = buttons.count
            let b = UIButton(type: .custom)
            b.setTitleColor(.label, for: .normal)
            b.titleLabel?.font = .systemFont(ofSize: size)
            b.titleLabel?.adjustsFontSizeToFitWidth = true
            b.titleLabel?.minimumScaleFactor = 0.6
            b.layer.cornerRadius = 7
            b.addAction(UIAction { _ in tap(i) }, for: .touchUpInside)
            buttons.append(b)
            addSubview(b)
        }
        for (i, b) in buttons.enumerated() { b.isHidden = i >= count }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let h = bounds.height - 6, undoWidth: CGFloat = 44
        undo.frame = CGRect(x: bounds.width - undoWidth, y: 0, width: undoWidth, height: bounds.height)
        note.frame = CGRect(x: SegmentRow.margin, y: 0, width: bounds.width - undoWidth - SegmentRow.margin, height: bounds.height)
        func width(_ text: String, _ size: CGFloat, _ padding: CGFloat) -> CGFloat {
            ceil((text as NSString).size(withAttributes: [.font: UIFont.systemFont(ofSize: size)]).width) + padding
        }
        let room = bounds.width - undoWidth - 6
        let words = shown.candidates.map { max(40, width($0, 20, 20)) }
        let fixes = shown.changes.map { width($0.text, 15, 14) }
        let wanted = words.reduce(0, +)
        // 放不下时候选先挤一挤，最多挤掉三成；再放不下，后面的改法不显示，但至少留一处的地方
        let most = room - (fixes.first.map { min($0, room * 0.4) + 9 } ?? 0)
        let used = min(wanted, max(min(wanted * 0.7, most), room - (fixes.isEmpty ? 0 : fixes.reduce(9, +))))
        var x: CGFloat = 6
        for (i, w) in words.enumerated() {
            let w = wanted > 0 ? w * used / wanted : 0
            candidates[i].frame = CGRect(x: x + 1, y: 3, width: w - 2, height: h)
            x += w
        }
        divider.isHidden = fixes.isEmpty || words.isEmpty
        divider.frame = CGRect(x: x + 4, y: 10, width: 1, height: bounds.height - 20)
        if !divider.isHidden { x += 9 }
        for (i, w) in fixes.enumerated() {
            let left = room + 6 - x
            changes[i].isHidden = i > 0 && w > left
            changes[i].frame = CGRect(x: x, y: 3, width: max(0, min(w, left)), height: h)
            x += w
        }
    }
}
#endif
