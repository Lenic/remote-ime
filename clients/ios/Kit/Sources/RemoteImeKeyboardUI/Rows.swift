// 键盘上面三行：可能转错的词的改法和状态点，没上屏的整段，候选。

#if os(iOS)
import CoreText
import RemoteImeMobile
import UIKit

/// 没上屏的整段。放不下时跟着光标左右滚；也能用手指左右拨着看，拨过去就停在那里，文字或光标变了才回到光标那里。
/// 哪一边还有字没显示，那一边就淡出。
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
    /// 离屏幕边多远以外照常显示
    static let fadeTo: CGFloat = 20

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
        note.frame = CGRect(x: SegmentRow.margin, y: 0, width: bounds.width - SegmentRow.margin * 2, height: bounds.height)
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
        let to = SegmentRow.fadeTo / bounds.width
        func color(_ gone: Bool) -> CGColor { UIColor(white: 0, alpha: gone ? 0 : 1).cgColor }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        fade.frame = bounds
        fade.locations = [0, to, 1 - to, 1].map { NSNumber(value: Double($0)) }
        fade.colors = [color(left), color(false), color(false), color(right)]
        CATransaction.commit()
    }
}

/// 状态点。颜色之外形状也不一样，分不清红绿的人也认得出来：
/// 绿色实心是连着、显示的是最新的结果，橙色转圈是在等，红色空心是没连上，灰色空心是还没设好。
final class StatusDot: UIView {
    static let width: CGFloat = 16
    private let ring = CAShapeLayer()
    private(set) var shown = SegmentSnapshot.Freshness.latest

    init() {
        super.init(frame: .zero)
        isAccessibilityElement = true
        accessibilityIdentifier = "status"
        ring.lineWidth = 1.75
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

    /// 绿的大部分时间都亮着，比系统的暗一些，不抢眼
    private static let green = KeyColors.dynamic(UIColor(red: 0.2, green: 0.62, blue: 0.36, alpha: 1), UIColor(red: 0.3, green: 0.66, blue: 0.42, alpha: 1))

    static func look(_ f: SegmentSnapshot.Freshness) -> (color: UIColor, label: String) {
        switch f {
        case .latest: return (green, "已连上")
        case .waiting: return (.systemOrange, "正在等电脑")
        case .offline: return (.systemRed, "没连上")
        case .unset: return (.systemGray, "还没设好")
        }
    }

    private func draw() {
        let waiting = shown == .waiting, r: CGFloat = waiting ? 4.5 : 4
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        ring.path = UIBezierPath(arcCenter: .zero, radius: r, startAngle: 0, endAngle: waiting ? .pi * 1.5 : .pi * 2, clockwise: true).cgPath
        let look = StatusDot.look(shown), color = look.color.resolvedColor(with: traitCollection).cgColor
        ring.strokeColor = color
        ring.fillColor = shown == .latest ? color : nil
        CATransaction.commit()
        accessibilityLabel = look.label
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
        ring.position = CGPoint(x: bounds.midX, y: bounds.midY)
        CATransaction.commit()
    }
}

private func textWidth(_ text: String, _ size: CGFloat) -> CGFloat {
    ceil((text as NSString).size(withAttributes: [.font: UIFont.systemFont(ofSize: size)]).width)
}

/// 点一下就做一件事的一排字。不够就加，多的藏起来。
private func fill(_ buttons: inout [UIButton], _ count: Int, size: CGFloat, in parent: UIView, _ tap: @escaping (Int) -> Void) {
    while buttons.count < count {
        let i = buttons.count
        let b = UIButton(type: .custom)
        b.setTitleColor(.label, for: .normal)
        b.titleLabel?.font = .systemFont(ofSize: size)
        b.layer.cornerRadius = 7
        b.addAction(UIAction { _ in tap(i) }, for: .touchUpInside)
        buttons.append(b)
        parent.addSubview(b)
    }
    for (i, b) in buttons.enumerated() { b.isHidden = i >= count }
}

/// 最上面那行：可能转错的词的改法，点一下换上去，再点换回来；放不下就左右滑。
/// 键盘上面两个角是圆的，这一行两头让开（KeyboardView 摆的）。没有改法时空着，或者写一句话（正在接收哪台电脑的按键）。
final class ChangesRow: UIScrollView {
    static let fontSize: CGFloat = 14
    var onTap: ((KeyAction) -> Void)?
    private var buttons: [UIButton] = []
    private var shown: [SegmentSnapshot.Change] = []
    let note = UILabel()

