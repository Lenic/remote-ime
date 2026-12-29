;;; ime-test.el --- ime.el 的单元测试（假连接，不需要服务端和 websocket 包）  -*- lexical-binding: t; -*-

;; 跑法（仓库根目录）：
;;   emacs -Q --batch -L clients/emacs -l clients/emacs/test/ime-test.el -f ert-run-tests-batch-and-exit
;;
;; 连接换成假的：记下客户端发的每条消息，测试里手动调回调来模拟服务端。
;; 按键不走 Emacs 的命令循环，直接调 `ime--seg-input'、`ime-self-insert' 这些函数；
;; 键位是否生效用 `key-binding' 查。

;;; Code:

(require 'ert)
(require 'cl-lib)
(require 'ime)

;;;; 假连接和假时间

(defvar ime-test--sent nil "客户端发出的消息（已解析），最新的在最后。")
(defvar ime-test--conn nil "假连接：plist :on-open :on-message :on-close :closed。")
(defvar ime-test--opens 0 "开过几次连接。")
(defvar ime-test--time 1000.0)

(defun ime-test--open (_url on-open on-message on-close)
  (setq ime-test--opens (1+ ime-test--opens))
  (setq ime-test--conn (list :on-open on-open :on-message on-message :on-close on-close)))

(defun ime-test--send (_conn text)
  (setq ime-test--sent (append ime-test--sent (list (ime--decode text)))))

(defun ime-test--close (conn)
  (plist-put conn :closed t))

(defconst ime-test--config
  '((autoSpace . t) (doubleCancelMs . 500) (contextChars . 5) (separator . "·")
    (heartbeatMs . 5000) (heartbeatMisses . 2) (keyTimeoutMs . 1000) (englishKey . "`")
    (keymap . ((right . ["C-f" "<right>"]) (left . ["C-b" "<left>"]) (wordRight . ["M-f"]) (wordLeft . ["M-b"]) (start . ["C-a"]) (end . ["C-e"])
               (candNext . ["C-n" "<down>"]) (candPrev . ["C-p" "<up>"])
               (pageNext . ["M-n" "<next>"]) (pagePrev . ["M-p" "<prior>"])
               (space . ["SPC"]) (accept . ["TAB"]) (deleteLeft . ["DEL"]) (deleteRight . ["C-d"])
               (deleteWordRight . ["M-d"]) (deleteToEnd . ["C-k"]) (deleteWord . ["M-S-d"])
               (undoLock . ["C-g" "<escape>"]) (commit . ["RET"]) (toggleLang . ["M-j"])
               (paste . ["C-v" "C-y" "M-v"]))))
  "服务端下发的配置（hello.ok 里的样子；contextChars 故意设小）。")

(defun ime-test--server (obj)
  "服务端发来一条消息。"
  (funcall (plist-get ime-test--conn :on-message) ime-test--conn
           (json-serialize obj :null-object :null :false-object :false)))

(defun ime-test--last () (car (last ime-test--sent)))

