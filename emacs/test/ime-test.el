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
       (let ((ime--authed t) (ime--input-ascii nil))
         (ime--reset)
         (insert ,text)
         (ime-mode 1)
         (unwind-protect (progn ,@body)
           (ime-mode -1))))))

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
    (setq ime--candidates (list '((word . "好") (pinyin . "hao"))))
    (ime-test-type ",")
    (should (equal (buffer-string) "你好，"))
    (should (equal ime--code ""))))

(ert-deftest ime-test-uppercase-commits-candidate ()
  "组合中按大写字母（不是后续字符）：上屏候选再输入该字母（同 pyim）。"
  (ime-test-with-buffer "你"
    (ime-test-type "hk")
    (setq ime--candidates (list '((word . "好") (pinyin . "hao"))))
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
    (setq ime--candidates (list '((word . "你好世界") (pinyin . "nihaoshijie"))))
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
    (setq ime--candidates (list '((word . "你好世界") (consumed . 8))))
    (ime--render)
    (ime-backward-syllable)
    (should (equal (substring-no-properties (ime-test-preview)) "你好世界"))
    (ime--handle-candidates `((type . "candidates") (seq . ,ime--seq) (code . "nihkui")
                              (items . [((word . "你好是") (consumed . 6))])))
    (should (equal (substring-no-properties (ime-test-preview)) "你好是"))
    (should-not ime--render-timer)))

(ert-deftest ime-test-preview-first-candidate-replaces-code ()
  "候选回来后显示首选替换编码，带下划线；buffer 内容不变。"
  (ime-test-with-buffer "你"
    (ime-test-type "hk")
    (setq ime--candidates (list '((word . "好") (pinyin . "hao") (consumed . 2))
                                '((word . "号") (pinyin . "hao") (consumed . 2))))
    (ime--render)
    (should (equal (substring-no-properties (ime-test-preview)) "好"))
    (should (eq (get-text-property 0 'face (ime-test-preview)) 'ime-preview-face))
    (should (equal (buffer-string) "你"))))

(ert-deftest ime-test-preview-follows-selection-and-rest ()
  "预览跟着高亮走；只覆盖前段的候选后面接剩余拼音。"
  (ime-test-with-buffer "你"
    (ime-test-type "nihkuiji")
    (setq ime--candidates (list '((word . "你好世界") (pinyin . "nihaoshijie") (consumed . 8))
                                '((word . "你好") (pinyin . "nihao") (consumed . 4) (rest . "shi'ji"))))
    (ime--render)
    (should (equal (substring-no-properties (ime-test-preview)) "你好世界"))
    (ime--move 1)
    (should (equal (substring-no-properties (ime-test-preview)) "你好shi'ji"))))

(ert-deftest ime-test-preview-cleared-after-commit ()
  (ime-test-with-buffer "你"
    (ime-test-type "hk")
    (setq ime--candidates (list '((word . "好") (pinyin . "hao"))))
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
  "不在组合中时 M-b/M-f 照常按词移动。"
  (ime-test-with-buffer "hello world"
    (ime-backward-syllable)
    (should (= (point) 7))
    (ime-forward-syllable)
    (should (= (point) 12))))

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
    (setq ime--candidates (list '((word . "你") (pinyin . "ni") (consumed . 2) (rest . "hao"))))
    (ime-test-type "1")
    ;; 选好的词先留在预览里（同 pyim），不插入正文
    (should (equal (buffer-string) "我"))
    (should (equal (mapcar (lambda (i) (alist-get 'word i)) ime--pending) '("你")))
    (should (equal ime--code "hkuiji"))
    (should (equal (ime--before) "hk"))
    (should (equal (alist-get 'code (ime-test-last-query)) "hk"))))

(ert-deftest ime-test-commit-then-next-word ()
  "光标前那段全部转换完、光标后还有：问服务端第一个词多长，光标只往后挪一个词。"
  (ime-test-with-buffer "我"
    (ime-test-type "nihkuijidajx")
    (dotimes (_ 4) (ime-backward-syllable))
    (should (equal (ime--before) "nihk"))
    (setq ime--candidates (list '((word . "你好") (pinyin . "nihao") (consumed . 4))))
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
    (setq ime--candidates (list '((word . "你") (pinyin . "ni") (consumed . 2))))
    (ime-test-type " ")
    (should (equal ime--code "hk"))
    (setq ime--candidates (list '((word . "好") (pinyin . "hao") (consumed . 2))))
    (ime-test-type " ")
    (should (equal (buffer-string) "我你好"))
    (should (equal ime--code ""))))

(ert-deftest ime-test-stale-reply-for-whole-code-ignored ()
  "光标移到中间后，整串的旧回包不能覆盖光标前那段的候选。"
  (ime-test-with-buffer "我"
    (ime-test-type "nihkuiji")
    (ime-backward-syllable)
    (ime--handle-candidates `((type . "candidates") (seq . ,ime--seq) (code . "nihkuiji")
                              (items . [((word . "你好世界"))])))
    (should-not ime--candidates)
    (ime--handle-candidates `((type . "candidates") (seq . ,ime--seq) (code . "nihkui")
                              (items . [((word . "你好是"))])))
    (should (equal (alist-get 'word (car ime--candidates)) "你好是"))))

(ert-deftest ime-test-next-word-old-server-fallback ()
  "旧服务端不回 firstWord 时，退回转换剩余整串，不卡住。"
  (ime-test-with-buffer "我"
    (ime-test-type "nihkuiji")
    (ime-backward-syllable) (ime-backward-syllable)
    (setq ime--candidates (list '((word . "你好") (pinyin . "nihao") (consumed . 4))))
    (ime-test-type " ")
    (ime--handle-candidates `((type . "candidates") (seq . ,ime--seq) (code . "uiji")
                              (items . [((word . "世界"))])))
    (should (equal (alist-get 'word (car ime--candidates)) "世界"))
    (should-not ime--awaiting-first-word)))

(ert-deftest ime-test-preview-only-before-cursor ()
  "光标在中间时，光标处预览只到光标为止（同 pyim）。"
  (ime-test-with-buffer "我"
    (ime-test-type "nihkuiji")
    (ime-backward-syllable) (ime-backward-syllable)
    (timer-event-handler ime--render-timer)
    (should (equal (substring-no-properties (ime-test-preview)) "nihk"))
    (setq ime--candidates (list '((word . "你好") (pinyin . "nihao") (consumed . 4))))
    (ime--render)
    (should (equal (substring-no-properties (ime-test-preview)) "你好"))))

;;; 已选结果（同 pyim outcome）

(defun ime-test-commits ()
  (mapcar (lambda (m) (alist-get 'word m))
          (seq-filter (lambda (m) (equal (alist-get 'type m) "commit")) (reverse ime-test--sent))))

(defun ime-test-select-first-part (code word consumed)
  "打 CODE，光标退到首个词后，选 WORD（消耗 CONSUMED 个键）。"
  (ime-test-type code)
  (while (> (ime--cursor-pos) consumed) (ime-backward-syllable))
  (setq ime--candidates (list `((word . ,word) (pinyin . "x") (consumed . ,consumed))))
  (ime-test-type " "))

(ert-deftest ime-test-pending-shown-underlined ()
  "已选好的词留在预览里、带下划线，后面接当前候选。"
  (ime-test-with-buffer "我"
    (ime-test-select-first-part "nihkuiji" "你好" 4)
    (should (equal (buffer-string) "我"))
    (setq ime--candidates (list '((word . "世界") (consumed . 4))))
    (ime--render)
    (let ((p (ime-test-preview)))
      (should (equal (substring-no-properties p) "你好世界"))
      (should (eq (get-text-property 0 'face p) 'ime-preview-face)))))

(ert-deftest ime-test-pending-inserted-and-learned-at-end ()
  "整串确认完才一次性插入，学习也在这时按顺序发出。"
  (ime-test-with-buffer "我"
    (ime-test-select-first-part "nihkuiji" "你好" 4)
    (should-not (ime-test-commits))
    (setq ime--candidates (list '((word . "世界") (pinyin . "shijie") (consumed . 4))))
    (ime-test-type " ")
    (should (equal (buffer-string) "我你好世界"))
    (should (equal (ime-test-commits) '("你好" "世界")))))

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
    (setq ime--candidates (list '((word . "世界") (pinyin . "shijie") (consumed . 4))))
    (ime-test-type ",")
    (should (equal (buffer-string) "我你好世界，"))))

(ert-deftest ime-test-pending-prev-context-in-query ()
  "已选未插入的最后一个词作为查询上下文发给服务端。"
  (ime-test-with-buffer "我"
    (ime-test-select-first-part "nihkuiji" "你好" 4)
    (ime--set-cursor nil) (setq ime--awaiting-first-word nil)
    (ime--refresh)
    (should (equal (alist-get 'word (alist-get 'prev (ime-test-last-query))) "你好"))))

;;; 光标颜色

(ert-deftest ime-test-cursor-color ()
  (ime-test-with-buffer "你好"
    (should (equal (ime--indicator-color) ime-cursor-color-chinese))
    (insert " abc")
    (should (equal (ime--indicator-color) ime-cursor-color-english))
    (let ((ime--authed nil))
      (erase-buffer) (insert "你好")
      (should (equal (ime--indicator-color) ime-cursor-color-english)))
    (ime-mode -1)
    (should (equal (ime--indicator-color) (ime--theme-cursor-color)))
    (ime-mode 1)))

(ert-deftest ime-test-indicator-hook-lifecycle ()
  "开启挂上 post-command-hook；所有 buffer 都关掉后摘掉。"
  (ime-test-with-buffer ""
    (should (memq #'ime--indicator post-command-hook)))
  (should-not (memq #'ime--indicator post-command-hook)))


;;; 整句模式键位对齐（微软拼音式，决断 #14）

(ert-deftest ime-test-sentence-return-commits-conversion ()
  "整句模式开：回车上屏整句转换结果，不上屏编码。"
  (ime-test-with-buffer "我"
    (let ((ime-sentence-mode t))
      (ime-test-type "nihkuiji")
      (setq ime--candidates
            (list '((word . "你好世界") (pinyin . "nihaoshijie") (consumed . 8)
                    (parts . [((word . "你好") (pinyin . "nihao"))
                              ((word . "世界") (pinyin . "shijie"))]))))
      (ime--return)
      (should (equal (buffer-string) "我你好世界"))
      (should (equal (ime-test-commits) '("你好" "世界"))))))

(ert-deftest ime-test-sentence-return-cursor-middle ()
  "整句模式开、光标不在末尾：回车查整串，候选回来整句上屏。"
  (ime-test-with-buffer "我"
    (let ((ime-sentence-mode t))
      (ime-test-type "nihkuiji")
      (ime-backward-syllable) (ime-backward-syllable)
      (ime--return)
      (should ime--pending-enter)
      (should (equal (alist-get 'code (ime-test-last-query)) "nihkuiji"))
      (ime--handle-candidates
       `((type . "candidates") (seq . ,ime--seq) (code . "nihkuiji")
         (items . [((word . "你好世界") (pinyin . "nihaoshijie") (consumed . 8))])))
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
    (let ((ime-sentence-mode t))
      (ime-test-type "nihkuiji")
      (setq ime--candidates (list '((word . "你好") (pinyin . "nihao") (consumed . 4) (rest . "uiji"))))
      (ime-test-type " ")
      (should (equal ime--code "uiji"))
      (should (equal (buffer-string) "我"))
      (setq ime--candidates (list '((word . "世界") (pinyin . "shijie") (consumed . 4))))
      (ime-test-type " ")
      (should (equal (buffer-string) "我你好世界")))))

(ert-deftest ime-test-sentence-c-g-layered ()
  "C-g 分层：候选选择中先退回组合，再按取消整句。"
  (ime-test-with-buffer "我"
    (let ((ime-sentence-mode t))
      (ime-test-type "nihk")
      (setq ime--candidates (list '((word . "你好") (consumed . 4))
                                  '((word . "你号") (consumed . 4))))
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
