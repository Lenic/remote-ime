// 光标旁的中英提示（需求第 9 节）：切换中英、换了应用、连上或断开时，在光标附近短暂显示“中”“英”，
// 断开时加上断开标识。原生控件画，不用网页，出得快；不接收鼠标、不抢焦点，一会儿就淡出。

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

    /// 在 caretRect（屏幕坐标，光标那一行）的左下方显示；rect 是零（应用给不出光标位置）时放在鼠标旁边。
    public func show(_ text: String, near caretRect: NSRect) {
        self.text = text
        label.stringValue = text
        label.textColor = text.contains("断") ? .systemRed : .labelColor
        let size = NSSize(width: max(30, label.intrinsicContentSize.width + 14), height: 24)
        var anchor = caretRect
        if anchor == .zero {
            let m = NSEvent.mouseLocation
            anchor = NSRect(x: m.x + 12, y: m.y - 20, width: 0, height: 16)
        }
        var origin = NSPoint(x: anchor.minX, y: anchor.minY - size.height - 4)
        let screen = NSScreen.screens.first { $0.frame.contains(anchor.origin) } ?? NSScreen.main
        if let vf = screen?.visibleFrame {
            if origin.y < vf.minY { origin.y = anchor.maxY + 4 }
            origin.x = min(max(origin.x, vf.minX), vf.maxX - size.width)
        }
        panel.setFrame(NSRect(origin: origin, size: size), display: true)
        if !panel.isVisible { panel.orderFrontRegardless() }
        // 用 animator 设，免得上一次还没淡完的动画又把它淡掉
        NSAnimationContext.runAnimationGroup({ ctx in
            ctx.duration = 0
            self.panel.animator().alphaValue = 1
        })
        visible = true
        generation += 1
        hideWork?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.fadeOut() }
        hideWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + duration, execute: work)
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
