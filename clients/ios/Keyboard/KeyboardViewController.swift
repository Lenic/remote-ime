// 键盘扩展的外壳：把键盘的界面、转换引擎和输入框接起来。
//
// 系统每次弹出键盘可能都新建一个控制器，但进程常常还是同一个，所以引擎整个进程一个（KeyboardSession）：
// 收起来时没上屏的字还在内存里，下次弹出接着打。不写进文件；系统把进程清掉就没了。

import RemoteImeKeyboardUI
import RemoteImeMobile
import UIKit

final class KeyboardViewController: UIInputViewController {
    private var keyboard: KeyboardView!
    private var height: NSLayoutConstraint!

    override func viewDidLoad() {
        super.viewDidLoad()
        keyboard = KeyboardView(showsGlobe: needsInputModeSwitchKey)
        // 键盘要放在 inputView 里面撑开它：直接拿键盘当 inputView，系统不看它要多高，会按默认的压矮，最下面一行就没了
        let box = ClickingInputView(frame: .zero, inputViewStyle: .keyboard)
        inputView = box
        box.addSubview(keyboard)
        keyboard.translatesAutoresizingMaskIntoConstraints = false
        // 这时还没有宽度，先按屏幕的算，免得弹出来以后再变高
        height = keyboard.heightAnchor.constraint(equalToConstant: keyboard.height(width: UIScreen.main.bounds.width))
        height.priority = UILayoutPriority(999)
        NSLayoutConstraint.activate([
            height,
            keyboard.leadingAnchor.constraint(equalTo: box.leadingAnchor), keyboard.trailingAnchor.constraint(equalTo: box.trailingAnchor),
            keyboard.topAnchor.constraint(equalTo: box.topAnchor), keyboard.bottomAnchor.constraint(equalTo: box.bottomAnchor),
        ])
        keyboard.onResize = { [weak self] in self?.updateHeight() }
        keyboard.globe.addTarget(self, action: #selector(handleInputModeList(from:with:)), for: .allTouchEvents)
    }

    override func viewWillLayoutSubviews() {
        super.viewWillLayoutSubviews()
        updateHeight()
    }

    /// 屏幕宽度变了，或者接收电脑的按键时按键收起来、放出来了。
    private func updateHeight() {
        let w = view.bounds.width, h = keyboard.height(width: w > 0 ? w : UIScreen.main.bounds.width)
        if height.constant != h { height.constant = h }
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        KeyboardSession.shared.field(textDocumentProxy.keyboardType, isNew: true)
        KeyboardSession.shared.show(keyboard, document: ProxyDocument(self), fullAccess: hasFullAccess)
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        // 靠近屏幕边缘的触摸，系统会先扣下来看是不是边缘手势，q、a、p 会慢半拍
        view.window?.gestureRecognizers?.forEach { $0.delaysTouchesBegan = false }
    }

    override func textDidChange(_ textInput: UITextInput?) {
        super.textDidChange(textInput)
        guard isViewLoaded, view.window != nil else { return }
        KeyboardSession.shared.field(textDocumentProxy.keyboardType, isNew: false)
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        keyboard.cancelTouches()
        KeyboardSession.shared.hide(keyboard)
    }
}

/// 声明了这个，按键音才会响（还要看系统的设置）。
private final class ClickingInputView: UIInputView, UIInputViewAudioFeedback {
    var enableInputClicksWhenVisible: Bool { true }
}

/// 光标所在的输入框。
private final class ProxyDocument: TextDocument {
    private weak var controller: UIInputViewController?
    init(_ controller: UIInputViewController) { self.controller = controller }

    func insert(_ text: String) { controller?.textDocumentProxy.insertText(text) }
    func deleteBackward() { controller?.textDocumentProxy.deleteBackward() }
    func moveCursor(_ by: Int) { controller?.textDocumentProxy.adjustTextPosition(byCharacterOffset: by) }
    var before: String? {
        guard let proxy = controller?.textDocumentProxy else { return nil }
        // 空的输入框也读不到，这时知道前面什么都没有
        return proxy.documentContextBeforeInput ?? (proxy.hasText ? nil : "")
    }
}