    init() {
        super.init(frame: .zero)
        showsHorizontalScrollIndicator = false
        accessibilityIdentifier = "changes"
        note.font = .systemFont(ofSize: 12)
        note.textColor = .secondaryLabel
        note.lineBreakMode = .byTruncatingMiddle
        addSubview(note)
        if #available(iOS 26, *) {
            for edge in [topEdgeEffect, bottomEdgeEffect, leftEdgeEffect, rightEdgeEffect] { edge.isHidden = true }
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    func show(_ changes: [SegmentSnapshot.Change], note text: String = "") {
        note.text = text
        note.isHidden = !changes.isEmpty
        guard changes != shown else { return }
        // 点一下换上去，字还是那几处：停在滑到的地方
        if changes.map(\.text) != shown.map(\.text) { contentOffset = .zero }
        shown = changes
        fill(&buttons, changes.count, size: ChangesRow.fontSize, in: self) { [weak self] i in
            guard let self = self, self.shown.indices.contains(i) else { return }
            self.onTap?(.change(i, self.shown[i].text))
        }
        for (i, c) in changes.enumerated() {
            buttons[i].setTitle(c.text, for: .normal)
            buttons[i].setTitleColor(c.applied ? .tintColor : .secondaryLabel, for: .normal)
        }
        setNeedsLayout()
    }

    /// 按在字上也能滑
    override func touchesShouldCancel(in view: UIView) -> Bool { true }

    override func layoutSubviews() {
        super.layoutSubviews()
        var x: CGFloat = 0
        for (i, c) in shown.enumerated() {
            let w = textWidth(c.text, ChangesRow.fontSize) + 16
            buttons[i].frame = CGRect(x: x, y: 0, width: w, height: bounds.height)
            x += w
        }
        note.frame = CGRect(x: 8, y: 0, width: max(0, bounds.width - 8), height: bounds.height)
        contentSize = CGSize(width: x, height: bounds.height)
    }
}

/// 候选那一行：点一下选中，滑一下翻一页；最右边是撤销，长按取消整段。
/// 一页是服务端给的那几个（设置里的每页个数），不缩小字；太长放不下就分成几屏，滑一下先看这一页剩下的。
final class CandidateRow: UIView {
    static let fontSize: CGFloat = 20
    var onTap: ((KeyAction) -> Void)?
    private var words: [UIButton] = []
    private var lines: [UIView] = []
    /// 放候选的地方，翻页时整个滑过去
    private let strip = UIView()
    let undo = UIButton(type: .system)
    /// 没连上时写在候选的位置上
    let note = UILabel()
    private var shown = SegmentSnapshot()
    /// 每一屏是第几个到第几个候选
    private(set) var screens: [Range<Int>] = []
    private(set) var screen = 0
    /// 刚滑了一下、等着服务端给的是哪一页
    private var turning: KeyAction?

