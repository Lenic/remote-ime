// 光标旁的中英提示（需求第 9 节）：中英变了、换了应用、连上或断开时，在光标附近短暂显示“中”“英”，
// 断开时加上断开标识。没粘贴成时也用它写一句原因；远程打字时一直亮在框旁边（pin）。原生控件画，不用网页，出得快；不接收鼠标、不抢焦点，一会儿就淡出。

import Cocoa

public final class HintPanel {
    /// 显示多久（秒），之后淡出
    public var duration: TimeInterval = 0.8

    private let panel: NSPanel
    private let label: NSTextField
    private var hideWork: DispatchWorkItem?
    public private(set) var text = ""
    public private(set) var visible = false
    private var generation = 0

    public init() {
        panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 30, height: 24),
                        styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.level = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.popUpMenuWindow)))
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.ignoresMouseEvents = true
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        panel.alphaValue = 0
        let box = NSVisualEffectView()
        box.material = .popover
        box.state = .active
        box.wantsLayer = true
        box.layer?.cornerRadius = 6
        box.layer?.masksToBounds = true
        label = NSTextField(labelWithString: "")
        label.font = .systemFont(ofSize: 14, weight: .medium)
        label.alignment = .center
        label.translatesAutoresizingMaskIntoConstraints = false
        box.addSubview(label)
        NSLayoutConstraint.activate([
            label.centerXAnchor.constraint(equalTo: box.centerXAnchor),
            label.centerYAnchor.constraint(equalTo: box.centerYAnchor),
        ])
        panel.contentView = box
        panel.orderFrontRegardless()
    }

    /// 提示放哪里：above 时先试光标那一行的上面、再试下面，否则反过来；都放不下（出了屏幕、挡住 avoiding）
    /// 就放到 avoiding 的上面或下面。
    public static func origin(size: NSSize, anchor: NSRect, above: Bool, avoiding: NSRect?, visible: NSRect?) -> NSPoint {
        let up = anchor.maxY + 4
        let down = anchor.minY - size.height - 4
        var ys = above ? [up, down] : [down, up]
        if let a = avoiding { ys += [a.maxY + 4, a.minY - size.height - 4] }
        let x = visible.map { min(max(anchor.minX, $0.minX), $0.maxX - size.width) } ?? anchor.minX
        let fits = { (y: CGFloat) -> Bool in
            let r = NSRect(x: x, y: y, width: size.width, height: size.height)
            if let vf = visible, r.minY < vf.minY || r.maxY > vf.maxY { return false }
            if let a = avoiding, r.intersects(a) { return false }
            return true
        }
        return NSPoint(x: x, y: ys.first(where: fits) ?? ys[0])
    }

    /// 在 caretRect（屏幕坐标，光标那一行）旁边显示，above 时放上面（有段时：候选条在下面），避开 avoiding（候选条）；
    /// rect 是零（应用给不出光标位置）时放在鼠标旁边。
    public func show(_ text: String, near caretRect: NSRect, above: Bool = false, avoiding: NSRect? = nil, for seconds: TimeInterval? = nil) {
        let size = write(text, color: text.contains("断") ? .systemRed : .labelColor)
        var anchor = caretRect
        if anchor == .zero { anchor = LineRect.beside(mouse: NSEvent.mouseLocation) }
        let screen = NSScreen.screens.first { $0.frame.contains(anchor.origin) } ?? NSScreen.main
        let origin = HintPanel.origin(size: size, anchor: anchor, above: above, avoiding: avoiding, visible: screen?.visibleFrame)
        present(NSRect(origin: origin, size: size))
        let work = DispatchWorkItem { [weak self] in self?.fadeOut() }
        hideWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + (seconds ?? duration), execute: work)
    }

    /// 放在 box（屏幕坐标）的右边，一直亮到 hide()；再叫一次就换字、挪过去。
    public func pin(_ text: String, beside box: NSRect) {
        let size = write(text, color: .labelColor)
        let screen = NSScreen.screens.first { $0.frame.intersects(box) } ?? NSScreen.main
        present(NSRect(origin: HintPanel.origin(size: size, beside: box, visible: screen?.visibleFrame), size: size))
    }

    /// 右边放不下就放上面：框的下面网页自己写着字。
    public static func origin(size: NSSize, beside box: NSRect, visible: NSRect?) -> NSPoint {
        let right = NSPoint(x: box.maxX + 8, y: box.midY - size.height / 2)
        guard let vf = visible, right.x + size.width > vf.maxX else { return right }
        return origin(size: size, anchor: box, above: true, avoiding: nil, visible: vf)
    }

    private func write(_ text: String, color: NSColor) -> NSSize {
        self.text = text
        label.stringValue = text
        label.textColor = color
        return NSSize(width: max(30, label.intrinsicContentSize.width + 14), height: 24)
    }

    private func present(_ frame: NSRect) {
        panel.setFrame(frame, display: true)
        if !panel.isVisible { panel.orderFrontRegardless() }
        // 用 animator 设，免得上一次还没淡完的动画又把它淡掉
        NSAnimationContext.runAnimationGroup({ ctx in
            ctx.duration = 0
            self.panel.animator().alphaValue = 1
        })
        visible = true
        generation += 1
        hideWork?.cancel()
        hideWork = nil
    }

    public func hide() {
        hideWork?.cancel()
        hideWork = nil
        panel.alphaValue = 0
        visible = false
    }

    private func fadeOut() {
        let g = generation
        NSAnimationContext.runAnimationGroup({ ctx in
            ctx.duration = 0.2
            self.panel.animator().alphaValue = 0
        }, completionHandler: { [weak self] in
            if let self = self, self.generation == g { self.visible = false }
        })
    }
}
