;;; ime.el --- 输入法 Emacs 前端 v1（连本地 Node 服务端，微软双拼） -*- lexical-binding: t; -*-
;; 默认配置对齐 Lenic 的 pyim 设置：微软双拼、每页 5 候选、单行候选显示、
;; 不用模糊音、关简码联想、光标色中文绿 #88E098 / 英文蓝 #6CA8F0。
;; 依赖 websocket.el。用法见 README。

(require 'json)
(require 'websocket)

(defgroup ime nil "本地 Node 输入法前端。" :group 'input-method)

(defcustom ime-server-url "ws://127.0.0.1:17321" "服务端地址。" :type 'string)
(defcustom ime-password nil "连接密码（单密码，无用户名）。" :type '(choice (const nil) string))
(defcustom ime-page-size 5 "每页候选数（同 pyim-page-length）。" :type 'integer)
(defcustom ime-cursor-color-chinese "#88E098" "中文输入光标色。" :type 'string)
(defcustom ime-cursor-color-english "#6CA8F0" "英文输入光标色。" :type 'string)

(defvar ime--ws nil)
(defvar ime--authed nil)
(defvar ime--seq 0)
(defvar ime--code "" "当前组合编码（双拼按键串）。")
(defvar ime--candidates nil)
(defvar ime--page 0)
(defvar ime--has-more nil)
(defvar ime--selected 0)
(defvar ime--overlay nil)
(defvar ime--chinese t "t=中文，nil=英文直通。")

(defun ime--send (obj)
  (when (and ime--ws (websocket-openp ime--ws))
    (websocket-send-text ime--ws (json-encode obj))))

(defun ime-connect ()
  "连接服务端并鉴权。"
  (interactive)
  (when (and ime--ws (websocket-openp ime--ws)) (websocket-close ime--ws))
  (setq ime--authed nil
        ime--ws (websocket-open
                 ime-server-url
                 :on-open (lambda (_ws)
                            (ime--send `((type . "hello")
                                         (password . ,(or ime-password
                                                           (read-passwd "输入法密码: "))))))
                 :on-message #'ime--on-message
                 :on-close (lambda (_ws) (setq ime--authed nil)
                             (message "ime: 连接已断开，英文直通")))))

(defun ime--on-message (_ws frame)
  (let ((msg (json-read-from-string (websocket-frame-text frame))))
    (pcase (alist-get 'type msg)
      ("hello.ok" (setq ime--authed t) (message "ime: 已连接"))
      ("candidates"
       ;; 只认最新 seq 且编码与当前组合一致的回复；组合已清空/已变化时丢弃
       (when (and (= (alist-get 'seq msg) ime--seq)
                  (equal (alist-get 'code msg) ime--code)
                  (> (length ime--code) 0))
         (setq ime--candidates (append (alist-get 'items msg) nil)
               ime--page (alist-get 'page msg)
               ime--has-more (eq (alist-get 'hasMore msg) t)
               ime--selected 0)
         (ime--render)))
      ("error" (message "ime: %s" (alist-get 'message msg))))))

(defun ime--query ()
  (setq ime--seq (1+ ime--seq))
  (ime--send `((type . "query") (seq . ,ime--seq) (code . ,ime--code)
               (page . ,ime--page) (pageSize . ,ime-page-size))))

(defun ime--render ()
  "组合串用 overlay 显示在光标处，候选单行显示在 echo area（同 pyim one-line）。"
  (ime--clear-overlay)
  (when (> (length ime--code) 0)
    (setq ime--overlay (make-overlay (point) (point)))
    (overlay-put ime--overlay 'after-string
                 (propertize ime--code 'face 'underline)))
  (when ime--candidates
    (message "%s %s"
             ime--code
             (mapconcat
              (lambda (i)
                (let ((w (alist-get 'word (nth i ime--candidates))))
                  (if (= i ime--selected)
                      (propertize (format "%d.%s" (1+ i) w) 'face 'highlight)
                    (format "%d.%s" (1+ i) w))))
              (number-sequence 0 (1- (length ime--candidates))) " "))))

(defun ime--clear-overlay ()
  (when (overlayp ime--overlay) (delete-overlay ime--overlay) (setq ime--overlay nil)))

(defun ime--reset ()
  (setq ime--code "" ime--candidates nil ime--page 0 ime--selected 0)
  (ime--clear-overlay))

(defun ime--learn (item)
  "上屏后通知服务端学习；整句候选按 parts 逐词各发一条（协议 §1.3）。"
  (let ((parts (append (alist-get 'parts item) nil)))
    (dolist (p (or parts (list item)))
      (ime--send `((type . "commit") (seq . ,ime--seq)
                   (word . ,(alist-get 'word p))
                   (pinyin . ,(alist-get 'pinyin p)))))))

(defun ime--commit (index)
  "上屏第 INDEX 个候选。候选只覆盖编码前段（consumed）时，剩余编码继续组合。"
  (let ((item (nth index ime--candidates)))
    (if (not item)
        (ime--reset)
      (let* ((consumed (alist-get 'consumed item))
             (rest (if (and (integerp consumed) (< consumed (length ime--code)))
                       (substring ime--code consumed)
                     "")))
        (insert (alist-get 'word item))
        (ime--learn item)
        (if (string-empty-p rest)
            (ime--reset)
          (setq ime--code rest ime--page 0 ime--candidates nil ime--selected 0)
          (ime--render)
          (message "%s" ime--code)
          (ime--query))))))

(defun ime--self-insert ()
  (interactive)
  (let ((ch (string last-command-event)))
    (if (or (not ime--chinese) (not ime--authed))
        (insert ch)                       ; 英文/断连直通
      (setq ime--code (concat ime--code ch) ime--page 0)
      (ime--query))))

(defun ime--backspace ()
  (interactive)
  (if (> (length ime--code) 0)
      (progn (setq ime--code (substring ime--code 0 -1) ime--page 0)
             (if (> (length ime--code) 0) (ime--query) (ime--reset)))
    (call-interactively #'backward-delete-char-untabify)))

(defun ime--select-digit ()
  (interactive)
  (let ((n (- last-command-event ?1)))
    (cond ((and ime--candidates (< n (length ime--candidates)))
           (ime--commit n))
          ;; 组合中但候选还没回来/无候选：不要把数字漏进正文，组合串还挂着
          ((> (length ime--code) 0)
           (message "ime: 无候选，退格删编码或 C-g 取消"))
          (t (insert (string last-command-event))))))

(defun ime--space ()
  (interactive)
  (cond (ime--candidates (ime--commit ime--selected))
        ((> (length ime--code) 0)
         (message "ime: 无候选，退格删编码或 C-g 取消"))
        (t (insert " "))))

;; 中文标点（对齐 pyim 现状）：中文状态下转全角；行首（缩进前）或紧跟标点时用半角，
;; 同 pyim-punctuation-half-width-functions 的两个探针。引号左右交替。
(defvar ime--punctuation-alist
  '((?, . "，") (?. . "。") (?/ . "、") (?! . "！") (?: . "：")
    (?\( . "（") (?\) . "）") (?< . "《") (?> . "》") (?- . "——")
    (?_ . "——") (?^ . "……") (?` . "·") (?~ . "～") (?$ . "￥")
    ;; 以下按 pyim-punctuation-dict 默认值补齐（原先漏掉，按下去是英文半角）
    (?? . "？") (?\[ . "【") (?\] . "】") (?{ . "『") (?} . "』")
    (?@ . "◎") (?# . "＃") (?% . "％") (?& . "※") (?* . "×")
    (?+ . "＋") (?= . "＝") (?| . "÷")))
(defvar ime--quote-open t)
(defvar ime--single-quote-open t)

(defun ime--punctuation ()
  (interactive)
  (let ((ch last-command-event))
    (if (or (not ime--chinese) (not ime--authed))
        (insert ch)
      ;; 组合中先上屏当前候选，再出标点；候选只覆盖前段时，剩余编码按原样上屏，不丢按键
      (when ime--candidates (ime--commit ime--selected))
      (when (> (length ime--code) 0) (insert ime--code))
      (ime--reset)
      (let ((half-width (or (<= (point) (save-excursion (back-to-indentation) (point)))
                            (let ((before (char-before)))
                              (and before (string-match-p "[[:punct:]]" (string before)))))))
        (insert (cond (half-width (string ch))
                      ((eq ch ?\") (prog1 (if ime--quote-open "“" "”")
                                     (setq ime--quote-open (not ime--quote-open))))
                      ((eq ch ?') (prog1 (if ime--single-quote-open "‘" "’")
                                    (setq ime--single-quote-open (not ime--single-quote-open))))
                      (t (or (alist-get ch ime--punctuation-alist) (string ch)))))))))

(defun ime--semicolon ()
  "微软双拼 ; 是 ing 韵母键；不在组合中时出中文分号。"
  (interactive)
  (if (and ime--chinese ime--authed (= (length ime--code) 0))
      (progn (insert "；") )
    (ime--self-insert)))

(defun ime--move (delta)
  (when ime--candidates
    (setq ime--selected (mod (+ ime--selected delta) (length ime--candidates)))
    (ime--render)))

(defun ime--page-turn (delta)
  (let ((next (+ ime--page delta)))
    (when (and (>= next 0) (or (< delta 0) ime--has-more))
      (setq ime--page next) (ime--query))))

(defun ime-toggle-chinese ()
  "中英文切换（同 pyim 光标色指示）。"
  (interactive)
  (setq ime--chinese (not ime--chinese))
  (ime--reset)
  (set-cursor-color (if ime--chinese ime-cursor-color-chinese ime-cursor-color-english))
  (message "ime: %s" (if ime--chinese "中文" "英文")))

(defvar ime-mode-map
  (let ((map (make-sparse-keymap)))
    (dolist (ch (number-sequence ?a ?z))
      (define-key map (string ch) #'ime--self-insert))
    (define-key map ";" #'ime--semicolon) ; 微软双拼 ing 键；无组合时中文分号
    (dolist (ch '(?, ?. ?/ ?! ?: ?\( ?\) ?< ?> ?- ?_ ?^ ?` ?~ ?$ ?\" ?'
                  ?? ?\[ ?\] ?{ ?} ?@ ?# ?% ?& ?* ?+ ?= ?|))
      (define-key map (string ch) #'ime--punctuation))
    (dolist (ch (number-sequence ?1 ?9))
      (define-key map (string ch) #'ime--select-digit))
    (define-key map (kbd "SPC") #'ime--space)
    (define-key map (kbd "DEL") #'ime--backspace)
    (define-key map (kbd "C-g") (lambda () (interactive) (ime--reset) (message "")))
    (define-key map (kbd "RET") (lambda () (interactive)
                                  (if (> (length ime--code) 0)
                                      (progn (insert ime--code) (ime--reset))
                                    (newline))))
    ;; 组合中捕获的 Ctrl 方向键（服务端配置下发同款键位）
    ;; 无组合时透传原命令，不干预。按组合串判断而非候选：候选未回来时也不透传。
    (define-key map (kbd "C-f") (lambda () (interactive) (if (> (length ime--code) 0) (ime--move 1) (forward-char))))
    (define-key map (kbd "C-b") (lambda () (interactive) (if (> (length ime--code) 0) (ime--move -1) (backward-char))))
    (define-key map (kbd "C-n") (lambda () (interactive) (if (> (length ime--code) 0) (ime--page-turn 1) (call-interactively #'next-line))))
    (define-key map (kbd "C-p") (lambda () (interactive) (if (> (length ime--code) 0) (ime--page-turn -1) (call-interactively #'previous-line))))
    map))

(defun ime--theme-cursor-color ()
  "当前主题的光标颜色（同 pyim 配置里的做法）：cursor face 背景色，缺省用前景色。"
  (let ((color (face-background 'cursor nil t)))
    (if (and (stringp color) (not (string-prefix-p "unspecified" color)))
        color
      (face-foreground 'default nil t))))

;;;###autoload
(define-minor-mode ime-mode
  "本地 Node 输入法（微软双拼）。开启时自动连接服务端。"
  :lighter " IME"
  :keymap ime-mode-map
  (if ime-mode
      (progn (unless ime--authed (ime-connect))
             (set-cursor-color (if ime--chinese
                                   ime-cursor-color-chinese
                                 ime-cursor-color-english)))
    (ime--reset)
    ;; 关掉后恢复主题光标色（主题色=没开输入法，同 pyim 现状）
    (set-cursor-color (ime--theme-cursor-color))))

(provide 'ime)
;;; ime.el ends here
