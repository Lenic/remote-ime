;;; ime-test.el --- ime.el 前端行为测试（不需要服务端） -*- lexical-binding: t; -*-
;; 运行：emacs --batch -Q -L <websocket.el 目录> -L emacs -l emacs/test/ime-test.el -f ert-run-tests-batch-and-exit

(require 'ert)
(require 'ime)

(defvar ime-test--sent nil "测试期间发给服务端的消息。")

(defmacro ime-test-with-buffer (text &rest body)
  "在临时 buffer 里插入 TEXT（光标在末尾），模拟已连接、开着 ime-mode，执行 BODY。"
  (declare (indent 1))
  `(with-temp-buffer
     (setq ime-test--sent nil)
     (cl-letf (((symbol-function 'ime--send) (lambda (obj) (push obj ime-test--sent)))
               ((symbol-function 'ime-connect) #'ignore)
               ((symbol-function 'set-cursor-color) #'ignore))
       (let ((ime--authed t) (ime--input-ascii nil) (ime--region-supported t))
         (ime--reset)
         (ime--region-clear)
         (insert ,text)
         (ime-mode 1)
         (unwind-protect (progn ,@body)
           (ime-mode -1)
           (ime--region-clear))))))

(defun ime-test-type (keys)
  "依次按下 KEYS 里的每个字符，走 ime-mode-map 里绑定的命令。"
  (dolist (c (string-to-list keys))
    (let ((last-command-event c))
      (call-interactively (or (lookup-key ime-mode-map (string c)) #'self-insert-command)))))

(defun ime-test-queries ()
  (mapcar (lambda (m) (alist-get 'code m))
          (seq-filter (lambda (m) (equal (alist-get 'type m) "query")) (reverse ime-test--sent))))

;;; 中英文判断

(ert-deftest ime-test-english-at-line-beginning ()
  "行首强制英文（Lenic 的 pyim 配置）。"
  (ime-test-with-buffer ""
    (ime-test-type "ni")
    (should (equal (buffer-string) "ni"))
    (should (equal ime--code ""))))

(ert-deftest ime-test-chinese-after-chinese ()
  (ime-test-with-buffer "你好"
    (ime-test-type "ni")
    (should (equal (buffer-string) "你好"))
    (should (equal ime--code "ni"))))

(ert-deftest ime-test-english-after-english ()
  (ime-test-with-buffer "hello "
    (ime-test-type "ni")
    (should (equal (buffer-string) "hello ni"))))

(ert-deftest ime-test-chinese-after-chinese-and-digits ()
  "往前跳过数字找第一个非数字字符（pyim 规则 1）。"
  (ime-test-with-buffer "第2023"
    (ime-test-type "n")
    (should (equal ime--code "n"))))

(ert-deftest ime-test-composing-stays-chinese ()
  "组合中一律中文：组合里继续打的字母都进编码。"
  (ime-test-with-buffer "你"
    (ime-test-type "nihk")
    (should (equal ime--code "nihk"))
    (should (equal (car (last (ime-test-queries))) "nihk"))))

(ert-deftest ime-test-manual-ascii ()
  (ime-test-with-buffer "你好"
    (ime-toggle-chinese)
    (ime-test-type "ni")
    (should (equal (buffer-string) "你好ni"))))

(ert-deftest ime-test-org-structure-template ()
  (with-temp-buffer
    (cl-letf (((symbol-function 'ime--send) #'ignore)
              ((symbol-function 'ime-connect) #'ignore)
              ((symbol-function 'set-cursor-color) #'ignore))
      (let ((ime--authed t) (ime--input-ascii nil) (major-mode 'org-mode))
        (ime--reset)
        (insert "中文\n<")
        (ime-mode 1)
        (should (ime-probe-org-structure-template))
        (ime-mode -1)))))

(ert-deftest ime-test-disconnected-passthrough ()
  "断连时英文直通。"
  (ime-test-with-buffer "你好"
    (let ((ime--authed nil))
      (ime-test-type "ni")
      (should (equal (buffer-string) "你好ni")))))

;;; 标点

(ert-deftest ime-test-punct-after-chinese-full-width ()
  (ime-test-with-buffer "你好"
    (ime-test-type ",?")
    (should (equal (buffer-string) "你好，？"))))

(ert-deftest ime-test-punct-after-english-half-width ()
  (ime-test-with-buffer "hello"
    (ime-test-type ",")
    (should (equal (buffer-string) "hello,"))))

(ert-deftest ime-test-punct-line-beginning-half-width ()
  (ime-test-with-buffer "你好\n"
    (ime-test-type "-")
    (should (equal (buffer-string) "你好\n-"))))

(ert-deftest ime-test-punct-after-half-width-punct ()
  "紧跟半角标点时半角；紧跟全角标点时仍是全角（pyim 只看半角）。"
  (ime-test-with-buffer "你好,"
    (ime-test-type ".")
    (should (equal (buffer-string) "你好,.")))
  (ime-test-with-buffer "你好，"
    (ime-test-type "。")
    (should (string-suffix-p "，。" (buffer-string)))))

(ert-deftest ime-test-punct-dict-matches-pyim ()
  (ime-test-with-buffer "中"
    (ime-test-type "-^`;")
    (should (equal (buffer-string) "中－…・；"))))

(ert-deftest ime-test-punct-commits-candidate ()
  "组合中按标点：先上屏当前候选，再出全角标点。"
  (ime-test-with-buffer "你"
    (ime-test-type "hk")
    (setq ime--candidates (list '((text . "好") (pinyin . "hao"))))
    (ime-test-type ",")
    (should (equal (buffer-string) "你好，"))
    (should (equal ime--code ""))))

(ert-deftest ime-test-uppercase-commits-candidate ()
  "组合中按大写字母（不是后续字符）：上屏候选再输入该字母（同 pyim）。"
  (ime-test-with-buffer "你"
    (ime-test-type "hk")
    (setq ime--candidates (list '((text . "好") (pinyin . "hao"))))
    (ime-test-type "A")
    (should (equal (buffer-string) "你好A"))))

;;; M-j 转换光标前的英文串

(ert-deftest ime-test-convert-string-at-point ()
  (ime-test-with-buffer "hello nihk"
    (ime-convert-string-at-point)
    (should (equal (buffer-string) "hello "))
    (should (equal ime--code "nihk"))
    (should ime--force-chinese)
    (should (equal (car (last (ime-test-queries))) "nihk"))))

(ert-deftest ime-test-convert-then-continue-and-confirm ()
  "转换后立即待确认：继续打字母进编码，空格上屏，强制中文随组合结束清除。"
  (ime-test-with-buffer "hello nihk"
    (ime-convert-string-at-point)
    (ime-test-type "uiji")
    (should (equal ime--code "nihkuiji"))
    (setq ime--candidates (list '((text . "你好世界") (pinyin . "nihaoshijie"))))
    (ime-test-type " ")
    (should (equal (buffer-string) "hello 你好世界"))
    (should-not ime--force-chinese)))

(ert-deftest ime-test-convert-trailing-space-and-quote ()
  "同 pyim：允许尾随空格，去掉开头的 ' 和 -。"
  (ime-test-with-buffer "x = 'nihk  "
    (ime-convert-string-at-point)
    (should (equal (buffer-string) "x = '"))
    (should (equal ime--code "nihk"))))

(ert-deftest ime-test-convert-at-line-beginning ()
  "行首探针判英文的位置，M-j 也能转换（强制中文）。"
  (ime-test-with-buffer "nihk"
    (ime-convert-string-at-point)
    (should (equal ime--code "nihk"))
    (should (ime--chinese-env-p))))

(ert-deftest ime-test-convert-toggles-punct ()
  (ime-test-with-buffer "abc,"
    (ime-convert-string-at-point)
    (should (equal (buffer-string) "abc，"))
    (ime-convert-string-at-point)
    (should (equal (buffer-string) "abc,"))))

(ert-deftest ime-test-convert-nothing ()
  (ime-test-with-buffer "你好"
    (ime-convert-string-at-point)
    (should (equal (buffer-string) "你好"))
    (should (equal ime--code ""))))

;; 键位：M-j 转换（同 pyim 配置），C-j 不被 ime-mode 占用
(ert-deftest ime-test-keybinding-m-j ()
  (should (eq (lookup-key ime-mode-map (kbd "M-j")) #'ime-convert-string-at-point))
  (should-not (lookup-key ime-mode-map (kbd "C-j"))))

;;; 注册为 Emacs 输入法（同 pyim）

(defmacro ime-test-with-off-buffer (text &rest body)
  "同 `ime-test-with-buffer'，但不预先打开 ime-mode，连接视为正在建立。"
  (declare (indent 1))
  `(with-temp-buffer
     (setq ime-test--sent nil)
     (cl-letf (((symbol-function 'ime--send) (lambda (obj) (push obj ime-test--sent)))
               ((symbol-function 'ime-connect) #'ignore)
               ((symbol-function 'set-cursor-color) #'ignore))
       (let ((ime--authed nil) (ime--want-connection t) (ime--input-ascii nil))
         (ime--reset)
         (insert ,text)
         (unwind-protect (progn ,@body)
           (when ime-mode (ime-mode -1)))))))

(ert-deftest ime-test-registered-input-method ()
  (should (assoc "ime" input-method-alist)))

(ert-deftest ime-test-toggle-input-method ()
  "(setq default-input-method \"ime\") 后 C-\\ 开关 ime-mode。"
  (ime-test-with-off-buffer ""
    (let ((default-input-method "ime"))
      (toggle-input-method)
      (should ime-mode)
      (should (equal current-input-method "ime"))
      (toggle-input-method)
      (should-not ime-mode)
      (should-not current-input-method))))

(ert-deftest ime-test-m-j-activates-ime ()
  "没开 ime 时按 M-j：先打开输入法再转换（同 pyim--activate-pyim）；
连接还在建立也不拒绝，编码先挂着，鉴权通过后重发 query。"
  (ime-test-with-off-buffer "hello nihk"
    (ime-convert-string-at-point)
    (should ime-mode)
    (should (equal current-input-method "ime"))
    (should (equal (buffer-string) "hello "))
    (should (equal ime--code "nihk"))
    (setq ime-test--sent nil)
    (cl-letf (((symbol-function 'run-at-time) #'ignore))
      (ime--on-authed))
    (should (equal (ime-test-queries) '("nihk")))))

(ert-deftest ime-test-m-x-ime-mode-off-clears-input-method ()
  (ime-test-with-off-buffer ""
    (activate-input-method "ime")
    (ime-mode -1)
    (should-not current-input-method)))

;;; 光标处预览（同 pyim）

(defun ime-test-preview ()
  (and (overlayp ime--overlay) (overlay-get ime--overlay 'before-string)))

(ert-deftest ime-test-preview-code-before-candidates ()
  "打字后不立即重画（避免闪烁）；候选迟迟不回时兜底显示编码。"
  (ime-test-with-buffer "你"
    (ime-test-type "hk")
    (should-not (ime-test-preview))
    (should (timerp ime--render-timer))
    (timer-event-handler ime--render-timer)
    (should (equal (substring-no-properties (ime-test-preview)) "hk"))))

(ert-deftest ime-test-no-intermediate-redraw ()
  "M-b 之后旧预览保持不动，候选回来才一次画好（不闪成编码）。"
  (ime-test-with-buffer "我"
    (ime-test-type "nihkuiji")
    (setq ime--candidates (list '((text . "你好世界") (consumed . 8))))
    (ime--render)
    (ime-backward-syllable)
    (should (equal (substring-no-properties (ime-test-preview)) "你好世界"))
    (ime--handle-candidates `((type . "candidates") (seq . ,ime--seq) (code . "nihkui")
                              (items . [((text . "你好是") (consumed . 6))])))
    (should (equal (substring-no-properties (ime-test-preview)) "你好是"))
    (should-not ime--render-timer)))

(ert-deftest ime-test-preview-first-candidate-replaces-code ()
  "候选回来后显示首选替换编码，带下划线；buffer 内容不变。"
  (ime-test-with-buffer "你"
    (ime-test-type "hk")
    (setq ime--candidates (list '((text . "好") (pinyin . "hao") (consumed . 2))
                                '((text . "号") (pinyin . "hao") (consumed . 2))))
    (ime--render)
    (should (equal (substring-no-properties (ime-test-preview)) "好"))
    (should (eq (get-text-property 0 'face (ime-test-preview)) 'ime-preview-face))
    (should (equal (buffer-string) "你"))))

(ert-deftest ime-test-preview-follows-selection-and-rest ()
  "预览跟着高亮走；只覆盖前段的候选后面接剩余拼音。"
  (ime-test-with-buffer "你"
    (ime-test-type "nihkuiji")
    (setq ime--candidates (list '((text . "你好世界") (pinyin . "nihaoshijie") (consumed . 8))
                                '((text . "你好") (pinyin . "nihao") (consumed . 4) (rest . "shi'ji"))))
    (ime--render)
    (should (equal (substring-no-properties (ime-test-preview)) "你好世界"))
    (ime--move 1)
    (should (equal (substring-no-properties (ime-test-preview)) "你好shi'ji"))))

(ert-deftest ime-test-preview-cleared-after-commit ()
  (ime-test-with-buffer "你"
    (ime-test-type "hk")
    (setq ime--candidates (list '((text . "好") (pinyin . "hao"))))
    (ime--render)
    (ime-test-type " ")
    (should (equal (buffer-string) "你好"))
    (should-not (ime-test-preview))))

;;; M-b / M-f 按音节移动光标、逐词确认（同 Lenic 的 pyim 补丁）

(defun ime-test-last-query ()
  (seq-find (lambda (m) (equal (alist-get 'type m) "query")) ime-test--sent))

(ert-deftest ime-test-backward-syllable ()
  "M-b 每次退一个音节，最多退到第一个音节后面；只转换光标前那段。"
  (ime-test-with-buffer "你"
    (ime-test-type "nihkuiji")
    (ime-backward-syllable)
    (should (equal (ime--before) "nihkui"))
    (should (equal (alist-get 'code (ime-test-last-query)) "nihkui"))
    (ime-backward-syllable) (ime-backward-syllable)
    (should (equal (ime--before) "ni"))
    (ime-backward-syllable)
    (should (equal (ime--before) "ni"))
    (should (equal (ime--code-display) "ni | hk ui ji"))))

(ert-deftest ime-test-forward-syllable ()
  (ime-test-with-buffer "你"
    (ime-test-type "nihkuij")
    (ime-backward-syllable) (ime-backward-syllable) (ime-backward-syllable)
    (should (equal (ime--before) "ni"))
    (ime-forward-syllable)
    (should (equal (ime--before) "nihk"))
    (ime-forward-syllable) (ime-forward-syllable)
    (should (equal (ime--before) "nihkuij"))
    (should-not ime--cursor)
    (ime-forward-syllable)
    (should-not ime--cursor)))

(ert-deftest ime-test-syllable-keys-pass-through-when-idle ()
  "不在组合中时 M-b/M-f 等组合键位不生效，照常落到原绑定。"
  (ime-test-with-buffer "hello world"
    (should (eq (key-binding (kbd "M-b") t) 'backward-word))
    (should (eq (key-binding (kbd "C-f") t) 'forward-char))
    (should (eq (key-binding (kbd "C-x C-s") t) 'save-buffer))))

(ert-deftest ime-test-local-mode-edit-keys ()
  "逐词模式：C-a 到第一个音节后、C-e 到末尾、C-d 删光标后一个音节、C-k 删到末尾。"
  (ime-test-with-buffer "你"
    (ime-test-type "nihkuiji")
    (ime-beginning)
    (should (equal (ime--before) "ni"))
    (ime-delete-char)
    (should (equal ime--code "niuiji"))
    (ime-kill)
    (should (equal ime--code "ni"))
    (should-not ime--cursor)
    (ime-test-type "hk")
    (ime-beginning) (ime-end)
    (should-not ime--cursor)))

(ert-deftest ime-test-type-and-backspace-at-cursor ()
  (ime-test-with-buffer "你"
    (ime-test-type "nihkuiji")
    (ime-backward-syllable) (ime-backward-syllable)
    (ime-test-type "x")
    (should (equal ime--code "nihkxuiji"))
    (should (equal (ime--before) "nihkx"))
    (ime--backspace)
    (should (equal ime--code "nihkuiji"))
    (should (equal (ime--before) "nihk"))))

(ert-deftest ime-test-commit-part-of-before ()
  "光标前那段只转换了一部分：光标停在没转换的部分之后，光标后保留。"
  (ime-test-with-buffer "我"
    (ime-test-type "nihkuiji")
    (ime-backward-syllable) (ime-backward-syllable)
    (setq ime--candidates (list '((text . "你") (pinyin . "ni") (consumed . 2) (rest . "hao"))))
    (ime-test-type "1")
    ;; 选好的词先留在预览里（同 pyim），不插入正文
    (should (equal (buffer-string) "我"))
    (should (equal (mapcar (lambda (i) (alist-get 'text i)) ime--pending) '("你")))
    (should (equal ime--code "hkuiji"))
    (should (equal (ime--before) "hk"))
    (should (equal (alist-get 'code (ime-test-last-query)) "hk"))))

(ert-deftest ime-test-commit-then-next-word ()
  "光标前那段全部转换完、光标后还有：问服务端第一个词多长，光标只往后挪一个词。"
  (ime-test-with-buffer "我"
    (ime-test-type "nihkuijidajx")
    (dotimes (_ 4) (ime-backward-syllable))
    (should (equal (ime--before) "nihk"))
    (setq ime--candidates (list '((text . "你好") (pinyin . "nihao") (consumed . 4))))
    (ime-test-type " ")
    (should (equal (buffer-string) "我"))
    (should (equal ime--code "uijidajx"))
    (let ((q (ime-test-last-query)))
      (should (equal (alist-get 'code q) "uijidajx"))
      (should (eq (alist-get 'firstWord q) t)))
    ;; 服务端回：首选（世界|大家）第一个词占 4 个按键
    (ime--handle-candidates `((type . "candidates") (seq . ,ime--seq) (code . "uijidajx")
                              (items . []) (firstWord . 4)))
    (should (equal (ime--before) "uiji"))
    (should (equal (alist-get 'code (ime-test-last-query)) "uiji"))))

(ert-deftest ime-test-commit-all-ends ()
  (ime-test-with-buffer "我"
    (ime-test-type "nihk")
    (ime-backward-syllable)
    (setq ime--candidates (list '((text . "你") (pinyin . "ni") (consumed . 2))))
    (ime-test-type " ")
    (should (equal ime--code "hk"))
    (setq ime--candidates (list '((text . "好") (pinyin . "hao") (consumed . 2))))
    (ime-test-type " ")
    (should (equal (buffer-string) "我你好"))
    (should (equal ime--code ""))))

(ert-deftest ime-test-stale-reply-for-whole-code-ignored ()
  "光标移到中间后，整串的旧回包不能覆盖光标前那段的候选。"
  (ime-test-with-buffer "我"
    (ime-test-type "nihkuiji")
    (ime-backward-syllable)
    (ime--handle-candidates `((type . "candidates") (seq . ,ime--seq) (code . "nihkuiji")
                              (items . [((text . "你好世界"))])))
    (should-not ime--candidates)
    (ime--handle-candidates `((type . "candidates") (seq . ,ime--seq) (code . "nihkui")
                              (items . [((text . "你好是"))])))
    (should (equal (alist-get 'text (car ime--candidates)) "你好是"))))

(ert-deftest ime-test-next-word-old-server-fallback ()
  "旧服务端不回 firstWord 时，退回转换剩余整串，不卡住。"
  (ime-test-with-buffer "我"
    (ime-test-type "nihkuiji")
    (ime-backward-syllable) (ime-backward-syllable)
    (setq ime--candidates (list '((text . "你好") (pinyin . "nihao") (consumed . 4))))
    (ime-test-type " ")
    (ime--handle-candidates `((type . "candidates") (seq . ,ime--seq) (code . "uiji")
                              (items . [((text . "世界"))])))
    (should (equal (alist-get 'text (car ime--candidates)) "世界"))
    (should-not ime--awaiting-first-word)))

(ert-deftest ime-test-preview-only-before-cursor ()
  "光标在中间时，光标处预览只到光标为止（同 pyim）。"
  (ime-test-with-buffer "我"
    (ime-test-type "nihkuiji")
    (ime-backward-syllable) (ime-backward-syllable)
    (timer-event-handler ime--render-timer)
    (should (equal (substring-no-properties (ime-test-preview)) "nihk"))
    (setq ime--candidates (list '((text . "你好") (pinyin . "nihao") (consumed . 4))))
    (ime--render)
    (should (equal (substring-no-properties (ime-test-preview)) "你好"))))

;;; 已选结果（同 pyim outcome）

(defun ime-test-commits ()
  "测试期间发出的 commit 文本。commit 用新字段 text（协议 01 §7），候选字段已统一 text。"
  (mapcar (lambda (m) (or (alist-get 'text m) (alist-get 'text m)))
          (seq-filter (lambda (m) (equal (alist-get 'type m) "commit")) (reverse ime-test--sent))))

(defun ime-test-select-first-part (code word consumed)
  "打 CODE，光标退到首个词后，选 WORD（消耗 CONSUMED 个键）。"
  (ime-test-type code)
  (while (> (ime--cursor-pos) consumed) (ime-backward-syllable))
  (setq ime--candidates (list `((text . ,word) (pinyin . "x") (consumed . ,consumed))))
  (ime-test-type " "))

(ert-deftest ime-test-pending-shown-underlined ()
  "已选好的词留在预览里、带下划线，后面接当前候选。"
  (ime-test-with-buffer "我"
    (ime-test-select-first-part "nihkuiji" "你好" 4)
    (should (equal (buffer-string) "我"))
    (setq ime--candidates (list '((text . "世界") (consumed . 4))))
    (ime--render)
    (let ((p (ime-test-preview)))
      (should (equal (substring-no-properties p) "你好世界"))
      (should (eq (get-text-property 0 'face p) 'ime-preview-face)))))

(ert-deftest ime-test-pending-inserted-and-learned-at-end ()
  "整串确认完才一次性插入，学习也在这时按顺序发出。"
  (ime-test-with-buffer "我"
    (ime-test-select-first-part "nihkuiji" "你好" 4)
    (should-not (ime-test-commits))
    (setq ime--candidates (list '((text . "世界") (pinyin . "shijie") (consumed . 4))))
    (ime-test-type " ")
    (should (equal (buffer-string) "我你好世界"))
    ;; 整批一条 commit，segments 带两段（服务端判断造词/关联）
    (should (equal (ime-test-commits) '("你好世界")))
    (let ((commit (car (seq-filter (lambda (m) (equal (alist-get 'type m) "commit"))
                                   (reverse ime-test--sent)))))
      (should (= (length (alist-get 'segments commit)) 2))
      (should (eq (alist-get 'autoCoin commit) t)))))

(ert-deftest ime-test-pending-discarded-by-c-g ()
  "C-g 丢弃已选结果，不插入也不学习（同 pyim-quit-clear）。"
  (ime-test-with-buffer "我"
    (ime-test-select-first-part "nihkuiji" "你好" 4)
    (call-interactively (lookup-key ime-mode-map (kbd "C-g")))
    (should (equal (buffer-string) "我"))
    (should-not (ime-test-commits))
    (should-not ime--pending)))

(ert-deftest ime-test-pending-kept-by-return ()
  "回车：已选结果 + 剩余编码原样上屏。"
  (ime-test-with-buffer "我"
    (ime-test-select-first-part "nihkuiji" "你好" 4)
    (ime--return)
    (should (equal (buffer-string) "我你好uiji"))))

(ert-deftest ime-test-pending-with-punct ()
  "标点：已选结果 + 当前候选 + 标点。"
  (ime-test-with-buffer "我"
    (ime-test-select-first-part "nihkuiji" "你好" 4)
    (setq ime--candidates (list '((text . "世界") (pinyin . "shijie") (consumed . 4))))
    (ime-test-type ",")
    (should (equal (buffer-string) "我你好世界，"))))

(ert-deftest ime-test-pending-prev-context-in-query ()
  "已选未插入的词以显式 context 发给服务端。"
  (ime-test-with-buffer "我"
    (ime-test-select-first-part "nihkuiji" "你好" 4)
    (ime--set-cursor nil) (setq ime--awaiting-first-word nil)
    (ime--refresh)
    (should (equal (alist-get 'text (aref (alist-get 'context (ime-test-last-query)) 0)) "你好"))))

;;; 整句组合会话（薄前端：只发操作、按服务端状态显示）

(defmacro ime-test-with-comp (text &rest body)
  "整句模式、服务端支持组合时的测试环境。"
  (declare (indent 1))
  `(ime-test-with-buffer ,text
     (let ((ime-sentence-mode t) (ime--comp-unsupported nil))
       ,@body)))

(defun ime-test-ops ()
  "测试期间发出的组合操作（类型 + 关键字段），按发送顺序。"
  (mapcar (lambda (m) (cons (alist-get 'type m) (or (alist-get 'key m) (alist-get 'index m) (alist-get 'delta m)
                                                    (alist-get 'page m) (alist-get 'code m))))
          (seq-filter (lambda (m) (string-prefix-p "composition." (alist-get 'type m))) (reverse ime-test--sent))))

(defun ime-test-state (&rest fields)
  "模拟服务端回一个组合状态（对应最近一次操作）。"
  (ime--comp-on-state `((type . "composition.state") (seq . ,ime--seq) (active . t)
                        (compositionId . ,ime--comp-id) ,@fields)))

(ert-deftest ime-test-comp-keys-become-ops ()
  "整句模式打字：每个键发 composition.key，不再自己维护编码与分段。"
  (ime-test-with-comp "我"
    (ime-test-type "nihk")
    (should (equal (ime-test-ops) '(("composition.key" . "n") ("composition.key" . "i")
                                    ("composition.key" . "h") ("composition.key" . "k"))))
    (should-not (ime-test-queries))))

(ert-deftest ime-test-comp-renders-server-state ()
  "按服务端状态显示：预览各段、锁定段加粗、光标画在 cursorOffset 处、当前页候选与高亮。"
  (ime-test-with-comp "我"
    (ime-test-type "w")
    (ime-test-state '(rawCode . "womfxmzl") '(cursorOffset . 2)
                    '(preview . [((text . "我们") (locked . t)) ((text . "现在") (locked . :json-false))])
                    '(codeDisplay . "wo mf | xm zl")
                    '(candidates . [((text . "现在")) ((text . "先"))]) '(selected . 1))
    (let ((p (ime-test-preview)))
      (should (equal (substring-no-properties p) "我们现在"))
      (should (eq (get-text-property 0 'face p) 'ime-preview-locked-face))
      (should (eq (get-text-property 2 'face p) 'ime-preview-face))
      (should (eql (get-text-property 2 'cursor p) 1)))
    (should (equal ime--code "womfxmzl"))
    (should (equal (buffer-string) "我"))))

(ert-deftest ime-test-comp-keys-map-to-ops ()
  "按键对应的操作：空格/数字选、回车上屏、C-g 分层、C-n/M-n 高亮翻页、M-b/M-f 按词、C-f/C-b 按字、C-a/C-e、C-d/C-k、退格。"
  (ime-test-with-comp "我"
    (ime-test-type "n")
    (ime-test-state '(rawCode . "n") '(preview . [((text . "n"))]))
    (setq ime-test--sent nil)
    (ime-test-type " 3")
    (ime-next-candidate) (ime-next-page)
    (ime-backward-syllable) (ime-forward-syllable)
    (ime--backspace)
    (call-interactively (lookup-key ime-mode-map (kbd "C-g")))
    (should (equal (ime-test-ops)
                   '(("composition.select") ("composition.select" . 2)
                     ("composition.highlight" . 1) ("composition.highlight" . 1)
                     ("composition.move" . -1) ("composition.move" . 1)
                     ("composition.backspace") ("composition.escape"))))
    (setq ime-test--sent nil)
    (ime-backward-char) (ime-forward-char) (ime-beginning) (ime-end) (ime-delete-char) (ime-kill)
    (should (equal (mapcar (lambda (m) (seq-remove (lambda (kv) (memq (car kv) '(seq compositionId))) m))
                           (reverse ime-test--sent))
                   '(((type . "composition.move") (unit . "char") (delta . -1))
                     ((type . "composition.move") (unit . "char") (delta . 1))
                     ((type . "composition.move") (to . "start"))
                     ((type . "composition.move") (to . "end"))
                     ((type . "composition.delete") (to . "char"))
                     ((type . "composition.delete") (to . "end")))))))

(ert-deftest ime-test-comp-toggle-input-method-commits-first ()
  "组合中按 C-\\：先把屏幕上的组合上屏（等服务端回文字），插入后再切换输入法。"
  (let ((toggled nil))
    (ime-test-with-comp "我"
      (cl-letf (((symbol-function 'ime--passthrough) (lambda (_k) (setq toggled (buffer-string)))))
        (ime-test-type "womf")
        (ime-test-state '(rawCode . "womf") '(preview . [((text . "我们"))]))
        (call-interactively #'ime-toggle-input-method-committing)
        (should (equal (car (car (last (ime-test-ops)))) "composition.commit"))
        (should-not toggled)
        (ime--comp-on-committed `((type . "composition.committed") (compositionId . ,(car ime--comp-committing)) (text . "我们")))
        (should (equal toggled "我我们"))))))

(ert-deftest ime-test-comp-commit-inserts-server-text ()
  "回车：发 commit，服务端回上屏文字后前端插入；学习在服务端完成，前端不发 commit。"
  (ime-test-with-comp "我"
    (ime-test-type "womf")
    (ime-test-state '(rawCode . "womf") '(preview . [((text . "我们"))]))
    (ime--return)
    (should (equal (buffer-string) "我"))
    (ime--comp-on-committed `((type . "composition.committed") (seq . ,ime--seq)
                              (compositionId . ,(car ime--comp-committing)) (text . "我们")))
    (should (equal (buffer-string) "我我们"))
    (should-not ime--comp-id)
    (should-not (ime-test-commits))))

(ert-deftest ime-test-comp-punct-after-commit ()
  "组合中按标点：先整句上屏（服务端回文字），再出全角标点。"
  (ime-test-with-comp "我"
    (ime-test-type "womf")
    (ime-test-state '(rawCode . "womf") '(preview . [((text . "我们"))]))
    (ime-test-type ",")
    (should (equal (car (car (last (ime-test-ops)))) "composition.commit"))
    (ime--comp-on-committed `((type . "composition.committed") (compositionId . ,(car ime--comp-committing)) (text . "我们")))
    (should (equal (buffer-string) "我我们，"))))

(ert-deftest ime-test-comp-inactive-state-ends ()
  "服务端回 active=false（取消、删空）：前端结束组合，清掉预览。"
  (ime-test-with-comp "我"
    (ime-test-type "n")
    (ime--comp-on-state `((type . "composition.state") (seq . ,ime--seq) (active . :json-false)))
    (should-not ime--comp-id)
    (should (equal ime--code ""))
    (should-not (ime-test-preview))))

(ert-deftest ime-test-comp-m-j-starts-with-code ()
  (ime-test-with-comp "hello nihk"
    (ime-convert-string-at-point)
    (should (equal (buffer-string) "hello "))
    (should (equal (ime-test-ops) '(("composition.start" . "nihk"))))))

(ert-deftest ime-test-comp-unsupported-falls-back ()
  "hello.ok 没有 composition 能力时整句模式退回逐词方式（发 query）。"
  (ime-test-with-comp "我"
    (cl-letf (((symbol-function 'run-at-time) #'ignore))
      (ime--on-message nil (make-websocket-frame :opcode 'text :payload
                                                (json-encode '((type . "hello.ok") (token . "t") (capabilities . ["candidates" "config" "commit"]))))))
    (should ime--comp-unsupported)
    (ime-test-type "ni")
    (should-not (ime-test-ops))
    (should (ime-test-queries))))

;; 模拟服务端回一个错误（对应最近一次操作）
(defun ime-test-server-error (code text)
  (ime--on-message nil (make-websocket-frame :opcode 'text :payload
                                             (json-encode `((type . "error") (seq . ,ime--seq)
                                                            (code . ,code) (message . ,text))))))

(ert-deftest ime-test-comp-bad-request-does-not-downgrade ()
  "组合操作参数被拒（bad_request）只提示，不能把整句模式降级成逐词。
回归：每页 5 个候选时按 7，服务端回 bad_request，前端曾因消息里含 composition 而永久降级。"
  (ime-test-with-comp "我"
    (ime-test-type "nihk")
    (ime-test-state '(rawCode . "nihk") '(preview . [((text . "你好"))])
                    '(candidates . [((text . "你好"))]) '(selected . 0))
    (let ((last-command-event ?7)) (call-interactively #'ime--select-digit))
    (ime-test-server-error "bad_request" "composition.select 的 index 必须是非负整数")
    (should-not ime--comp-unsupported)
    (should ime--comp-id)
    (should (equal ime--code "nihk"))))

(ert-deftest ime-test-comp-unsupported-errors-downgrade ()
  "真正不支持整句时才降级：旧服务端不认组合消息类型，或 hello 没协商到 composition。"
  (dolist (e '(("unknown_type" . "未知消息类型: composition.key")
               ("bad_request" . "整句组合需在 hello.capabilities 声明 composition")))
    (ime-test-with-comp "我"
      (cl-letf (((symbol-function 'ime--refresh) #'ignore))
        (ime-test-type "ni")
        (ime-test-server-error (car e) (cdr e))
        (should ime--comp-unsupported)
        (should-not ime--comp-id)))))

(ert-deftest ime-test-echo-code-bracketed ()
  "选词框：编码用 [] 包起来，和候选之间空两格；服务端编码首尾的空格去掉。"
  (let (shown)
    (cl-letf (((symbol-function 'ime--echo-candidates)
               (lambda (code cands) (setq shown (substring-no-properties (ime--echo-line code cands))))))
      (ime-test-with-comp "我"
        (ime-test-type "w")
        (ime-test-state '(rawCode . "womfxmzl") '(codeDisplay . "wo mf | xm zl")
                        '(preview . [((text . "我们现在"))])
                        '(candidates . [((text . "现在")) ((text . "先"))]) '(selected . 0))
        (should (equal shown "[wo mf | xm zl]  1.现在 2.先"))
        (ime-test-state '(rawCode . "womf") '(codeDisplay . " | wo mf")
                        '(preview . [((text . "我们"))]) '(candidates . [((text . "我们"))]))
        (should (equal shown "[| wo mf]  1.我们"))))))

(ert-deftest ime-test-echo-selected-candidate-visible ()
  "当前高亮候选用专用 face（默认反色），不用 `highlight'：zenburn 等主题下后者看不出来。"
  (let (shown)
    (cl-letf (((symbol-function 'ime--echo-candidates)
               (lambda (code cands) (setq shown (ime--echo-line code cands)))))
      (ime-test-with-comp "我"
        (ime-test-type "w")
        (ime-test-state '(rawCode . "glhydcle") '(codeDisplay . "gl | hy dc le")
                        '(preview . [((text . "改坏掉了"))])
                        '(candidates . [((text . "坏掉")) ((text . "坏"))]) '(selected . 1))
        (let ((i (string-search "2.坏" shown)))
          (should i)
          (should (eq (get-text-property i 'face shown) 'ime-candidate-selected-face))
          (should-not (get-text-property (string-search "1.坏掉" shown) 'face shown)))))))

(ert-deftest ime-test-echo-code-bracketed-word-mode ()
  "逐词模式的选词框同样格式。"
  (let (shown)
    (cl-letf (((symbol-function 'ime--echo-candidates)
               (lambda (code cands) (setq shown (substring-no-properties (ime--echo-line code cands))))))
      (ime-test-with-buffer "我"
        (let ((ime-sentence-mode nil))
          (setq ime--code "nihk" ime--candidates '(((text . "你好")) ((text . "你"))))
          (ime--render)
          (should (equal shown "[ni hk]  1.你好 2.你")))))))

(ert-deftest ime-test-comp-disconnected-flushes-preview ()
  "断连后继续打字：最后的预览原样上屏，然后英文直通。"
  (ime-test-with-comp "我"
    (ime-test-type "womf")
    (ime-test-state '(rawCode . "womf") '(preview . [((text . "我们"))]))
    (let ((ime--authed nil))
      (ime-test-type "a"))
    (should (equal (buffer-string) "我我们a"))))

(ert-deftest ime-test-comp-space-commit-inserts ()
  "最后一段按空格：服务端直接整句上屏（前端没发 commit），回包的文字也要插入。"
  (ime-test-with-comp "我"
    (ime-test-type "womfxmzl")
    (ime-test-state '(rawCode . "womfxmzl") '(preview . [((text . "我们")) ((text . "现在"))]))
    (ime-test-type " ")
    (should (equal (car (car (last (ime-test-ops)))) "composition.select"))
    (should-not ime--comp-committing)
    (ime--comp-on-committed `((type . "composition.committed") (seq . ,ime--seq)
                              (compositionId . ,ime--comp-id) (text . "我们现在")))
    (should (equal (buffer-string) "我我们现在"))
    (should-not ime--comp-id)
    (should-not (ime-test-preview))))

(ert-deftest ime-test-composing-map-blocks-other-keys ()
  "组合中只认我们定义的键，其余按键（含 C-x 前缀、M-x）都被屏蔽；不在组合中照常。"
  (ime-test-with-buffer "你"
    (should (eq (key-binding (kbd "C-x") t) 'Control-X-prefix))
    (ime-test-type "hk")
    (dolist (k '(("C-x" . ime--swallow) ("M-x" . ime--swallow) ("M-<" . ime--swallow)
                 ("C-y" . ime--swallow) ("<mouse-1>" . ime--swallow) ("<wheel-up>" . ime--swallow)
                 ("a" . ime--self-insert) ("1" . ime--select-digit) ("SPC" . ime--space)
                 ("DEL" . ime--backspace) ("RET" . ime--return) ("C-g" . ime--cancel)
                 ("C-f" . ime-forward-char) ("C-b" . ime-backward-char)
                 ("M-f" . ime-forward-syllable) ("M-b" . ime-backward-syllable)
                 ("C-a" . ime-beginning) ("C-e" . ime-end)
                 ("C-d" . ime-delete-char) ("C-k" . ime-kill)
                 ("C-n" . ime-next-candidate) ("C-p" . ime-previous-candidate)
                 ("M-n" . ime-next-page) ("M-p" . ime-previous-page)
                 ("C-\\" . ime-toggle-input-method-committing)))
      (should (equal (cons (car k) (key-binding (kbd (car k)) t)) k)))
    ;; 被屏蔽的键什么都不做
    (let ((last-input-event ?\C-y)) (call-interactively #'ime--swallow))
    (should (equal ime--code "hk"))
    (should (equal (buffer-string) "你"))
    (ime--reset)
    (should (eq (key-binding (kbd "C-x") t) 'Control-X-prefix))
    (should (eq (key-binding (kbd "C-n") t) 'next-line))))

(ert-deftest ime-test-prefix-key-swallowed-then-letter-is-pinyin ()
  "组合中 C-x 等前缀键被吞，后续字母按拼音正常输入（已知行为，非 bug）：
C-x o 里 C-x 被屏蔽，o 进组合编码，不切窗口。"
  (ime-test-with-buffer "你"
    (ime-test-type "hk")
    (should (eq (key-binding (kbd "C-x") t) 'ime--swallow))
    (call-interactively #'ime--swallow)
    (should (equal ime--code "hk"))
    (ime-test-type "o")
    (should (equal ime--code "hko"))))

(ert-deftest ime-test-entity-keys-swallowed-while-composing ()
  "实体方向键/Home/End/Delete 组合中屏蔽（有意取舍，Ctrl 键位等价替代）。"
  (ime-test-with-buffer "你"
    (ime-test-type "hk")
    (dolist (k '("<left>" "<right>" "<up>" "<down>" "<home>" "<end>" "<delete>"))
      (should (eq (key-binding (kbd k) t) 'ime--swallow)))))

(ert-deftest ime-test-keybindings-local-config-rebuilds ()
  "命令→快捷键是前端本地配置：改 `ime-keybindings' 后 keymap 重建生效，
服务端 config 不带键位。"
  (should-not (assq 'keybindings (ime--config)))
  (let ((old ime-keybindings))
    (unwind-protect
        (progn
          (customize-set-variable
           'ime-keybindings
           (cons '(next . "C-j") (assq-delete-all 'next (copy-alist old))))
          (ime-test-with-buffer "你"
            (ime-test-type "hk")
            (should (eq (key-binding (kbd "C-j") t) 'ime-next-candidate))
            (should (eq (key-binding (kbd "C-n") t) 'ime--swallow))))
      (customize-set-variable 'ime-keybindings old))))

(ert-deftest ime-test-composing-map-keeps-terminal-sequences ()
  "组合中 `ESC [' / `ESC O' 不能有绑定：终端转义序列（kkp 的 ESC [ 98 ; 3 u、方向键）要等读完再解码，
否则数字和分号会漏成选词和标点（实际踩过：M-b 把整句上屏成「我们现在齿番」）。"
  (ime-test-with-buffer "你"
    (ime-test-type "hk")
    (should-not (lookup-key ime--composing-map (kbd "ESC [")))
    (should-not (lookup-key ime--composing-map (kbd "ESC O")))
    (should-not (lookup-key ime--composing-map (kbd "ESC ESC")))
    (should (eq (lookup-key ime--composing-map (kbd "ESC x")) 'ime--swallow))
    (should (eq (lookup-key ime--composing-map (kbd "ESC b")) 'ime-backward-syllable))
    (should (eq (key-binding (kbd "ESC j") t) 'ime-convert-string-at-point))))

(ert-deftest ime-test-system-events-pass-through ()
  "窗口/frame 切换、焦点、macOS ns-* 事件照常处理；鼠标点击和滚轮屏蔽。"
  (should (ime--system-event-p '(switch-frame nil)))
  (should (ime--system-event-p '(select-window nil)))
  (should (ime--system-event-p 'ns-application-activated))
  (should-not (ime--system-event-p '(mouse-1 nil)))
  (should-not (ime--system-event-p '(wheel-up nil)))
  (should-not (ime--system-event-p ?\C-x)))

;;; 光标颜色

(ert-deftest ime-test-cursor-color ()
  (ime-test-with-buffer "你好"
    (should (equal (ime--indicator-color) ime-cursor-color-chinese))
    (insert " abc")
    (should (equal (ime--indicator-color) ime-cursor-color-english))
    (let ((ime--authed nil))
      (erase-buffer) (insert "你好")
      (should (equal (ime--indicator-color) ime-cursor-color-disconnected))
      (erase-buffer) (insert "hello ")
      (should (equal (ime--indicator-color) ime-cursor-color-disconnected)))
    (erase-buffer) (insert "你好")
    (should (equal (ime--indicator-color) ime-cursor-color-chinese))
    (ime-mode -1)
    (should (equal (ime--indicator-color) (ime--theme-cursor-color)))
    (ime-mode 1)))

(ert-deftest ime-test-indicator-hook-lifecycle ()
  "开启挂上 post-command-hook；所有 buffer 都关掉后摘掉。"
  (ime-test-with-buffer ""
    (should (memq #'ime--indicator post-command-hook)))
  (should-not (memq #'ime--indicator post-command-hook)))


;;; 整句模式退路：服务端不支持组合会话时（决断 #14 键位）

(ert-deftest ime-test-sentence-return-keeps-unconverted-tail ()
  "整句模式回车：首选只覆盖前段时，没转换的末尾按键原样上屏，不丢键。
（先查整串、回包后再上屏这条路径。）"
  (ime-test-with-buffer "说"
    (let ((ime-sentence-mode t) (ime--comp-unsupported t)) ; 服务端不支持组合时的退路
      (ime-test-type "wohfgkx;l")
      (setq ime--candidates (list '((text . "我很高兴") (pinyin . "wohengaoxing") (consumed . 8) (rest . "l"))))
      (ime--return)
      (should ime--pending-enter)
      (ime--handle-candidates `((type . "candidates") (seq . ,ime--seq) (code . "wohfgkx;l")
                                (items . [((text . "我很高兴") (pinyin . "wohengaoxing") (consumed . 8) (rest . "l"))])))
      (should (equal (buffer-string) "说我很高兴l"))
      (should (equal ime--code ""))
      (should (equal (ime-test-commits) '("我很高兴"))))))

(ert-deftest ime-test-sentence-return-keeps-tail-after-pending ()
  "整句模式回车：已选结果 + 整串首选 + 首选没覆盖的末尾按键。"
  (ime-test-with-buffer "说"
    (let ((ime-sentence-mode t) (ime--comp-unsupported t)) ; 服务端不支持组合时的退路
      (ime-test-select-first-part "nihkuijil" "你好" 4)
      (ime--set-cursor nil) (setq ime--awaiting-first-word nil)
      (setq ime--candidates (list '((text . "世界") (pinyin . "shijie") (consumed . 4) (rest . "l"))))
      (ime--return)
      (ime--handle-candidates `((type . "candidates") (seq . ,ime--seq) (code . ,ime--code)
                                (items . [((text . "世界") (pinyin . "shijie") (consumed . 4) (rest . "l"))])))
      (should (equal (buffer-string) "说你好世界l")))))

(ert-deftest ime-test-sentence-return-commits-conversion ()
  "整句模式开：回车上屏整句转换结果，不上屏编码。"
  (ime-test-with-buffer "我"
    (let ((ime-sentence-mode t) (ime--comp-unsupported t)) ; 服务端不支持组合时的退路
      (ime-test-type "nihkuiji")
      (setq ime--candidates
            (list '((text . "你好世界") (pinyin . "nihaoshijie") (consumed . 8)
                    (parts . [((text . "你好") (pinyin . "nihao"))
                              ((text . "世界") (pinyin . "shijie"))]))))
      (ime--return)
      (should (equal (buffer-string) "我你好世界"))
      ;; 整批一条 commit 带 segments；整句与普通统一带 autoCoin（同一自学习判断）
      (should (equal (ime-test-commits) '("你好世界")))
      (let ((commit (car (seq-filter (lambda (m) (equal (alist-get 'type m) "commit"))
                                     (reverse ime-test--sent)))))
        (should (= (length (alist-get 'segments commit)) 2))
        (should (eq (alist-get 'autoCoin commit) t))))))

(ert-deftest ime-test-sentence-return-cursor-middle ()
  "整句模式开、光标不在末尾：回车查整串，候选回来整句上屏。"
  (ime-test-with-buffer "我"
    (let ((ime-sentence-mode t) (ime--comp-unsupported t)) ; 服务端不支持组合时的退路
      (ime-test-type "nihkuiji")
      (ime-backward-syllable) (ime-backward-syllable)
      (ime--return)
      (should ime--pending-enter)
      (should (equal (alist-get 'code (ime-test-last-query)) "nihkuiji"))
      (ime--handle-candidates
       `((type . "candidates") (seq . ,ime--seq) (code . "nihkuiji")
         (items . [((text . "你好世界") (pinyin . "nihaoshijie") (consumed . 8))])))
      (should (equal (buffer-string) "我你好世界"))
      (should-not ime--pending-enter))))

(ert-deftest ime-test-sentence-off-return-raw ()
  "整句模式关：回车保留 pyim 手感，编码原样上屏。"
  (ime-test-with-buffer "我"
    (let ((ime-sentence-mode nil))
      (ime-test-type "nihk")
      (ime--return)
      (should (equal (buffer-string) "我nihk")))))

(ert-deftest ime-test-sentence-space-advances-segment ()
  "空格确认当前段推进、末段整句上屏（决断 #14，现有行为锁定）。"
  (ime-test-with-buffer "我"
    (let ((ime-sentence-mode t) (ime--comp-unsupported t)) ; 服务端不支持组合时的退路
      (ime-test-type "nihkuiji")
      (setq ime--candidates (list '((text . "你好") (pinyin . "nihao") (consumed . 4) (rest . "uiji"))))
      (ime-test-type " ")
      (should (equal ime--code "uiji"))
      (should (equal (buffer-string) "我"))
      (setq ime--candidates (list '((text . "世界") (pinyin . "shijie") (consumed . 4))))
      (ime-test-type " ")
      (should (equal (buffer-string) "我你好世界")))))

(ert-deftest ime-test-sentence-c-g-layered ()
  "C-g 分层：候选选择中先退回组合，再按取消整句。"
  (ime-test-with-buffer "我"
    (let ((ime-sentence-mode t) (ime--comp-unsupported t)) ; 服务端不支持组合时的退路
      (ime-test-type "nihk")
      (setq ime--candidates (list '((text . "你好") (consumed . 4))
                                  '((text . "你号") (consumed . 4))))
      (ime--move 1)
      (should ime--selecting)
      (ime--cancel)
      (should (equal ime--code "nihk"))
      (should-not ime--selecting)
      (should (= ime--selected 0))
      (ime--cancel)
      (should (equal ime--code ""))
      (should (equal (buffer-string) "我")))))

(provide 'ime-test)
;;; ime-test.el ends here

;;; 造词（普通模式 commit 自动判断；addWord 命令保留无默认键，整句模式不造词）

(defun ime-test-word-adds ()
  (seq-filter (lambda (m) (equal (alist-get 'type m) "word.add")) (reverse ime-test--sent)))

(ert-deftest ime-test-add-word-pending-plus-candidate ()
  "兜底命令：已选「空」+ 高亮「隙」调用存「空隙」；默认不绑 C-t。"
  (ime-test-with-buffer "你"
    (ime-test-type "ksxi")
    (setq ime--pending (list '((text . "空") (pinyin . "kong")))
          ime--candidates (list '((text . "隙") (pinyin . "xi"))))
    (should-not (eq (key-binding (kbd "C-t") t) 'ime-add-word))
    (ime-add-word)
    (let ((adds (ime-test-word-adds)))
      (should (= (length adds) 1))
      (should (equal (alist-get 'text (car adds)) "空隙"))
      (should (equal (alist-get 'pinyin (car adds)) "kongxi")))))

(ert-deftest ime-test-add-word-length-rejected ()
  "单字与超长不发 word.add。"
  (ime-test-with-buffer "你"
    (ime-test-type "ks")
    (setq ime--pending nil
          ime--candidates (list '((text . "空") (pinyin . "kong"))))
    (ime-add-word)
    (should-not (ime-test-word-adds))
    (setq ime--candidates
          (list '((text . "我吃过晚饭了呀好吗") (pinyin . "wochiguowanfanleyahaoma"))))
    (ime-add-word)
    (should-not (ime-test-word-adds))))

(ert-deftest ime-test-add-word-not-in-sentence-mode ()
  "整句模式只用关联：组合中调用造词命令不发 word.add。"
  (ime-test-with-buffer "你"
    (let ((ime-sentence-mode t) (ime--comp-unsupported nil))
      (ime-test-type "ksxi")
      (should ime--comp-id)
      (ime-add-word)
      (should-not (ime-test-word-adds)))))

;;; commit.undo 删除感知（full）

(defun ime-test-undos ()
  (seq-filter (lambda (m) (equal (alist-get 'type m) "commit.undo")) (reverse ime-test--sent)))

(ert-deftest ime-test-undo-backspace-by-char ()
  "整句上屏后逐字退格：按累计删除字数发 commit.undo。"
  (ime-test-with-buffer "你"
    (let ((ime--undo-records nil) (start (point)))
      (insert "空隙")
      (ime--record-undo "emacs-c1" start 2)
      (delete-char -1)
      (let ((undos (ime-test-undos)))
        (should (= (length undos) 1))
        (should (equal (alist-get 'commitId (car undos)) "emacs-c1"))
        (should (= (alist-get 'deletedChars (car undos)) 1))
        (should (equal (alist-get 'reason (car undos)) "backspace")))
      (delete-char -1)
      (should (= (alist-get 'deletedChars (car (last (ime-test-undos)))) 2)))))

(ert-deftest ime-test-undo-expired-no-send ()
  "超过 2 秒窗口删字不发 undo。"
  (ime-test-with-buffer "你"
    (let ((ime--undo-records nil) (start (point)))
      (insert "空隙")
      (ime--record-undo "emacs-c2" start 2)
      (plist-put (car ime--undo-records) :time (- (float-time) 3))
      (delete-char -1)
      (should-not (ime-test-undos)))))

(ert-deftest ime-test-undo-selection-delete ()
  "选中整段删除：deletedChars 为整段字数。"
  (ime-test-with-buffer "你"
    (let ((ime--undo-records nil) (start (point)))
      (insert "我们空隙")
      (ime--record-undo "emacs-c3" start 4)
      (delete-region start (point))
      (let ((undos (ime-test-undos)))
        (should (= (length undos) 1))
        (should (= (alist-get 'deletedChars (car undos)) 4))))))

;;; 删词（只给命令 ime-delete-word，默认不绑键）

(defun ime-test-word-deletes ()
  (seq-filter (lambda (m) (equal (alist-get 'type m) "word.delete")) (reverse ime-test--sent)))

(ert-deftest ime-test-delete-word-highlighted ()
  "逐词模式删高亮候选发 word.delete；deleteWord 默认不绑键。"
  (ime-test-with-buffer "你"
    (ime-test-type "ksxi")
    (setq ime--candidates (list '((text . "空袭") (text . "空袭") (pinyin . "kongxi"))
                                '((text . "空隙") (text . "空隙") (pinyin . "kongxi")
                                  (parts . [((text . "空") (pinyin . "kong"))
                                            ((text . "隙") (pinyin . "xi"))])))
          ime--selected 1)
    (should-not (cdr (assq 'deleteWord ime-keybindings)))
    (ime-delete-word)
    (let ((dels (ime-test-word-deletes)))
      (should (= (length dels) 1))
      (should (equal (alist-get 'text (car dels)) "空隙"))
      (should (equal (alist-get 'pinyin (car dels)) "kongxi"))
      (should (= (length (alist-get 'parts (car dels))) 2)))))

(ert-deftest ime-test-delete-word-no-candidate ()
  "没有高亮候选时不发 word.delete。"
  (ime-test-with-buffer "你"
    (setq ime--candidates nil ime--selected 0)
    (ime-delete-word)
    (should-not (ime-test-word-deletes))))

;;; 分号：只在音节第二键位置进编码，音节首键位置是标点

(ert-deftest ime-test-semicolon-final-word-mode ()
  "逐词模式：落单声母后按 ; 是 ing 韵母键，进编码（x; = xing）。"
  (ime-test-with-buffer "你"
    (ime-test-type "x;")
    (should (equal ime--code "x;"))
    (should (equal (buffer-string) "你"))))

(ert-deftest ime-test-semicolon-punct-word-mode ()
  "逐词模式：音节刚打完（偶数位置）按 ; 是标点：组合上屏，再出全角分号。"
  (ime-test-with-buffer "你"
    (ime-test-type "wowo")
    (setq ime--candidates (list '((text . "我我") (pinyin . "wowo") (consumed . 4))))
    (ime-test-type ";")
    (should (equal ime--code ""))
    (should (equal (buffer-string) "你我我；"))))

(ert-deftest ime-test-semicolon-final-sentence-mode ()
  "整句模式：落单声母后按 ; 发 composition.key。"
  (ime-test-with-comp "你"
    (ime-test-type "x;")
    (should (equal (ime-test-ops) '(("composition.key" . "x") ("composition.key" . ";"))))))

(ert-deftest ime-test-semicolon-punct-sentence-mode ()
  "整句模式：服务端光标在音节边界（偶数位置）时按 ; 先整句上屏，再出全角分号；
还没回状态时按已发按键数算位置。"
  (ime-test-with-comp "你"
    (ime-test-type "wowo")
    (ime-test-state '(rawCode . "wowo") '(cursor . 4) '(preview . [((text . "我我"))]))
    (ime-test-type ";")
    (should (equal (car (car (last (ime-test-ops)))) "composition.commit"))
    (ime--comp-on-committed `((type . "composition.committed") (compositionId . ,(car ime--comp-committing)) (text . "我我")))
    (should (equal (buffer-string) "你我我；")))
  (ime-test-with-comp "你"
    (ime-test-type "wo")                ; 没回状态：位置 = 0 + 2
    (ime-test-type ";")
    (should (equal (car (car (last (ime-test-ops)))) "composition.commit"))))

(ert-deftest ime-test-semicolon-sentence-cursor-middle ()
  "整句模式：服务端光标在奇数位置（声母之后）时 ; 进编码。"
  (ime-test-with-comp "你"
    (ime-test-type "w")
    (ime-test-state '(rawCode . "wowo") '(cursor . 1) '(preview . [((text . "我我"))]))
    (setq ime-test--sent nil)
    (ime-test-type ";")
    (should (equal (ime-test-ops) '(("composition.key" . ";"))))))

;;; autoCoin 显式发送

(ert-deftest ime-test-autocoin-false-with-raw-tail ()
  "有原样编码一起上屏时 commit 显式带 autoCoin=false（不依赖服务端缺省）。"
  (ime-test-with-buffer "我"
    (ime-test-select-first-part "nihkuiji" "你好" 4)
    (ime--return)
    (should (equal (buffer-string) "我你好uiji"))
    (let ((commit (car (seq-filter (lambda (m) (equal (alist-get 'type m) "commit"))
                                   (reverse ime-test--sent)))))
      (should (eq (alist-get 'autoCoin commit) :json-false)))))

;;; 撤回记录的 marker 释放

(ert-deftest ime-test-undo-expired-marker-released ()
  "过期撤回记录被丢弃时释放 marker（新记录进来、删字时都会清理）。"
  (ime-test-with-buffer "你"
    (let ((ime--undo-records nil) (start (point)))
      (insert "空隙")
      (ime--record-undo "emacs-m1" start 2)
      (let ((m1 (plist-get (car ime--undo-records) :start)))
        (plist-put (car ime--undo-records) :time (- (float-time) 3))
        (ime--record-undo "emacs-m2" (point) 1)
        (should-not (marker-buffer m1))
        (should (= (length ime--undo-records) 1))
        (let ((m2 (plist-get (car ime--undo-records) :start)))
          (plist-put (car ime--undo-records) :time (- (float-time) 3))
          (insert "a") (delete-char -1)
          (should-not (marker-buffer m2))
          (should-not ime--undo-records))))))

;;; word.ok demoted

(ert-deftest ime-test-word-ok-demoted-refreshes ()
  "单字删词改为降权（demoted）：提示并和删词一样刷新候选。"
  (ime-test-with-buffer "你"
    (ime-test-type "de")
    (setq ime-test--sent nil)
    (let ((inhibit-message t))
      (ime--dispatch '((type . "word.ok") (action . "demoted") (text . "的"))))
    (should (equal (ime-test-queries) '("de")))))

;;; 卡死兜底：C-g 永远可用

(ert-deftest ime-test-c-g-disconnected-restores-code ()
  "没连上时 M-j 进了整句组合，C-g 本地退出并把编码放回正文（不发也不等服务端）。"
  (ime-test-with-comp "hello nihk"
    (let ((ime--authed nil) (ime--want-connection t) (inhibit-message t))
      (ime-convert-string-at-point)
      (should (equal (buffer-string) "hello "))
      (should (ime--composing-p))
      (setq ime-test--sent nil ime--last-cancel-time nil)
      (call-interactively (lookup-key ime-mode-map (kbd "C-g")))
      (should-not (ime--composing-p))
      (should (equal (buffer-string) "hello nihk"))
      (should-not (ime-test-ops)))))

(ert-deftest ime-test-c-g-timeout-discards ()
  "连着但服务端不回 escape：看门狗超时本地丢弃组合。"
  (ime-test-with-comp "我"
    (ime-test-type "wo")
    (ime-test-state '(rawCode . "wo") '(cursor . 2) '(preview . [((text . "我"))]))
    (setq ime--last-cancel-time nil)
    (call-interactively (lookup-key ime-mode-map (kbd "C-g")))
    (should (equal ime--wait-op "composition.escape"))
    (let ((inhibit-message t)) (ime--on-wait-timeout))
    (should-not (ime--composing-p))
    (should (equal (buffer-string) "我"))))

(ert-deftest ime-test-c-g-twice-forces-discard ()
  "上一次 C-g 还没回包又快速按一次：直接本地丢弃，不再发第二个 escape。"
  (ime-test-with-comp "我"
    (ime-test-type "wo")
    (ime-test-state '(rawCode . "wo") '(cursor . 2) '(preview . [((text . "我"))]))
    (setq ime-test--sent nil ime--last-cancel-time nil)
    (let ((inhibit-message t))
      (call-interactively (lookup-key ime-mode-map (kbd "C-g")))
      (call-interactively (lookup-key ime-mode-map (kbd "C-g"))))
    ;; 本地丢弃时通知服务端放弃该组合
    (should (equal (ime-test-ops) '(("composition.escape") ("composition.cancel"))))
    (should-not (ime--composing-p))
    (should (equal (buffer-string) "我"))))

(ert-deftest ime-test-c-g-twice-layered-when-server-answers ()
  "服务端正常回包时快速连按 C-g 仍逐层取消（第二下照常发 escape）。"
  (ime-test-with-comp "我"
    (ime-test-type "wo")
    (ime-test-state '(rawCode . "wo") '(cursor . 2) '(preview . [((text . "我"))]))
    (setq ime-test--sent nil ime--last-cancel-time nil)
    (call-interactively (lookup-key ime-mode-map (kbd "C-g")))
    (ime-test-state '(rawCode . "wo") '(cursor . 2) '(preview . [((text . "我"))]))
    (call-interactively (lookup-key ime-mode-map (kbd "C-g")))
    (should (equal (ime-test-ops) '(("composition.escape") ("composition.escape"))))
    (should (ime--composing-p))))

(ert-deftest ime-test-c-g-error-hard-resets ()
  "C-g 处理中出错：退化成硬重置，不会卡在组合里。"
  (ime-test-with-comp "我"
    (ime-test-type "wo")
    (setq ime--last-cancel-time nil)
    (cl-letf (((symbol-function 'ime--comp-op) (lambda (&rest _) (error "boom"))))
      (let ((inhibit-message t))
        (call-interactively (lookup-key ime-mode-map (kbd "C-g")))))
    (should-not (ime--composing-p))))

(ert-deftest ime-test-response-timeout-flushes ()
  "服务端不回普通组合操作：超时把预览原样上屏并退出组合。"
  (ime-test-with-comp "我"
    (ime-test-type "womf")
    (ime-test-state '(rawCode . "womf") '(cursor . 4) '(preview . [((text . "我们"))]))
    (should-not ime--wait-seq)
    (ime-test-type "x")
    (should ime--wait-seq)
    (let ((inhibit-message t)) (ime--on-wait-timeout))
    (should-not (ime--composing-p))
    (should (equal (buffer-string) "我我们x"))))

(ert-deftest ime-test-wait-cleared-by-committed-and-error ()
  "上屏回包、组合操作的 error 回包都算服务端回了话，停掉看门狗。"
  (ime-test-with-comp "我"
    (ime-test-type "womf")
    (ime--return)
    (should ime--wait-seq)
    (ime--comp-on-committed `((type . "composition.committed") (compositionId . ,(car ime--comp-committing)) (text . "我们")))
    (should-not ime--wait-seq))
  (ime-test-with-comp "我"
    (ime-test-type "w")
    (should ime--wait-seq)
    (let ((inhibit-message t))
      (ime--dispatch `((type . "error") (seq . ,ime--seq) (code . "bad_request") (message . "composition.highlight 需要整数 delta"))))
    (should-not ime--wait-seq)
    (should (ime--composing-p))))

(ert-deftest ime-test-disconnect-flushes-composition ()
  "断开连接（ime-disconnect / 连接出错）时组合原样上屏并退出，不等重连。"
  (ime-test-with-comp "我"
    (ime-test-type "womf")
    (ime-test-state '(rawCode . "womf") '(cursor . 4) '(preview . [((text . "我们"))]))
    (let ((ime--want-connection t) (ime--ws nil) (inhibit-message t))
      (ime-disconnect))
    (should-not (ime--composing-p))
    (should (equal (buffer-string) "我我们")))
  (ime-test-with-buffer "我"
    (ime-test-type "ni")
    (let ((ime--want-connection nil) (inhibit-message t))
      (cl-letf (((symbol-function 'websocket-open) (lambda (&rest _) (error "refused"))))
        (ime--open)))
    (should-not (ime--composing-p))
    (should (equal (buffer-string) "我ni"))))

(ert-deftest ime-test-swallow-disconnected-replays-key ()
  "没连上时组合中按被屏蔽的键（如 C-x）：组合原样上屏，按键放回输入队列按原绑定执行。"
  (ime-test-with-comp "我"
    (ime-test-type "womf")
    (ime-test-state '(rawCode . "womf") '(cursor . 4) '(preview . [((text . "我们"))]))
    (let ((ime--authed nil) (unread-command-events nil) (inhibit-message t))
      (cl-letf (((symbol-function 'ime--current-keys) (lambda () (kbd "C-x"))))
        (let ((last-input-event ?\C-x)) (call-interactively #'ime--swallow)))
      (should (equal unread-command-events (listify-key-sequence (kbd "C-x")))))
    (should-not (ime--composing-p))
    (should (equal (buffer-string) "我我们"))
    (should (eq (key-binding (kbd "C-x") t) 'Control-X-prefix))))

(ert-deftest ime-test-on-message-error-flushes ()
  "处理服务端消息出错：报错并把组合原样上屏退出，不抛到 websocket 层。"
  (ime-test-with-comp "我"
    (ime-test-type "womf")
    (ime-test-state '(rawCode . "womf") '(cursor . 4) '(preview . [((text . "我们"))]))
    (cl-letf (((symbol-function 'ime--dispatch) (lambda (_m) (error "boom")))
              ((symbol-function 'websocket-frame-text) (lambda (_f) "{}")))
      (let ((inhibit-message t)) (ime--on-message nil nil)))
    (should-not (ime--composing-p))
    (should (equal (buffer-string) "我我们"))))

(ert-deftest ime-test-command-error-exits-composition ()
  "ime 命令在组合中出错：普通错误把预览原样上屏，quit 按取消丢弃；别的命令出错不管。"
  (ime-test-with-comp "我"
    (ime-test-type "womf")
    (ime-test-state '(rawCode . "womf") '(cursor . 4) '(preview . [((text . "我们"))]))
    (let ((this-command 'other-command))
      (ime--on-command-error '(error "x") nil nil))
    (should (ime--composing-p))
    (let ((this-command 'ime--space))
      (ime--on-command-error '(error "x") nil nil))
    (should-not (ime--composing-p))
    (should (equal (buffer-string) "我我们")))
  (ime-test-with-comp "我"
    (ime-test-type "womf")
    (ime-test-state '(rawCode . "womf") '(cursor . 4) '(preview . [((text . "我们"))]))
    (let ((this-command 'ime--space))
      (ime--on-command-error '(quit) nil nil))
    (should-not (ime--composing-p))
    (should (equal (buffer-string) "我"))))

(ert-deftest ime-test-connect-timeout-restores-code ()
  "刚打开就 M-j、连接迟迟建不起来：超时把编码放回正文（逐词、整句都一样）。"
  (dolist (sentence '(nil t))
    (let ((fns nil))
      (ime-test-with-buffer "hello nihk"
        (let ((ime-sentence-mode sentence) (ime--comp-unsupported nil)
              (ime--authed nil) (ime--want-connection t) (inhibit-message t))
          (cl-letf (((symbol-function 'run-at-time)
                     (lambda (_time _rep fn &rest _) (push fn fns) nil)))
            (ime-convert-string-at-point)
            (should (equal (buffer-string) "hello "))
            (should (ime--composing-p))
            (mapc #'funcall (reverse fns)))
          (should-not (ime--composing-p))
          (should (equal (buffer-string) "hello nihk")))))))

;;; 超时退出后的对账（H5）、插入失败兜底（H6）、过期回包（H7）

(defun ime-test-sent-of (type)
  (seq-filter (lambda (m) (equal (alist-get 'type m) type)) (reverse ime-test--sent)))

(ert-deftest ime-test-timeout-keeps-punctuation ()
  "标点发起的上屏超时：预览原样上屏后标点照样插入，不丢。"
  (ime-test-with-comp "我"
    (ime-test-type "womf")
    (ime-test-state '(rawCode . "womf") '(cursor . 4) '(preview . [((text . "我们"))]))
    (ime-test-type ",")
    (should ime--comp-committing)
    (let ((inhibit-message t)) (ime--on-wait-timeout))
    (should-not (ime--composing-p))
    (should (equal (buffer-string) "我我们，"))))

(ert-deftest ime-test-late-committed-after-timeout ()
  "超时退出后服务端迟到的上屏：文字和本地上屏一致就保留学习（记撤回），不一致就撤销学习。"
  ;; 一致：不发 undo，记撤回记录
  (ime-test-with-comp "我"
    (ime-test-type "womf")
    (ime-test-state '(rawCode . "womf") '(cursor . 4) '(preview . [((text . "我们"))]))
    (ime--return)
    (let ((id ime--comp-id) (ime--undo-records nil) (inhibit-message t))
      (ime--on-wait-timeout)
      (should (equal (buffer-string) "我我们"))
      (should (ime-test-sent-of "composition.cancel"))
      ;; cancel 带本地实际落进正文的文字，服务端据此对账（60 秒窗口）
      (should (equal (alist-get 'localText (car (ime-test-sent-of "composition.cancel"))) "我们"))
      (ime--dispatch `((type . "composition.committed") (seq . 99) (compositionId . ,id)
                       (commitId . ,id) (text . "我们")))
      (should (equal (buffer-string) "我我们"))
      (should-not (ime-test-sent-of "commit.undo"))
      (should (equal (plist-get (car ime--undo-records) :id) id))))
  ;; 不一致（C-g 两下丢弃后服务端仍处理了排队的 commit）：整体撤销学习，正文不动
  (ime-test-with-comp "我"
    (ime-test-type "womf")
    (ime-test-state '(rawCode . "womf") '(cursor . 4) '(preview . [((text . "我们"))]))
    (ime--return)
    (let ((id ime--comp-id) (inhibit-message t))
      (setq ime--last-cancel-time nil)
      (call-interactively (lookup-key ime-mode-map (kbd "C-g")))
      (ime--abandon-composition 'discard)
      (should (equal (buffer-string) "我"))
      (ime--dispatch `((type . "composition.committed") (seq . 99) (compositionId . ,id)
                       (commitId . ,id) (text . "我们")))
      (should (equal (buffer-string) "我"))
      (let ((undo (car (ime-test-sent-of "commit.undo"))))
        (should undo)
        (should (equal (alist-get 'commitId undo) id))
        (should (= (alist-get 'deletedChars undo) 2)))
      (should-not (assoc id ime--comp-abandoned)))))

(ert-deftest ime-test-abandon-insert-failure-goes-to-kill-ring ()
  "兜底插入失败（只读 buffer）：文字放进 kill-ring 并提示，不静默丢字。"
  (ime-test-with-comp "我"
    (ime-test-type "womf")
    (ime-test-state '(rawCode . "womf") '(cursor . 4) '(preview . [((text . "我们"))]))
    (let ((kill-ring nil) (inhibit-message t))
      (setq buffer-read-only t)
      (ime--abandon-composition 'flush)
      (setq buffer-read-only nil)
      (should-not (ime--composing-p))
      (should (equal (buffer-string) "我"))
      (should (equal (car kill-ring) "我们")))))

(ert-deftest ime-test-stale-replies-keep-watchdog ()
  "过期回包不清看门狗：错 id 的 state、旧 seq 的 error 都不算服务端回了话，也不降级。"
  (ime-test-with-comp "我"
    (ime-test-type "wo")
    (ime-test-state '(rawCode . "wo") '(cursor . 2) '(preview . [((text . "我"))]))
    (ime-test-type "m")
    (should ime--wait-seq)
    (let ((old (1- ime--seq)) (inhibit-message t))
      (ime--comp-on-state `((type . "composition.state") (seq . ,ime--seq) (active . t)
                            (compositionId . "other")))
      (should ime--wait-seq)
      (ime--dispatch `((type . "error") (seq . ,old) (code . "bad_request") (message . "composition.select 的 index 必须是非负整数")))
      (should ime--wait-seq)
      (ime--dispatch `((type . "error") (seq . ,old) (code . "unknown_type") (message . "未知消息类型: composition.key")))
      (should ime--wait-seq)
      (should-not ime--comp-unsupported)
      (should (ime--comp-active-p)))))

(ert-deftest ime-test-internal-error-exits-now ()
  "当前组合操作回 internal error：服务端回了话，立即退出组合（不等看门狗），C-g 发起的丢弃。"
  (ime-test-with-comp "我"
    (ime-test-type "womf")
    (ime-test-state '(rawCode . "womf") '(cursor . 4) '(preview . [((text . "我们"))]))
    (ime-test-type "x")
    (let ((inhibit-message t))
      (ime--dispatch `((type . "error") (seq . ,ime--seq) (code . "internal") (message . "服务端内部错误"))))
    (should-not ime--wait-timer)
    (should-not (ime--composing-p))
    (should (equal (buffer-string) "我我们x")))
  (ime-test-with-comp "我"
    (ime-test-type "wo")
    (ime-test-state '(rawCode . "wo") '(cursor . 2) '(preview . [((text . "我"))]))
    (setq ime--last-cancel-time nil)
    (call-interactively (lookup-key ime-mode-map (kbd "C-g")))
    (let ((inhibit-message t))
      (ime--dispatch `((type . "error") (seq . ,ime--seq) (code . "internal") (message . "服务端内部错误"))))
    (should-not (ime--composing-p))
    (should (equal (buffer-string) "我"))))

(ert-deftest ime-test-internal-error-of-side-command-keeps-composition ()
  "组合中发的旁路命令（删词等，seq 更大）回 internal error：不算组合出错，不退出。"
  (ime-test-with-comp "我"
    (ime-test-type "womf")
    (ime-test-state '(rawCode . "womf") '(cursor . 4) '(preview . [((text . "我们"))]))
    (ime-test-type "x")
    (setq ime--seq (1+ ime--seq)) ; 模拟随后发出的 word.delete
    (let ((inhibit-message t))
      (ime--dispatch `((type . "error") (seq . ,ime--seq) (code . "internal") (message . "服务端内部错误"))))
    (should (ime--composing-p))
    (should ime--wait-seq)))

(ert-deftest ime-test-late-committed-text-edited-undoes ()
  "迟到上屏文字和本地上屏一致，但正文那段已被删改：按不一致处理，撤销学习。"
  (ime-test-with-comp "我"
    (ime-test-type "womf")
    (ime-test-state '(rawCode . "womf") '(cursor . 4) '(preview . [((text . "我们"))]))
    (ime--return)
    (let ((id ime--comp-id) (inhibit-message t))
      (ime--on-wait-timeout)
      (should (equal (buffer-string) "我我们"))
      (delete-char -1)
      (ime--dispatch `((type . "composition.committed") (seq . 99) (compositionId . ,id)
                       (commitId . ,id) (text . "我们")))
      (should (ime-test-sent-of "commit.undo")))))

(ert-deftest ime-test-abandoned-records-release-markers ()
  "本地退出记录最多留 8 条，挤出去的释放 marker。"
  (with-temp-buffer
    (let ((ime--comp-abandoned nil) markers)
      (dotimes (i 9)
        (let ((m (copy-marker (point))))
          (push m markers)
          (ime--remember-abandoned (format "c%d" i) (current-buffer) m "x")))
      (should (= (length ime--comp-abandoned) 8))
      (should-not (marker-buffer (car (last markers))))
      (should (marker-buffer (car markers))))))

;;; 鉴权前的消息与「未鉴权」报错（2026-12-18 冒烟发现：连接建立了却从此断线不重连）

(ert-deftest ime-test-send-only-hello-before-auth ()
  "鉴权完成前只发 hello，别的消息不发（服务端只会回「未鉴权」）。"
  (let ((sent nil) (ime--ws 'fake) (ime--authed nil) (ime--hello-pending nil))
    (cl-letf (((symbol-function 'websocket-openp) (lambda (_) t))
              ((symbol-function 'websocket-send-text) (lambda (_ws text) (push text sent))))
      (ime--send '((type . "context.reset")))
      (ime--send '((type . "composition.key") (seq . 1) (key . "n")))
      (should-not sent)
      (ime--send '((type . "hello") (protocol . 1)))
      (should (= (length sent) 1))
      (should ime--hello-pending)
      (let ((ime--authed t))
        (ime--send '((type . "context.reset")))
        (should (= (length sent) 2))))))

(ert-deftest ime-test-unauthorized-of-other-message-keeps-reconnect ()
  "鉴权前别的消息回「未鉴权」不算密码错误：不清 want，连接照常建立后仍会断线重连；
只有 hello 的回包报鉴权失败才停止重连。"
  (let ((ime--authed nil) (ime--want-connection t) (ime--token nil)
        (ime--hello-pending nil) (ime--session-password "pw") (inhibit-message t))
    (cl-letf (((symbol-function 'ime--cancel-timers) #'ignore))
      (ime--dispatch '((type . "error") (code . "unauthorized") (message . "未鉴权，请先 hello")))
      (should ime--want-connection)
      (should ime--session-password)
      ;; hello 在等回包时的鉴权失败：真是密码错，停止重连
      (setq ime--hello-pending t)
      (ime--dispatch '((type . "error") (code . "unauthorized") (message . "密码错误或 token 已失效")))
      (should-not ime--want-connection)
      (should-not ime--session-password))))



;;; 区域镜像追踪（v2 §10.2、01 §8.1、03 §7）

(defun ime-test-sent-of-type (type)
  (seq-filter (lambda (m) (equal (alist-get 'type m) type)) (reverse ime-test--sent)))

(defun ime-test-region-text ()
  (and ime--region (ime--region-text)))

(defun ime-test-commit-word (text pinyin)
  "模拟逐词上屏 TEXT：选好一个词后结束组合（走 `ime--finish'）。"
  (setq ime--pending (list `((text . ,text) (pinyin . ,pinyin))))
  (ime--finish))

(defun ime-test-edits ()
  (mapcar (lambda (m) (list (alist-get 'offset m) (alist-get 'deletedChars m) (alist-get 'text m)))
          (ime-test-sent-of-type "context.edit")))

(defun ime-test-drops ()
  (mapcar (lambda (m) (alist-get 'reason m)) (ime-test-sent-of-type "context.drop")))

(defun ime-test-hash-ok-p (msg)
  "MSG 带的哈希等于当前区域文字的哈希。"
  (equal (alist-get 'regionHash msg) (ime--region-hash-of (ime-test-region-text))))

(ert-deftest ime-test-region-commit-opens-and-extends ()
  "逐词上屏：不在区域内开新区域（regionOpen、偏移 0、文字本身的哈希）；
接着在末尾上屏并入区域（插入偏移 + 插入后哈希，同一 chainId）。"
  (ime-test-with-buffer "前文"
    (ime-test-commit-word "你好" "nihao")
    (let ((c (car (ime-test-sent-of-type "commit"))))
      (should (eq (alist-get 'regionOpen c) t))
      (should (= (alist-get 'regionOffset c) 0))
      (should (equal (alist-get 'regionHash c) (ime--region-hash-of "你好")))
      (should (equal (alist-get 'chainId c) (ime--region-chain))))
    (should (equal (ime-test-region-text) "你好"))
    (let ((chain (ime--region-chain)))
      (setq ime-test--sent nil)
      (ime-test-commit-word "世界" "shijie")
      (let ((c (car (ime-test-sent-of-type "commit"))))
        (should-not (alist-get 'regionOpen c))
        (should (= (alist-get 'regionOffset c) 2))
        (should (equal (alist-get 'chainId c) chain))
        (should (ime-test-hash-ok-p c))))
    (should (equal (ime-test-region-text) "你好世界"))
    (should-not (ime-test-sent-of-type "context.edit"))
    (should-not (ime-test-sent-of-type "context.reset"))
    (should-not (ime-test-sent-of-type "context.event"))))

(ert-deftest ime-test-region-commit-at-start-and-middle ()
  "在区域开头上屏：start 拉回插入点（新词在区域内）；在词中间上屏照常落位。"
  (ime-test-with-buffer ""
    (ime-test-commit-word "你好" "nihao")
    (goto-char (marker-position (plist-get ime--region :start)))
    (setq ime-test--sent nil)
    (ime-test-commit-word "我" "wo")
    (should (equal (ime-test-region-text) "我你好"))
    (should (= (alist-get 'regionOffset (car (ime-test-sent-of-type "commit"))) 0))
    (forward-char 1)
    (setq ime-test--sent nil)
    (ime-test-commit-word "们" "men")
    (should (equal (ime-test-region-text) "我你们好"))
    (let ((c (car (ime-test-sent-of-type "commit"))))
      (should (= (alist-get 'regionOffset c) 2))
      (should (ime-test-hash-ok-p c)))))

(ert-deftest ime-test-region-commit-elsewhere-opens-new ()
  "在区域外上屏开新区域：新 chainId，旧区域本地清（服务端在 regionOpen 时丢弃），不发 drop。"
  (ime-test-with-buffer "abc "
    (ime-test-commit-word "你好" "nihao")
    (let ((old (ime--region-chain)))
      (goto-char (point-min))
      (setq ime-test--sent nil)
      (ime-test-commit-word "我们" "women")
      (should-not (equal (ime--region-chain) old))
      (should (eq (alist-get 'regionOpen (car (ime-test-sent-of-type "commit"))) t))
      (should (equal (ime-test-region-text) "我们"))
      (should-not (ime-test-drops)))))

(ert-deftest ime-test-region-query-fields ()
  "光标在区域内（含两端）带 chainId + regionOffset + regionHash、不带 surroundingBefore；
不在区域内带 surroundingBefore、不带区域字段。"
  (ime-test-with-buffer "我们去大阪"
    (setq ime-test--sent nil)
    (ime-test-type "ni")
    (let ((q (ime-test-last-query)))
      (should-not (alist-get 'regionOffset q))
      (should-not (alist-get 'chainId q))
      (should (equal (alist-get 'surroundingBefore q) "我们去大阪")))
    (ime--reset)
    (ime-test-commit-word "你好" "nihao")
    (setq ime-test--sent nil)
    (ime-test-type "ni")
    (let ((q (ime-test-last-query)))
      (should (= (alist-get 'regionOffset q) 2))
      (should (equal (alist-get 'chainId q) (ime--region-chain)))
      (should (ime-test-hash-ok-p q))
      (should-not (alist-get 'surroundingBefore q)))))

(ert-deftest ime-test-region-edits-inside-and-append ()
  "区域内插入、删除报 context.edit（偏移、删字数、插入文字、修改后哈希）；
紧贴末尾的插入并入区域；紧贴开头的插入与区域外的修改不报。"
  (ime-test-with-buffer "前"
    (ime-test-commit-word "你好" "nihao")
    (setq ime-test--sent nil)
    (insert "ab")                                                ; 紧贴末尾：并入
    (save-excursion (goto-char (+ (point-min) 2)) (insert "x"))  ; 区域内（你|好）
    (save-excursion (goto-char (+ (point-min) 2)) (delete-char 1))
    (save-excursion (goto-char (+ (point-min) 1)) (insert "y"))  ; 紧贴开头：区域外
    (save-excursion (goto-char (point-min)) (insert "z"))        ; 区域之前
    (should (equal (ime-test-edits) '((2 0 "ab") (1 0 "x") (1 1 ""))))
    (should (equal (ime-test-region-text) "你好ab"))
    (should (equal (alist-get 'regionHash (car (last (ime-test-sent-of-type "context.edit"))))
                   (ime--region-hash-of "你好ab")))
    (should-not (ime-test-drops))))

(ert-deftest ime-test-region-replace-at-boundaries-keeps-markers ()
  "区域开头、末尾处一次完成的替换：start/end 按修改前边界恢复，替换进来的文字仍在区域内。
分两步（先删后插）时插入落在区域开头外侧：紧贴开头的纯插入在区域外（01 §8.1）。"
  (ime-test-with-buffer "前"
    (ime-test-commit-word "你好" "nihao")
    (insert "x")
    (setq ime-test--sent nil)
    (let ((s (marker-position (plist-get ime--region :start))))
      (save-excursion (goto-char s) (search-forward "你") (replace-match "他"))
      (save-excursion (goto-char s) (search-forward "x") (replace-match "y")))
    (should (equal (ime-test-region-text) "他好y"))
    (should (equal (ime-test-edits) '((0 1 "他") (2 1 "y"))))
    (setq ime-test--sent nil)
    (let ((s (marker-position (plist-get ime--region :start))))
      (save-excursion (goto-char s) (delete-char 1) (insert "她")))
    (should (equal (ime-test-region-text) "好y"))
    (should (equal (ime-test-edits) '((0 1 ""))))
    (should-not (ime-test-drops))))

(ert-deftest ime-test-region-cross-boundary-empty-toolong-badtext ()
  "跨区域任一端 → crossBoundary；删光 → empty（不复位 marker 续用）；
单次插入超过 512 字 → tooLong；插入非 Unicode 字符 → badText。"
  (ime-test-with-buffer "前"
    (ime-test-commit-word "你好" "nihao")
    (save-excursion (goto-char (point-min)) (delete-char 2))
    (should (equal (ime-test-drops) '("crossBoundary")))
    (should-not ime--region))
  (ime-test-with-buffer "前"
    (ime-test-commit-word "你好" "nihao")
    (delete-char -2)
    (should (equal (ime-test-drops) '("empty")))
    (should-not ime--region))
  (ime-test-with-buffer "前"
    (ime-test-commit-word "你好" "nihao")
    (insert (make-string 513 ?a))
    (should (equal (ime-test-drops) '("tooLong"))))
  (ime-test-with-buffer "前"
    (ime-test-commit-word "你好" "nihao")
    (insert #xD800)
    (should (equal (ime-test-drops) '("badText")))
    (should-not (ime-test-sent-of-type "context.edit"))))

(ert-deftest ime-test-region-replace-region-contents-crosses-start ()
  "`replace-region-contents' 跨过区域开头（它会刻意保留 marker）：按修改前边界判 crossBoundary。"
  (ime-test-with-buffer "前文"
    (ime-test-commit-word "你好" "nihao")
    (replace-region-contents (+ (point-min) 1) (+ (point-min) 3) (lambda () "XY"))
    (should (equal (ime-test-drops) '("crossBoundary")))))

(ert-deftest ime-test-region-property-change-not-reported ()
  "只改文本属性（字符没变）：不报 context.edit，区域不动。"
  (ime-test-with-buffer "前"
    (ime-test-commit-word "你好" "nihao")
    (setq ime-test--sent nil)
    (put-text-property (point-min) (point-max) 'face 'bold)
    (should-not (ime-test-sent-of-type "context.edit"))
    (should (equal (ime-test-region-text) "你好"))))

(ert-deftest ime-test-region-nested-change-in-hook-is-silent ()
  "别的包在 after-change hook 里改区域文字：Emacs 不触发嵌套 hook，修改是静默的，
只报外层那次；前端算的哈希随之与服务端镜像不同（下一条消息对不上即丢弃，fail-closed）。"
  (ime-test-with-buffer "前"
    (ime-test-commit-word "你好" "nihao")
    (setq ime-test--sent nil)
    (let ((fired nil))
      (add-hook 'after-change-functions
                (lambda (_b _e _l)
                  (unless fired
                    (setq fired t)
                    (save-excursion (goto-char (1+ (marker-position (plist-get ime--region :start))))
                                    (insert "Q"))))
                t t)  ; 排在输入法的全局 hook 之后：输入法已报完外层修改
      (insert "a"))
    (should (equal (ime-test-edits) '((2 0 "a"))))
    (should (equal (ime-test-region-text) "你Q好a"))
    (should-not (equal (alist-get 'regionHash (car (ime-test-sent-of-type "context.edit")))
                       (ime--region-hash-of (ime-test-region-text))))))

(ert-deftest ime-test-region-unpaired-and-leftover-captures ()
  "after 找不到配对的捕获 → 丢弃（crossBoundary）；before 没等到 after（quit 打断）
的残留捕获由 post-command 清掉，只清不丢区域；别的 buffer 的修改不进栈。"
  (ime-test-with-buffer "前"
    (ime-test-commit-word "你好" "nihao")
    (ime--region-before-change (point) (point))
    (with-temp-buffer (insert "临时 buffer 的修改"))
    (should (= (length (gethash (current-buffer) ime--region-captures)) 1))
    (ime--region-post-command)
    (should (= (hash-table-count ime--region-captures) 0))
    (should ime--region)
    (ime--region-after-change (point) (point) 0)
    (should (equal (ime-test-drops) '("crossBoundary")))))

(ert-deftest ime-test-region-punct-reported-as-edit ()
  "输入法插入的标点走 context.edit，不再发 comma/sentenceEnd 事件或 context.clear。"
  (ime-test-with-buffer "前"
    (ime-test-commit-word "你好" "nihao")
    (setq ime-test--sent nil)
    (ime-test-type ",")
    (ime-test-type ".")
    (should (equal (ime-test-edits) '((2 0 "，") (3 0 "。"))))
    (should-not (ime-test-sent-of-type "context.event"))
    (should-not (ime-test-sent-of-type "context.clear"))))

(ert-deftest ime-test-region-raw-code-after-commit ()
  "选了词、剩下原样编码：词按上屏发 commit，原样编码随后作为普通修改报 context.edit。"
  (ime-test-with-buffer "前"
    (ime-test-commit-word "你好" "nihao")
    (setq ime-test--sent nil)
    (setq ime--pending (list '((text . "我") (pinyin . "wo"))))
    (ime--finish "xq")
    (should (equal (ime-test-region-text) "你好我xq"))
    (should (= (alist-get 'regionOffset (car (ime-test-sent-of-type "commit"))) 2))
    (should (equal (ime-test-edits) '((3 0 "xq"))))
    (let ((sent (reverse ime-test--sent)))
      (should (< (seq-position sent (car (ime-test-sent-of-type "commit")))
                 (seq-position sent (car (ime-test-sent-of-type "context.edit"))))))))

(ert-deftest ime-test-region-trim-to-previous-sentence ()
  "命令结束时光标在区域内：开头裁到光标所在句的前一句开头，发 context.trim。"
  (ime-test-with-buffer "前"
    (ime-test-commit-word "今天" "jintian")
    (insert "。")
    (ime-test-commit-word "昨天" "zuotian")
    (insert "。")
    (ime-test-commit-word "我们" "women")
    (setq ime-test--sent nil)
    (ime--region-post-command)
    (should (equal (ime-test-region-text) "昨天。我们"))
    (let ((tr (car (ime-test-sent-of-type "context.trim"))))
      (should (= (alist-get 'chars tr) 3))
      (should (ime-test-hash-ok-p tr)))
    (setq ime-test--sent nil)
    (ime--region-post-command)
    (should-not (ime-test-sent-of-type "context.trim"))))

(ert-deftest ime-test-region-dropped-message ()
  "regionDropped 只清 chainId 匹配的标记（不回 drop），清完摘掉全局 hook。"
  (ime-test-with-buffer "前"
    (ime-test-commit-word "你好" "nihao")
    (should (memq #'ime--region-after-change (default-value 'after-change-functions)))
    (ime--dispatch '((type . "context.regionDropped") (chainId . "other") (reason . "hashMismatch")))
    (should ime--region)
    (ime--dispatch `((type . "context.regionDropped") (chainId . ,(ime--region-chain)) (reason . "hashMismatch")))
    (should-not ime--region)
    (should-not (ime-test-drops))
    (should-not (memq #'ime--region-after-change (default-value 'after-change-functions)))))

(ert-deftest ime-test-region-lifecycle-mode-and-major-mode ()
  "所属 buffer 关 ime-mode 或切 major mode → drop disabled；别的 buffer 关 ime-mode 不动区域。"
  (ime-test-with-buffer "前"
    (ime-test-commit-word "你好" "nihao")
    (with-temp-buffer (ime-mode 1) (ime-mode -1))
    (should ime--region)
    (ime-mode -1)
    (should (equal (ime-test-drops) '("disabled"))))
  (ime-test-with-buffer "前"
    (ime-test-commit-word "你好" "nihao")
    (fundamental-mode)
    (should (equal (ime-test-drops) '("disabled")))))

(ert-deftest ime-test-region-lifecycle-clone-and-base ()
  "在 clone 里开的区域：marker 绑 base，clone 里的修改照报；kill clone 时 base 开着 ime-mode
就改记所属为 base、不 drop，没开就 drop disabled；kill base → bufferKilled。"
  (ime-test-with-buffer "前"
    (let ((base (current-buffer))
          (clone (clone-indirect-buffer nil nil)))
      (with-current-buffer clone
        (ime-mode 1)
        (goto-char (point-max))
        (ime-test-commit-word "你好" "nihao")
        (should (eq (marker-buffer (plist-get ime--region :start)) base))
        (setq ime-test--sent nil)
        (insert "a"))
      (should (equal (ime-test-edits) '((2 0 "a"))))
      (kill-buffer clone)
      (should ime--region)
      (should (eq (plist-get ime--region :owner) base))
      (should-not (ime-test-drops))))
  (ime-test-with-buffer "前"
    (let ((clone (clone-indirect-buffer nil nil)))
      (ime-mode -1)
      (with-current-buffer clone
        (ime-mode 1)
        (goto-char (point-max))
        (ime-test-commit-word "你好" "nihao"))
      (kill-buffer clone)
      (should (equal (ime-test-drops) '("disabled")))))
  (let ((buf (generate-new-buffer " *ime-region-base*")))
    (ime-test-with-buffer "前"
      (with-current-buffer buf
        (insert "前")
        (ime-mode 1)
        (ime-test-commit-word "我们" "women"))
      (setq ime-test--sent nil)
      (kill-buffer buf)
      (should (equal (ime-test-drops) '("bufferKilled"))))))

(ert-deftest ime-test-region-composition-fields-and-place ()
  "整句模式：组合键带插入点区域状态；composition.commit 带插入前状态；
上屏插入成功后发 context.place（组合 id、插入偏移、插入后哈希），插入本身不报 edit。"
  (ime-test-with-comp "前"
    (let ((ime-sentence-mode nil)) (ime-test-commit-word "你好" "nihao"))
    (setq ime-test--sent nil)
    (ime-test-type "wo")
    (let ((k (car (ime-test-sent-of-type "composition.key"))))
      (should (= (alist-get 'regionOffset k) 2))
      (should (ime-test-hash-ok-p k)))
    (ime-test-state '(rawCode . "wo") '(preview . [((text . "我"))]))
    (ime--return)
    (let ((c (car (ime-test-sent-of-type "composition.commit"))))
      (should (= (alist-get 'regionOffset c) 2))
      (should (ime-test-hash-ok-p c)))
    (let ((id (car ime--comp-committing)))
      (ime--comp-on-committed `((type . "composition.committed") (seq . ,ime--seq)
                                (compositionId . ,id) (commitId . ,id) (text . "我")))
      (should (equal (ime-test-region-text) "你好我"))
      (let ((pl (car (ime-test-sent-of-type "context.place"))))
        (should (equal (alist-get 'commitId pl) id))
        (should (= (alist-get 'regionOffset pl) 2))
        (should-not (alist-get 'regionOpen pl))
        (should (ime-test-hash-ok-p pl))))
    (should-not (ime-test-sent-of-type "context.edit"))))

(ert-deftest ime-test-region-composition-insert-failed-no-place ()
  "整句上屏插不进正文：只发 commit.undo insertFailed，不发 context.place。"
  (ime-test-with-comp "前"
    (ime-test-type "wo")
    (ime-test-state '(rawCode . "wo") '(preview . [((text . "我"))]))
    (ime--return)
    (let ((id (car ime--comp-committing)) (inhibit-message t))
      (setq buffer-read-only t)
      (unwind-protect
          (ime--comp-on-committed `((type . "composition.committed") (seq . ,ime--seq)
                                    (compositionId . ,id) (commitId . ,id) (text . "我")))
        (setq buffer-read-only nil)))
    (should-not (ime-test-sent-of-type "context.place"))
    (should (equal (alist-get 'reason (car (ime-test-sent-of-type "commit.undo"))) "insertFailed"))))

(ert-deftest ime-test-region-not-negotiated ()
  "服务端没协商到 contextRegion：上屏不开区域、不带区域字段，query 照旧带 surroundingBefore。"
  (ime-test-with-buffer "前文"
    (let ((ime--region-supported nil))
      (ime-test-commit-word "你好" "nihao")
      (should-not ime--region)
      (should-not (alist-get 'regionOpen (car (ime-test-sent-of-type "commit"))))
      (ime-test-type "ni")
      (should (equal (alist-get 'surroundingBefore (ime-test-last-query)) "前文你好")))))