    init() {
        super.init(frame: .zero)
        strip.clipsToBounds = true
        note.numberOfLines = 2
        note.font = .systemFont(ofSize: 12)
        note.textColor = .secondaryLabel
        undo.setImage(UIImage(systemName: "xmark", withConfiguration: UIImage.SymbolConfiguration(pointSize: 15)), for: .normal)
        undo.tintColor = .label
        undo.accessibilityLabel = "撤销一步，长按取消整段"
        undo.addAction(UIAction { [weak self] _ in self?.onTap?(.undo) }, for: .touchUpInside)
        undo.addGestureRecognizer(UILongPressGestureRecognizer(target: self, action: #selector(held)))
        undo.isHidden = true
        for v in [strip, note, undo] { addSubview(v) }
        for direction in [UISwipeGestureRecognizer.Direction.left, .right] {
            let g = UISwipeGestureRecognizer(target: self, action: #selector(swiped))
            g.direction = direction
            addGestureRecognizer(g)
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    @objc private func swiped(_ g: UISwipeGestureRecognizer) { turn(next: g.direction == .left) }

    /// 往后、往前翻一屏。
    func turn(next: Bool) {
        let to = screen + (next ? 1 : -1)
        if screens.indices.contains(to) {
            screen = to
            slide(next: next)
            setNeedsLayout()
        } else if next ? shown.hasNext : shown.hasPrevious {
            turning = next ? .pageNext : .pagePrev
            onTap?(turning!)
        }
    }

    private func slide(next: Bool) {
        let t = CATransition()
        t.type = .push
        t.subtype = next ? .fromRight : .fromLeft
        t.duration = 0.2
        t.timingFunction = CAMediaTimingFunction(name: .easeOut)
        strip.layer.add(t, forKey: "page")
    }

    @objc private func held(_ g: UILongPressGestureRecognizer) {
        if g.state == .began { onTap?(.cancel) }
    }

    /// note 不是空的时候写它，不显示候选。
    func show(_ s: SegmentSnapshot, note text: String = "") {
        var s = s
        if !text.isEmpty {
            s.candidates = []
            s.highlight = nil
        }
        note.text = text
        let old = shown
        shown = s
        undo.isHidden = s.isEmpty
        guard s.candidates != old.candidates || s.highlight != old.highlight else { return }
        let turned = s.candidates != old.candidates ? turning : nil
        if s.candidates != old.candidates { turning = nil }
        fill(&words, s.candidates.count, size: CandidateRow.fontSize, in: strip) { [weak self] i in
            guard let self = self, self.shown.candidates.indices.contains(i) else { return }
            self.onTap?(.pick(i, self.shown.candidates[i]))
        }
        for (i, text) in s.candidates.enumerated() {
            words[i].setTitle(text, for: .normal)
            words[i].titleLabel?.lineBreakMode = .byTruncatingTail
            words[i].backgroundColor = i == s.highlight ? KeyColors.letter : .clear
        }
        split()
        // 高亮的要看得见，空格选的是它；往前翻过来的从最后一屏看起
        screen = s.highlight.flatMap { h in screens.firstIndex { $0.contains(h) } } ?? (turned == .pagePrev ? max(0, screens.count - 1) : 0)
        if let turned = turned, !s.candidates.isEmpty { slide(next: turned == .pageNext) }
        setNeedsLayout()
    }

    private static let undoWidth: CGFloat = 44, side: CGFloat = 6
    private var room: CGFloat { max(0, bounds.width - CandidateRow.undoWidth - CandidateRow.side) }

    /// 按字的宽度分屏；一个词自己就超过一屏的，末尾变成省略号。
    private var widths: [CGFloat] { shown.candidates.map { min(room, max(44, textWidth($0, CandidateRow.fontSize) + 22)) } }

    private func split() {
        screens = []
        var start = 0, x: CGFloat = 0
        for (i, w) in widths.enumerated() {
            if x > 0, x + w > room {
                screens.append(start..<i)
                start = i
                x = 0
            }
            x += w
        }
        if !shown.candidates.isEmpty { screens.append(start..<shown.candidates.count) }
    }

    private var splitWidth: CGFloat = 0

    override func layoutSubviews() {
        super.layoutSubviews()
        undo.frame = CGRect(x: bounds.width - CandidateRow.undoWidth, y: 0, width: CandidateRow.undoWidth, height: bounds.height)
        note.frame = CGRect(x: SegmentRow.margin, y: 0, width: bounds.width - CandidateRow.undoWidth - SegmentRow.margin, height: bounds.height)
        strip.frame = CGRect(x: CandidateRow.side, y: 0, width: room, height: bounds.height)
        if splitWidth != bounds.width {
            splitWidth = bounds.width
            split()
            screen = min(screen, max(0, screens.count - 1))
        }
        let widths = widths, now = screens.indices.contains(screen) ? screens[screen] : 0..<0
        while lines.count < shown.candidates.count {
            let v = UIView()
            v.backgroundColor = .separator
            lines.append(v)
            strip.addSubview(v)
        }
        for v in lines { v.isHidden = true }
        var x: CGFloat = 0
        for i in shown.candidates.indices {
            words[i].isHidden = !now.contains(i)
            guard now.contains(i) else { continue }
            words[i].frame = CGRect(x: x + 2, y: 3, width: widths[i] - 4, height: bounds.height - 6)
            // 分隔线画在后一个词的左边；挨着高亮的那块底色就不画
            if i > now.lowerBound, shown.highlight != i, shown.highlight != i - 1 {
                lines[i].isHidden = false
                lines[i].frame = CGRect(x: x - 0.5, y: bounds.height / 2 - 9, width: 1, height: 18)
            }
            x += widths[i]
        }
    }
}
#endif
