// 键盘上面三行：可能转错的词的改法和状态点，没上屏的整段，候选。接收电脑的按键时，改法和候选前面写上按哪个数字。

#if os(iOS)
import CoreText
import RemoteImeMobile
import UIKit

/// 没上屏的整段。放不下时跟着光标左右滚；也能用手指左右拨着看，拨过去就停在那里，文字或光标变了才回到光标那里。
/// 哪一边还有字没显示，那一边就淡出。
final class SegmentRow: UIScrollView {
    var onTap: ((KeyAction) -> Void)?
    private let line = UILabel()
    /// 没连上的原因
    let note = UILabel()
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
        note.textColor = .secondaryLabel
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
        note.text = text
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

    /// 手机自己在转换。不用蓝的：Emacs 里蓝光标是英文
    private static let purple = KeyColors.dynamic(UIColor(red: 0x7C / 255, green: 0x5C / 255, blue: 0xD6 / 255, alpha: 1), UIColor(red: 0xA0 / 255, green: 0x8B / 255, blue: 0xF0 / 255, alpha: 1))

    static func look(_ f: SegmentSnapshot.Freshness) -> (color: UIColor, label: String) {
        switch f {
        case .latest: return (green, "已连上")
        case .phone: return (purple, "手机自己转换")
        case .waiting: return (.systemOrange, "正在等结果")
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
        ring.fillColor = shown == .latest || shown == .phone ? color : nil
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

/// 前面的数字用几号字，和后面的字隔多远
private let digitSize: CGFloat = 12, digitGap: CGFloat = 3

/// 按钮上的字。有 digit 时前面写上它，小一些、浅一些，和 macOS 的候选条一样；放不下时从中间省略，数字总看得见。
private func setTitle(_ b: UIButton, _ text: String, digit: Int?, size: CGFloat, color: UIColor = .label) {
    b.setTitle(text, for: .normal)
    b.setTitleColor(color, for: .normal)
    b.titleLabel?.font = .systemFont(ofSize: size)
    b.titleLabel?.lineBreakMode = .byTruncatingTail
    guard let digit = digit else { return b.setAttributedTitle(nil, for: .normal) }
    let line = NSMutableParagraphStyle()
    line.lineBreakMode = .byTruncatingMiddle
    let title = NSMutableAttributedString(string: "\(digit)", attributes: [
        .font: UIFont.systemFont(ofSize: digitSize), .foregroundColor: UIColor.secondaryLabel, .kern: digitGap,
    ])
    title.append(NSAttributedString(string: text, attributes: [.font: UIFont.systemFont(ofSize: size), .foregroundColor: color]))
    title.addAttribute(.paragraphStyle, value: line, range: NSRange(location: 0, length: title.length))
    b.setAttributedTitle(title, for: .normal)
    b.titleLabel?.lineBreakMode = .byTruncatingMiddle
}

/// 带数字的字多宽
private func numberedWidth(_ text: String, _ size: CGFloat) -> CGFloat {
    textWidth("8", digitSize) + digitGap + textWidth(text, size)
}

/// 点一下就做一件事的一排字。不够就加，多的藏起来。
private func fill(_ buttons: inout [UIButton], _ count: Int, in parent: UIView, _ tap: @escaping (Int) -> Void) {
    while buttons.count < count {
        let i = buttons.count
        let b = UIButton(type: .custom)
        b.layer.cornerRadius = 7
        b.addAction(UIAction { _ in tap(i) }, for: .touchUpInside)
        buttons.append(b)
        parent.addSubview(b)
    }
    for (i, b) in buttons.enumerated() { b.isHidden = i >= count }
}

/// 最上面那行：可能转错的词的改法，点一下换上去，再点换回来；放不下就左右滑。
/// 键盘上面两个角是圆的，这一行两头让开（KeyboardView 摆的）。没有改法时空着。
final class ChangesRow: UIScrollView {
    static let fontSize: CGFloat = 14, smallSize: CGFloat = 11.5
    var onTap: ((KeyAction) -> Void)?
    private var buttons: [UIButton] = []
    private var shown: [SegmentSnapshot.Change] = []
    private var numbered = false
    /// 现在的字是按多宽排的；nil 是要重新排。滚的时候每一步都会重新布局，不用每次重排
    private var arranged: CGFloat?
    /// 没有改法时写一句话
    private let note = UILabel()

    init() {
        super.init(frame: .zero)
        showsHorizontalScrollIndicator = false
        accessibilityIdentifier = "changes"
        note.font = .systemFont(ofSize: 12)
        note.textColor = .secondaryLabel
        note.adjustsFontSizeToFitWidth = true
        note.minimumScaleFactor = 0.8
        addSubview(note)
        if #available(iOS 26, *) {
            for edge in [topEdgeEffect, bottomEdgeEffect, leftEdgeEffect, rightEdgeEffect] { edge.isHidden = true }
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    /// numbered：正在接收电脑的按键，写上按哪个数字。
    func show(_ changes: [SegmentSnapshot.Change], numbered: Bool = false) {
        note.text = nil
        guard changes != shown || numbered != self.numbered else { return }
        self.numbered = numbered
        // 点一下换上去，字还是那几处：停在滑到的地方
        if changes.map(\.text) != shown.map(\.text) { contentOffset = .zero }
        shown = changes
        fill(&buttons, changes.count, in: self) { [weak self] i in
            guard let self = self, self.shown.indices.contains(i) else { return }
            self.onTap?(.change(i, self.shown[i].text))
        }
        arranged = nil
        setNeedsLayout()
    }

    func message(_ text: String) {
        show([])
        note.text = text
    }

    /// 按在字上也能滑
    override func touchesShouldCancel(in view: UIView) -> Bool { true }

    override func layoutSubviews() {
        super.layoutSubviews()
        note.frame = CGRect(x: 0, y: 0, width: bounds.width, height: bounds.height)
        guard arranged != bounds.width else { return }
        arranged = bounds.width
        // 眼睛看着手机、手在电脑上时没法滑：放不下先缩小字
        func widths(_ size: CGFloat) -> [CGFloat] { shown.map { numbered ? numberedWidth($0.text, size) + 10 : textWidth($0.text, size) + 16 } }
        let small = numbered && widths(ChangesRow.fontSize).reduce(0, +) > bounds.width
        let size = small ? ChangesRow.smallSize : ChangesRow.fontSize
        var x: CGFloat = 0
        for (i, w) in widths(size).enumerated() {
            setTitle(buttons[i], shown[i].text, digit: numbered ? shown[i].digit : nil, size: size, color: shown[i].applied ? .tintColor : .secondaryLabel)
            buttons[i].frame = CGRect(x: x, y: 0, width: w, height: bounds.height)
            x += w
        }
        contentSize = CGSize(width: x, height: bounds.height)
    }
}

/// 候选那一行：点一下选中，滑一下翻一页；最右边是撤销，长按取消整段。
/// 一页是服务端给的那几个（设置里的每页个数），不缩小字；太长放不下就分成几屏，滑一下先看这一页剩下的。
/// 接收电脑的按键时不一样：手在电脑上，滑不了，一页要一屏看全。放不下先缩小字，再从中间缩短最长的几个；
/// 右边写第几页，按键收起来时没有撤销（电脑上按 C-g）。
final class CandidateRow: UIView {
    static let fontSize: CGFloat = 20
    /// 接收时从大到小试
    static let numberedSizes: [CGFloat] = [20, 18, 16, 15]
    var onTap: ((KeyAction) -> Void)?
    private var words: [UIButton] = []
    private var lines: [UIView] = []
    /// 放候选的地方，翻页时整个滑过去
    private let strip = UIView()
    let undo = UIButton(type: .system)
    /// 没连上时写在候选的位置上
    let note = UILabel()
    /// 第几页，只在接收时写
    let page = UILabel()
    private var shown = SegmentSnapshot()
    /// 每一屏是第几个到第几个候选
    private(set) var screens: [Range<Int>] = []
    private(set) var screen = 0
    /// 刚滑了一下、等着服务端给的是哪一页
    private var turning: KeyAction?

    init() {
        super.init(frame: .zero)
        strip.clipsToBounds = true
        note.textColor = .secondaryLabel
        page.font = .systemFont(ofSize: 12)
        page.textColor = .secondaryLabel
        page.textAlignment = .center
        undo.setImage(UIImage(systemName: "xmark", withConfiguration: UIImage.SymbolConfiguration(pointSize: 15)), for: .normal)
        undo.tintColor = .label
        undo.accessibilityLabel = "撤销一步，长按取消整段"
        undo.addAction(UIAction { [weak self] _ in self?.onTap?(.undo) }, for: .touchUpInside)
        undo.addGestureRecognizer(UILongPressGestureRecognizer(target: self, action: #selector(held)))
        undo.isHidden = true
        for v in [strip, note, page, undo] { addSubview(v) }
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
            s.page = ""
        }
        note.text = text
        let old = shown
        shown = s
        undo.isHidden = s.isEmpty || s.keysHidden
        page.text = s.receiving && !s.candidates.isEmpty ? s.page : ""
        if s.keysHidden != old.keysHidden { setNeedsLayout() }
        guard s.candidates != old.candidates || s.highlight != old.highlight || s.page != old.page
            || s.receiving != old.receiving || s.keysHidden != old.keysHidden else { return }
        let turned = s.candidates != old.candidates ? turning : nil
        if s.candidates != old.candidates { turning = nil }
        fill(&words, s.candidates.count, in: strip) { [weak self] i in
            guard let self = self, self.shown.candidates.indices.contains(i) else { return }
            self.onTap?(.pick(i, self.shown.candidates[i]))
        }
        for i in s.candidates.indices { words[i].backgroundColor = i == s.highlight ? KeyColors.letter : .clear }
        split()
        // 高亮的要看得见，空格选的是它；往前翻过来的从最后一屏看起
        screen = s.highlight.flatMap { h in screens.firstIndex { $0.contains(h) } } ?? (turned == .pagePrev ? max(0, screens.count - 1) : 0)
        if let turned = turned, !s.candidates.isEmpty { slide(next: turned == .pageNext) }
        setNeedsLayout()
    }

    static let side: CGFloat = 6
    private var undoWidth: CGFloat { shown.keysHidden ? CandidateRow.side : 44 }
    private var pageWidth: CGFloat { page.text?.isEmpty == false ? textWidth(page.text!, 12) + 8 : 0 }
    private var room: CGFloat { max(0, bounds.width - undoWidth - pageWidth - CandidateRow.side) }

    /// 每个候选占多宽，字多大
    private(set) var widths: [CGFloat] = []
    private(set) var size = CandidateRow.fontSize

    /// 量宽度，把字写上。平常一个词自己就超过一屏的，末尾变成省略号。
    private func measure() {
        let texts = shown.candidates, room = self.room
        if shown.receiving {
            for s in CandidateRow.numberedSizes {
                size = s
                widths = texts.map { numberedWidth($0, s) + 10 }
                if widths.reduce(0, +) <= room { break }
            }
            // 短到只剩三个字宽还放不下，才分成几屏
            let cap = max(CandidateRow.cap(widths, room: room), numberedWidth("", size) + 10 + size * 3)
            widths = widths.map { min($0, cap, room) }
        } else {
            size = CandidateRow.fontSize
            widths = texts.map { min(room, max(44, textWidth($0, size) + 22)) }
        }
        for (i, text) in texts.enumerated() { setTitle(words[i], text, digit: shown.receiving ? i + 1 : nil, size: size) }
    }

    /// 每个最多多宽，加起来才不超过 room：短的不动，只缩最长的几个。
    static func cap(_ widths: [CGFloat], room: CGFloat) -> CGFloat {
        var left = room
        for (i, w) in widths.sorted().enumerated() {
            let each = left / CGFloat(widths.count - i)
            if w > each { return each }
            left -= w
        }
        return .infinity
    }

    /// 按宽度分屏。
    private func split() {
        measure()
        screens = []
        var start = 0, x: CGFloat = 0
        for (i, w) in widths.enumerated() {
            if x > 0, x + w > room + 0.5 {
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
        undo.frame = CGRect(x: bounds.width - undoWidth, y: 0, width: undoWidth, height: bounds.height)
        note.frame = CGRect(x: SegmentRow.margin, y: 0, width: bounds.width - undoWidth - SegmentRow.margin, height: bounds.height)
        page.frame = CGRect(x: undo.frame.minX - pageWidth, y: 0, width: pageWidth, height: bounds.height)
        strip.frame = CGRect(x: CandidateRow.side, y: 0, width: room, height: bounds.height)
        if splitWidth != bounds.width {
            splitWidth = bounds.width
            split()
            screen = min(screen, max(0, screens.count - 1))
        }
        let now = screens.indices.contains(screen) ? screens[screen] : 0..<0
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