(defun ime-test--last-seq () (alist-get 'seq (ime-test--last)))

(defun ime-test--types () (mapcar (lambda (m) (alist-get 'type m)) ime-test--sent))

(defmacro ime-test--with (&rest body)
  "在干净的状态下、开着 ime-mode 的临时 buffer 里跑 BODY。"
  (declare (indent 0))
  `(let ((ime-transport (list :open #'ime-test--open :send #'ime-test--send :close #'ime-test--close))
         (ime-now-function (lambda () ime-test--time))
         (ime-password "pw")
         ;; 默认按“光标处是中文”测，中英自动判断单独测
         (ime-chinese-context-function (lambda () t))
         (ime-test--sent nil) (ime-test--conn nil) (ime-test--opens 0) (ime-test--time 1000.0))
     (setq ime--link 'offline ime--conn nil ime--want-connection nil ime--config nil
           ime--seg nil ime--pending nil ime--queue nil ime--resuming nil ime--lang 'zh
           ime--seq 0 ime--last-undo-lock nil ime--session-password nil ime--reconnect-attempt 0
           ime--undo-watch nil ime--zh-here nil
           ime--last-key nil ime--shown-candidates nil)
     (ime--rebuild-seg-map)
     (unwind-protect
         (with-temp-buffer
           (ime-mode 1)
           ,@body)
       (ime--cancel-reconnect)
         (ime--drop-conn)
       (setq ime--want-connection nil ime--seg nil ime--link 'offline))))

(defun ime-test--login ()
  "连接打开、服务端回 hello.ok。"
  (funcall (plist-get ime-test--conn :on-open) ime-test--conn)
  (ime-test--server `((type . "hello.ok") (seq . ,(ime-test--last-seq)) (version . 2)
                      (server . ((name . "remote-ime") (version . "0.2.0")))
                      (config . ,ime-test--config))))

(defun ime-test--state (&rest fields)
  "回在等的请求一份段状态。FIELDS 是 state 里的字段。"
  (ime-test--server `((type . "seg.state") (seq . ,(ime-test--last-seq))
                      (segId . ,(plist-get ime--seg :id))
                      (state . ((units . ,(vconcat (or (alist-get 'units fields) [])))
                                (cursor . ,(or (alist-get 'cursor fields) 0))
                                (lang . ,(or (alist-get 'lang fields) "zh"))
                                (candidates . ,(or (alist-get 'candidates fields) :null))
                                ,@(when (alist-get 'leader fields) `((leader . ,(alist-get 'leader fields))))
                                ,@(when (alist-get 'picking fields) '((picking . t)))
                                ,@(when (alist-get 'changes fields) `((changes . ,(alist-get 'changes fields))))
                                (text . ,(or (alist-get 'text fields) "")))))))

(defun ime-test--hz (text keys &rest more)
  `((kind . "hanzi") (text . ,text) (keys . ,keys) ,@more))

(defun ime-test--type (ch)
  "没有段时打一个字符。"
  (let ((last-command-event ch))
    (cl-letf (((symbol-function 'this-command-keys-vector) (lambda () (vector ch))))
      (ime-self-insert))))

(defun ime-test--key (desc)
  "段里按一个键，DESC 用 kbd 写法。"
  (let ((v (key-parse desc)))
    (ime--seg-input (ime--keys-event v))))

;;;; 连接和登录

(ert-deftest ime-test-hello ()
  (ime-test--with
    (should (= ime-test--opens 1))
    (should (eq ime--link 'connecting))
    (funcall (plist-get ime-test--conn :on-open) ime-test--conn)
    (let ((hello (ime-test--last)))
      (should (equal (alist-get 'type hello) "hello"))
      (should (equal (alist-get 'version hello) 2))
      (should (equal (alist-get 'name (alist-get 'client hello)) "emacs"))
      (should (equal (alist-get 'password hello) "pw")))
    (ime-test--server `((type . "hello.ok") (seq . 1) (version . 2) (config . ,ime-test--config)))
    (should (eq ime--link 'online))
    (should (timerp ime--heartbeat-timer))
    (should (equal (ime--conf 'contextChars) 5))))

(ert-deftest ime-test-bad-password-stops-reconnecting ()
  (ime-test--with
    (setq ime-password nil ime--session-password "wrong")
    (ime-connect)
    (funcall (plist-get ime-test--conn :on-open) ime-test--conn)
    (ime-test--server '((type . "hello.err") (code . "bad_password") (message . "密码不对")))
    (should (eq ime--link 'offline))
    (should-not ime--want-connection)
    (should-not ime--session-password)
    (should-not (timerp ime--reconnect-timer))))

(ert-deftest ime-test-heartbeat-misses-go-offline ()
  (ime-test--with
    (ime-test--login)
    (ime--heartbeat)
    (should (equal (alist-get 'type (ime-test--last)) "ping"))
    (ime-test--server `((type . "pong") (seq . ,(ime-test--last-seq))))
    (ime--heartbeat)
    (ime--heartbeat)                    ; 第 1 次没回
    (should (eq ime--link 'online))
    (ime--heartbeat)                    ; 第 2 次没回：断开
    (should (eq ime--link 'offline))
    (should (timerp ime--reconnect-timer))))

;;;; 段的输入和上屏

(ert-deftest ime-test-letter-starts-segment-with-context ()
  (ime-test--with
    (ime-test--login)
    (insert "abc我喜欢你")
    (ime-test--type ?w)
    (let ((start (ime-test--last)))
      (should (equal (alist-get 'type start) "seg.start"))
      (should (equal (alist-get 'keys start) "w"))
      ;; contextChars 是 5：最多 5 个字
      (should (equal (alist-get 'context start) "c我喜欢你"))
      (should (equal (alist-get 'segId start) (plist-get ime--seg :id))))
    (should ime--seg-here)))

(ert-deftest ime-test-english-key-starts-english-segment ()
  (ime-test--with
    (ime-test--login)
    (ime-test--type ?`)
    (should (equal (alist-get 'lang (ime-test--last)) "en"))
    (should-not (alist-get 'keys (ime-test--last)))))

(ert-deftest ime-test-english-mode-and-offline-type-normally ()
  (ime-test--with
    (ime-test--login)
    (setq ime--lang 'en)
    (ime-test--type ?w)
    (should-not ime--seg)
    (should (equal (buffer-string) "w"))
    (setq ime--lang 'zh)
    (ime--go-offline nil)
    (ime-test--type ?o)
    (should-not ime--seg)
    (should (equal (buffer-string) "wo"))))

(ert-deftest ime-test-one-request-at-a-time ()
  (ime-test--with
    (ime-test--login)
    (ime-test--type ?w)
    (ime-test--key "o")
    (ime-test--key "x")
    ;; seg.start 还没回：后面两个键排着
    (should (equal (car (last (ime-test--types))) "seg.start"))
    (ime-test--state '(units . [((kind . "pending") (text . "w"))]) '(cursor . 1))
    (should (equal (alist-get 'key (ime-test--last)) "o"))
    (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1))
    (should (equal (alist-get 'key (ime-test--last)) "x"))
    ;; 过期的回复（seq 不对）丢掉
    (ime-test--server `((type . "seg.state") (seq . 1) (segId . ,(plist-get ime--seg :id))
                        (state . ((units . []) (cursor . 0) (lang . "zh") (text . "")))))
    (should (equal (alist-get 'text (plist-get ime--seg :state)) ""))))

(ert-deftest ime-test-commit-inserts-text ()
  (ime-test--with
    (ime-test--login)
    (insert "前文")
    (save-excursion (insert "后文"))
    (ime-test--type ?w)
    (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1) '(text . "我"))
    (ime-test--key "RET")
    (should (equal (alist-get 'op (ime-test--last)) "commit"))
    (ime-test--server `((type . "seg.committed") (seq . ,(ime-test--last-seq))
                        (segId . ,(plist-get ime--seg :id)) (text . "我")))
    (should-not ime--seg)
    (should-not ime--seg-here)
    (should (equal (buffer-string) "前文我后文"))
    (should (= (point) 4))
    (should-not (overlayp ime--overlay))))

(ert-deftest ime-test-cancelled-ends-segment ()
  (ime-test--with
    (ime-test--login)
    (ime-test--type ?w)
    (ime-test--server `((type . "seg.cancelled") (seq . ,(ime-test--last-seq)) (segId . ,(plist-get ime--seg :id))))
    (should-not ime--seg)
    (should (equal (buffer-string) ""))))

;;;; 显示

(defun ime-test--draw (cursor &rest units)
  "UNITS 是 (文字 LOCK-ID SEP)，返回 (画出来的文字 . 光标在第几个字)，光标在段尾时是 nil。"
  (let ((s (ime--segment-string
            `((cursor . ,cursor)
              (units . ,(mapcar (lambda (u) `((kind . "hanzi") (text . ,(nth 0 u))
                                              ,@(when (nth 1 u) `((lockId . ,(nth 1 u))))
                                              ,@(when (nth 2 u) '((sep . t)))))
                                units))))))
    (cons (substring-no-properties s) (text-property-any 0 (length s) 'cursor 1 s))))

(ert-deftest ime-test-lock-marks ()
  "锁定的词用一对符号括起来，画法和 macOS 的内嵌显示一样。"
  (let ((ime--config '((separator . "·") (lockMarks "<" ">"))))
    ;; 没锁定的只有分隔符
    (should (equal (ime-test--draw 1 '("我") '("喜" nil t) '("欢")) '("我·喜欢" . 2)))
    ;; 词在段尾：右符号照样画，挨着符号的分隔符不画
    (should (equal (ime-test--draw 3 '("我") '("喜" 1 t) '("欢" 1)) '("我<喜欢>")))
    ;; 光标在锁定的词前面：画在左符号上
    (should (equal (ime-test--draw 1 '("我") '("喜" 1 t) '("欢" 1)) '("我<喜欢>" . 1)))
    ;; 光标在锁定的词中间
    (should (equal (ime-test--draw 2 '("我") '("喜" 1 t) '("欢" 1)) '("我<喜欢>" . 3)))
    ;; 光标在锁定的词后面：画在右符号的右边
    (should (equal (ime-test--draw 2 '("喜" 1) '("欢" 1) '("你" nil t)) '("<喜欢>你" . 4)))
    ;; 两个锁定的词挨着，各括各的
    (should (equal (ime-test--draw 1 '("我" 2) '("你" 1 t)) '("<我><你>" . 3)))
    ;; 上屏的文字不带符号由服务端的 text 决定，这里只管画
    (should (equal (ime-test--draw 0) '("")))))

(ert-deftest ime-test-lock-marks-default ()
  "旧的服务端没有 lockMarks 时用默认的一对。"
  (let ((ime--config '((separator . "·"))))
    (should (equal (car (ime-test--draw 1 '("我" 1))) "‹我›"))))

(ert-deftest ime-test-overlay-display ()
  (ime-test--with
    (ime-test--login)
    (ime-test--type ?v)
    (ime-test--state `(units . [,(ime-test--hz "张" "vh" '(lockId . 1) '(lockStart . t))
                                ,(ime-test--hz "三" "sj" '(lockId . 1))
                                ,(ime-test--hz "风" "fg" '(sep . t))
                                ((kind . "pending") (text . "t"))])
                     '(cursor . 2) '(text . "张三风t"))
    (let ((s (overlay-get ime--overlay 'before-string)))
      (should (equal (substring-no-properties s) "‹张三›风t"))
      (dotimes (i 4) (should (eq (get-text-property i 'face s) 'ime-segment-locked-face)))
      (should (eq (get-text-property 4 'face s) 'ime-segment-face))
      ;; 光标在“风”前面：画在右符号右边，也就是“风”上
      (should (equal (get-text-property 4 'cursor s) 1))
      (should-not (get-text-property 3 'cursor s))
      (should-not (get-text-property 5 'cursor s)))
    (should (= (overlay-start ime--overlay) (point)))))

(ert-deftest ime-test-cursor-at-end-has-no-cursor-property ()
  (ime-test--with
    (ime-test--login)
    (ime-test--type ?w)
    (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1))
    (let ((s (overlay-get ime--overlay 'before-string)))
      (should-not (text-property-any 0 (length s) 'cursor 1 s)))))

(ert-deftest ime-test-leader-shown-until-second-char ()
  "反引号开的英文段：段里还没有内容时画引导符，打了第二个字符就不画，断线时回车也不会上屏。"
  (ime-test--with
    (ime-test--login)
    (ime-test--type ?`)
    (ime-test--state '(lang . "en") '(leader . "`"))
    (should (equal (substring-no-properties (overlay-get ime--overlay 'before-string)) "`"))
    (ime-test--key "a")
    (ime-test--state '(units . [((kind . "en") (text . "a"))]) '(cursor . 1) '(lang . "en") '(text . "a"))
    (should (equal (substring-no-properties (overlay-get ime--overlay 'before-string)) "a")))
  (ime-test--with
    (ime-test--login)
    (ime-test--type ?`)
    (ime-test--state '(lang . "en") '(leader . "`"))
    (ime--go-offline nil)
    (ime-test--key "RET")
    (should-not ime--seg)
    (should (equal (buffer-string) ""))))

(ert-deftest ime-test-space-switches-cursor-color ()
  "段尾空格以后这一段是英文：光标变蓝，段上屏后回到绿。"
  (ime-test--with
    (ime-test--login)
    (ime-test--type ?w)
    (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1) '(text . "我"))
    (should (equal (ime--indicator-color) ime-cursor-color-chinese))
    (ime-test--key "SPC")
    (should (equal (alist-get 'op (ime-test--last)) "space"))
    (ime-test--state `(units . [,(ime-test--hz "我" "wo") ((kind . "en") (text . " "))])
                     '(cursor . 2) '(lang . "en") '(text . "我 "))
    (should (equal (ime--indicator-color) ime-cursor-color-english))
    (ime-test--key "RET")
    (ime-test--server `((type . "seg.committed") (seq . ,(ime-test--last-seq))
                        (segId . ,(plist-get ime--seg :id)) (text . "我 ")))
    (should (equal (buffer-string) "我 "))
    (should (equal (ime--indicator-color) ime-cursor-color-chinese))))

;;;; 段内按键

(ert-deftest ime-test-keymap-ops ()
  (ime-test--with
    (ime-test--login)
    (ime-test--type ?w)
    (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1))
    (dolist (case '(("C-f" . "right") ("<right>" . "right") ("C-b" . "left") ("<left>" . "left")
                    ("M-f" . "wordRight") ("M-b" . "wordLeft") ("C-a" . "start") ("C-e" . "end")
                    ("M-d" . "deleteWordRight") ("C-k" . "deleteToEnd") ("C-n" . "candNext") ("<up>" . "candPrev") ("M-n" . "pageNext")
                    ("<prior>" . "pagePrev") ("SPC" . "space") ("DEL" . "deleteLeft")
                    ("<backspace>" . "deleteLeft") ("C-d" . "deleteRight") ("M-S-d" . "deleteWord")
                    ("M-D" . "deleteWord") ("<return>" . "commit") ("RET" . "commit")
                    ("M-j" . "toggleLang")
                    ;; 图形界面里是 <tab>，终端里就是 C-i
                    ("TAB" . "accept") ("<tab>" . "accept") ("C-i" . "accept")))
      (ime-test--key (car case))
      (should (equal (alist-get 'op (ime-test--last)) (cdr case)))
      (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1)))
    ;; 终端里的 Meta：ESC f
    (ime--seg-input (ime--keys-event (vector ?\e ?f)))
    (should (equal (alist-get 'op (ime-test--last)) "wordRight"))))

(ert-deftest ime-test-printable-keys-and-blocked-keys ()
  (ime-test--with
    (ime-test--login)
    (ime-test--type ?w)
    (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1))
    (ime-test--key "3")
    (should (equal (alist-get 'key (ime-test--last)) "3"))
    (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1))
    (ime-test--key ",")
    (should (equal (alist-get 'key (ime-test--last)) ","))
    (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1))
    (let ((n (length ime-test--sent)))
      (ime-test--key "<backtab>")
      (ime-test--key "C-x")
      (ime-test--key "M-x")
      (should (= (length ime-test--sent) n)))))

(ert-deftest ime-test-double-c-g-cancels ()
  (ime-test--with
    (ime-test--login)
    (ime-test--type ?w)
    (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1))
    (ime-test--key "C-g")
    (should (equal (alist-get 'op (ime-test--last)) "undoLock"))
    (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1))
    (setq ime-test--time (+ ime-test--time 0.3))
    (ime-test--key "C-g")
    (should (equal (alist-get 'op (ime-test--last)) "cancel"))
    (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1))
    ;; 隔得久：两次都是 undoLock
    (setq ime-test--time (+ ime-test--time 5))
    (ime-test--key "<escape>")
    (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1))
    (setq ime-test--time (+ ime-test--time 0.8))
    (ime-test--key "C-g")
    (should (equal (alist-get 'op (ime-test--last)) "undoLock"))))

;; 英文候选：第一下 C-g 取消高亮，第二下收起候选，都不算“连按两次”
(ert-deftest ime-test-c-g-on-english-candidates-does-not-count ()
  (ime-test--with
    (ime-test--login)
    (ime-test--type ?`)
    (let* ((unit '(units . [((kind . "en") (text . "g"))]))
           (bar (lambda (hl) `(candidates . ((items . [((text . "GitHub") (kind . "en"))])
                                             (page . 0) (pages . 1) (highlight . ,hl) (dismiss . t)))))
           (press (lambda () (ime-test--key "C-g") (alist-get 'op (ime-test--last)))))
      (ime-test--state unit '(cursor . 1) '(lang . "en") (funcall bar 0))
      (should (string-search "1.GitHub" ime--shown-candidates))
      (should (equal (funcall press) "undoLock"))
      (ime-test--state unit '(cursor . 1) '(lang . "en") (funcall bar -1))
      ;; 没有高亮
      (should-not (cl-loop for i below (length ime--shown-candidates)
                           thereis (eq (get-text-property i 'face ime--shown-candidates) 'ime-candidate-highlight-face)))
      (should (equal (funcall press) "undoLock"))
      (ime-test--state unit '(cursor . 1) '(lang . "en"))
      ;; 候选收起了，从这里开始才数
      (should (equal (funcall press) "undoLock"))
      (ime-test--state unit '(cursor . 1) '(lang . "en"))
      (should (equal (funcall press) "cancel")))))

(ert-deftest ime-test-seg-map-bindings ()
  (ime-test--with
    (ime-test--login)
    (should-not (eq (key-binding (kbd "M-f")) 'ime-seg-key))
    (ime-test--type ?w)
    (dolist (k '("M-f" "C-g" "DEL" "RET" "a" "1" "SPC" "M-S-d" "M-D" "<backspace>" "<return>" "<left>" "<escape>"))
      (should (eq (key-binding (key-parse k)) 'ime-seg-key)))
    ;; 别的键落到默认绑定：不起作用
    (should (eq (key-binding (kbd "C-x") t) 'ime-seg-other))))

(ert-deftest ime-test-config-push-rebuilds-keymap ()
  (ime-test--with
    (ime-test--login)
    (let ((config (copy-tree ime-test--config)))
      (setf (alist-get 'commit (alist-get 'keymap config)) ["C-j"])
      (ime-test--server `((type . "config") (config . ,config))))
    (ime-test--type ?w)
    (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1))
    (should (eq (key-binding (kbd "C-j")) 'ime-seg-key))
    (ime-test--key "C-j")
    (should (equal (alist-get 'op (ime-test--last)) "commit"))))

(ert-deftest ime-test-config-push-restarts-heartbeat ()
  "在设置页改了心跳间隔：马上按新的间隔计时，不用重新连接。"
  (ime-test--with
    (ime-test--login)
    (let ((timer ime--heartbeat-timer)
          (config (copy-tree ime-test--config)))
      (setf (alist-get 'separator config) "/")
      (ime-test--server `((type . "config") (config . ,config)))
      (should (eq ime--heartbeat-timer timer)) ; 改别的不动心跳
      (setf (alist-get 'heartbeatMs config) 20000)
      (ime-test--server `((type . "config") (config . ,config)))
      (should-not (eq ime--heartbeat-timer timer))
      (should (= (timer--repeat-delay ime--heartbeat-timer) 20.0)))))

(ert-deftest ime-test-open-settings ()
  (let (opened)
    (cl-letf (((symbol-function 'browse-url) (lambda (url &rest _) (setq opened url))))
      (let ((ime-server-url "ws://127.0.0.1:17321"))
        (ime-open-settings)
        (should (equal opened "http://127.0.0.1:17321/web/settings.html")))
      (let ((ime-server-url "wss://host:9/x?y=1"))
        (ime-open-settings)
        (should (equal opened "https://host:9/web/settings.html")))
      (let ((ime-server-url "http://host"))
        (should-error (ime-open-settings) :type 'user-error)))))

;;;; 断线

(ert-deftest ime-test-offline-enter-commits-copy ()
  (ime-test--with
    (ime-test--login)
    (ime-test--type ?w)
    (ime-test--state `(units . [,(ime-test--hz "我" "wo") ((kind . "pending") (text . "x"))])
                     '(cursor . 2) '(text . "我x"))
    (funcall (plist-get ime-test--conn :on-close) ime-test--conn)
    (should (eq ime--link 'offline))
    (should ime--seg)
    (let ((n (length ime-test--sent)))
      (ime-test--key "a")
      (ime-test--key "M-f")
      (should (= (length ime-test--sent) n)))
    (ime-test--key "RET")
    (should-not ime--seg)
    (should (equal (buffer-string) "我x"))))

(ert-deftest ime-test-offline-single-c-g-drops ()
  (ime-test--with
    (ime-test--login)
    (ime-test--type ?w)
    (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1) '(text . "我"))
    (ime--go-offline nil)
    (ime-test--key "C-g")
    (should-not ime--seg)
    (should (equal (buffer-string) ""))))

(ert-deftest ime-test-key-timeout-goes-offline ()
  (ime-test--with
    (ime-test--login)
    (ime-test--type ?w)
    (should (timerp ime--key-timer))
    (funcall (timer--function ime--key-timer))
    (should (eq ime--link 'offline))
    (should ime--seg)))

(ert-deftest ime-test-reconnect-resumes-segment ()
  (ime-test--with
    (ime-test--login)
    (insert "上文")
    (ime-test--type ?v)
    (ime-test--state `(units . [,(ime-test--hz "张" "vh" '(lockId . 1) '(lockStart . t) '(edited . t))
                                ,(ime-test--hz "三" "sj")])
                     '(cursor . 1) '(text . "张三") '(picking . t))
    (funcall (plist-get ime-test--conn :on-close) ime-test--conn)
    (should (timerp ime--reconnect-timer))
    ;; 重连
    (ime--cancel-reconnect)
    (ime--open)
    (should (= ime-test--opens 2))
    (ime-test--login)
    (let ((r (ime-test--last)))
      (should (equal (alist-get 'type r) "seg.resume"))
      (should (equal (alist-get 'segId r) (plist-get ime--seg :id)))
      (should (equal (alist-get 'cursor r) 1))
      (should (equal (alist-get 'context r) "上文"))
      (should (eq (alist-get 'picking r) t))
      (let ((u0 (car (alist-get 'units r))))
        (should (equal (alist-get 'keys u0) "vh"))
        (should (equal (alist-get 'lockId u0) 1))
        (should (eq (alist-get 'edited u0) t))
        (should-not (assq 'lockStart u0))))
    ;; 重建好之前按的键先排着
    (ime-test--key "M-f")
    (should (equal (alist-get 'type (ime-test--last)) "seg.resume"))
    (ime-test--state `(units . [,(ime-test--hz "张" "vh" '(lockId . 1)) ,(ime-test--hz "三" "sj")]) '(cursor . 1))
    (should (equal (alist-get 'op (ime-test--last)) "wordRight"))))

(ert-deftest ime-test-no-segment-error-resumes-once ()
  (ime-test--with
    (ime-test--login)
    (ime-test--type ?w)
    (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1) '(text . "我"))
    (ime-test--key "o")
    (ime-test--server `((type . "error") (seq . ,(ime-test--last-seq)) (segId . ,(plist-get ime--seg :id))
                        (code . "no_segment") (message . "没有这一段")))
    (should (equal (alist-get 'type (ime-test--last)) "seg.resume"))
    ;; 重建也失败：按显示的文字上屏
    (ime-test--server `((type . "error") (seq . ,(ime-test--last-seq)) (segId . ,(plist-get ime--seg :id))
                        (code . "bad_resume") (message . "副本不合法")))
    (should-not ime--seg)
    (should (equal (buffer-string) "我"))))

(ert-deftest ime-test-turning-mode-off-cancels-on-server ()
  (ime-test--with
    (ime-test--login)
    (ime-test--type ?w)
    (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1))
    (ime-mode -1)
    (should (equal (alist-get 'op (ime-test--last)) "cancel"))
    (should-not ime--seg)))

(ert-deftest ime-test-command-loop ()
  "按键走 Emacs 真的命令循环：段内的键位生效，没列出的键（含 C-x 这类前缀键）不起作用。"
  (ime-test--with
    (switch-to-buffer (current-buffer))
    (ime-test--login)
    (execute-kbd-macro "w")
    (should (equal (alist-get 'type (ime-test--last)) "seg.start"))
    (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1))
    (dolist (case '(("M-f" . "wordRight") ("<backspace>" . "deleteLeft") ("M-D" . "deleteWord")
                    ("C-g" . "undoLock") ("<return>" . "commit") ("C-x" . nil) ("M-x" . nil)
                    ("TAB" . "accept") ("<tab>" . "accept") ("<backtab>" . nil) ("<f5>" . nil)))
      (let ((n (length ime-test--sent)))
        (setq ime-test--time (+ ime-test--time 10))
        (execute-kbd-macro (kbd (car case)))
        (if (cdr case)
            (progn
              (should (equal (alist-get 'op (ime-test--last)) (cdr case)))
              (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1)))
          (should (= (length ime-test--sent) n)))))
    ;; 连按两次 C-g 取消；段结束后键位回到原样
    (setq ime-test--time (+ ime-test--time 10))
    (execute-kbd-macro (kbd "C-g"))
    (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1))
    (execute-kbd-macro (kbd "C-g"))
    (should (equal (alist-get 'op (ime-test--last)) "cancel"))
    (ime-test--server `((type . "seg.cancelled") (seq . ,(ime-test--last-seq)) (segId . ,(plist-get ime--seg :id))))
    (should-not ime--seg-here)
    (should (eq (key-binding (kbd "M-f")) 'forward-word))
    (execute-kbd-macro (kbd "SPC"))
    (should (equal (buffer-string) " "))))

;;;; minibuffer 里的候选

(defvar ime-test--echo nil "假的 echo area（batch 模式下 `current-message' 总是 nil）。")

(defmacro ime-test--with-echo (&rest body)
  "把 `message' 和 `current-message' 换成假的 echo area 再跑 BODY。"
  (declare (indent 0))
  `(let ((ime-test--echo nil))
     (cl-letf (((symbol-function 'message)
                (lambda (fmt &rest args) (setq ime-test--echo (and fmt (apply #'format fmt args)))))
               ((symbol-function 'current-message) (lambda () ime-test--echo)))
       ,@body)))

(defun ime-test--state-with-bar (cursor bar)
  (ime-test--server `((type . "seg.state") (seq . ,(ime-test--last-seq))
                      (segId . ,(plist-get ime--seg :id))
                      (state . ((units . [,(ime-test--hz "我" "wo") ,(ime-test--hz "喜" "xi" '(sep . t))
                                          ,(ime-test--hz "欢" "hr")])
                                (cursor . ,cursor) (lang . "zh")
                                (candidates . ,(or bar :null))
                                (text . "我喜欢"))))))

(defconst ime-test--bar
  '((items . [((text . "喜欢") (kind . "longest")) ((text . "西环") (kind . "word"))
              ((text . "喜") (kind . "char")) ((text . "西") (kind . "char"))])
    (page . 0) (pages . 2) (highlight . 1)))

(ert-deftest ime-test-candidates-string ()
  (let ((ime--config ime-test--config))
    (let ((s (ime--candidates-string `((units . (,(ime-test--hz "我" "wo") ,(ime-test--hz "喜" "xi") ,(ime-test--hz "欢" "hr")))
                                       (cursor . 1) (candidates . ,ime-test--bar)))))
      (should (equal (substring-no-properties s) "1.喜欢 2.西环 3.喜 4.西  1/2"))
      ;; 高亮的是第 2 个
      (let ((i (string-search "2.西环" s)))
        (should (eq (get-text-property i 'face s) 'ime-candidate-highlight-face))
        (should-not (get-text-property (string-search "1.喜欢" s) 'face s))))
    (should-not (ime--candidates-string '((units) (cursor . 0) (candidates))))))

(ert-deftest ime-test-candidates-vertical ()
  (let ((ime--config (cons '(barOrientation . "vertical") ime-test--config)))
    (should (equal (substring-no-properties
                    (ime--candidates-string `((units . (,(ime-test--hz "我" "wo"))) (cursor . 0)
                                              (candidates . ,ime-test--bar))))
                   "1.喜欢\n2.西环\n3.喜\n4.西\n1/2"))))

(ert-deftest ime-test-candidates-shown-and-hidden ()
  (ime-test--with-echo
  (ime-test--with
    (ime-test--login)
    (ime-test--type ?w)
    (ime-test--state-with-bar 3 nil)
    (should-not ime--shown-candidates)
    ;; 光标左移：服务端给候选，显示出来
    (ime-test--key "M-b")
    (ime-test--state-with-bar 1 ime-test--bar)
    (should (equal (substring-no-properties (current-message))
                   "1.喜欢 2.西环 3.喜 4.西  1/2"))
    ;; 按键清掉 echo area 后，命令结束时画回来
    (message nil)
    (ime--post-command)
    (should (string-prefix-p "1.喜欢" (current-message)))
    ;; 回到段尾：候选消失
    (ime-test--key "C-e")
    (ime-test--state-with-bar 3 nil)
    (should-not (current-message))
    (should-not ime--shown-candidates))))

(ert-deftest ime-test-hiding-candidates-keeps-other-messages ()
  (ime-test--with-echo
  (ime-test--with
    (ime-test--login)
    (ime-test--type ?w)
    (ime-test--state-with-bar 1 ime-test--bar)
    (message "别人的消息")
    (ime-test--key "C-e")
    (ime-test--state-with-bar 3 nil)
    (should (equal (current-message) "别人的消息")))))

;; 边打边出的候选马上显示；紧接着上一个键按的数字还是数字（需求 5.3、第 6 节）

(defconst ime-test--tail-bar
  '((items . [((text . "西环") (kind . "word")) ((text . "换") (kind . "char"))])
    (page . 0) (pages . 1) (highlight . -1)))

(defmacro ime-test--with-typed (&rest body)
  "打出“我喜欢”、服务端给了边打边出的候选以后，跑 BODY。"
  (declare (indent 0))
  `(ime-test--with-echo
     (ime-test--with
       (ime-test--login)
       (ime-test--type ?w)
       (ime-test--state-with-bar 3 ime-test--tail-bar)
       ,@body)))

(defun ime-test--unseen () (alist-get 'unseen (ime-test--last)))

(ert-deftest ime-test-typed-candidates-show-at-once ()
  (ime-test--with-typed
    (should (string-search "1.西环 2.换" ime--shown-candidates))
    ;; Tab 不用等
    (ime-test--key "TAB")
    (should (equal (alist-get 'op (ime-test--last)) "accept"))
    (should-not (ime-test--unseen))))

(defun ime-test--with-changes (changes &optional bar)
  "段是“时间”，可能转错的词是 CHANGES，候选是 BAR。"
  (ime-test--state `(units . [,(ime-test--hz "时" "ui") ,(ime-test--hz "间" "jm")]) '(cursor . 2) '(text . "时间")
                   `(candidates . ,(or bar :null)) (when changes `(changes . ,changes))))

(defconst ime-test--changes
  [((digit . 6) (text . "时间→事件")) ((digit . 7) (text . "及是→几十")) ((digit . 8) (text . "间→见"))])

(defun ime-test--message () (and (current-message) (substring-no-properties (current-message))))

(ert-deftest ime-test-changes-shown ()
  "可能转错的词画在候选后面，用竖线隔开，前面写数字，改上去了的画下划线；没有候选时只画它们；竖排时一行一个。"
  (ime-test--with-echo
    (ime-test--with
      (ime-test--login)
      (ime-test--type ?u)
      (ime-test--with-changes [((digit . 6) (text . "时间→事件") (applied . t)) ((digit . 7) (text . "及是→几十"))]
                              ime-test--tail-bar)
      (should (string-suffix-p "  │ 6.时间→事件 7.及是→几十" (ime-test--message)))
      (should (string-prefix-p "1.西环 2.换" (ime-test--message)))
      (let ((s (current-message)))
        (should (eq (get-text-property (string-search "时间→" s) 'face s) 'ime-candidate-applied-face))
        (should-not (get-text-property (string-search "及是→" s) 'face s)))
      ;; 字没变，只是改回来了：echo area 里的也要跟着重画
      (ime--request '((type . "seg.key") (segId . "x") (key . "6")))
      (ime-test--with-changes [((digit . 6) (text . "时间→事件")) ((digit . 7) (text . "及是→几十"))] ime-test--tail-bar)
      (should-not (get-text-property (string-search "时间→" (current-message)) 'face (current-message)))
      (setf (alist-get 'barOrientation ime--config) "vertical")
      (should (string-suffix-p "\n──\n6.时间→事件\n7.及是→几十"
                               (substring-no-properties (ime--candidates-string (plist-get ime--seg :state)))))
      (setf (alist-get 'barOrientation ime--config) "horizontal")
      (ime-test--key "n")
      (ime-test--with-changes [((digit . 6) (text . "时间→事件"))])
      (should (equal (ime-test--message) "6.时间→事件"))
      (ime-test--key "n")
      (ime-test--with-changes nil)
      (should-not (current-message)))))

(ert-deftest ime-test-changes-that-do-not-fit ()
  "一行放不下就少画几处，不多占一行；没画出来的，按那个数字还是数字，一处都没画时 Tab 不起作用。"
  (ime-test--with-echo
    (ime-test--with
      (ime-test--login)
      (ime-test--type ?u)
      (cl-letf* ((width 80)
                 ((symbol-function 'window-width) (lambda (&rest _) width))
                 (try (lambda (w bar)
                        (setq width w)
                        (ime-test--with-changes ime-test--changes bar)
                        (prog1 (ime-test--message) (ime-test--key "n"))))
                 (bar (progn (ime-test--with-changes nil ime-test--tail-bar)
                             (prog1 (ime-test--message) (ime-test--key "n"))))
                 (w0 (string-width bar)))
        ;; 竖线占 3 列，每处改法连空格和数字：6.时间→事件 是 12 列或 13 列（看 → 算几列）
        (let ((one (1+ (string-width "6.时间→事件"))))
          (should (equal (funcall try 200 ime-test--tail-bar)
                         (concat bar "  │ 6.时间→事件 7.及是→几十 8.间→见")))
          (should (equal (funcall try (+ 1 w0 3 one one) ime-test--tail-bar)
                         (concat bar "  │ 6.时间→事件 7.及是→几十")))
          (should (equal (funcall try (+ w0 3 one one) ime-test--tail-bar) (concat bar "  │ 6.时间→事件")))
          (should (equal (funcall try (+ w0 3 one) ime-test--tail-bar) bar))
          ;; 没有候选时照样只占一行
          (should (equal (funcall try 20 nil) "6.时间→事件")))
        ;; 画出来的不带 hidden，没画出来的带
        (setq width (+ 1 w0 3 (* 2 (1+ (string-width "6.时间→事件")))))
        (dolist (case '(("7" . nil) ("8" . t) ("9" . nil) ("1" . nil)))
          (ime-test--with-changes ime-test--changes ime-test--tail-bar)
          (ime-test--key (car case))
          (should (equal (alist-get 'key (ime-test--last)) (car case)))
          (should (eq (alist-get 'hidden (ime-test--last)) (cdr case))))
        (ime-test--with-changes ime-test--changes ime-test--tail-bar)
        (ime-test--key "TAB")
        (should (equal (alist-get 'op (ime-test--last)) "accept"))
        (setq width (+ w0 2))
        (ime-test--with-changes ime-test--changes ime-test--tail-bar)
        (let ((n (length ime-test--sent)))
          (ime-test--key "TAB")
          (should (= (length ime-test--sent) n))
          (ime-test--key "n")
          (should (equal (alist-get 'key (ime-test--last)) "n")))))))

(ert-deftest ime-test-fast-digit-is-typed ()
  (ime-test--with-typed
    ;; 紧接着段的第一个键
    (setq ime-test--time (+ ime-test--time 0.1))
    (ime-test--key "1")
    (should (equal (alist-get 'key (ime-test--last)) "1"))
    (should (ime-test--unseen))
    (ime-test--state-with-bar 3 ime-test--tail-bar)
    ;; 从上一个键算起，数字自己也算
    (setq ime-test--time (+ ime-test--time 0.25))
    (ime-test--key "2")
    (should (ime-test--unseen))
    (ime-test--state-with-bar 3 ime-test--tail-bar)
    ;; 停了一下才按的是选
    (setq ime-test--time (+ ime-test--time 0.35))
    (ime-test--key "1")
    (should-not (ime-test--unseen))
    (ime-test--state-with-bar 3 ime-test--tail-bar)
    ;; 别的键不带
    (ime-test--key "n")
    (should-not (ime-test--unseen))))

(ert-deftest ime-test-old-server-keeps-tab-blocked ()
  "旧服务端的键位表里没有 accept：Tab 照旧不起作用。"
  (let ((ime-test--config (copy-tree ime-test--config)))
    (setf (alist-get 'keymap ime-test--config)
          (assq-delete-all 'accept (alist-get 'keymap ime-test--config)))
    (ime-test--with
      (ime-test--login)
      (ime-test--type ?w)
      (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1))
      (let ((n (length ime-test--sent)))
        (ime-test--key "TAB")
        (ime-test--key "<tab>")
        (should (= (length ime-test--sent) n))))))

(ert-deftest ime-test-digit-after-browsing-picks ()
  "翻看候选的键后面，马上按数字也是选。"
  (ime-test--with-typed
    (dolist (key '("M-n" "C-n"))
      (ime-test--key "n")
      (ime-test--state-with-bar 3 ime-test--tail-bar)
      (ime-test--key key)
      (ime-test--state-with-bar 3 ime-test--tail-bar)
      (ime-test--key "2")
      (should (equal (alist-get 'key (ime-test--last)) "2"))
      (should-not (ime-test--unseen))
      (ime-test--state-with-bar 3 ime-test--tail-bar))))

(ert-deftest ime-test-commit-clears-candidates ()
  (ime-test--with-echo
  (ime-test--with
    (ime-test--login)
    (ime-test--type ?w)
    (ime-test--state-with-bar 1 ime-test--bar)
    (ime-test--key "SPC")
    (ime-test--server `((type . "seg.committed") (seq . ,(ime-test--last-seq))
                        (segId . ,(plist-get ime--seg :id)) (text . "我喜欢")))
    (should-not (current-message))
    (should-not ime--shown-candidates))))

;;;; 中英文状态、光标颜色、M-j

(ert-deftest ime-test-chinese-context ()
  (with-temp-buffer
    (cl-flet ((at (text) (erase-buffer) (insert text) (ime-chinese-context-p)))
      (should (at "我"))
      (should (at "你好，"))                 ; 中文标点后面也接中文
      (should (at "我有3"))                  ; 跳过数字
      ;; 中文里也用半角的符号也跳过
      (dolist (ch '("-" "*" "#" "+" "=" "%" "&" "@" "|" "~" "**" "3-5" "5%"))
        (should (at (concat "六合彩" ch)))
        (should-not (at (concat "abc" ch))))
      (should-not (at "六合彩 - "))
      (should-not (at "- "))
      (should-not (at "我\n- "))
      (should-not (at "我\n-"))
      ;; 别的半角标点后面照旧是英文
      (dolist (ch '("," "." "?" "!" ":" ";" "(" ")" "\"" "'" "/" "_" "<"))
        (should-not (at (concat "我" ch))))
      (should-not (at "abc"))
      (should-not (at "我 "))                ; 空格后面是英文
      (should-not (at "我\n"))               ; 行首是英文
      (should-not (at "我\n  "))             ; 缩进以内也是英文
      (should-not (at "")))))

(ert-deftest ime-test-auto-chinese-after-hanzi ()
  (ime-test--with
    (let ((ime-chinese-context-function #'ime-chinese-context-p))
      (ime-test--login)
      (insert "hello ")
      (ime-test--type ?w)
      (should-not ime--seg)
      (should (equal (buffer-string) "hello w"))
      (erase-buffer)
      (insert "我")
      (ime-test--type ?w)
      (should ime--seg)
      (should (equal (alist-get 'context (ime-test--last)) "我"))))
  ;; “六合彩-”上屏后接着打字也是中文
  (ime-test--with
    (let ((ime-chinese-context-function #'ime-chinese-context-p))
      (ime-test--login)
      (insert "六合彩-")
      (should (equal (ime--indicator-color) ime-cursor-color-chinese))
      (ime-test--type ?q)
      (should ime--seg)
      (should (equal (buffer-string) "六合彩-")))))

(ert-deftest ime-test-switch-flips-lang ()
  (ime-test--with
    (let ((ime-chinese-context-function #'ime-chinese-context-p))
      (should (eq (key-binding (kbd "M-j")) 'ime-switch))
      ;; C-\ 不再归 ime-mode 管，是 Emacs 自带的开关
      (should-not (eq (key-binding (kbd "C-\\")) 'ime-switch))
      (insert "我")
      ;; 没连上时切换不起作用
      (ime-switch)
      (should (eq ime--lang 'zh))
      (ime-test--login)
      ;; 汉字后面是绿的：M-j 切成英文
      (ime-switch)
      (should (eq ime--lang 'en))
      (ime-test--type ?w)
      (should-not ime--seg)
      (should (equal (buffer-string) "我w"))
      ;; 光标前有字母时 M-j 转换，不切换
      (ime-switch)
      (should (eq ime--lang 'en))
      (should (equal (alist-get 'text (ime-test--last)) "w"))
      (should (equal (buffer-string) "我")))))

(ert-deftest ime-test-switch-chinese-here ()
  "蓝色光标处（行首、空格后面）按 M-j 变绿，光标离开就恢复。"
  (ime-test--with
    (let ((ime-chinese-context-function #'ime-chinese-context-p))
      (ime-test--login)
      (insert "hi, ")
      (should-not (ime--chinese-p))
      (ime-switch)
      (should (eq ime--lang 'zh))
      (should (ime--chinese-p))
      (should (equal (ime--indicator-color) ime-cursor-color-chinese))
      ;; 再按一次：变回英文
      (ime-switch)
      (should (eq ime--lang 'en))
      (should-not (ime--chinese-p))
      (ime-switch)
      (should (ime--chinese-p))
      ;; 光标挪开就不再算中文（命令结束时清掉），挪回来也不算
      (backward-char 1)
      (ime--post-command)
      (should-not ime--zh-here)
      (forward-char 1)
      (should-not (ime--chinese-p))
      (should (eq ime--lang 'zh))
      ;; 在这里打字母开中文段
      (ime-switch)
      (ime-test--type ?w)
      (should ime--seg)
      (should (equal (alist-get 'keys (ime-test--last)) "w"))
      (should-not ime--zh-here))))

(ert-deftest ime-test-switch-key-in-segment ()
  (ime-test--with
    (ime-test--login)
    (ime-test--type ?w)
    (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1))
    (should (eq (key-binding (kbd "M-j")) 'ime-seg-key))
    (ime-test--key "M-j")
    (should (equal (alist-get 'op (ime-test--last)) "toggleLang"))
    ;; 终端里 M-j 以 ESC j 发来
    (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1))
    (ime--seg-input (ime--keys-event (vector ?\e ?j)))
    (should (equal (alist-get 'op (ime-test--last)) "toggleLang"))
    ;; C-\ 在段里和别的快捷键一样不起作用
    (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1))
    (let ((n (length ime-test--sent)))
      (ime-test--key "C-\\")
      (should (= (length ime-test--sent) n)))
    ;; 断线时段里按 M-j 不起作用，段留着
    (ime--go-offline nil)
    (ime-test--key "M-j")
    (should ime--seg)))

(ert-deftest ime-test-switch-key-rebound ()
  "把 ime-switch 换到别的键：没有段时跟着换；段里新的键和键位表里的 M-j 都能切换，各只发一次。"
  (let* ((orig ime-mode-map)
         (ime-mode-map (copy-keymap orig)))
    (define-key ime-mode-map (kbd "M-j") nil)
    (define-key ime-mode-map (kbd "C-;") #'ime-switch)
    (setcdr (assq 'ime-mode minor-mode-map-alist) ime-mode-map)
    (unwind-protect
        (ime-test--with
          (should (eq (key-binding (kbd "C-;")) 'ime-switch))
          (ime-test--login)
          (ime-test--type ?w)
          (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1))
          (should (eq (key-binding (kbd "C-;")) 'ime-seg-key))
          (dolist (k '("C-;" "M-j"))
            (let ((n (length ime-test--sent)))
              (ime-test--key k)
              (should (= (length ime-test--sent) (1+ n)))
              (should (equal (alist-get 'op (ime-test--last)) "toggleLang"))
              (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1))
              (should (= (length ime-test--sent) (1+ n))))))
      (setcdr (assq 'ime-mode minor-mode-map-alist) orig))))

(ert-deftest ime-test-input-method-toggle ()
  "M-j 打开的 buffer 也记成 remote-ime 输入法，C-\\（toggle-input-method）能关掉。"
  (ime-test--with
    (ime-test--login)
    (ime-mode -1)
    (should-not current-input-method)
    (insert "hi ")
    (ime-switch)
    (should ime-mode)
    (should (equal current-input-method "remote-ime"))
    ;; 打开时光标前没有字母：只打开，不切换
    (should (eq ime--lang 'zh))
    (toggle-input-method)
    (should-not ime-mode)
    (should-not current-input-method)
    (let ((default-input-method "remote-ime"))
      (toggle-input-method))
    (should ime-mode)
    (should (equal current-input-method "remote-ime"))))

(ert-deftest ime-test-indicator-color ()
  (ime-test--with
    (let ((ime-chinese-context-function #'ime-chinese-context-p))
      (should (equal (ime--indicator-color) ime-cursor-color-disconnected))
      (ime-test--login)
      (should (equal (ime--indicator-color) ime-cursor-color-english))
      (insert "我")
      (should (equal (ime--indicator-color) ime-cursor-color-chinese))
      (setq ime--lang 'en)
      (should (equal (ime--indicator-color) ime-cursor-color-english))
      ;; 有段时按段的语言
      (setq ime--lang 'zh)
      (ime-test--type ?`)
      (ime-test--server `((type . "seg.state") (seq . ,(ime-test--last-seq)) (segId . ,(plist-get ime--seg :id))
                          (state . ((units . []) (cursor . 0) (lang . "en") (candidates . :null) (text . "")))))
      (should (equal (ime--indicator-color) ime-cursor-color-english))
      (ime--go-offline nil)
      (should (equal (ime--indicator-color) ime-cursor-color-disconnected))
      (ime-mode -1)
      (should-not (member (ime--indicator-color)
                          (list ime-cursor-color-chinese ime-cursor-color-english ime-cursor-color-disconnected))))))

(ert-deftest ime-test-text-before-point ()
  "没有段时 M-j 转哪些英文：字母，和左边（没有字母时是光标左边）紧挨着的一个英文标点。"
  (with-temp-buffer
    (cl-flet ((at (text &optional after)
                (erase-buffer) (insert text)
                (save-excursion (insert (or after "")))
                (nth 2 (ime--text-before-point))))
      (erase-buffer)
      (insert "我说 nihk  ")
      (should (equal (ime--text-before-point) '(4 10 "nihk"))) ; 先跳过光标前的空白，空白一起换掉
      (should (equal (at "我说 nihk") "nihk"))
      (should (equal (at "我xk;") "xk;"))                       ; 分号是音节的第二个键
      (should (equal (at ";;wo") ";wo"))                        ; 不是第二个键的是普通标点
      ;; 标点
      (should (equal (at "abc,woxihr") ",woxihr"))
      (should (equal (at "nihk,wo ") ",wo"))
      (should (equal (at "react,") ","))
      (should (equal (at "wo.") "."))
      (should (equal (at "wo?") "?"))
      (should (equal (at "(") "("))
      (should (equal (at "我$") "$"))
      (should-not (at "我$5"))
      (should-not (at "react, "))                              ; 没有字母时标点要紧挨着光标
      (should-not (at "wo-"))                                  ; 这类符号在中文里也用半角
      (should (equal (at "a-wo") "wo"))
      ;; 数字的一部分不转
      (should-not (at "3."))
      (should (equal (at "3.wo") "wo"))
      (should-not (at "10:" "30"))
      (should (equal (at "10:") ":"))
      ;; 右括号、引号：左边这一行里有没配对的另一半时不转
      (should-not (at "foo()"))
      (should (equal (at "(a) b)") ")"))
      (should (equal (at "(a\nb)") ")"))
      (should-not (at "say \"hi\""))
      (should (equal (at "say \"") "\""))
      (should (equal (at "don't '") "'"))
      (should-not (at "don't 'a'"))
      (should (equal (at "rock'n'roll '") "'"))                ; 单词里连着两个撇号也不算引号
      ;; 不转的
      (should-not (at "我说"))
      (should-not (at "Hello"))                                ; 带大写的是英文单词
      (should-not (at ",Hello"))
      (should-not (at "我 iPhone"))
      (should-not (at ""))
      (erase-buffer)
      (insert (make-string 101 ?a))
      (should (eq (ime--text-before-point) 'too-long)))))

(ert-deftest ime-test-convert-too-long ()
  "光标前连着的字母太长：只提示，不动文字，也不切换中英。"
  (ime-test--with
    (ime-test--login)
    (setq ime--lang 'en)
    (insert (make-string 101 ?a))
    (let ((n (length ime-test--sent)))
      (ime-switch)
      (should (= (length ime-test--sent) n)))
    (should-not ime--seg)
    (should (eq ime--lang 'en))
    (should (= (buffer-size) 101))))

(ert-deftest ime-test-convert-at-point ()
  "光标前有字母时 M-j 把它们收进一个英文段，再发 toggleLang 转成中文。"
  (ime-test--with
    (ime-test--login)
    (setq ime--lang 'en)                ; 英文状态下也一样
    (insert "我说 ,nihk ")
    (ime-switch)
    (let ((start (ime-test--last)))
      (should (equal (alist-get 'type start) "seg.start"))
      (should (equal (alist-get 'text start) ",nihk"))
      (should (equal (alist-get 'lang start) "en"))
      (should (equal (alist-get 'context start) "我说 ")))
    (should (equal (buffer-string) "我说 "))
    (should ime--seg)
    ;; 回复回来以前副本里就有原文，这时断线也不会丢
    (should (equal (alist-get 'text (plist-get ime--seg :state)) ",nihk"))
    (ime-test--state '(units . [((kind . "en") (text . ","))]) '(cursor . 1) '(lang . "en"))
    (should (equal (alist-get 'op (ime-test--last)) "toggleLang"))
    (ime-test--state `(units . [,(ime-test--hz "你" "ni")]) '(cursor . 1))
    ;; 段在别的 buffer 时先把它上屏，再转换这里的
    (let ((buf (current-buffer)) (first (plist-get ime--seg :id)))
      (with-temp-buffer
        (ime-mode 1)
        (insert "wo")
        (cl-letf (((symbol-function 'accept-process-output)
                   (lambda (&rest _)
                     (should (equal (alist-get 'op (ime-test--last)) "commit"))
                     (ime-test--server `((type . "seg.committed") (seq . ,(ime-test--last-seq))
                                         (segId . ,first) (text . "你"))))))
          (ime-switch))
        (should (equal (with-current-buffer buf (buffer-string)) "我说 你"))
        (should (eq (plist-get ime--seg :buffer) (current-buffer)))
        (should (equal (alist-get 'text (ime-test--last)) "wo"))
        (should (equal (buffer-string) ""))))))

(defun ime-test--convert (text)
  "buffer 里打好 TEXT，按 M-j 转成一段。"
  (insert text)
  (ime-switch)
  (ime-test--state '(units . [((kind . "en") (text . "n"))]) '(cursor . 1) '(lang . "en"))
  (ime-test--state `(units . [,(ime-test--hz "你" "ni")]) '(cursor . 1) '(text . "你")))

(ert-deftest ime-test-cancel-restores-converted-text ()
  "M-j 转成的段整段取消时，原文（连同跳过的空白）放回 buffer；删空了、上屏了不放。"
  (ime-test--with
    (ime-test--login)
    (save-excursion (insert "后面"))
    (ime-test--convert "ni ")
    (should (equal (buffer-string) "后面"))
    (ime-test--key "C-g")
    (ime-test--state `(units . [,(ime-test--hz "你" "ni")]) '(cursor . 1))
    (ime-test--key "C-g")
    (should (equal (alist-get 'op (ime-test--last)) "cancel"))
    (ime-test--server `((type . "seg.cancelled") (seq . ,(ime-test--last-seq)) (segId . ,(plist-get ime--seg :id))))
    (should-not ime--seg)
    (should (equal (buffer-string) "ni 后面"))
    (should (= (point) 4))
    ;; 退格删空：不放回
    (erase-buffer)
    (ime-test--convert "ni")
    (ime-test--key "DEL")
    (ime-test--server `((type . "seg.cancelled") (seq . ,(ime-test--last-seq)) (segId . ,(plist-get ime--seg :id))))
    (should (equal (buffer-string) ""))
    ;; 断线时按 C-g、关掉输入法：也放回
    (ime-test--convert "ni")
    (setq ime--want-connection nil)
    (ime--go-offline nil)
    (ime-test--key "C-g")
    (should (equal (buffer-string) "ni"))))

(ert-deftest ime-test-turning-mode-off-restores-converted-text ()
  (ime-test--with
    (ime-test--login)
    (ime-test--convert "ni")
    (ime-mode -1)
    (should (equal (buffer-string) "ni"))))

(ert-deftest ime-test-convert-turns-mode-on ()
  (ime-test--with
    (ime-test--login)
    (ime-mode -1)
    (insert "wo")
    (ime-switch)
    (should ime-mode)
    (should (equal (alist-get 'text (ime-test--last)) "wo"))))

(ert-deftest ime-test-convert-offline-keeps-letters ()
  (ime-test--with
    (insert "wo")
    (ime-switch)
    (should-not ime--seg)
    (should (equal (buffer-string) "wo"))))

;;;; 上屏后退格撤回学习、兜底

(defun ime-test--commit (text)
  "开一段并让服务端提交 TEXT。"
  (ime-test--type ?w)
  (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1))
  (ime-test--key "RET")
  (ime-test--server `((type . "seg.committed") (seq . ,(ime-test--last-seq))
                      (segId . ,(plist-get ime--seg :id)) (text . ,text))))

(defun ime-test--backspace ()
  "像真的按了退格一样：删一个字，再跑命令结束的钩子。"
  (let ((last-command-event ?\d) (this-command 'delete-backward-char))
    (delete-char -1)
    (ime--watch-undo)))

(ert-deftest ime-test-commit-undo ()
  (ime-test--with
    (ime-test--login)
    (insert "前")
    (ime-test--commit "我喜欢")
    (let ((id (plist-get ime--undo-watch :id)))
      (should id)
      (ime-test--backspace)
      (should (equal (ime-test--last) `((type . "commit.undo") (segId . ,id) (deleted . 1) (seq . ,(ime-test--last-seq)))))
      (setq ime-test--time (+ ime-test--time 1.5))     ; 每按一次重新计时
      (ime-test--backspace)
      (should (equal (alist-get 'deleted (ime-test--last)) 2))
      (ime-test--backspace)
      (should (equal (alist-get 'deleted (ime-test--last)) 3))
      ;; 删过这段的开头就停
      (let ((n (length ime-test--sent)))
        (ime-test--backspace)
        (should (= (length ime-test--sent) n))
        (should-not ime--undo-watch)))
    (should (equal (buffer-string) ""))))

(ert-deftest ime-test-commit-undo-stops ()
  (ime-test--with
    (ime-test--login)
    ;; 超过时间窗
    (ime-test--commit "我喜欢")
    (setq ime-test--time (+ ime-test--time 2.5))
    (let ((n (length ime-test--sent)))
      (ime-test--backspace)
      (should (= (length ime-test--sent) n)))
    (should-not ime--undo-watch)
    ;; 按了别的键
    (ime-test--commit "你好")
    (let ((last-command-event ?\C-f) (this-command 'forward-char)) (ime--watch-undo))
    (should-not ime--undo-watch)
    ;; 光标挪开再退格
    (ime-test--commit "天气")
    (goto-char (point-min))
    (let ((n (length ime-test--sent)))
      (let ((last-command-event ?\d) (this-command 'delete-backward-char)) (ime--watch-undo))
      (should (= (length ime-test--sent) n)))))

(ert-deftest ime-test-commit-into-read-only-buffer-undoes-learning ()
  (ime-test--with
    (ime-test--login)
    (ime-test--type ?w)
    (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1))
    (ime-test--key "RET")
    (let ((id (plist-get ime--seg :id)))
      (setq buffer-read-only t)
      (ime-test--server `((type . "seg.committed") (seq . ,(ime-test--last-seq)) (segId . ,id) (text . "我")))
      (should (equal (ime-test--last) `((type . "commit.undo") (segId . ,id) (deleted . 1) (seq . ,(ime-test--last-seq)))))
      (should-not ime--seg)
      (should-not ime--undo-watch))))

(ert-deftest ime-test-offline-commit-does-not-watch-undo ()
  (ime-test--with
    (ime-test--login)
    (ime-test--type ?w)
    (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1) '(text . "我"))
    (ime--go-offline nil)
    (ime-test--key "RET")
    (should (equal (buffer-string) "我"))
    (should-not ime--undo-watch)))

(ert-deftest ime-test-error-in-handler-does-not-stick ()
  (ime-test--with
    (ime-test--login)
    (ime-test--type ?w)
    (ime-test--key "o")
    (should ime--queue)
    (cl-letf (((symbol-function 'ime--on-reply) (lambda (_m) (error "坏了"))))
      (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1)))
    (should-not ime--pending)
    (should-not ime--queue)
    ;; 之后的键照常发
    (ime-test--key "x")
    (should (equal (alist-get 'key (ime-test--last)) "x"))))

(ert-deftest ime-test-killing-segment-buffer-cancels ()
  (ime-test--with
    (ime-test--login)
    (let ((buf (generate-new-buffer "*ime-kill*")))
      (with-current-buffer buf
        (ime-mode 1)
        (ime-test--type ?w)
        (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1)))
      (kill-buffer buf)
      (should-not ime--seg)
      (should (equal (alist-get 'op (ime-test--last)) "cancel")))))

(ert-deftest ime-test-leaving-segment-buffer-commits ()
  (ime-test--with
    (switch-to-buffer (current-buffer))
    (ime-test--login)
    (ime-test--type ?w)
    (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1) '(text . "我"))
    ;; 还在这个 buffer：不提交
    (ime--check-seg-buffer)
    (should-not (equal (alist-get 'op (ime-test--last)) "commit"))
    (let ((other (generate-new-buffer "*ime-other*")))
      (unwind-protect
          (progn
            (set-window-buffer (selected-window) other)
            (ime--check-seg-buffer)
            (should (equal (alist-get 'op (ime-test--last)) "commit")))
        (kill-buffer other)))))

(ert-deftest ime-test-leaving-buffer-right-after-convert ()
  "M-j 以后开段的回复还没来就换了 buffer：先转换再提交，不会把没转换的英文上屏。"
  (ime-test--with
    (switch-to-buffer (current-buffer))
    (ime-test--login)
    (insert "nihk")
    (ime-switch)
    (let ((other (generate-new-buffer "*ime-other*")))
      (unwind-protect
          (progn
            (set-window-buffer (selected-window) other)
            (ime--check-seg-buffer)
            (ime-test--state '(units . [((kind . "en") (text . "n"))]) '(cursor . 1) '(lang . "en"))
            (should (equal (alist-get 'op (ime-test--last)) "toggleLang"))
            (ime-test--state `(units . [,(ime-test--hz "你" "ni")]) '(cursor . 1) '(text . "你"))
            (should (equal (alist-get 'op (ime-test--last)) "commit")))
        (kill-buffer other)))))

(ert-deftest ime-test-reset ()
  (ime-test--with
    (ime-test--login)
    (ime-test--type ?w)
    (ime-test--key "o")
    (ime-reset)
    (should-not ime--seg)
    (should-not ime--queue)
    (should (= ime-test--opens 2))))

;;;; 2026-12-23 整体检查时补的

(ert-deftest ime-test-raw-bytes-before-point ()
  "光标前有解码不了的字节（日志、二进制文件里常见）时照样能开段。"
  (ime-test--with
    (ime-test--login)
    (insert "好" (string-to-multibyte "\377") "的")
    (ime-test--type ?w)
    (should (equal (alist-get 'type (ime-test--last)) "seg.start"))
    (should (equal (alist-get 'context (ime-test--last)) "好的")))
  (ime-test--with
    (ime-test--login)
    (set-buffer-multibyte nil)
    (insert "a\300")
    (ime-test--type ?w)
    (should (equal (alist-get 'context (ime-test--last)) "a"))))

(ert-deftest ime-test-first-letter-survives-disconnect ()
  "第一个字母的回复还没来就断线：回车上屏它，重连后也接着它编辑。"
  (ime-test--with
    (ime-test--login)
    (ime-test--type ?w)
    (ime--go-offline nil)
    (ime-connect)
    (ime-test--login)
    (let ((m (ime-test--last)))
      (should (equal (alist-get 'type m) "seg.resume"))
      (should (equal (alist-get 'units m) '(((kind . "pending") (text . "w")))))
      (should (equal (alist-get 'cursor m) 1)))
    (ime--go-offline nil)
    (ime-test--key "RET")
    (should (equal (buffer-string) "w"))))

(ert-deftest ime-test-send-failure-goes-offline ()
  "连接已经断了、还没收到通知时发消息会报错：当成断线，段留着。"
  (ime-test--with
    (ime-test--login)
    (setq ime-transport (plist-put (copy-sequence ime-transport) :send (lambda (&rest _) (error "Broken pipe"))))
    (ime-test--type ?w)
    (should (eq ime--link 'offline))
    (should (timerp ime--reconnect-timer))
    (ime-test--key "RET")
    (should (equal (buffer-string) "w"))))

(ert-deftest ime-test-locked-out-keeps-reconnecting ()
  "输错太多次被暂时拒绝：过一会儿就好，照样重连，密码留着。"
  (ime-test--with
    (setq ime-password nil ime--session-password "pw")
    (funcall (plist-get ime-test--conn :on-open) ime-test--conn)
    (ime-test--server '((type . "hello.err") (code . "locked_out") (message . "输错太多次")))
    (should (eq ime--link 'offline))
    (should ime--want-connection)
    (should (equal ime--session-password "pw"))
    (should (timerp ime--reconnect-timer))))

(ert-deftest ime-test-english-key-follows-config ()
  "设置页改了英文段的起始键：新键开英文段，旧键照常输入；用户自己绑过的键不动。"
  (let ((ime-mode-map (copy-keymap ime-mode-map))
        (ime--english-key-bound "`"))
    (cl-flet ((config (key) (ime-test--server
                             `((type . "config")
                               (config . ((englishKey . ,key)
                                          ,@(assq-delete-all 'englishKey (copy-alist ime-test--config))))))))
      (ime-test--with
        (ime-test--login)
        (config "\\")
        (should (eq (lookup-key ime-mode-map "\\") #'ime-self-insert))
        (should-not (lookup-key ime-mode-map "`"))
        (define-key ime-mode-map "/" #'ignore)
        (config "/")
        (should (eq (lookup-key ime-mode-map "/") #'ignore))
        (config "`")
        (should (eq (lookup-key ime-mode-map "/") #'ignore))
        (should (eq (lookup-key ime-mode-map "`") #'ime-self-insert))))))

(ert-deftest ime-test-toggle-key-follows-config ()
  "设置页改了切换中英的键：没有段时和段里都跟着换；用户自己绑过的键不动，换不了就还用原来的。"
  (let* ((orig ime-mode-map)
         (ime-mode-map (copy-keymap orig))
         (ime--toggle-key-bound "M-j"))
    (setcdr (assq 'ime-mode minor-mode-map-alist) ime-mode-map)
    (unwind-protect
        (cl-flet ((config (key) (ime-test--server
                                 `((type . "config")
                                   (config . ((emacsToggleKey . ,key) ,@ime-test--config)))))
                  (bound (key) (eq (lookup-key ime-mode-map (kbd key)) 'ime-switch)))
          (ime-test--with
            (ime-test--login)
            (should (bound "M-j")) ; 旧服务端的配置里没有这一项
            (config "C-t")
            (should (eq (key-binding (kbd "C-t")) 'ime-switch))
            (should-not (bound "M-j"))
            ;; 段开着时改，马上认；键位表里的 M-j 照样能切换；各只发一次
            (ime-test--type ?w)
            (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1))
            (config "M-S-k")
            (dolist (k '("M-K" "M-j"))
              (should (eq (key-binding (kbd k)) 'ime-seg-key))
              (let ((n (length ime-test--sent)))
                (ime-test--key k)
                (should (= (length ime-test--sent) (1+ n)))
                (should (equal (alist-get 'op (ime-test--last)) "toggleLang"))
                (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1))))
            (let ((n (length ime-test--sent)))
              (ime-test--key "C-t")
              (should (= (length ime-test--sent) n))) ; 换掉的键段里不再管用
            ;; 图形界面里是 C-SPC，终端里是 C-@
            (config "C-SPC")
            (should (and (bound "C-SPC") (bound "C-@")))
            (should-not (bound "M-K"))
            ;; 用户自己绑过的键
            (define-key ime-mode-map (kbd "C-t") #'ignore)
            (config "C-t")
            (should (eq (lookup-key ime-mode-map (kbd "C-t")) #'ignore))
            (should (bound "C-SPC"))
            (config "M-j")
            (should (bound "M-j"))
            (should-not (or (bound "C-SPC") (bound "C-@")))
            (should (eq (lookup-key ime-mode-map (kbd "C-t")) #'ignore))))
      (setcdr (assq 'ime-mode minor-mode-map-alist) orig))))

(ert-deftest ime-test-commit-moves-point-of-left-window ()
  "切到别的窗口时提交的段：原来那个窗口的光标跟到上屏文字后面。"
  (ime-test--with
    (delete-other-windows)
    (switch-to-buffer (current-buffer))
    (ime-test--login)
    (insert "你好")
    (let ((win (selected-window))
          (other (split-window))
          (buf (generate-new-buffer "*ime-other*")))
      (unwind-protect
          (progn
            (ime-test--type ?w)
            (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1) '(text . "我"))
            (set-window-buffer other buf)
            (select-window other)
            (ime--check-seg-buffer)
            (ime-test--server `((type . "seg.committed") (seq . ,(ime-test--last-seq))
                                (segId . ,(plist-get ime--seg :id)) (text . "我")))
            (should (= (window-point win) 4)))
        (select-window win)
        (delete-window other)
        (kill-buffer buf)))
    (should (equal (buffer-string) "你好我"))))

(ert-deftest ime-test-commit-failure-keeps-text ()
  "文字插不进去时放进 kill-ring。"
  (let ((kill-ring nil) (kill-ring-yank-pointer nil))
    (ime-test--with
      (ime-test--login)
      (ime-test--type ?w)
      (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1) '(text . "我"))
      (setq buffer-read-only t)
      (ime--go-offline nil)
      (ime-test--key "RET")
      (should-not ime--seg)
      (should (equal (car kill-ring) "我")))))

(ert-deftest ime-test-passthrough-sets-this-command ()
  "照常输入时 `this-command' 是原来的命令，靠它判断的补全弹窗才会出来。"
  (ime-test--with
    (ime-test--login)
    (setq ime--lang 'en)
    (let ((this-command 'ime-self-insert))
      (ime-test--type ?a)
      (should (eq this-command 'self-insert-command)))
    (should (equal (buffer-string) "a"))))

;;;; 2026-12-23 和 macOS 客户端对照时补的

(defun ime-test--committed (text)
  "回在等的请求：段上屏了，文字是 TEXT。"
  (ime-test--server `((type . "seg.committed") (seq . ,(ime-test--last-seq))
                      (segId . ,(plist-get ime--seg :id)) (text . ,text))))

(ert-deftest ime-test-keys-after-commit-start-new-segment ()
  "回车后马上打的字（回复还没来）不丢：开新的一段，后面的键跟进去。"
  (ime-test--with
    (ime-test--login)
    (ime-test--type ?w)
    (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1) '(text . "我"))
    (dolist (k '("RET" "n" "i" "DEL")) (ime-test--key k))
    (let ((old (plist-get ime--seg :id)))
      (ime-test--committed "我")
      (should (equal (buffer-string) "我"))
      (should ime--seg)
      (should-not (equal (plist-get ime--seg :id) old)))
    (should (equal (alist-get 'type (ime-test--last)) "seg.start"))
    (should (equal (alist-get 'keys (ime-test--last)) "n"))
    (should (equal (alist-get 'context (ime-test--last)) "我"))
    (ime-test--state '(units . [((kind . "pending") (text . "n"))]) '(cursor . 1) '(text . "n"))
    (should (equal (alist-get 'key (ime-test--last)) "i"))
    (ime-test--state `(units . [,(ime-test--hz "你" "ni")]) '(cursor . 1) '(text . "你"))
    (should (equal (alist-get 'op (ime-test--last)) "deleteLeft"))))

(ert-deftest ime-test-keys-after-commit-type-normally ()
  "回车后马上打的、不开段的字补进 buffer，别的键丢掉；补过字就不再算撤回学习。"
  (ime-test--with
    (ime-test--login)
    (ime-test--type ?w)
    (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1) '(text . "我"))
    (setq ime--lang 'en)
    (dolist (k '("RET" "a" "SPC" "M-f" "1")) (ime-test--key k))
    (ime-test--committed "我")
    (should-not ime--seg)
    (should-not ime--queue)
    (should-not ime--undo-watch)
    (should (equal (buffer-string) "我a 1"))
    (should (= (point) (point-max)))))

(ert-deftest ime-test-keys-after-cancel ()
  "连按两次 C-g 后马上打的字也不丢。"
  (ime-test--with
    (ime-test--login)
    (ime-test--type ?w)
    (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1) '(text . "我"))
    (ime-test--key "C-g")
    (ime-test--key "C-g")
    (ime-test--key "n")
    (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1) '(text . "我"))
    (should (equal (alist-get 'op (ime-test--last)) "cancel"))
    (ime-test--server `((type . "seg.cancelled") (seq . ,(ime-test--last-seq)) (segId . ,(plist-get ime--seg :id))))
    (should (equal (buffer-string) ""))
    (should (equal (alist-get 'keys (ime-test--last)) "n"))))

(ert-deftest ime-test-queued-keys-when-link-drops ()
  "断开那一刻还排着的键按断线的规则处理：回车按副本上屏，C-g 丢掉，其余不起作用。"
  (ime-test--with
    (ime-test--login)
    (ime-test--type ?w)
    (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1) '(text . "我"))
    (dolist (k '("x" "i" "RET" "a")) (ime-test--key k))
    (ime--go-offline "连接断开")
    (should-not ime--seg)
    (should (equal (buffer-string) "我a"))
    (should (timerp ime--reconnect-timer)))
  (ime-test--with
    (ime-test--login)
    (ime-test--type ?w)
    (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1) '(text . "我"))
    (ime-test--key "x")
    (ime-test--key "C-g")
    (ime--go-offline nil)
    (should-not ime--seg)
    (should (equal (buffer-string) "")))
  ;; 只有打字的键：段留着，等重连
  (ime-test--with
    (ime-test--login)
    (ime-test--type ?w)
    (ime-test--key "o")
    (ime--go-offline nil)
    (should ime--seg)
    (should-not ime--queue)))

(ert-deftest ime-test-keypad-and-other-characters ()
  "段里小键盘的数字和符号、不在 ASCII 里的字也能打。"
  (ime-test--with
    (switch-to-buffer (current-buffer))
    (ime-test--login)
    (execute-kbd-macro "w")
    (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1))
    (dolist (case '(([kp-1] . "1") ([kp-add] . "+") ([kp-decimal] . ".") ([?¥] . "¥")))
      (execute-kbd-macro (car case))
      (should (equal (alist-get 'type (ime-test--last)) "seg.key"))
      (should (equal (alist-get 'key (ime-test--last)) (cdr case)))
      (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1)))))

(require 'delsel)
(ert-deftest ime-test-typing-replaces-selection ()
  "开着 delete-selection-mode 时，打字换掉选中的文字；开不开段都一样。"
  (let ((transient-mark-mode t)
        (old delete-selection-mode))
    (unwind-protect
        (progn
          (delete-selection-mode 1)
          (dolist (lang '(zh en))
            (ime-test--with
              (switch-to-buffer (current-buffer))
              (ime-test--login)
              (setq ime--lang lang)
              (insert "旧的")
              (push-mark (point-min) t t)
              (execute-kbd-macro "w")
              (should (equal (buffer-string) (if (eq lang 'zh) "" "w")))
              (should (eq (and ime--seg t) (eq lang 'zh))))))
      (unless old (delete-selection-mode -1)))))

;;;; 有段时的鼠标

(defun ime-test--mouse (type &rest positions)
  "段里来了鼠标事件 TYPE，POSITIONS 是 buffer 里的位置（点是一个，拖是起点和终点）。"
  (let ((ev `(,type ,@(mapcar (lambda (p) (list (selected-window) p '(0 . 0) 0 nil p '(0 . 0) nil '(0 . 0) '(1 . 1)))
                              positions)
                    1)))
    (cl-letf (((symbol-function 'this-command-keys-vector) (lambda () (vector ev))))
      (ime-seg-other))))

(defmacro ime-test--with-mouse-segment (&rest body)
  "buffer 里是“前面|后面的字”，| 处有一段“我”；服务端收到提交就回上屏。"
  (declare (indent 0))
  `(ime-test--with
     (switch-to-buffer (current-buffer))
     (ime-test--login)
     (insert "前面后面的字")
     (goto-char 3)
     (ime-test--type ?w)
     (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1) '(text . "我"))
     (setq ime-transport
           (list :open #'ime-test--open :close #'ime-test--close
                 :send (lambda (conn text)
                         (ime-test--send conn text)
                         (when (equal (alist-get 'op (ime-test--last)) "commit")
                           (run-at-time 0 nil #'ime-test--committed "我")))))
     ,@body))

(ert-deftest ime-test-click-commits-then-moves ()
  "点别处：先上屏，光标落在点的那个字前面；上屏的字把后面推了一格也对。"
  (ime-test--with-mouse-segment
    ;; 刚按下时不动，松开才算点
    (ime-test--mouse 'down-mouse-1 5)
    (should ime--seg)
    (ime-test--mouse 'mouse-1 5)
    (should-not ime--seg)
    (should (equal (buffer-string) "前面我后面的字"))
    (should (looking-at-p "的字")))
  (ime-test--with-mouse-segment
    (ime-test--mouse 'mouse-1 2)
    (should (equal (buffer-string) "前面我后面的字"))
    (should (= (point) 2)))
  ;; 点在段上：光标在上屏文字后面
  (ime-test--with-mouse-segment
    (ime-test--mouse 'mouse-1 3)
    (should (= (point) 4))))

(ert-deftest ime-test-drag-commits-then-selects ()
  (ime-test--with-mouse-segment
    (ime-test--mouse 'drag-mouse-1 5 7)
    (should (equal (buffer-string) "前面我后面的字"))
    (should (equal (buffer-substring (mark t) (point)) "的字"))))

(ert-deftest ime-test-click-while-offline ()
  "断线时点鼠标：按副本上屏。"
  (ime-test--with-mouse-segment
    (ime--go-offline nil)
    (ime-test--mouse 'mouse-1 5)
    (should-not ime--seg)
    (should (equal (buffer-string) "前面我后面的字"))
    (should (looking-at-p "的字"))))

(ert-deftest ime-test-click-when-server-does-not-commit ()
  "服务端回了出错、没有上屏：按副本上屏，不会一直等。"
  (ime-test--with-mouse-segment
    (setq ime-transport
          (plist-put ime-transport :send
                     (lambda (conn text)
                       (ime-test--send conn text)
                       (run-at-time 0 nil #'ime-test--server
                                    `((type . "error") (seq . ,(ime-test--last-seq)) (code . "internal")
                                      (message . "出错"))))))
    (ime-test--mouse 'mouse-1 2)
    (should-not ime--seg)
    (should (equal (buffer-string) "前面我后面的字"))
    (should (= (point) 2))))

(ert-deftest ime-test-wheel-keeps-segment ()
  "滚轮照常滚，段留着；连着滚（double-、triple-）用单次的绑定。接着按键时光标回到段那里。"
  (ime-test--with-mouse-segment
    (let ((global (current-global-map))
          (map (copy-keymap (current-global-map)))
          (scrolled 0))
      (unwind-protect
          (progn
            (define-key map [wheel-down] (lambda () (interactive) (setq scrolled (1+ scrolled)) (goto-char 1)))
            (use-global-map map)
            (ime-test--mouse 'wheel-down 1)
            (ime-test--mouse 'triple-wheel-down 1))
        (use-global-map global))
      (should (= scrolled 2)))
    (should ime--seg)
    (ime-test--key "x")
    (should (= (point) 3))))

;;;; minibuffer（M-x、swiper 的搜索框）

(defvar ime-test--updates nil "minibuffer 里的列表更新时看到的输入，最新的在最前。")

(defun ime-test--prompt (text)
  "像 ivy 那样把提示文字整个删掉重写成 TEXT。"
  (let ((inhibit-read-only t))
    (save-excursion
      (goto-char (point-min))
      (delete-region (point-min) (minibuffer-prompt-end))
      (insert (propertize text 'front-sticky t 'rear-nonsticky t 'field t 'read-only t)))
    (constrain-to-field nil (point-max))))

(defun ime-test--input ()
  (buffer-substring-no-properties (minibuffer-prompt-end) (point-max)))

(defmacro ime-test--with-minibuffer (input &rest body)
  "在 minibuffer 里跑 BODY：提示文字是 \"Swiper: \"，已经打了 INPUT，光标在末尾。"
  (declare (indent 1))
  `(ime-test--with
     (ime-test--login)
     (let ((ime-chinese-context-function #'ime-chinese-context-p)
           (ime-test--updates nil))
       (cl-letf (((symbol-function 'active-minibuffer-window) #'minibuffer-window))
         (with-selected-window (minibuffer-window)
           (unwind-protect
               (progn
                 (ime-test--prompt "Swiper: ")
                 (goto-char (point-max))
                 (insert ,input)
                 (add-hook 'post-command-hook (lambda () (push (ime-test--input) ime-test--updates)) nil t)
                 (ime-mode 1)
                 ,@body)
             (when (timerp ime--minibuffer-timer) (cancel-timer ime--minibuffer-timer))
             (setq ime--seg nil)
             (ime-mode -1)
             (kill-all-local-variables)
             (let ((inhibit-read-only t)) (erase-buffer))))))))

(defconst ime-test--mini-bar
  '((items . [((text . "喜欢") (kind . "word")) ((text . "西环") (kind . "word"))])
    (highlight . -1) (page . 0) (pages . 2)))

(defun ime-test--mini-convert ()
  "光标前的字母用 M-j 转成一段：开段、切中文各等一个回复，回一样的。"
  (ime-switch)
  (ime-test--state '(lang . "en") '(text . "xihr")))

(defun ime-test--committed (text)
  (ime-test--server `((type . "seg.committed") (seq . ,(ime-test--last-seq))
                      (segId . ,(plist-get ime--seg :id)) (text . ,text))))

(defun ime-test--seg-string () (overlay-get ime--overlay 'after-string))

(ert-deftest ime-test-minibuffer-prompt-redrawn ()
  "ivy 每个命令之后重写提示文字：段还在提示文字后面，上屏插进输入里。"
  (ime-test--with-minibuffer "xihr"
    (ime-test--mini-convert)
    (should (equal (ime-test--input) ""))
    (ime-test--prompt "3    Swiper: ")
    (ime-test--state (list 'units (ime-test--hz "喜" "xi") (ime-test--hz "欢" "hr")) '(cursor . 2) '(text . "喜欢"))
    (should (= (overlay-start ime--overlay) (minibuffer-prompt-end)))
    ;; 不等命令结束就重写的（异步搜索）：下一次重画之前放回去
    (ime-test--prompt "10   Swiper: ")
    (should (= (overlay-start ime--overlay) (point-min)))
    (run-hook-with-args 'pre-redisplay-functions (selected-window))
    (should (= (overlay-start ime--overlay) (minibuffer-prompt-end)))
    (ime-test--state (list 'units (ime-test--hz "喜" "xi") (ime-test--hz "欢" "hr")) '(cursor . 2) '(text . "喜欢"))
    (ime-test--prompt "5    Swiper: ")
    (ime-test--key "RET")
    (ime-test--committed "喜欢")
    (should-not ime--seg)
    (should (equal (buffer-substring-no-properties (point-min) (point-max)) "5    Swiper: 喜欢"))
    (should (= (point) (point-max)))
    (should-not (memq #'ime--settle-seg pre-redisplay-functions))))

(ert-deftest ime-test-minibuffer-list-updates-after-commit ()
  "上屏的文字不是命令插进去的：替 minibuffer 里的列表跑一遍更新，不用再按一个键。"
  (ime-test--with-minibuffer "xi"
    (ime-test--mini-convert)
    (ime-test--state (list 'units (ime-test--hz "喜" "xi")) '(cursor . 1) '(text . "喜"))
    (ime-test--key "RET")
    (setq ime-test--updates nil)
    (ime-test--committed "喜")
    (should (timerp ime--minibuffer-timer))
    (timer-event-handler ime--minibuffer-timer)
    (should (equal ime-test--updates '("喜")))))

(ert-deftest ime-test-minibuffer-ignores-prompt ()
  "提示文字不是光标前的字：不当成英文转，不当上下文，也不影响中英判断。"
  (ime-test--with-minibuffer ""
    (ime-test--prompt "M-x ")
    (goto-char (point-max))
    (should-not (ime--text-before-point))
    (ime-test--prompt "搜索")
    (goto-char (point-max))
    (should-not (ime--chinese-p))
    (insert "3")
    (should-not (ime--chinese-p))
    (insert "好")
    (should (ime--chinese-p))
    (should (equal (ime--context) "3好"))
    ;; 在行首用 M-j 切成中文：提示文字变长了也还算在原地
    (delete-region (minibuffer-prompt-end) (point-max))
    (ime--flip-lang)
    (should (ime--chinese-p))
    (ime-test--prompt "搜索更多")
    (ime--post-command)
    (should (ime--chinese-p))))

(ert-deftest ime-test-minibuffer-candidates-on-input-line ()
  "候选画在输入那一行后面，不用 echo area；光标停在段尾，不跑到候选后面。"
  (ime-test--with-echo
    (ime-test--with-minibuffer "xihr"
      (ime-test--mini-convert)
      (ime-test--state (list 'units (ime-test--hz "喜" "xi") (ime-test--hz "欢" "hr")) '(cursor . 2)
                       '(text . "喜欢") `(candidates . ,ime-test--mini-bar))
      (should (equal (substring-no-properties (ime-test--seg-string)) "喜欢  1.喜欢 2.西环  1/2"))
      (should (equal (get-text-property 2 'cursor (ime-test--seg-string)) 1))
      (should-not (equal (current-message) ime--shown-candidates))
      ;; 竖排的设置在这里不管用：每个候选占一行会把列表推下去
      (setf (alist-get 'barOrientation ime--config) "vertical")
      (ime--show-candidates)
      (should-not (string-search "\n" (ime-test--seg-string)))
      ;; 没有候选时光标照样有地方停
      (ime-test--key "M-j")
      (ime-test--state (list 'units (ime-test--hz "喜" "xi")) '(cursor . 1) '(text . "喜"))
      (should (equal (substring-no-properties (ime-test--seg-string)) "喜 "))
      (should (equal (get-text-property 1 'cursor (ime-test--seg-string)) 1))
      (should-not ime--shown-candidates))))

(ert-deftest ime-test-minibuffer-candidates-after-rest-of-input ()
  "段在输入中间时，候选画在这一行的末尾，不把后面的字隔开；下面的列表还在下一行。"
  (ime-test--with-minibuffer "xi abc"
    (save-excursion (goto-char (point-max)) (insert "\n第一行\n第二行"))
    (goto-char (+ (minibuffer-prompt-end) 2))
    (ime-test--mini-convert)
    (ime-test--state (list 'units (ime-test--hz "喜" "xi")) '(cursor . 1) '(text . "喜")
                     `(candidates . ,ime-test--mini-bar))
    (should (equal (ime-test--seg-string) "喜"))
    (should (= (overlay-start ime--bar-overlay) (save-excursion (goto-char (point-min)) (search-forward " abc") (point))))
    (should (string-prefix-p "  1.喜欢" (overlay-get ime--bar-overlay 'after-string)))
    (ime-test--key "RET")
    (ime-test--committed "喜")
    (should-not ime--bar-overlay)
    (should (equal (ime-test--input) "喜 abc\n第一行\n第二行"))))

(ert-deftest ime-test-fit-line ()
  "放不下时在两个候选之间换行，不拆开候选。"
  (let ((parts '((1 . "1.编辑") (1 . "2.边际") (2 . "1/2") (2 . "│") (1 . "编辑→边际"))))
    (should (equal (ime--fit-line parts 0 40) "  1.编辑 2.边际  1/2  │ 编辑→边际"))
    (should (equal (ime--fit-line parts 5 25) "  1.编辑 2.边际  1/2\n│ 编辑→边际"))
    (should (equal (ime--fit-line (list (car parts)) 38 40) "\n1.编辑"))))

(ert-deftest ime-test-minibuffer-allows-wrapped-lines ()
  "ivy 限死了 minibuffer 的高度：候选折行时放宽，段结束后还原。"
  (ime-test--with-minibuffer "xi"
    (setq-local max-mini-window-height 10)
    (ime-test--mini-convert)
    (cl-letf (((symbol-function 'window-width) (lambda (&rest _) 25)))
      (ime-test--state (list 'units (ime-test--hz "喜" "xi")) '(cursor . 1) '(text . "喜")
                       `(candidates . ,ime-test--mini-bar)))
    (should (> max-mini-window-height 10))
    (ime-test--key "RET")
    (ime-test--committed "喜")
    (should (= max-mini-window-height 10))))

(ert-deftest ime-test-minibuffer-exit-drops-segment ()
  "minibuffer 带着段退出：文字没有地方去了，段丢掉，告诉服务端取消。"
  (ime-test--with-minibuffer "xi"
    (ime-test--mini-convert)
    (ime-test--state (list 'units (ime-test--hz "喜" "xi")) '(cursor . 1) '(text . "喜"))
    (run-hooks 'minibuffer-exit-hook)
    (should-not ime--seg)
    (should (equal (alist-get 'op (ime-test--last)) "cancel"))))

(ert-deftest ime-test-minibuffer-backspace-undoes-learning ()
  "在 minibuffer 里上屏后退格也撤回学习：提示文字、下面的列表跟着变，不算按了别的。"
  (ime-test--with-minibuffer "xihr"
    (ime-test--mini-convert)
    (ime-test--state (list 'units (ime-test--hz "喜" "xi") (ime-test--hz "欢" "hr")) '(cursor . 2) '(text . "喜欢"))
    (ime-test--key "RET")
    (ime-test--committed "喜欢")
    (delete-char -1)
    (ime-test--prompt "12345 Swiper: ")
    (save-excursion (goto-char (point-max)) (insert "\n第一行"))
    (let ((this-command 'ivy-backward-delete-char) (last-command-event ?\d))
      (ime--watch-undo))
    (should (equal (alist-get 'type (ime-test--last)) "commit.undo"))
    (should (equal (alist-get 'deleted (ime-test--last)) 1))))

;;;; 粘贴进段里

(defmacro ime-test--with-kill (kills &rest body)
  "KILLS 是 kill-ring（nil 是空的），段里是“我”。"
  (declare (indent 1))
  `(ime-test--with
     (let ((kill-ring ,kills) (kill-ring-yank-pointer nil) (interprogram-paste-function nil))
       (setq kill-ring-yank-pointer kill-ring)
       (ime-test--login)
       (ime-test--type ?w)
       (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1) '(text . "我"))
       ,@body)))

(ert-deftest ime-test-paste-keys ()
  "三个键都把 kill-ring 最新的一条发给服务端，去掉文字属性和控制字符；kill-ring 不动。"
  (ime-test--with-kill (list (propertize "a\r\nb\e[0m。" 'face 'bold) "旧的")
    (dolist (k '("C-y" "C-v" "M-v"))
      (ime-test--key k)
      (should (equal (alist-get 'type (ime-test--last)) "seg.paste"))
      (should (equal (alist-get 'text (ime-test--last)) "a\nb[0m。"))
      (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1)))
    (should (equal (length kill-ring) 2))
    (should (eq kill-ring-yank-pointer kill-ring))))

(ert-deftest ime-test-paste-through-keymap ()
  "真的按键：段里归我们，没有段时还是 Emacs 自己的 yank。"
  (ime-test--with-kill (list "foo")
    (switch-to-buffer (current-buffer))
    (execute-kbd-macro (kbd "C-y"))
    (should (equal (alist-get 'type (ime-test--last)) "seg.paste"))
    (ime-test--server `((type . "seg.committed") (seq . ,(ime-test--last-seq))
                        (segId . ,(plist-get ime--seg :id)) (text . "我foo")))
    (execute-kbd-macro (kbd "C-y"))
    (should (equal (buffer-string) "我foofoo"))))

(ert-deftest ime-test-paste-nothing ()
  "kill-ring 是空的、只有控制字符：不发，段不动。"
  (dolist (kills (list nil (list "\e") (list "")))
    (ime-test--with-kill kills
      (let ((n (length ime-test--sent)))
        (ime-test--key "C-y")
        (should (= (length ime-test--sent) n))
        (should ime--seg)
        (should-not ime--queue)))))

(ert-deftest ime-test-paste-limit ()
  (ime-test--with-kill (list (make-string (1+ ime--paste-max) ?好))
    (let ((n (length ime-test--sent)))
      (ime-test--key "C-y")
      (should (= (length ime-test--sent) n)))
    (setcar kill-ring (make-string ime--paste-max ?好))
    (ime-test--key "C-y")
    (should (equal (alist-get 'type (ime-test--last)) "seg.paste"))
    (ime-test--state `(units . [((kind . "paste") (text . ,(car kill-ring)))]) '(cursor . 1))
    (setcar kill-ring "x")
    (let ((n (length ime-test--sent)))
      (ime-test--key "C-y")
      (should (= (length ime-test--sent) n)))))

(ert-deftest ime-test-paste-shown-and-resume ()
  "段里画缩略；断线时按全文上屏，重连时发回全文。"
  (ime-test--with-kill (list "第一行\n最后")
    (ime-test--key "C-y")
    (ime-test--state `(units . [,(ime-test--hz "我" "wo")
                                ((kind . "paste") (text . "第一行\n最后") (shown . "[第一行⏎最后]"))])
                     '(cursor . 1) '(text . "我第一行\n最后"))
    (should (equal (substring-no-properties (overlay-get ime--overlay 'before-string)) "我[第一行⏎最后]"))
    (ime--resume)
    (should (equal (elt (alist-get 'units (ime-test--last)) 1) '((kind . "paste") (text . "第一行\n最后"))))
    (ime--go-offline nil)
    (let ((n (length ime-test--sent)))
      (ime-test--key "C-y")
      (should (= (length ime-test--sent) n)))
    (ime-test--key "RET")
    (should (equal (buffer-string) "我第一行\n最后"))))

(ert-deftest ime-test-paste-in-shell ()
  "命令行的 buffer 里换行、Tab 换成空格，别的 buffer 原样。"
  (dolist (case '((eshell-mode . "我ls  pwd ") (text-mode . "我ls\n\tpwd\n")))
    (ime-test--with-kill (list "ls")
      (setq major-mode (car case))
      (ime-test--key "RET")
      (ime-test--server `((type . "seg.committed") (seq . ,(ime-test--last-seq))
                          (segId . ,(plist-get ime--seg :id)) (text . "我ls\n\tpwd\n")))
      (should (equal (buffer-string) (cdr case))))))

(ert-deftest ime-test-paste-after-segment-ended ()
  "按下时有段，轮到时段已经上屏了：补进 buffer，不开新的一段。"
  (ime-test--with-kill (list "w")
    (ime-test--key "RET")
    (ime-test--key "C-y")
    (ime-test--server `((type . "seg.committed") (seq . ,(ime-test--last-seq))
                        (segId . ,(plist-get ime--seg :id)) (text . "我")))
    (should-not ime--seg)
    (should (equal (buffer-string) "我w"))))

;;;; 没有段时的标点（2026-12-25）

(defmacro ime-test--with-punct (&rest body)
  "在线、按光标前判断中英文，在选中的窗口里跑 BODY；按键走真的命令循环。"
  (declare (indent 0))
  `(ime-test--with
     (let ((ime-chinese-context-function #'ime-chinese-context-p))
       (switch-to-buffer (current-buffer))
       (ime-test--login)
       (setq ime-test--sent nil)
       ,@body)))

(defun ime-test--punct (before keys &optional after)
  "清空 buffer，光标前后放 BEFORE、AFTER，按 KEYS（字符串或向量），返回整个 buffer。没有开段、没有发消息。"
  (erase-buffer)
  (insert before)
  (save-excursion (insert (or after "")))
  (execute-kbd-macro keys)
  (should-not ime--seg)
  (should-not ime-test--sent)
  (buffer-string))

(defmacro ime-test--punct-cases (&rest cases)
  "CASES 是 (光标前 按键 结果)。"
  `(dolist (case ',cases)
     (should (equal (cons (car case) (ime-test--punct (car case) (cadr case))) (cons (car case) (caddr case))))))

(ert-deftest ime-test-punct-after-chinese ()
  "汉字、中文标点后面的标点出全角，直接进 buffer；别处照旧半角。"
  (ime-test--with-punct
    (ime-test--punct-cases
     ("你好" "," "你好，") ("你好" "." "你好。") ("你好" "?" "你好？") ("你好" "!" "你好！")
     ("你好" ":" "你好：") ("你好" ";" "你好；") ("你好" "/" "你好、") ("你好" "^" "你好……")
     ("你好" "_" "你好——") ("你好" "$" "你好￥") ("你好" "[]" "你好【】") ("你好" "()" "你好（）")
     ("你好" "{}" "你好『』") ("你好" "<>" "你好《》")
     ;; 中文标点、半角符号后面也算
     ("你好，" "(" "你好，（") ("六合彩-" "," "六合彩-，")
     ;; 一直是半角的
     ("你好" "-*#+=%&@|~" "你好-*#+=%&@|~")
     ;; 行首、缩进、空格、英文、半角标点后面
     ("" ",.\"(" ",.\"(") ("你好\n  " "," "你好\n  ,") ("你好 " "," "你好 ,") ("abc" "," "abc,") ("你好)" "," "你好),")
     ;; 数字后面的 . , : 不换，别的换
     ("有3" "." "有3.") ("有3" "," "有3,") ("10" ":" "10:") ("有3" "!" "有3！") ("涨了5%" ":" "涨了5%："))
    ;; 光标颜色说的就是标点会出什么
    (erase-buffer)
    (insert "你好")
    (should (equal (ime--indicator-color) ime-cursor-color-chinese))
    ;; 英文状态、断线时半角
    (setq ime--lang 'en)
    (should (equal (ime-test--punct "你好" ",") "你好,"))
    (setq ime--lang 'zh)
    (ime--go-offline nil)
    (should (equal (ime-test--punct "你好" ",") "你好,"))
    (setq ime--link 'connecting)
    (should (equal (ime-test--punct "你好" ",") "你好,"))))

(ert-deftest ime-test-punct-pairs ()
  "引号按这一行左右配对；左半边是半角的，右半边也半角。"
  (ime-test--with-punct
    (ime-test--punct-cases
     ("他说：" "\"" "他说：“") ("他说：“你好。" "\"" "他说：“你好。”") ("“你好”他说，" "\"" "“你好”他说，“")
     ("他说：“这是" "'" "他说：“这是‘") ("他说：“这是‘好’" "\"" "他说：“这是‘好’”")
     ("“你好\n他说" "\"" "“你好\n他说“")
     ;; 代码里的字符串、括号、链接
     ("x = \"你好" "\"" "x = \"你好\"") ("f('a', '你好" "'" "f('a', '你好'") ("f(你好" ")" "f(你好)")
     ("[中文" "](" "[中文](") ("{你好" "}" "{你好}") ("<标签" ">" "<标签>")
     ;; 前面的已经闭合了，这是新的一对
     ("x = \"a\"; // 他说" "\"" "x = \"a\"; // 他说“") ("f(a)，你好" ")" "f(a)，你好）")
     ("don't 他说" "'" "don't 他说‘")
     ;; 半角里面套着全角：看最近的
     ("f(你好（世界" "))" "f(你好（世界）)") ("x = \"他说“好" "\"" "x = \"他说“好”"))
    ;; 引号在后面几行才收尾的字符串
    (emacs-lisp-mode)
    (ime-mode 1)
    (should (equal (ime-test--punct "(defun f ()\n  \"第一行。\n第二行。" "\"") "(defun f ()\n  \"第一行。\n第二行。\""))
    (should (equal (ime-test--punct ";; 第二行。" "\"") ";; 第二行。“"))))

(ert-deftest ime-test-punct-web ()
  "写网页时，汉字后面的 < { $ 保持半角，别的标点照样全角；别的模式里都是全角。"
  (ime-test--with-punct
    (dolist (mode '(html-mode mhtml-mode nxml-mode js-mode js-jsx-mode))
      (funcall mode)
      (electric-indent-local-mode -1)   ; js 里打 } 会重新缩进
      (ime-mode 1)
      (ime-test--punct-cases
       ("<p>你好" "<b>" "<p>你好<b>") ("`你好" "${a}" "`你好${a}") ("<p>你好" "{a}" "<p>你好{a}")
       ;; 右半边没有左边的也是半角；段里打出来的《照样配上
       ("你好" ">" "你好>") ("你好" "}" "你好}") ("看《书名" ">" "看《书名》")
       ("你好" ",(" "你好，（"))
      ;; 段刚提交时排着的键也一样
      (erase-buffer)
      (insert "你好")
      (should-not (ime--full-width ?<)))
    (dolist (mode '(text-mode emacs-lisp-mode css-mode org-mode))
      (funcall mode)
      (ime-mode 1)
      (ime-test--punct-cases ("你好" "<" "你好《") ("你好" "$" "你好￥")))))

(ert-deftest ime-test-punct-next-keys ()
  "标点后面马上打的字开新的一段；段刚提交、键还排着时按的标点也换。"
  (ime-test--with-punct
    (insert "你好")
    (execute-kbd-macro ",w")
    (should (equal (buffer-string) "你好，"))
    (should (equal (alist-get 'type (ime-test--last)) "seg.start"))
    (should (equal (alist-get 'context (ime-test--last)) "你好，"))
    (ime-test--state `(units . [,(ime-test--hz "我" "wo")]) '(cursor . 1) '(text . "我"))
    (dolist (k '("RET" "," "\"" "1" "." "a")) (ime-test--key k))
    (ime-test--committed "我")
    (should (equal (buffer-string) "你好，我，“1.a"))))

(ert-deftest ime-test-punct-leaves-other-commands ()
  "标点键绑着别的命令时不碰：只读 buffer、模式自己的快捷键、前缀键；打字的命令才换。"
  (ime-test--with-punct
    (insert "你好")
    (should (eq (key-binding ",") 'ime-insert-punct))
    (setq buffer-read-only t)
    (should (eq (key-binding ",") 'self-insert-command))
    (setq buffer-read-only nil)
    (let ((map (make-sparse-keymap)) (ran nil))
      (define-key map "," (lambda () (interactive) (setq ran t)))
      (define-key map "." #'yank)
      (define-key map ";" (make-sparse-keymap))
      (define-key map ";a" #'ignore)
      (define-key map ":" #'c-electric-colon)
      (put 'c-electric-colon 'delete-selection t)
      (use-local-map map)
      (execute-kbd-macro ",")
      (should ran)
      (should (eq (key-binding ".") 'yank))
      (should (eq (key-binding ";a") 'ignore))
      (execute-kbd-macro ":")
      (should (equal (buffer-string) "你好：")))
    ;; 自己绑回去的也算数
    (use-local-map nil)
    (unwind-protect
        (progn
          (define-key ime-mode-map "!" #'self-insert-command)
          (should (equal (ime-test--punct "你好" "!") "你好!")))
      (define-key ime-mode-map "!" nil t))
    (should (equal (ime-test--punct "你好" "!") "你好！"))
    ;; C-q 直接打半角的
    (should (equal (ime-test--punct "你好" [?\C-q ?,]) "你好,"))))

(ert-deftest ime-test-punct-org ()
  "org 里走 org 自己的打字命令，表格照样对齐。"
  (ime-test--with-punct
    (org-mode)
    (ime-mode 1)
    (should (equal (ime-test--punct "你好" ",") "你好，"))
    (let ((this-command nil) (last-command-event ?.))
      (ime-insert-punct)
      (should (eq this-command 'org-self-insert-command)))
    (should (equal (buffer-string) "你好，。"))))

(ert-deftest ime-test-punct-editing ()
  "前缀参数、撤销、覆盖模式、自动配对、选中的文字，都和打一个普通的字一样。"
  (ime-test--with-punct
    (should (equal (ime-test--punct "你好" [?\C-u ?3 ?!]) "你好！！！"))
    (should (equal (ime-test--punct "你好" [?\M-2 ?^]) "你好…………"))
    ;; 撤销：连着打的一次撤掉
    (buffer-enable-undo)
    (erase-buffer)
    (insert "你好")
    (undo-boundary)
    (setq last-command nil)
    (execute-kbd-macro ",!")
    (should (equal (buffer-string) "你好，！"))
    (undo-boundary)
    (let ((last-command nil)) (undo))
    (should (equal (buffer-string) "你好"))
    (overwrite-mode 1)
    (should (equal (ime-test--punct "你好" "," "吗呢") "你好，呢"))
    (overwrite-mode -1)
    ;; 自动配对：补上右半边，再打一次右半边是跳过去
    (electric-pair-local-mode 1)
    (should (equal (ime-test--punct "你好" "(") "你好（）"))
    (should (equal (ime-test--punct "你好" "(!)") "你好（！）"))
    (should (equal (ime-test--punct "你好" "\"!\"") "你好“！”"))
    (electric-pair-local-mode -1)
    ;; 选中的先换掉，再看它左边是不是中文
    (let ((transient-mark-mode t) (old delete-selection-mode))
      (unwind-protect
          (progn
            (delete-selection-mode 1)
            (dolist (case '(("你好" "abc" "你好，") ("abc" "你好" "abc,")))
              (erase-buffer)
              (insert (car case))
              (push-mark (point) t t)
              (insert (cadr case))
              (execute-kbd-macro ",")
              (should (equal (buffer-string) (caddr case)))))
        (unless old (delete-selection-mode -1))))))

(ert-deftest ime-test-punct-minibuffer ()
  "minibuffer 里照样换，提示文字里的引号不算；问文件名时打的是路径，保持半角。"
  (ime-test--with-minibuffer "你好"
    (use-local-map minibuffer-local-map)
    (ime-test--prompt "找“：")
    (dolist (key '("," "/" "\""))
      (should (eq (key-binding key) 'ime-insert-punct)))
    (let ((last-command-event ?\"))
      (ime-insert-punct))
    (should (equal (ime-test--input) "你好“"))
    (let ((minibuffer-completing-file-name t))
      (should (eq (key-binding ".") 'self-insert-command))
      (should (eq (key-binding "/") 'self-insert-command)))))

(ert-deftest ime-test-punct-english-key ()
  "英文段的起始键设成标点时，它先是起始键；换走以后又是标点。"
  (ime-test--with-punct
    (insert "你好")
    (unwind-protect
        (progn
          (ime-test--server `((type . "config") (config . ((englishKey . ";") ,@(assq-delete-all 'englishKey (copy-alist ime-test--config))))))
          (should (eq (key-binding ";") 'ime-self-insert))
          (ime-test--server `((type . "config") (config . ,ime-test--config)))
          (should (eq (key-binding ";") 'ime-insert-punct))
          (should (eq (key-binding "`") 'ime-self-insert)))
      (ime--bind-english-key))))

(provide 'ime-test)
;;; ime-test.el ends here
