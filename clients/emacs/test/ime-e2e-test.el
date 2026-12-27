;;; ime-e2e-test.el --- ime.el 连真的服务端（小样本数据）  -*- lexical-binding: t; -*-

;; 由 tools/test/emacs-e2e.test.ts 启动：它先起一个用小样本数据的服务端，
;; 再用环境变量 REMOTE_IME_TEST_URL、REMOTE_IME_TEST_PASSWORD 把地址和密码交给这里。
;; 需要 websocket 包。按键走 Emacs 真的命令循环（`execute-kbd-macro'）。
;;
;; 小样本词库的双拼键：我 wo、喜 xi、欢 hr、你 ni、好 hk（见 server/test/learn/fixtures.ts）。

;;; Code:

(require 'ert)
(require 'cl-lib)
(require 'ime)

(defun ime-e2e--wait (pred &optional seconds)
  "等到 PRED 为真，最多 SECONDS 秒（默认 5）。"
  (let ((deadline (+ (float-time) (or seconds 5))))
    (while (and (not (funcall pred)) (< (float-time) deadline))
      (accept-process-output nil 0.02))
    (funcall pred)))

(defun ime-e2e--idle-p ()
  (and (eq ime--link 'online) (not ime--pending) (not ime--queue) (not ime--resuming)))

(defun ime-e2e--press (keys)
  "按 KEYS（kbd 写法），等所有回复回来。"
  (execute-kbd-macro (kbd keys))
  (should (ime-e2e--wait #'ime-e2e--idle-p)))

(defun ime-e2e--pause ()
  "停一下再按数字：是看着候选按的，不是接着打字。"
  (should ime--shown-candidates)
  (let ((seen (+ (float-time) ime--fast-digit 0.05)))
    (ime-e2e--wait (lambda () (> (float-time) seen)))))

(defun ime-e2e--shown ()
  "段现在显示的文字（不带分隔符）。"
  (alist-get 'text (plist-get ime--seg :state)))

(defmacro ime-e2e--with (&rest body)
  (declare (indent 0))
  `(let ((ime-server-url (getenv "REMOTE_IME_TEST_URL"))
         (ime-password (getenv "REMOTE_IME_TEST_PASSWORD"))
         (ime-reconnect-delays '(0.1))
         ;; 默认按“光标处是中文”测；中英自动判断单独测
         (ime-chinese-context-function (lambda () t)))
     (unless ime-server-url (ert-skip "没有 REMOTE_IME_TEST_URL"))
     (let ((buf (generate-new-buffer "*ime-e2e*")))
       (unwind-protect
           (progn
             (switch-to-buffer buf)
             (ime-mode 1)
             (should (ime-e2e--wait (lambda () (eq ime--link 'online))))
             ,@body)
         (ime-disconnect)
         (setq ime--seg nil)
         (kill-buffer buf)))))

(ert-deftest ime-e2e-type-and-commit ()
  (ime-e2e--with
    (insert "说：")
    (ime-e2e--press "w o x i h r")
    (should (equal (ime-e2e--shown) "我喜欢"))
    (should (equal (buffer-string) "说："))
    (ime-e2e--press "RET")
    (should-not ime--seg)
    (should (equal (buffer-string) "说：我喜欢"))
    (should (= (point) (point-max)))))

(ert-deftest ime-e2e-double-c-g-cancels ()
  (ime-e2e--with
    (ime-e2e--press "n i h k")
    (should (equal (ime-e2e--shown) "你好"))
    (ime-e2e--press "C-g C-g")
    (should-not ime--seg)
    (should (equal (buffer-string) ""))))

(ert-deftest ime-e2e-typing-ahead-of-commit ()
  "一口气打两段，回车后面的字不等上屏：一个字都不丢。"
  (ime-e2e--with
    (ime-e2e--press "w o RET n i h k RET")
    (should-not ime--seg)
    (should (equal (buffer-string) "我你好"))))

(ert-deftest ime-e2e-first-key-in-another-buffer ()
  "段还没上屏就到别的 Frame 的另一个 buffer 里打字，第一个键来得比重画早：先把那一段上屏，这个键照样开新的一段。
原来这个键直接进了 buffer，后面的编码全错一位，变成没有候选的怪音节，按空格也就选不了词。"
  (ime-e2e--with
    (ime-e2e--press "w o x i h r M-b")
    (let ((other (generate-new-buffer "*ime-e2e-other*")))
      (unwind-protect
          (progn
            (switch-to-buffer other)
            (ime-mode 1)
            (ime-e2e--press "n i h k M-b")
            (should (equal (with-current-buffer buf (buffer-string)) "我喜欢"))
            (should (eq (plist-get ime--seg :buffer) other))
            (should (equal (ime-e2e--shown) "你好"))
            (ime-e2e--press "SPC")
            (should (cl-every (lambda (u) (alist-get 'lockId u)) (alist-get 'units (plist-get ime--seg :state))))
            (ime-e2e--press "RET")
            (should (equal (buffer-string) "你好"))
            ;; M-j 也一样：先上屏那一段，再转换这里的字母
            (switch-to-buffer buf)
            (goto-char (point-max))
            (ime-e2e--press "w o")
            (switch-to-buffer other)
            (insert " ni")
            (ime-e2e--press "M-j")
            (should (equal (with-current-buffer buf (buffer-string)) "我喜欢我"))
            (should (equal (ime-e2e--shown) "你")))
        (kill-buffer other)))))

(ert-deftest ime-e2e-reconnect-resumes ()
  (ime-e2e--with
    (ime-e2e--press "n i")
    (should (equal (ime-e2e--shown) "你"))
    ;; 连接断掉：段留着，自动重连后用 seg.resume 接着编辑
    (websocket-close ime--conn)
    (should (ime-e2e--wait (lambda () (eq ime--link 'offline)) 2))
    (should ime--seg)
    (should (ime-e2e--wait #'ime-e2e--idle-p 5))
    (ime-e2e--press "h k")
    (should (equal (ime-e2e--shown) "你好"))
    (ime-e2e--press "SPC SPC")
    (should (equal (buffer-string) "你好"))))

(ert-deftest ime-e2e-offline-enter-commits-shown-text ()
  (ime-e2e--with
    (ime-e2e--press "w o x")
    (should (equal (ime-e2e--shown) "我x"))
    ;; 断开且不重连：Enter 按显示的文字上屏（需求 5.6）
    (setq ime--want-connection nil)
    (websocket-close ime--conn)
    (should (ime-e2e--wait (lambda () (eq ime--link 'offline)) 2))
    (execute-kbd-macro (kbd "a RET"))
    (should-not ime--seg)
    (should (equal (buffer-string) "我x"))))

(ert-deftest ime-e2e-emoji ()
  "emoji 候选在这一页最后：按数字换成 emoji，C-g 换回去，回车上屏。"
  (ime-e2e--with
    (ime-e2e--press "n i h k t m q i")
    (let* ((items (alist-get 'items (alist-get 'candidates (plist-get ime--seg :state))))
           (n (length items)))
      (should (equal (alist-get 'text (elt items (1- n))) "🌈"))
      (ime-e2e--pause)
      (ime-e2e--press (number-to-string n))
      (should (equal (ime-e2e--shown) "🌈"))
      (ime-e2e--press "C-g")
      (should (equal (ime-e2e--shown) "你好天气"))
      (ime-e2e--press "w o t m q i"))
    (ime-e2e--pause)
    (let ((items (alist-get 'items (alist-get 'candidates (plist-get ime--seg :state)))))
      (ime-e2e--press (number-to-string (length items))))
    (ime-e2e--press "RET")
    (should (equal (buffer-string) "你好天气我⛅"))))

(ert-deftest ime-e2e-candidates ()
  (ime-e2e--with
    ;; 在段尾边打边出，默认不高亮；紧接着打的数字是数字，停一下再按是选，选完收起，C-g 撤回
    (ime-e2e--press "w o x i h r")
    (should (alist-get 'candidates (plist-get ime--seg :state)))
    (ime-e2e--press "2")
    (should (string-suffix-p "2" (ime-e2e--shown)))
    (ime-e2e--press "DEL")
    (ime-e2e--pause)
    (should (string-prefix-p "1." (substring-no-properties ime--shown-candidates)))
    (should (equal (alist-get 'highlight (alist-get 'candidates (plist-get ime--seg :state))) -1))
    (should-not (cl-loop for i below (length ime--shown-candidates)
                         thereis (eq (get-text-property i 'face ime--shown-candidates) 'ime-candidate-highlight-face)))
    (ime-e2e--press "1")
    (should-not (equal (ime-e2e--shown) "我喜欢"))
    (should-not ime--shown-candidates)
    (ime-e2e--press "C-g")
    (should (equal (ime-e2e--shown) "我喜欢"))
    (should-not ime--shown-candidates)
    ;; M-b 左移一个词，← 左移一个字
    (ime-e2e--press "M-b")
    (should (string-prefix-p "1.喜欢" (substring-no-properties ime--shown-candidates)))
    (ime-e2e--press "C-e <left>")
    ;; 左移一个字：minibuffer 里出候选
    (should (string-prefix-p "1.欢" (substring-no-properties ime--shown-candidates)))
    (let* ((items (alist-get 'items (alist-get 'candidates (plist-get ime--seg :state))))
           (k (cl-position "换" items :key (lambda (i) (alist-get 'text i)) :test #'equal)))
      (should k)
      (ime-e2e--press (number-to-string (1+ k))))
    (should (equal (ime-e2e--shown) "我喜换"))
    ;; 选完光标到段尾，候选消失
    (should-not ime--shown-candidates)
    (ime-e2e--press "RET")
    (should (equal (buffer-string) "我喜换"))))

(ert-deftest ime-e2e-tab-accepts ()
  "Tab：没有改法时不起作用，也不插制表符；打英文时选第一个补全。"
  (ime-e2e--with
    (ime-e2e--press "w o x i h r TAB <tab>")
    (should (equal (ime-e2e--shown) "我喜欢"))
    (ime-e2e--press "SPC w i TAB")
    (should (equal (ime-e2e--shown) "我喜欢 window"))
    (ime-e2e--press "RET")
    (should (equal (buffer-string) "我喜欢 window"))))

(ert-deftest ime-e2e-changes ()
  "可能转错的词写在候选后面，按数字或 Tab 改上去、改回来；没画出来的，数字照打。"
  (ime-e2e--with
    (ime-e2e--press "n i h k x i")
    (should (string-search "│ 6.喜→西 7.喜→系" (substring-no-properties ime--shown-candidates)))
    (ime-e2e--pause)
    (ime-e2e--press "7")
    (should (equal (ime-e2e--shown) "你好系"))
    (ime-e2e--press "TAB")
    (should (equal (ime-e2e--shown) "你好西"))
    (ime-e2e--press "6")
    (should (equal (ime-e2e--shown) "你好喜"))
    (ime-e2e--pause)
    (cl-letf (((symbol-function 'ime--hidden-change-p) (lambda (_) t)))
      (ime-e2e--press "7"))
    (should (equal (ime-e2e--shown) "你好喜 7"))
    (ime-e2e--press "RET")))

(ert-deftest ime-e2e-auto-chinese-and-m-j ()
  (ime-e2e--with
    (let ((ime-chinese-context-function #'ime-chinese-context-p)
          (ime--lang 'zh))
      ;; 行首是英文：字母直接进 buffer；M-j 把它们转成一段
      (execute-kbd-macro (kbd "n i h k"))
      (should-not ime--seg)
      (should (equal (buffer-string) "nihk"))
      (ime-e2e--press "M-j")
      (should (equal (ime-e2e--shown) "你好"))
      (should (equal (buffer-string) ""))
      (ime-e2e--press "SPC SPC")
      (should (equal (buffer-string) "你好"))
      ;; 汉字后面接着是中文
      (ime-e2e--press "w o")
      (should (equal (ime-e2e--shown) "我"))
      (ime-e2e--press "RET")
      (should (equal (buffer-string) "你好我"))
      ;; 没有字母时 M-j 切换：汉字后面切到英文，字母直接输入
      (execute-kbd-macro (kbd "M-j o k"))
      (should (eq ime--lang 'en))
      (should (equal (buffer-string) "你好我ok"))
      ;; 逗号空格后面是蓝的：M-j 切回中文，就在这里接着打中文
      (execute-kbd-macro (kbd ", SPC M-j"))
      (should (eq ime--lang 'zh))
      (ime-e2e--press "w o")
      (should (equal (ime-e2e--shown) "我"))
      ;; 段里 M-j 切换段里接下来的输入，段不断；英文后面是空格时切回中文不转换
      (ime-e2e--press "M-j")
      (should (equal (alist-get 'lang (plist-get ime--seg :state)) "en"))
      (ime-e2e--press "o k SPC")
      (should (string-suffix-p "ok " (ime-e2e--shown)))
      (ime-e2e--press "M-j")
      (should (equal (alist-get 'lang (plist-get ime--seg :state)) "zh"))
      (should (string-suffix-p "ok " (ime-e2e--shown)))
      ;; 光标左边紧挨着字母：M-j 转成中文，再按一次还原，留在中文
      (ime-e2e--press "M-j n i h k M-j")
      (should (string-suffix-p "ok 你好" (ime-e2e--shown)))
      (ime-e2e--press "M-j")
      (should (string-suffix-p "ok nihk" (ime-e2e--shown)))
      (should (equal (alist-get 'lang (plist-get ime--seg :state)) "zh"))
      (ime-e2e--press "RET")
      (should-not ime--seg)
      (should (string-prefix-p "你好我ok, 我" (buffer-string)))
      ;; 段尾空格切成英文（光标蓝），M-b 回到中文里又是中文（绿），数字键选候选
      (goto-char (point-max))
      (insert "\n")
      (ime-e2e--press "n i M-j")
      (ime-e2e--press "h k w o SPC")
      (should (equal (ime--indicator-color) ime-cursor-color-english))
      (ime-e2e--press "M-b")
      (should (equal (ime--indicator-color) ime-cursor-color-chinese))
      (should (alist-get 'candidates (plist-get ime--seg :state)))
      (let ((n (length (alist-get 'units (plist-get ime--seg :state)))))
        (ime-e2e--press "1")
        (should (= (length (alist-get 'units (plist-get ime--seg :state))) n)))
      (ime-e2e--press "RET"))))

(ert-deftest ime-e2e-m-j-converts-punctuation ()
  "没有段时 M-j：标点一起转，再按一次还原，整段取消时原文放回去。"
  (ime-e2e--with
    (let ((ime-chinese-context-function #'ime-chinese-context-p))
      (insert "react,nihk")
      (ime-e2e--press "M-j")
      (should (equal (ime-e2e--shown) "，你好"))
      (should (equal (buffer-string) "react"))
      (ime-e2e--press "M-j")
      (should (equal (ime-e2e--shown) ",nihk"))
      (should (equal (alist-get 'lang (plist-get ime--seg :state)) "zh"))
      (ime-e2e--press "C-g C-g")
      (should-not ime--seg)
      (should (equal (buffer-string) "react,nihk"))
      ;; 只有标点
      (insert ".")
      (ime-e2e--press "M-j")
      (should (equal (ime-e2e--shown) "。"))
      (ime-e2e--press "w o RET")
      (should (equal (buffer-string) "react,nihk。我")))))

(ert-deftest ime-e2e-punct ()
  "汉字后面的标点直接进 buffer；一口气打过去，字、标点、引号的左右都对。"
  (ime-e2e--with
    (let ((ime-chinese-context-function #'ime-chinese-context-p))
      (insert "他说")
      (ime-e2e--press ": \" n i h k . \"")
      (should-not ime--seg)
      (should (equal (buffer-string) "他说：“你好。”"))
      ;; 回车的回复还没来就打的标点
      (ime-e2e--press "w o RET , w o ! ? \"")
      (should (equal (buffer-string) "他说：“你好。”我，我！？“")))))

(ert-deftest ime-e2e-punct-web ()
  "写网页时汉字后面的 < { $ 是半角，顺着打标签和变量不受影响；要全角按 M-j，再按一次还原，回车上屏。"
  (ime-e2e--with
    (let ((ime-chinese-context-function #'ime-chinese-context-p))
      (dolist (mode '(html-mode js-mode))
        (funcall mode)
        (electric-indent-local-mode -1)
        (ime-mode 1)
        (dolist (case '(("<" . "《") ("{" . "『") ("$" . "￥")))
          (erase-buffer)
          (insert "你好")
          (ime-e2e--press (car case))
          (should-not ime--seg)
          (should (equal (buffer-string) (concat "你好" (car case))))
          (ime-e2e--press "M-j")
          (should (equal (ime-e2e--shown) (cdr case)))
          (ime-e2e--press "M-j")
          (should (equal (ime-e2e--shown) (car case)))
          (ime-e2e--press "RET")
          (should (equal (buffer-string) (concat "你好" (car case))))
          (ime-e2e--press "M-j RET")
          (should-not ime--seg)
          (should (equal (buffer-string) (concat "你好" (cdr case))))
          ;; 转完还是中文，接着打
          (ime-e2e--press "n i h k RET")
          (should (equal (buffer-string) (concat "你好" (cdr case) "你好"))))
        ;; 转出来的《『，右边也配全角
        (erase-buffer)
        (insert "看《你好")
        (ime-e2e--press ">")
        (should (equal (buffer-string) "看《你好》"))
        (dolist (case '(("<p>你好" "</p>" "<p>你好</p>") ("`你好" "${name}" "`你好${name}")   ; 反引号是英文段的起始键，不在这里试
                        ("<p>你好" "{name}</p>" "<p>你好{name}</p>")))
          (erase-buffer)
          (insert (car case))
          (execute-kbd-macro (cadr case))
          (should-not ime--seg)
          (should (equal (buffer-string) (caddr case))))))))

(ert-deftest ime-e2e-english-candidates ()
  (ime-e2e--with
    (ime-e2e--press "` g i t")
    (ime-e2e--pause)
    (should (string-search "1.GitHub 2.GitLab" ime--shown-candidates))
    ;; 空格是空格；数字选；连按 C-g 先收候选，段还在
    (ime-e2e--press "SPC g i t")
    (ime-e2e--pause)
    (ime-e2e--press "2")
    (should (equal (ime-e2e--shown) "git GitLab"))
    (ime-e2e--press "SPC g i C-n C-g C-g 3")
    (should (equal (ime-e2e--shown) "git GitLab gi3"))
    ;; 连着打：数字就是数字
    (ime-e2e--press "SPC g i t 1")
    (should (equal (ime-e2e--shown) "git GitLab gi3 git1"))
    (ime-e2e--press "RET")
    (should (equal (buffer-string) "git GitLab gi3 git1"))))

(ert-deftest ime-e2e-paste ()
  "段里 C-y：有句号也不提交，太长的缩着画，M-b 一次跳过、退格一次删掉，上屏的是全文。"
  (ime-e2e--with
    (let ((kill-ring (list (concat "开头。\n" (make-string 200 ?中) "\n结尾。"))) (interprogram-paste-function nil))
      (setq kill-ring-yank-pointer kill-ring)
      (ime-e2e--press "n i C-y h k")
      (should (equal (ime-e2e--shown) (concat "你" (car kill-ring) "好")))
      (should (equal (alist-get 'shown (elt (alist-get 'units (plist-get ime--seg :state)) 1))
                     "[开头。⏎中...中⏎结尾。]"))
      (ime-e2e--press "M-b M-b C-d")
      (should (equal (ime-e2e--shown) "你好"))
      (ime-e2e--press "C-y RET")
      (should (equal (buffer-string) (concat "你" (car kill-ring) "好"))))))

(provide 'ime-e2e-test)
;;; ime-e2e-test.el ends here
