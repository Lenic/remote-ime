;;; ime-tty-test.el --- 终端里的 Emacs（emacs -nw）连真的服务端，试鼠标、swiper 和几个 Frame  -*- lexical-binding: t; -*-

;; 由 tools/test/emacs.test.ts 启动：在一个伪终端里跑 `emacs -nw'，调 `ime-tty-run'。
;; 鼠标按终端实际发来的转义序列送（SGR 格式，ESC [ < 键 ; 列 ; 行 M / m），经过 xterm-mouse-mode 解析，
;; 和在终端里点是同一条路。batch 模式没有画面，算不出点的是哪个字，所以要真的终端。
;; 结果写进环境变量 REMOTE_IME_TEST_OUT 指的文件，Emacs 随后退出。

;;; Code:

(require 'ime-e2e-test)

(defun ime-tty--send (button pos end)
  "在 buffer 的 POS 处送一个鼠标序列：BUTTON 是键的编号，END 是 M（按下、滚轮）或 m（松开）。"
  (redisplay t)
  (let ((xy (posn-x-y (posn-at-point pos)))
        (edges (window-inside-edges)))
    (execute-kbd-macro (format "\e[<%d;%d;%d%s" button
                               (+ 1 (nth 0 edges) (car xy)) (+ 1 (nth 1 edges) (cdr xy)) end))))

(defun ime-tty--click (from &optional to)
  "在 FROM 按下左键，在 TO（默认同一处）松开。"
  (sit-for 0.05)
  (ime-tty--send 0 from "M")
  (ime-tty--send 0 (or to from) "m"))

(defmacro ime-tty--with (&rest body)
  (declare (indent 0))
  `(let ((double-click-time 1))
     (ime-e2e--with ,@body)))

(ert-deftest ime-tty-click-commits-then-moves ()
  "有段时点后面的字：先上屏，光标落在点的那个字前面。"
  (ime-tty--with
    (insert "前面后面的字\n第二行")
    (goto-char 3)
    (ime-e2e--press "w o x i h r")
    (should (equal (ime-e2e--shown) "我喜欢"))
    ;; “第二行”的“二”
    (ime-tty--click 9)
    (should-not ime--seg)
    (should (equal (buffer-string) "前面我喜欢后面的字\n第二行"))
    (should (looking-at-p "二行"))))

(ert-deftest ime-tty-click-before-segment ()
  (ime-tty--with
    (insert "前面后面")
    (goto-char 3)
    (ime-e2e--press "w o")
    (ime-tty--click 2)
    (should (equal (buffer-string) "前面我后面"))
    (should (= (point) 2))))

(ert-deftest ime-tty-drag-selects ()
  "有段时拖选：先上屏，选中的就是拖过的那几个字。"
  (ime-tty--with
    (insert "前面后面的字\n第二行")
    (goto-char 3)
    (ime-e2e--press "w o")
    (ime-tty--click 8 10)
    (should (equal (buffer-string) "前面我后面的字\n第二行"))
    (should (equal (buffer-substring (mark t) (point)) "第二"))))

(ert-deftest ime-tty-wheel-scrolls-and-keeps-segment ()
  "有段时滚轮照常滚，段留着；接着打字，光标回到段那里。"
  (ime-tty--with
    (mouse-wheel-mode 1)
    (insert "头\n" (mapconcat #'number-to-string (number-sequence 1 200) "\n"))
    (goto-char 2)
    (ime-e2e--press "n i")
    (dotimes (_ 3)
      (ime-tty--send 65 (window-start) "M")
      (redisplay t))
    (should (> (window-start) 2))
    (should ime--seg)
    (ime-e2e--press "h k")
    (should (= (point) 2))
    (should (equal (ime-e2e--shown) "你好"))
    (ime-e2e--press "RET")
    (should (string-prefix-p "头你好\n1\n" (buffer-string)))))

;;;; swiper 的搜索框：要真的命令循环和真的 ivy，它每个命令之后重写提示文字、更新列表

(defvar ivy-text)
(defvar ivy--length)
(declare-function swiper "swiper")
(declare-function ivy-read "ivy")

(defun ime-tty--in-minibuffer (command steps)
  "调 COMMAND 打开 minibuffer，再一步步做 STEPS，最后按 C-] 退出（在哪个窗口里都行，已经退出就不按）。
每一步是 (按键 等到什么 检查)：按键用 kbd 写法，后两个是在 minibuffer 里调的函数。
检查出错、5 秒没等到都算失败，返回错误。"
  (let ((failure nil) (sent nil) (deadline (+ (float-time) 5)) timer)
    (setq timer
          (run-with-timer
           0.05 0.02
           (lambda ()
             (condition-case err
                 (cond
                  ((not (active-minibuffer-window)))
                  ((or failure (null steps))
                   (cancel-timer timer)
                   (ime--abandon-seg)
                   (setq unread-command-events (listify-key-sequence (kbd "C-]"))))
                  (t
                   (with-selected-window (active-minibuffer-window)
                     (pcase-let ((`(,keys ,ready ,check) (car steps)))
                       (cond
                        ((not sent)
                         (setq sent t deadline (+ (float-time) 5))
                         (setq unread-command-events (listify-key-sequence (kbd keys))))
                        (unread-command-events)
                        ((and (ime-e2e--idle-p) (funcall ready))
                         (setq sent nil)
                         (pop steps)
                         (funcall check))
                        ((> (float-time) deadline)
                         (error "按 %s 以后没等到，输入是 %S" keys (minibuffer-contents))))))))
               (error (setq failure err))))))
    (unwind-protect
        (condition-case nil (funcall command) (quit nil))
      (cancel-timer timer))
    (when (and steps (not failure)) (setq failure (list 'error "minibuffer 提前退出" steps)))
    failure))

(ert-deftest ime-tty-swiper ()
  "swiper 里打中文：段和候选都在“Swiper: ”后面，回车上屏后列表马上更新，不用再按键；C-g 先丢段，不退出。"
  (unless (require 'swiper nil t)
    (if (equal (getenv "REMOTE_IME_EMACS_E2E") "1") (error "找不到 swiper 包") (ert-skip "找不到 swiper 包")))
  (ime-tty--with
    (insert "第一行\n我喜欢这个\n你好\n最后一行")
    (goto-char (point-min))
    (let* ((default-input-method "remote-ime")
           (ime-chinese-context-function #'ime-chinese-context-p)
           (in-place (lambda ()
                       (should (= (overlay-start ime--overlay) (minibuffer-prompt-end)))
                       (should (string-suffix-p "Swiper: " (minibuffer-prompt)))))
           (failure
            (ime-tty--in-minibuffer
             #'swiper
             `(;; ivy 自己占了 M-j，先用 C-\\ 打开输入法
               ("C-\\ w o x i M-j" ,(lambda () (equal (ime-e2e--shown) "我喜")) ,in-place)
               ("h r" ,(lambda () (and (equal (ime-e2e--shown) "我喜欢") ime--shown-candidates))
                ,(lambda ()
                   (funcall in-place)
                   (should (string-prefix-p "我ˌ喜欢  [wo xi hr |]  1."
                                            (substring-no-properties (overlay-get ime--overlay 'after-string))))
                   (should (equal ivy-text ""))))
               ("RET" ,(lambda () (and (not ime--seg) (equal ivy-text "我喜欢")))
                ,(lambda () (should (= ivy--length 1))))
               ;; 汉字后面的标点直接进搜索框，不开段，列表马上更新
               ("," ,(lambda () (equal ivy-text "我喜欢，"))
                ,(lambda () (should-not ime--seg) (should (= ivy--length 0))))
               ("n i" ,(lambda () (equal (ime-e2e--shown) "你")) ,#'ignore)
               ("C-g C-g" ,(lambda () (not ime--seg))
                ,(lambda () (should (equal ivy-text "我喜欢，"))))))))
      (when failure (signal (car failure) (cdr failure))))))

(ert-deftest ime-tty-file-prompt ()
  "ivy 问文件名时打的是路径：汉字后面的 . 和 / 保持半角。"
  (unless (require 'ivy nil t) (ert-skip "找不到 ivy 包"))
  (ime-tty--with
    (let* ((default-input-method "remote-ime")
           (ime-chinese-context-function #'ime-chinese-context-p)
           (failure
            (ime-tty--in-minibuffer
             (lambda () (ivy-read "找文件：" #'read-file-name-internal))
             `(("C-\\ n i M-j" ,(lambda () (equal (ime-e2e--shown) "你")) ,#'ignore)
               ("RET" ,(lambda () (and (not ime--seg) (string-suffix-p "你" ivy-text))) ,#'ignore)
               (". t x t" ,(lambda () (string-suffix-p "你.txt" ivy-text))
                ;; 关掉再退出：minibuffer 会留着 `current-input-method'，下一个测试的 C-\\ 就成了关
                ,(lambda () (ime-mode -1)))))))
      (when failure (signal (car failure) (cdr failure))))))

;;;; 旧的候选不能留在屏幕上：看着有高亮，按空格却只多一个空格（2026-12-25）

(defun ime-tty--minibuffer-message ()
  "minibuffer 开着时，别的地方的 `message' 接在它后面显示：现在显示的是什么。"
  (and (overlayp minibuffer-message-overlay)
       (overlay-buffer minibuffer-message-overlay)
       (substring-no-properties (overlay-get minibuffer-message-overlay 'after-string))))

(ert-deftest ime-tty-pick-clears-candidates-with-minibuffer-open ()
  "有个 minibuffer 没退出、又切回了 buffer 里打字：空格选完最后一个词，候选要收起来，不能还留着高亮。"
  (ime-tty--with
    (let* ((buf (current-buffer))
           (failure
            (ime-tty--in-minibuffer
             (lambda () (read-string "没退出的: "))
             `(("C-x o w o x i h r M-b" ,(lambda () (string-search "1.喜欢" (or (ime-tty--minibuffer-message) "")))
                ,#'ignore)
               ;; 锁定“喜欢”，光标到了段尾，后面没有字可选
               ("SPC" ,(lambda () (not (alist-get 'picking (plist-get ime--seg :state))))
                ,(lambda ()
                   (should (equal (ime-e2e--shown) "我喜欢"))
                   (should-not ime--shown-candidates)
                   (should-not (ime-tty--minibuffer-message))))
               ("RET" ,(lambda () (not ime--seg))
                ,(lambda () (should (equal (with-current-buffer buf (buffer-string)) "我喜欢"))))
               ("C-x o" ,(lambda () (minibufferp (window-buffer (selected-window)))) ,#'ignore)))))
      (when failure (signal (car failure) (cdr failure))))))

(defconst ime-tty--size '(12 . 79) "另开的终端有几行几列。")

(defun ime-tty--draw (output)
  "照 vt100 终端的样子画 OUTPUT（Emacs 发给它的全部内容），返回屏幕上最后的文字。只认 Emacs 用到的那些序列。"
  (let* ((rows (car ime-tty--size)) (cols (cdr ime-tty--size))
         (screen (cl-loop repeat rows vconcat (list (make-vector cols ?\s))))
         (row 0) (col 0)
         (erase (lambda () (cl-loop for c from col below cols do (aset (aref screen row) c ?\s)))))
    (with-temp-buffer
      (insert output)
      (goto-char (point-min))
      (while (not (eobp))
        (if (looking-at "\e\\(?:\\[\\([?0-9;]*\\)\\([@-~]\\)\\|[()].\\|[^[()]\\)")
            (let* ((args (mapcar #'string-to-number (split-string (or (match-string 1) "") ";")))
                   (n (max 1 (car args))))
              (pcase (match-string 2)
                ("H" (setq row (1- n) col (1- (max 1 (or (nth 1 args) 1)))))
                ("A" (setq row (max 0 (- row n))))
                ("B" (setq row (min (1- rows) (+ row n))))
                ("C" (setq col (min (1- cols) (+ col n))))
                ("D" (setq col (max 0 (- col n))))
                ("K" (funcall erase))
                ("J" (funcall erase)
                 (cl-loop for r from (1+ row) below rows do (fillarray (aref screen r) ?\s))))
              (goto-char (match-end 0)))
          (let* ((ch (char-after)) (w (char-width ch)))
            (pcase ch
              (?\r (setq col 0))
              (?\n (setq row (min (1- rows) (1+ row))))
              (?\b (setq col (max 0 (1- col))))
              (?\t (setq col (min (1- cols) (* 8 (1+ (/ col 8))))))
              ((guard (>= ch 32))
               (when (< col cols)
                 (aset (aref screen row) col ch)
                 (when (and (= w 2) (< (1+ col) cols)) (aset (aref screen row) (1+ col) nil)))
               (setq col (+ col w))))
            (forward-char)))))
    (mapconcat (lambda (line) (concat (remq nil (append line nil)))) screen "\n")))

(defmacro ime-tty--with-terminal (frame screen &rest body)
  "再开一个终端，FRAME 是上面的 Frame，(SCREEN) 返回它现在显示的文字，然后跑 BODY。"
  (declare (indent 2))
  `(let* ((output "")
          (proc (make-process :name "ime-tty" :command '("sleep" "600") :connection-type 'pty :noquery t
                              :coding 'utf-8-unix :filter (lambda (_ s) (setq output (concat output s)))))
          (main (selected-frame))
          (,frame (progn
                    (set-process-window-size proc (car ime-tty--size) (cdr ime-tty--size))
                    (make-frame `((tty . ,(process-tty-name proc)) (tty-type . "vt100"))))))
     (cl-flet ((,screen ()
                 (redisplay t)
                 (while (accept-process-output proc 0.1))
                 (ime-tty--draw output)))
       (unwind-protect
           (progn ,@body)
         (select-frame main)
         (delete-frame ,frame t)
         (delete-process proc)))))

(ert-deftest ime-tty-other-frame-clears-candidates ()
  "段在一个终端的 Frame 里，到另一个 Frame 里动了它：原来那个 Frame 上的候选要跟着清掉。"
  (ime-tty--with
    (let ((buf (current-buffer)))
      (ime-tty--with-terminal other screen
        (select-frame other)
        (switch-to-buffer buf)
        (ime-e2e--press "w o x i h r M-b")
        (should (string-search "1.喜欢" (screen)))
        ;; 同一个 buffer，在另一个 Frame 里收起候选
        (select-frame main)
        (ime-e2e--press "C-g")
        (should-not (string-search "1.喜欢" (screen)))
        ;; 回来接着选：候选又在这边，那边的清掉
        (select-frame other)
        (ime-e2e--press "M-b")
        (should (string-search "1.我" (screen)))
        ;; 到另一个 Frame 的别的 buffer：这一段上屏，这边的候选也清掉
        (select-frame main)
        (switch-to-buffer "*scratch*")
        (screen)
        (should (ime-e2e--wait (lambda () (not ime--seg))))
        (should-not (string-search "1.我" (screen)))
        (should (equal (with-current-buffer buf (buffer-string)) "我喜欢"))))))

(defun ime-tty-run ()
  "跑这个文件里的测试，结果写进文件，退出 Emacs（全过退出码是 0）。"
  (let ((lines nil) (failed 0) (ran 0))
    (condition-case err
        (progn
          (xterm-mouse-mode 1)
          (ert-run-tests
           "\\`ime-tty-"
           (lambda (type &rest args)
             (when (eq type 'test-ended)
               (pcase-let ((`(,_stats ,test ,result) args))
                 (setq ran (1+ ran))
                 (if (ert-test-result-expected-p test result)
                     (push (format "ok %s" (ert-test-name test)) lines)
                   (setq failed (1+ failed))
                   (push (format "FAILED %s: %S" (ert-test-name test)
                                 (and (ert-test-result-with-condition-p result)
                                      (ert-test-result-with-condition-condition result)))
                         lines)))))))
      (error (setq failed (1+ failed)) (push (format "出错：%S" err) lines)))
    (push (format "Ran %d tests, %d unexpected" ran failed) lines)
    (write-region (concat (string-join (nreverse lines) "\n") "\n") nil (getenv "REMOTE_IME_TEST_OUT") nil 'quiet)
    (kill-emacs (if (zerop failed) 0 1))))

(provide 'ime-tty-test)
;;; ime-tty-test.el ends here
