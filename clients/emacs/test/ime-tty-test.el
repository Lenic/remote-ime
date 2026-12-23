;;; ime-tty-test.el --- 终端里的 Emacs（emacs -nw）连真的服务端，试鼠标  -*- lexical-binding: t; -*-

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
