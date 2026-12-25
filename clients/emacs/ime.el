;;; ime.el --- remote-ime 的 Emacs 客户端（微软双拼整句）  -*- lexical-binding: t; -*-

;; Author: Lenic
;; Version: 0.6.0
;; Package-Requires: ((emacs "29.1") (websocket "1.15"))
;; Keywords: i18n, input method
;; URL: https://github.com/Lenic/remote-ime

;;; Commentary:

;; 连本机的 remote-ime 服务端（`pnpm server'）。所有输入逻辑和段的状态都在服务端，
;; 这里只截键、显示和上屏（docs/architecture.md 第 1、2 节）：
;;
;;   截键  有段时这个 buffer 里所有键都截下（需求 5.2）；没有段时中文状态下的字母、反引号开启一段，
;;         汉字后面的标点当场换成全角插进 buffer（需求第 7 节），不开段、不等服务端
;;   显示  段用 overlay 画在光标处，不改 buffer；没锁定的字细下划线，锁定的字粗下划线，词间画分隔符
;;   上屏  服务端回 seg.committed 时才把文字插进 buffer
;;         在 minibuffer 里（M-x、swiper 的搜索框）打字时，候选画在输入的那一行后面
;;   副本  最近一次收到的段状态；断线时 Enter 按它原样上屏，单按 C-g 丢掉，重连后 seg.resume 接着编辑
;;
;; 用法：
;;   (add-to-list 'load-path "/path/to/remote-ime/clients/emacs")
;;   (require 'ime)
;;   (global-set-key (kbd "M-j") #'ime-switch)  ; 没开输入法的 buffer 里 M-j 打开它
;;   (setq default-input-method "remote-ime")   ; 可选：C-\ 开关（Emacs 自带的 toggle-input-method）
;; 或者直接 M-x ime-mode。第一次连接时问密码（服务端启动时设的那个），只记在内存里；
;; 也可以设 `ime-password'。
;;
;; 中英文都用 M-j（`ime-switch'，代替单按 Shift；设置页能换成别的键）：有段时切换段里接下来的输入；
;; 没有段时，光标前有字母或英文标点就把它们转成一段，没有就切换光标处的中英文。
;; 光标在汉字后面自动中文、其余英文，标点也跟着。光标颜色：中文绿、英文蓝、断开红。
;; 汉字后面要一个半角标点：C-q 再按它。
;;
;; 段里 C-y（C-v、M-v 也行）把 kill-ring 最新的一条粘贴进段里，有句号也不会提交。
;;
;; 上屏后 2 秒内退格会撤回这次学习；M-x ime-open-settings 打开设置页；出了毛病用 M-x ime-reset 重来。

;;; Code:

(require 'cl-lib)
(require 'subr-x)
(require 'websocket nil t)

(declare-function websocket-open "websocket")
(declare-function websocket-send-text "websocket")
(declare-function websocket-close "websocket")
(declare-function websocket-openp "websocket")

(defgroup ime nil
  "remote-ime 的 Emacs 客户端。"
  :group 'i18n
  :prefix "ime-")

;;;; 配置：只有服务端地址和密码存在客户端本地，其余都由服务端随 hello.ok 下发（架构第 9 节）

(defcustom ime-server-url "ws://127.0.0.1:17321"
  "服务端地址。现在服务端只监听本机。"
  :type 'string)

(defcustom ime-password nil
  "连接密码。为 nil 时第一次连接问一次，只记在这次 Emacs 的内存里。"
  :type '(choice (const :tag "连接时询问" nil) string))

(defcustom ime-reconnect-delays '(0.5 1 2 4 8)
  "断线后重连的间隔（秒），用完后一直用最后一个。"
  :type '(repeat number))

(defface ime-segment-face
  '((t (:underline t)))
  "段里没锁定的字：细下划线。")

(defface ime-segment-locked-face
  (if (>= emacs-major-version 30)
      '((t (:underline (:style double-line))))
    '((t (:underline t :weight bold))))
  "段里锁定的字：粗下划线。
Emacs 的下划线没有粗细，Emacs 30 起默认用双线；Emacs 29 没有双线，用下划线加粗字代替。")

(defface ime-separator-face
  '((t (:inherit shadow)))
  "段里词与词之间的分隔符。")

(defconst ime-version "0.6.0")

(defconst ime-protocol-version 2)

;;;; 状态

(defvar ime--link 'offline
  "连接状态：`offline'、`connecting'（已连上、还没登录成功）或 `online'。")

(defvar ime--conn nil "当前的 WebSocket 连接。")
(defvar ime--want-connection nil "非 nil 时断线后自动重连；`ime-disconnect' 和登录失败时清掉。")
(defvar ime--reconnect-attempt 0)
(defvar ime--reconnect-timer nil)
(defvar ime--heartbeat-timer nil)
(defvar ime--ping-outstanding nil)
(defvar ime--missed 0 "连续几次心跳没有回复。")
(defvar ime--session-password nil "这次 Emacs 里输过的密码，只在内存里。")
(defvar ime--seq 0)

(defvar ime--config nil
  "服务端下发的配置（alist，键是符号，如 `heartbeatMs'），hello.ok 和 config 消息带来。")

(defvar ime--lang 'zh
  "手动的中英状态，整个 Emacs 一个（需求第 8 节）。是中文时还要看光标前，见 `ime--chinese-p'。")

(defvar ime--seg nil
  "开着的段，整个 Emacs 同时只有一个。plist：
:id       segId
:buffer   段所在的 buffer
:window   开段时的窗口
:marker   段的位置（上屏时插在这里）
:state    最近一次收到的段状态（副本），alist
:context  开段时发的光标前文字（重连时随 seg.resume 发回）
:original M-j 从 buffer 里收进段的原文；取消整段时放回去
:cancel   已经发了取消整段（段里删空了也会结束，那时不放回原文）")

(defvar ime--seg-counter 0)

(defvar ime--zh-here nil
  "M-j 在英文（蓝色）光标处切成中文时记下的位置 (BUFFER . POS)：光标还在这里时打字母开中文段，
光标一离开就失效（`ime--post-command'），开了段也清掉。minibuffer 里 POS 从提示文字后面算起。")

(defvar ime-mode)

(defvar ime-mode-map)

(defvar ime--pending nil
  "在等回复的请求：(SEQ . 发出的时间)。为 nil 时可以发下一个。")

(defvar ime--key-timer nil "按键超时：发出后 keyTimeoutMs 还没回复就判定断开（架构 6.3）。")

(defvar ime--queue nil
  "还没发的输入，先进先出。为了简单，一次只有一个请求在路上（和命令行模拟客户端一样）。")

(defvar ime--resuming nil "重连后正在用 seg.resume 重建段。")

(defvar ime--undo-watch)

(defconst ime--fast-digit 0.3
  "离上一个键不到这么久（秒）的数字算接着打字，不选候选：人来不及看清刚变的候选（需求 5.3）。三个客户端一样。")

(defvar ime--last-key nil "段里上一个键的时间；翻看候选的键（C-f、M-n 这类）不算，记成 nil。")

(defvar ime--last-undo-lock nil "上一次 C-g（undoLock）的时间，判断连按两次取消整段。")

(defvar-local ime--seg-here nil
  "非 nil 表示这个 buffer 里有段：段内键位（`ime--seg-map'）只在这时生效。")

(defvar ime--overlay nil "画段的 overlay。")
(defvar ime--bar-overlay nil "段在 minibuffer 里、后面还有字时，画候选的 overlay（在输入那一行的末尾）。")

;;;; 可以替换的底层（测试里换成假的）

(defvar ime-transport
  (list :open #'ime--ws-open :send #'ime--ws-send :close #'ime--ws-close)
  "连接的底层函数：
:open  (URL ON-OPEN ON-MESSAGE ON-CLOSE) → 连接；回调的参数都是这个连接，ON-MESSAGE 多一个文字参数
:send  (CONN TEXT)
:close (CONN)")

(defvar ime-now-function #'float-time "当前时间（秒），测试里可以换。")

(defun ime--now () (funcall ime-now-function))

(defun ime--ws-open (url on-open on-message on-close)
  (unless (featurep 'websocket)
    (user-error "ime: 需要 websocket 包（M-x package-install RET websocket）"))
  (websocket-open url
                  :on-open on-open
                  :on-message (lambda (ws frame) (funcall on-message ws (websocket-frame-text frame)))
                  :on-close on-close
                  :on-error (lambda (_ws _type _err) nil)))

(declare-function websocket-frame-text "websocket")

(defun ime--ws-send (conn text)
  (when (websocket-openp conn) (websocket-send-text conn text)))

(defun ime--ws-close (conn)
  (when (websocket-openp conn) (websocket-close conn)))

;;;; 配置的读法

(defconst ime--default-config
  '((doubleCancelMs . 500) (contextChars . 50) (separator . "ˌ") (pasteMarks "[" "]")
    (heartbeatMs . 5000) (heartbeatMisses . 2) (keyTimeoutMs . 1000)
    (englishKey . "`") (emacsToggleKey . "M-j") (barOrientation . "horizontal") (undoWindowMs . 2000)
    (keymap . ((right "M-f" "<right>") (left "<left>") (wordLeft "M-b") (start "C-a") (end "C-e")
               (candNext "C-f" "<down>") (candPrev "C-b" "<up>")
               (pageNext "M-n" "<next>") (pagePrev "M-p" "<prior>")
               (space "SPC") (pickNext "TAB") (deleteLeft "DEL") (deleteRight "C-d") (deleteWord "M-S-d")
               (undoLock "C-g" "<escape>") (commit "RET") (toggleLang "M-j")
               (paste "C-v" "C-y" "M-v"))))
  "还没收到服务端配置时用的默认值，和 server/src/net/config.ts 一致。")

(defun ime--conf (key)
  "配置项 KEY（符号）的值：先看服务端下发的，没有就用默认值。"
  (let ((cell (assq key ime--config)))
    (if cell (cdr cell) (alist-get key ime--default-config))))

;;;; 连接

(defun ime--password ()
  (or ime-password ime--session-password
      (setq ime--session-password (read-passwd "remote-ime 密码: "))))

(defun ime--encode (obj)
  (json-serialize obj :null-object :null :false-object :false))

(defun ime--decode (text)
  (json-parse-string text :object-type 'alist :array-type 'list
                     :null-object nil :false-object nil))

(defun ime--send (obj)
  "发一条消息，自动加 seq，返回 seq。没连上、发不出去（连接刚断，马上判定断开）时返回 nil。"
  (when ime--conn
    (let* ((seq (setq ime--seq (1+ ime--seq)))
           (text (ime--encode (append obj `((seq . ,seq))))))
      (condition-case nil
          (progn (funcall (plist-get ime-transport :send) ime--conn text) seq)
        (error (ime--go-offline "连接断开") nil)))))

(defun ime-connect ()
  "连接服务端并登录；之后断线会自动重连。"
  (interactive)
  (setq ime--want-connection t ime--reconnect-attempt 0)
  (ime--cancel-reconnect)
  (ime--open))

(defun ime-disconnect ()
  "断开服务端，不再自动重连。"
  (interactive)
  (setq ime--want-connection nil)
  (ime--cancel-reconnect)
  (ime--go-offline nil)
  (message "ime: 已断开"))

(defun ime--cancel-reconnect ()
  (when (timerp ime--reconnect-timer) (cancel-timer ime--reconnect-timer))
  (setq ime--reconnect-timer nil))

(defun ime--open ()
  "建一次连接。连上后先发 hello；失败时按退避间隔重连。"
  (let ((password (ime--password)))
    (ime--drop-conn)
    (setq ime--link 'connecting)
    (ime--refresh)
    (condition-case err
        (let (conn)
          (setq conn
                (funcall (plist-get ime-transport :open) ime-server-url
                         (lambda (c)
                           (when (eq c ime--conn)
                             (ime--send `((type . "hello") (version . ,ime-protocol-version)
                                          (client . ((name . "emacs") (version . ,ime-version)))
                                          (password . ,password)))))
                         (lambda (c text)
                           (when (eq c ime--conn) (ime--receive text)))
                         (lambda (c)
                           (when (eq c ime--conn) (ime--go-offline "连接断开")))))
          (setq ime--conn conn))
      (error
       (ime--go-offline (format "连不上服务端：%s" (error-message-string err)))))))

(defun ime--drop-conn ()
  "丢掉当前连接和它的计时器，不重连。"
  (let ((conn ime--conn))
    (setq ime--conn nil)
    (when conn (ignore-errors (funcall (plist-get ime-transport :close) conn))))
  (when (timerp ime--heartbeat-timer) (cancel-timer ime--heartbeat-timer))
  (when (timerp ime--key-timer) (cancel-timer ime--key-timer))
  (setq ime--heartbeat-timer nil ime--key-timer nil ime--pending nil
        ime--queue nil ime--resuming nil ime--ping-outstanding nil ime--missed 0))

(defun ime--go-offline (why)
  "判定断开：丢掉连接，段留着（副本），按需安排重连。WHY 为 nil 时不提示。
断开前排着的键按断线的规则处理，见 `ime--drain-offline'。"
  (let ((queue ime--queue))
    (ime--drop-conn)
    (setq ime--link 'offline)
    (ime--refresh)
    (if (and ime--want-connection (not (timerp ime--reconnect-timer)))
        (let* ((delays ime-reconnect-delays)
               (delay (nth (min ime--reconnect-attempt (1- (length delays))) delays)))
          (setq ime--reconnect-attempt (1+ ime--reconnect-attempt))
          (when why (message "ime: %s，%s 秒后重连" why delay))
          (setq ime--reconnect-timer
                (run-at-time delay nil (lambda ()
                                         (setq ime--reconnect-timer nil)
                                         (when ime--want-connection (ime--open))))))
      (when why (message "ime: %s" why)))
    (ime--drain-offline queue)))

(defun ime--start-heartbeat ()
  (when (timerp ime--heartbeat-timer) (cancel-timer ime--heartbeat-timer))
  (let ((interval (/ (ime--conf 'heartbeatMs) 1000.0)))
    (setq ime--heartbeat-timer (run-at-time interval interval #'ime--heartbeat))))

(defun ime--heartbeat ()
  "每 heartbeatMs 发一次 ping，连续 heartbeatMisses 次没回就判定断开（架构 6.3）。"
  (when ime--ping-outstanding
    (setq ime--missed (1+ ime--missed)))
  (if (>= ime--missed (ime--conf 'heartbeatMisses))
      (ime--go-offline (format "连续 %d 次心跳没有回复" ime--missed))
    (setq ime--ping-outstanding t)
    (ime--send '((type . "ping")))))

;;;; 收消息

(defun ime--receive (text)
  "收到一帧。处理时出错（客户端自己的毛病）不让它卡住：丢掉在等的请求和排着的键，提示一次。"
  (let ((m (condition-case nil (ime--decode text) (error nil))))
    (when m
      (condition-case err
          (ime--dispatch m)
        (error
         (setq ime--pending nil ime--queue nil ime--resuming nil)
         (when (timerp ime--key-timer) (cancel-timer ime--key-timer))
         (message "ime: 处理服务端消息时出错：%s（M-x ime-reset 可以重来）" (error-message-string err)))))))

(defun ime--dispatch (m)
  (let ((type (alist-get 'type m)))
    (pcase type
      ("hello.ok" (ime--on-hello-ok m))
      ("hello.err" (ime--on-hello-err m))
      ("pong" (setq ime--ping-outstanding nil ime--missed 0))
      ("config" (ime--on-config (alist-get 'config m)))
      (_ (ime--on-reply m)))))

(defun ime--on-config (config)
  "设置页改了配置，服务端推来新的一份 CONFIG。心跳间隔变了就按新的重新计时。"
  (let ((old (ime--conf 'heartbeatMs)))
    (setq ime--config config)
    (ime--rebuild-seg-map)
    (ime--bind-keys)
    (when (and (eq ime--link 'online) (/= old (ime--conf 'heartbeatMs)))
      (ime--start-heartbeat))))

(defun ime--on-hello-ok (m)
  (setq ime--config (alist-get 'config m)
        ime--link 'online
        ime--reconnect-attempt 0
        ime--ping-outstanding nil
        ime--missed 0)
  (ime--rebuild-seg-map)
  (ime--bind-keys)
  (ime--start-heartbeat)
  (if ime--seg
      (ime--resume)
    (message "ime: 已连接"))
  (ime--refresh)
  (ime--drain))

(defun ime--on-hello-err (m)
  "登录失败：密码错、协议版本不对这类没法自动恢复的错误，不再重连。
输错太多次被暂时拒绝（locked_out）过一会儿就好，照样重连：输错的可能是本机别的客户端或设置页。"
  (let ((code (alist-get 'code m)))
    (if (equal code "locked_out")
        (ime--go-offline (format "登录失败：%s" (alist-get 'message m)))
      (when (equal code "bad_password")
        (setq ime--session-password nil))
      (setq ime--want-connection nil)
      (ime--go-offline nil)
      (message "ime: 登录失败：%s" (alist-get 'message m)))))

(defun ime--on-reply (m)
  "请求的回复：只认在等的那个 seq，过期的丢掉。"
  (let ((seq (alist-get 'seq m)))
    (when (and seq ime--pending (= seq (car ime--pending)))
      (setq ime--pending nil ime--resuming nil)
      (when (timerp ime--key-timer) (cancel-timer ime--key-timer))
      (setq ime--key-timer nil)
      (let ((seg-id (alist-get 'segId m))
            (cur (plist-get ime--seg :id)))
        (pcase (alist-get 'type m)
          ("seg.state"
           (when (equal seg-id cur)
             (setq ime--seg (plist-put ime--seg :state (alist-get 'state m)))
             (setq ime--seg (plist-put ime--seg :resumed nil))))
          ("seg.committed"
           (when (equal seg-id cur)
             (ime--finish-seg (lambda () (ime--commit-text (alist-get 'text m) seg-id)))))
          ("seg.cancelled"
           (when (equal seg-id cur)
             (ime--finish-seg (lambda () (ime--drop-seg (plist-get ime--seg :cancel))))))
          ("error"
           (ime--on-error m seg-id cur))))
      (ime--refresh)
      (ime--drain))))

(defun ime--on-error (m seg-id cur)
  (let ((code (alist-get 'code m)))
    (cond
     ;; 服务端没有这一段（重启过）：有副本就重建一次
     ((and (equal code "no_segment") (equal seg-id cur) (not (plist-get ime--seg :resumed)))
      (setq ime--seg (plist-put ime--seg :resumed t))
      (setq ime--queue nil)
      (ime--resume))
     ((and (member code '("no_segment" "bad_resume")) (equal seg-id cur))
      (message "ime: 服务端没法接着编辑这一段（%s），已按显示的文字上屏" (alist-get 'message m))
      (ime--commit-text (alist-get 'text (plist-get ime--seg :state))))
     (t (message "ime: 服务端出错：%s" (alist-get 'message m))))))

;;;; 发请求

(defun ime--request (obj)
  "发一个要等回复的请求，开始按键超时计时。"
  (let ((seq (ime--send obj)))
    (when seq
      (setq ime--pending (cons seq (ime--now)))
      (when (timerp ime--key-timer) (cancel-timer ime--key-timer))
      (setq ime--key-timer
            (run-at-time (/ (ime--conf 'keyTimeoutMs) 1000.0) nil
                         (lambda ()
                           (when (and ime--pending (= (car ime--pending) seq))
                             (ime--go-offline (format "按键 %d 毫秒没有回复" (ime--conf 'keyTimeoutMs))))))))
    seq))

(defun ime--resume ()
  "重连后把副本发回去，服务端重建这一段（架构第 2 节）。"
  (let* ((state (plist-get ime--seg :state))
         (context (plist-get ime--seg :context))
         (units (mapcar (lambda (u)
                          (append `((kind . ,(alist-get 'kind u)) (text . ,(alist-get 'text u)))
                                  (when (alist-get 'keys u) `((keys . ,(alist-get 'keys u))))
                                  (when (alist-get 'lockId u) `((lockId . ,(alist-get 'lockId u))))
                                  (when (alist-get 'edited u) '((edited . t)))))
                        (alist-get 'units state))))
    (setq ime--resuming t)
    (ime--request (append `((type . "seg.resume") (segId . ,(plist-get ime--seg :id))
                            (lang . ,(or (alist-get 'lang state) "zh"))
                            (cursor . ,(or (alist-get 'cursor state) 0)))
                          (when (alist-get 'picking state) '((picking . t)))
                          (when context `((context . ,context)))
                          `((units . ,(vconcat units)))))))

(defun ime--online-p ()
  (and (eq ime--link 'online) (not ime--resuming)))

(defun ime--drain ()
  "排队的输入一个一个处理：上一个回复回来之前，后面的先排着。"
  (while (and ime--queue (not ime--pending) (ime--online-p))
    (ime--handle (pop ime--queue))))

(defun ime--finish-seg (end)
  "服务端说段结束了：调 END 上屏或清掉，再处理后面还排着的键（比如回车后马上打的字）。"
  (let ((rest ime--queue)
        (buf (plist-get ime--seg :buffer)))
    (funcall end)
    (ime--replay rest buf)))

(defun ime--drain-offline (queue)
  "断线时还排着的键 QUEUE：回车按副本上屏，C-g 丢掉段，其余不起作用（需求 5.6，和断线后再按一样）。
段这样结束以后，后面的键接着按没有段处理。"
  (let ((buf (plist-get ime--seg :buffer)))
    (while (and queue ime--seg)
      (pcase (pop queue)
        (`(op "commit" . ,_) (ime--offline-seg-input "commit"))
        (`(undo . ,_) (ime--offline-seg-input "undoLock"))))
    (ime--replay queue buf)))

(defun ime--replay (inputs buf)
  "按下时还有段、轮到时段已经结束的键 INPUTS：在段所在的 BUF 里按没有段处理（架构 1.1）。
该开段的字开新的一段，后面的键跟进去；别的能打的字（该全角的标点换成全角）、粘贴的内容补进 buffer；其余的键丢掉。"
  (when (and inputs (buffer-live-p buf))
    (with-current-buffer buf
      (while (and inputs (not ime--seg))
        (let* ((input (pop inputs))
               (ch (pcase input
                     (`(key ,c . ,_) c)
                     (`(op "space" . ,_) " ")
                     (`(paste ,text) (ime--fit-buffer text))))
               (start (and ch (not (eq (car input) 'paste)) (ime--start-fields ch))))
          (cond
           (start (apply #'ime--start-seg start))
           ((and ch (not buffer-read-only))
            (setq ime--undo-watch nil)
            (insert (or (and (not (eq (car input) 'paste)) (ime--full-width (aref ch 0))) ch))
            (ime--minibuffer-changed buf)))))
      (when ime--seg
        (setq ime--queue (append ime--queue inputs))))))

(defun ime--enqueue (input)
  "INPUT 是 (op NAME)、(key CHAR-STRING)、(paste TEXT) 或 (undo TIME)。
TIME 是按 C-g / Esc 的时刻。
紧接着上一个键按的数字（`ime--fast-digit-p'），后面再跟一个 unseen。"
  (setq ime--queue (append ime--queue (list input)))
  (ime--drain))

(defun ime--handle (input)
  (when ime--seg
    (let ((id (plist-get ime--seg :id)))
      (pcase input
        (`(op ,name) (ime--seg-op id name))
        (`(key ,ch . ,unseen)
         (setq ime--last-undo-lock nil)
         (ime--request `((type . "seg.key") (segId . ,id) (key . ,ch) ,@(when unseen '((unseen . t))))))
        (`(paste ,text) (ime--handle-paste id text))
        (`(undo ,at) (ime--handle-undo id at))))))

(defun ime--seg-op (id name)
  (setq ime--last-undo-lock nil)
  (ime--request `((type . "seg.op") (segId . ,id) (op . ,name))))

(defun ime--handle-undo (id at)
  "AT 时按了 C-g / Esc：doubleCancelMs 内连按两次就取消整段（计时在客户端，架构第 2 节）。
只是取消候选的高亮、收起英文候选的那一下（state 的 dismiss）不算，免得手快把整段丢掉。
轮到这个键时才判断：前面的键都有回复了，副本是准的。"
  (let ((last ime--last-undo-lock)
        (dismiss (alist-get 'dismiss (alist-get 'candidates (plist-get ime--seg :state)))))
    (if (and last (not dismiss) (<= (- at last) (/ (ime--conf 'doubleCancelMs) 1000.0)))
        (progn (setq ime--seg (plist-put ime--seg :cancel t))
               (ime--seg-op id "cancel"))
      (ime--seg-op id "undoLock")
      (unless dismiss (setq ime--last-undo-lock at)))))

;;;; 粘贴进段里（需求 5.7，架构 2.5）

(defconst ime--paste-max 10000
  "一段里粘贴的内容加起来最多几个字，和 server/src/segment/paste.ts 的 MAX_PASTE_CHARS 一致。
超过的话重连时一条消息放不下，服务端会断开，所以先在这里查。")

(defconst ime--terminal-modes '(shell-mode eshell-mode term-mode vterm-mode eat-mode)
  "命令行的 buffer：粘贴的内容上屏时换行、Tab 换成空格，和 macOS 上的终端一样，一段就是一行命令。")

(defun ime--clean-paste (text)
  "TEXT 去掉文字属性、看不见的控制字符和进不了 JSON 的字符，换行统一成 \n。"
  (concat (cl-remove-if
           (lambda (ch) (or (and (< ch 32) (not (memq ch '(?\n ?\t)))) (<= 127 ch 159)
                            (<= #xD800 ch #xDFFF) (> ch #x10FFFF)))
           (string-to-list
            (string-to-multibyte
             (replace-regexp-in-string "\r\n?" "\n" (substring-no-properties text)))))))

(defun ime--clipboard ()
  "要粘贴的文字：和 `yank' 一样是 kill-ring 最新的一条，别的程序后来复制的也算（`interprogram-paste-function'）。
没有就是 nil。不动 kill-ring 里现在指着的位置。"
  (ignore-errors (current-kill 0 t)))

(defun ime--paste ()
  "把剪贴板的内容排进段里：按下时是什么就粘什么。"
  (let ((text (ime--clean-paste (or (ime--clipboard) ""))))
    (if (string-empty-p text)
        (message "ime: 剪贴板里没有文字")
      (ime--enqueue `(paste ,text)))))

(defun ime--handle-paste (id text)
  "轮到粘贴了：放得下就发给服务端。"
  (setq ime--last-undo-lock nil)
  (let ((used (cl-loop for u in (alist-get 'units (plist-get ime--seg :state))
                       when (equal (alist-get 'kind u) "paste") sum (length (alist-get 'text u)))))
    (if (> (+ used (length text)) ime--paste-max)
        (message "ime: %s，没粘贴"
                 (if (= used 0)
                     (format "有 %d 字，太长了（最多 %d）" (length text) ime--paste-max)
                   (format "加上已经粘的超过 %d 字" ime--paste-max)))
      (ime--request `((type . "seg.paste") (segId . ,id) (text . ,text))))))

(defun ime--fit-buffer (text)
  "TEXT 在当前 buffer 里上屏时的样子：命令行里换行、Tab 换成空格（字数不变）。"
  (if (apply #'derived-mode-p ime--terminal-modes)
      (subst-char-in-string ?\n ?\s (subst-char-in-string ?\t ?\s text))
    text))

;;;; minibuffer（M-x、swiper 的搜索框这类）
;;
;; minibuffer 开头是只读的提示文字（“Swiper: ”），后面才是输入。ivy 每个命令之后都把提示文字整个删掉重写，
;; 紧贴在它后面的位置会被带到最前面，用之前要先拉回来（`ime--settle-seg'）。

(defun ime--input-start ()
  "这个 buffer 里能打字的地方从哪里开始：minibuffer 是提示文字后面，其余是 buffer 开头。"
  (if (minibufferp) (minibuffer-prompt-end) (point-min)))

(defmacro ime--with-input (&rest body)
  "执行 BODY，在 minibuffer 里只看得见输入，看不见提示文字。光标不动。"
  (declare (indent 0) (debug t))
  `(save-excursion
     (save-restriction
       (when (minibufferp) (narrow-to-region (minibuffer-prompt-end) (point-max)))
       ,@body)))

(defun ime--seg-in-minibuffer-p ()
  (let ((buf (plist-get ime--seg :buffer)))
    (and (buffer-live-p buf) (minibufferp buf))))

(defun ime--settle-seg (&rest _)
  "段在 minibuffer 里时，提示文字重写以后把段的位置和画出来的段放回提示文字后面。
ivy 的异步搜索（counsel-rg 这类）不等命令结束就会重写，所以每次重画之前也调一次（`pre-redisplay-functions'）。"
  (when (ime--seg-in-minibuffer-p)
    (let ((marker (plist-get ime--seg :marker)))
      (with-current-buffer (plist-get ime--seg :buffer)
        (when (< marker (ime--input-start))
          (set-marker marker (ime--input-start)))
        (when (and (overlayp ime--overlay) (/= (overlay-start ime--overlay) marker))
          (move-overlay ime--overlay marker marker))
        (when (and (overlayp ime--bar-overlay) (< (overlay-start ime--bar-overlay) marker))
          (move-overlay ime--bar-overlay marker marker))))))

(defvar ime--minibuffer-timer nil)

(defun ime--minibuffer-changed (buf)
  "文字插进了 minibuffer BUF：让里面的列表按新的输入更新。
swiper、ivy、vertico、icomplete 都在命令之后（`post-command-hook'）才更新，上屏的文字是服务端回复时插进去的，
不算命令。等这条回复处理完（计时器）再替它们跑一遍；只跑这个 minibuffer 自己加的，全局的不跑。"
  (when (and (buffer-live-p buf) (minibufferp buf))
    (when (timerp ime--minibuffer-timer) (cancel-timer ime--minibuffer-timer))
    (setq ime--minibuffer-timer (run-at-time 0 nil #'ime--update-minibuffer buf))))

(defun ime--update-minibuffer (buf)
  (setq ime--minibuffer-timer nil)
  (let ((win (active-minibuffer-window)))
    (when (and win (eq (window-buffer win) buf))
      (with-selected-window win
        (let ((this-command 'self-insert-command))
          (dolist (f (buffer-local-value 'post-command-hook buf))
            (unless (eq f t)
              ;; 计时器里默认不能中断；搜索慢的时候要能接着打字、按 C-g
              (with-local-quit
                (condition-case err
                    (funcall f)
                  (error (message "ime: 更新列表时出错：%s" (error-message-string err))))))))))))

;;;; 段的开始、上屏、结束

(defun ime--context ()
  "光标前最多 contextChars 个字（需求第 11 节；Emacs 总能读到）。
去掉不是 Unicode 字符的：解码不了的原始字节、落单的代理码位进不了 JSON，`json-serialize' 会报错。"
  (let ((n (ime--conf 'contextChars)))
    (concat (cl-remove-if
             (lambda (ch) (or (<= #xD800 ch #xDFFF) (> ch #x10FFFF)))
             (string-to-list
              (string-to-multibyte
               (buffer-substring-no-properties (max (ime--input-start) (- (point) n)) (point))))))))

(defun ime--start-seg (&rest start)
  "在光标处开一段。START 是 seg.start 的字段，如 (keys . \"w\") 或 (lang . \"en\")。
打的第一个字母（keys）、M-j 从 buffer 里收进来的英文（text）先放进副本：回复回来之前断线也不会丢。"
  (let ((text (or (alist-get 'text start) (alist-get 'keys start)))
        (kind (if (alist-get 'keys start) "pending" "en"))
        (id (format "e%d" (setq ime--seg-counter (1+ ime--seg-counter))))
        (context (ime--context)))
    (setq ime--seg (list :id id :buffer (current-buffer) :window (selected-window)
                         :marker (copy-marker (point))
                         :context context
                         :state `((units . ,(mapcar (lambda (ch) `((kind . ,kind) (text . ,(string ch)))) text))
                                  (cursor . ,(length text))
                                  (lang . ,(or (alist-get 'lang start) "zh"))
                                  (text . ,(or text "")))))
    (setq ime--seg-here t ime--last-undo-lock nil ime--zh-here nil ime--last-key (ime--now))
    (when (minibufferp)
      (add-hook 'pre-redisplay-functions #'ime--settle-seg nil t))
    ;; 段里切中英的键跟着 ime-mode-map 里 `ime-switch' 的键走，用户改过键位也能马上生效
    (ime--rebuild-seg-map)
    (ime--request (append `((type . "seg.start") (segId . ,id))
                          start
                          `((context . ,context))))
    (ime--refresh)))

(defun ime--commit-text (text &optional learned-id)
  "把 TEXT 插到段的位置，结束这一段。光标原来在段那里就跟到上屏文字后面。
LEARNED-ID 是服务端已经学过的那段的 segId（seg.committed 时给）：插入后开始记上屏后的退格，
插不进去（buffer 只读、已关掉）就告诉服务端整段撤回学习，文字放进 kill-ring，不让它丢掉。"
  (ime--settle-seg)
  (let* ((buf (plist-get ime--seg :buffer))
         (win (plist-get ime--seg :window))
         (marker (plist-get ime--seg :marker))
         (len (length (or text "")))
         ;; 切到别的窗口才上屏的：那个窗口有自己的光标，插入时不会跟着走
         (follow (and (window-live-p win) (eq (window-buffer win) buf) (markerp marker)
                      (not (eq win (selected-window)))
                      (= (window-point win) marker))))
    (ime--end-seg)
    (when (and (> len 0) (buffer-live-p buf))
      (setq text (with-current-buffer buf (ime--fit-buffer text))))
    (when (> len 0)
      (let ((inserted
             (and (buffer-live-p buf) (markerp marker) (marker-buffer marker)
                  (with-current-buffer buf
                    (condition-case err
                        (progn
                          (if (= (point) marker)
                              (progn (goto-char marker) (insert text))
                            (save-excursion (goto-char marker) (insert text)))
                          (when follow (set-window-point win (+ marker len)))
                          t)
                      (error
                       ;; 只放进 kill-ring，不动系统剪贴板
                       (let ((interprogram-cut-function nil)) (kill-new text))
                       (message "ime: 文字没能插进去（%s），已放进 kill-ring，C-y 可以粘贴"
                                (error-message-string err))
                       nil))))))
        (when learned-id
          (if inserted
              (ime--start-undo-watch learned-id buf (+ marker 0) len)
            (ime--send `((type . "commit.undo") (segId . ,learned-id) (deleted . ,len)))))
        (when inserted (ime--minibuffer-changed buf))))
    (when (markerp marker) (set-marker marker nil))))

(defun ime--abandon-seg (&optional no-restore)
  "客户端自己丢掉段（比如关掉 ime-mode）：在线时告诉服务端取消，不等回复。
M-j 收进段的原文放回 buffer，除非 NO-RESTORE（buffer 正在关掉）。"
  (when ime--seg
    (when (eq ime--link 'online)
      (ime--send `((type . "seg.op") (segId . ,(plist-get ime--seg :id)) (op . "cancel"))))
    (ime--drop-seg (not no-restore))))

(defun ime--drop-seg (restore)
  "结束段，不上屏。RESTORE 非 nil 时把 M-j 收进段的原文放回原处。"
  (let ((original (and restore (plist-get ime--seg :original)))
        (marker (plist-get ime--seg :marker)))
    (if original
        (ime--commit-text original)
      (ime--end-seg)
      (when (markerp marker) (set-marker marker nil)))))

(defun ime--end-seg ()
  (let ((buf (plist-get ime--seg :buffer)))
    (when (buffer-live-p buf)
      (with-current-buffer buf
        (setq ime--seg-here nil)
        (ime--allow-lines 0)
        (remove-hook 'pre-redisplay-functions #'ime--settle-seg t))))
  (setq ime--seg nil ime--queue nil ime--last-undo-lock nil)
  (ime--refresh))

;;;; 显示：段画在光标处（overlay 的 before-string），不改 buffer

(defun ime--unit-shown (u)
  "单元 U 画出来的文字：粘贴的内容是一对符号括起来的开头和结尾，其余是原文。"
  (or (alist-get 'shown u) (alist-get 'text u)))

(defun ime--segment-string (state)
  "把段状态画成字符串：细/粗下划线、分隔符，光标所在的字带 `cursor' 属性。
段里还没有内容时画英文段的引导符（state 的 leader，反引号）：只是画出来，不算段的内容，不会上屏。"
  (let* ((units (alist-get 'units state))
         (cursor (or (alist-get 'cursor state) 0))
         (sep (ime--conf 'separator))
         (parts nil)
         (i 0))
    (dolist (u units)
      (when (alist-get 'sep u)
        (push (propertize sep 'face 'ime-separator-face) parts))
      (let ((s (propertize (copy-sequence (ime--unit-shown u))
                           'face (if (alist-get 'lockId u) 'ime-segment-locked-face 'ime-segment-face))))
        ;; 光标画在这个单元的第一个字上（和分隔符同一位置时画在分隔符右边，架构第 3 节）。
        ;; 用整数 1 不用 t：光标后面还有正文时 t 不起作用（v1 实测）。
        (when (= i cursor) (put-text-property 0 1 'cursor 1 s))
        (push s parts))
      (setq i (1+ i)))
    (when (and (null units) (alist-get 'leader state))
      (push (propertize (copy-sequence (alist-get 'leader state)) 'face 'ime-segment-face) parts))
    (apply #'concat (nreverse parts))))

(defun ime--refresh ()
  "按副本重画段和 minibuffer 里的候选。"
  (when (overlayp ime--overlay) (delete-overlay ime--overlay))
  (when (overlayp ime--bar-overlay) (delete-overlay ime--bar-overlay))
  (setq ime--overlay nil ime--bar-overlay nil)
  (ime--settle-seg)
  (when ime--seg
    (let ((buf (plist-get ime--seg :buffer))
          (marker (plist-get ime--seg :marker)))
      (when (buffer-live-p buf)
        (with-current-buffer buf
          (setq ime--overlay (make-overlay marker marker buf))
          (overlay-put ime--overlay 'priority 100)
          (if (minibufferp)
              (ime--draw-in-minibuffer nil)
            (overlay-put ime--overlay 'before-string
                         (ime--segment-string (plist-get ime--seg :state))))))))
  (ime--show-candidates)
  (when (fboundp 'ime--indicator) (ime--indicator)))

;;;; minibuffer 里的候选（需求第 8 节“Emacs 里的中英文状态”最后一条，架构 1.1）
;;
;; 格式沿用 v1：[编码]  1.候选 2.候选 …  页码。编码按单元列出，汉字是它的两个双拼键，
;; 光标处画 |，整个方括号最多占 20 列，长了只画光标附近；高亮的候选反色。
;; 有没有候选由服务端决定（state 里 candidates 不是 null）。

(defface ime-candidate-highlight-face
  '((t (:inverse-video t)))
  "minibuffer 里高亮的候选。默认反色：有些主题的 `highlight' 背景和默认背景几乎一样。")

(defface ime-candidate-code-face
  '((t (:inherit shadow)))
  "minibuffer 里候选前面的编码。")

(defvar ime--shown-candidates nil
  "最近一次显示在 echo area 里的候选字符串；用来判断该不该清掉，免得清掉别人的消息。")

(defvar ime--candidates-frame nil "候选最近一次显示在哪个 Frame 的 echo area 里。")

(defconst ime--code-width 20
  "候选前面的编码最多占几列，连两头的方括号在内（2026-12-25 Lenic 定，不做成设置）。")

(defun ime--code-string (state)
  "段的编码：汉字（和不合法的两键）写它的双拼键，没完成的键、英文、标点写原样，粘贴的内容只写个占位，
单元之间空一格（连续的英文字符连在一起），光标处画 |。太长时只留光标附近的，见 `ime--code-window'。"
  (let ((cursor (or (alist-get 'cursor state) 0))
        (before nil) (after nil)        ; 光标两边的编码，后画的在前
        (last-en nil)                   ; 前一个单元是英文，而且和现在这个在光标的同一边
        (i 0))
    (dolist (u (alist-get 'units state))
      (when (= i cursor) (setq last-en nil))
      (let* ((kind (alist-get 'kind u))
             (en (equal kind "en"))
             (tok (cond ((equal kind "paste") (string-join (ime--conf 'pasteMarks) "..."))
                        ((alist-get 'keys u))
                        (t (alist-get 'text u))))
             (tok (if (and en last-en) (concat (car (if (< i cursor) before after)) tok) tok)))
        (when (and en last-en) (if (< i cursor) (pop before) (pop after)))
        (if (< i cursor) (push tok before) (push tok after))
        (setq last-en en i (1+ i))))
    (ime--code-window before (nreverse after) (- ime--code-width 2))))

(defun ime--code-window (before after width)
  "光标左边的编码 BEFORE、右边的 AFTER（都是离光标近的在前）画成一行，光标是 |，最多占 WIDTH 列。
放不下时从光标往两边轮流加，藏起来的那一边画 …；离光标最近的一个就放不下时（很长的英文），画它靠光标的一截。"
  (let* ((left nil) (right nil)         ; 画出来的，按从左到右的顺序
         (draw (lambda (l r more-l more-r)
                 (string-join (append (and more-l '("…")) l '("|") r (and more-r '("…"))) " ")))
         (fits (lambda (&rest args) (<= (string-width (apply draw args)) width)))
         (more t))
    (while more
      (setq more nil)
      (when (and before (funcall fits (cons (car before) left) right (cdr before) after))
        (push (pop before) left)
        (setq more t))
      (when (and after (funcall fits left (append right (list (car after))) before (cdr after)))
        (setq right (append right (list (pop after)))
              more t)))
    ;; 一个都没放下的那一边：接着 … 画一截，两边都是这样就各占一半
    (let* ((room (- width (string-width (funcall draw left right before after))))
           (cut-l (and before (null left)))
           (cut-r (and after (null right)))
           (room-l (cond ((not cut-l) 0) (cut-r (/ room 2)) (t room))))
      (when cut-l
        (let ((tok (car before)))
          (setq left (list (concat "…" (cl-loop for i from 1 to (length tok)
                                                for part = (substring tok i)
                                                when (<= (string-width part) room-l) return part)))
                before nil)))
      (when cut-r
        (setq right (list (concat (truncate-string-to-width (car after) (- room room-l)) "…"))
              after nil)))
    (funcall draw left right before after)))

(defun ime--candidate-parts (state)
  "候选条的各部分：(编码 候选 … 页码)；候选条不显示时为 nil。"
  (let ((bar (alist-get 'candidates state)))
    (when bar
      (let* ((items (append (alist-get 'items bar) nil))
             (hl (or (alist-get 'highlight bar) 0))
             (cands (cl-loop for item in items
                             for i from 0
                             collect (let ((s (format "%d.%s" (1+ i) (alist-get 'text item))))
                                       (if (= i hl) (propertize s 'face 'ime-candidate-highlight-face) s))))
             (pages (or (alist-get 'pages bar) 1))
             (page (propertize (format "%d/%d" (1+ (or (alist-get 'page bar) 0)) pages)
                               'face 'ime-candidate-code-face))
             (code (propertize (format "[%s]" (ime--code-string state)) 'face 'ime-candidate-code-face)))
        (append (list code) cands (list page))))))

(defun ime--candidates-string (state)
  "候选条在 echo area 里的样子；候选条不显示时为 nil。"
  (let ((parts (ime--candidate-parts state)))
    (cond
     ((null parts) nil)
     ((equal (ime--conf 'barOrientation) "vertical") (string-join parts "\n"))
     (t (concat (car parts) "  " (string-join (butlast (cdr parts)) " ") "  " (car (last parts)))))))

(defun ime--fit-line (parts column width)
  "把候选条的各部分 PARTS 接在已经占了 COLUMN 列的一行后面，放不下 WIDTH 列就在两个候选之间换行。
不靠窗口自己折行：ivy 的 minibuffer 不折行，长出来的部分会看不见。"
  (let ((out "") (n (length parts)))
    (cl-loop for part in parts
             for i from 0
             ;; 和 echo area 里一样：编码后面、页码前面空两格，候选之间空一格
             for gap = (if (or (= i 0) (= i 1) (= i (1- n))) 2 1)
             for w = (string-width part)
             do (if (and (> column 0) (> (+ column gap w) width))
                    (setq out (concat out "\n" part) column w)
                  (setq out (concat out (make-string gap ?\s) part) column (+ column gap w))))
    out))

(defvar-local ime--mini-height nil "候选折行、放宽 `max-mini-window-height' 之前它的值。")

(defun ime--allow-lines (n)
  "候选折行多出 N 行时让 minibuffer 多长 N 行。
ivy 把高度限死在它的列表那么高，不放宽的话 Emacs 会把最上面的提示文字滚出去。N 是 0 时还原。"
  (when (or ime--mini-height (and (> n 0) (integerp max-mini-window-height)))
    (unless ime--mini-height (setq ime--mini-height max-mini-window-height))
    (setq-local max-mini-window-height (+ ime--mini-height n))
    (when (= n 0) (setq ime--mini-height nil))))

(defun ime--line-width (bol eol)
  "BOL 到 EOL 这一行现在占几列，算上别的包画在行里的字（vertico 的“1/5”）。"
  (apply #'+ (string-width (buffer-substring bol eol))
         (cl-loop for o in (overlays-in bol (1+ eol))
                  for s = (overlay-get o 'before-string)
                  when (stringp s) collect (string-width s))))

(defun ime--draw-in-minibuffer (parts)
  "段在 minibuffer 里：把段画在光标处，候选 PARTS（nil 是不显示）画在输入那一行的末尾（2026-12-23 Lenic 定）。
下面的列表不动。都用 after-string：vertico、icomplete 的列表也是同一个地方的 after-string，
优先级高的才排在前面。返回画出来的候选。"
  (when (overlayp ime--bar-overlay) (delete-overlay ime--bar-overlay))
  (setq ime--bar-overlay nil)
  (let* ((marker (plist-get ime--seg :marker))
         (seg (ime--segment-string (plist-get ime--seg :state)))
         (win (or (get-buffer-window (current-buffer) t) (minibuffer-window)))
         (inhibit-field-text-motion t)
         (eol (save-excursion (goto-char marker) (line-end-position)))
         (bol (save-excursion (goto-char marker) (line-beginning-position)))
         (bar (and parts
                   (ime--fit-line parts
                                  (+ (ime--line-width bol eol) (string-width seg))
                                  (1- (window-width win))))))
    (cond
     ((= eol marker)
      ;; 后面没有字：接在同一个 overlay 里，前后次序才是定的。光标在段尾时要有个字给它停，不然会跑到候选后面
      (let ((rest (if (and bar (/= (aref bar 0) ?\n)) (copy-sequence bar) (concat " " bar))))
        (unless (text-property-not-all 0 (length seg) 'cursor nil seg)
          (put-text-property 0 1 'cursor 1 rest))
        (setq seg (concat seg rest))))
     (bar
      (setq ime--bar-overlay (make-overlay eol eol))
      (overlay-put ime--bar-overlay 'priority 100)
      (overlay-put ime--bar-overlay 'after-string bar)))
    (overlay-put ime--overlay 'after-string seg)
    (ime--allow-lines (if bar (cl-count ?\n bar) 0))
    bar))

(defun ime--fast-digit-p (ev op)
  "段里按了 EV（OP 是它对应的操作）：是不是紧接着上一个键按的数字；顺便记下这个键。"
  (let* ((now (ime--now))
         (ch (and (not op) (ime--printable ev)))
         (fast (and ch (string-match-p "\\`[0-9]\\'" ch)
                    ime--last-key (< (- now ime--last-key) ime--fast-digit))))
    (cond ((member op '("candNext" "candPrev" "pageNext" "pagePrev")) (setq ime--last-key nil))
          ((or op ch) (setq ime--last-key now)))
    fast))

(defun ime--candidates-displayed-p ()
  "echo area 里现在显示的是不是我们的候选。
有 minibuffer 没退出时（比如 M-x 开着又切回了 buffer），`message' 的文字接在那个 minibuffer 后面，
不在 echo area 里，`current-message' 是 nil，要到 `minibuffer-message-overlay' 里看。"
  (or (equal (current-message) ime--shown-candidates)
      (and (overlayp minibuffer-message-overlay)
           (overlay-buffer minibuffer-message-overlay)
           (string-search ime--shown-candidates
                          (or (overlay-get minibuffer-message-overlay 'after-string) "")))))

(defun ime--clear-other-frame ()
  "候选原来显示在别的 Frame 里，现在选中的不是它了：把那边的清掉。
`message' 只管选中的 Frame，不清的话那边一直留着旧的候选，看着还有高亮，按空格却选不了。"
  (let ((frame ime--candidates-frame))
    (when (and frame (not (eq frame (selected-frame))))
      (setq ime--candidates-frame nil)
      ;; 那边的 echo area 早就没有内容了，只是没有重画
      (when (frame-live-p frame) (force-window-update (minibuffer-window frame))))))

(defun ime--show-candidates ()
  "按副本显示或清掉候选：段在 minibuffer 里时画在输入那一行后面，其余在 echo area。"
  (let* ((inside (and (overlayp ime--overlay) (ime--seg-in-minibuffer-p)))
         (parts (and ime--seg (ime--candidate-parts (plist-get ime--seg :state))))
         (s (and parts (not inside) (ime--candidates-string (plist-get ime--seg :state)))))
    (when inside
      (with-current-buffer (plist-get ime--seg :buffer)
        (setq s (ime--draw-in-minibuffer parts))))
    (ime--clear-other-frame)
    (cond
     (inside (setq ime--shown-candidates s))
     (s
      (unless (and (equal s (current-message)) (eq ime--candidates-frame (selected-frame)))
        (let ((message-log-max nil)) (message "%s" s)))
      (setq ime--shown-candidates s ime--candidates-frame (selected-frame)))
     (ime--shown-candidates
      (when (ime--candidates-displayed-p)
        (let ((message-log-max nil)) (message nil)))
      (setq ime--shown-candidates nil)))))

(defun ime--post-command ()
  "每个命令之后：按键会清掉 echo area，有候选时画回来；光标离开 M-j 切中文的地方就不再算中文。"
  (when (and ime--zh-here (not (ime--zh-here-p)))
    (setq ime--zh-here nil))
  (ime--settle-seg)
  (when (and ime--seg ime--shown-candidates)
    (ime--show-candidates)))

(add-hook 'post-command-hook #'ime--post-command)
(add-hook 'post-command-hook #'ime--watch-undo)
(add-hook 'kill-buffer-hook #'ime--seg-buffer-killed)
(add-hook 'minibuffer-exit-hook #'ime--seg-buffer-killed)
(add-hook 'window-selection-change-functions #'ime--check-seg-buffer)
(add-hook 'window-buffer-change-functions #'ime--check-seg-buffer)

;;;; 段内按键

(defun ime--canonical-key (ev)
  "把一个按键事件变成可比较的形式：(修饰键集合 . 基本键)。
Backspace、Return 这类功能键先换成它们在 Emacs 里的字符（DEL、RET），
这样配置里写的 DEL / RET 在图形界面和终端里都对得上。"
  (let ((ev (pcase ev ('backspace ?\d) ('return ?\r) ('kp-enter ?\r) ('tab ?\t) (_ ev))))
    (cons (sort (copy-sequence (event-modifiers ev)) #'string<)
          (event-basic-type ev))))

(defun ime--keys-event (keys)
  "按键序列 KEYS 的最后一个事件；终端里 Meta 键以 ESC 前缀发来，合成带 meta 的事件。"
  (if (and (= (length keys) 2) (eql (aref keys 0) ?\e) (characterp (aref keys 1)))
      (event-apply-modifier (aref keys 1) 'meta 27 "M-")
    (aref keys (1- (length keys)))))

(defun ime--op-of (ev)
  "事件 EV 在服务端键位表里对应的操作名（字符串），没有就 nil。"
  (let ((key (ime--canonical-key ev)))
    (cl-loop for (op . keys) in (ime--conf 'keymap)
             when (cl-some (lambda (k)
                             (let ((v (ignore-errors (key-parse k))))
                               (and v (> (length v) 0)
                                    (equal key (ime--canonical-key (aref v (1- (length v))))))))
                           keys)
             return (symbol-name op))))

(defun ime--printable (ev)
  "EV 是不带修饰键、能打出字的键时返回这个字的字符串。
小键盘的键（kp-1、kp-add 这类）算它们打出来的字；¥ 这类不在 ASCII 里的字也算。"
  (let ((ch (if (symbolp ev) (get ev 'ascii-character) ev)))
    (when (and (characterp ch)
               (or (<= 32 ch 126) (<= #xA0 ch #x10FFFF))
               (not (<= #xD800 ch #xDFFF)))
      (string ch))))

(defun ime--switch-keys ()
  "`ime-mode-map' 里绑到 `ime-switch' 的键：设置页定的（默认 M-j），和用户自己绑的。
只认一个键的（终端里的 ESC x 也算一个），
段里要拿最后一个事件来比较。"
  (when (and (boundp 'ime-mode-map) (keymapp ime-mode-map))
    (cl-remove-if-not
     (lambda (k) (or (= (length k) 1)
                     (and (= (length k) 2) (eql (aref k 0) ?\e) (characterp (aref k 1)))))
     (where-is-internal #'ime-switch (list ime-mode-map)))))

(defun ime--switch-key-p (ev)
  (let ((key (ime--canonical-key ev)))
    (cl-some (lambda (k) (equal key (ime--canonical-key (ime--keys-event k))))
             (ime--switch-keys))))

(defun ime--seg-input (ev)
  "段里按了 EV：按键位表转成操作，可打印字符原样输入，其余键不起作用（需求 5.2）。
切换中英：键位表里 toggleLang 的键（默认 M-j）和 `ime-switch' 的键（换过键位时）都发 toggleLang，
同一个键两边都有也只发一次。"
  (ime--back-to-seg)
  (let* ((op (or (ime--op-of ev) (and (ime--switch-key-p ev) "toggleLang")))
         (unseen (and (ime--fast-digit-p ev op) '(unseen))))
    (cond
     ;; 断线时（重连后正在重建段时不算，键先排着）
     ((not (eq ime--link 'online)) (ime--offline-seg-input op))
     ((equal op "undoLock") (ime--enqueue `(undo ,(ime--now))))
     ((equal op "paste") (ime--paste))
     (op (ime--enqueue `(op ,op)))
     ((ime--printable ev)
      (ime--enqueue `(key ,(ime--printable ev) ,@unseen))))))

(defun ime--back-to-seg ()
  "滚动会把光标带离段，接着按键时先回到段那里。"
  (ime--settle-seg)
  (let ((marker (plist-get ime--seg :marker)))
    (when (and (eq (plist-get ime--seg :buffer) (current-buffer)) (/= (point) marker))
      (goto-char marker))))

(defun ime--offline-seg-input (op)
  "断线时有段：Enter 按副本原样上屏，单按一次 C-g 丢掉，其他键不起作用（需求 5.6）。"
  (pcase op
    ("commit" (ime--commit-text (alist-get 'text (plist-get ime--seg :state))))
    ("undoLock" (ime--abandon-seg) (message "ime: 已丢掉没上屏的段"))
    (_ (message "ime: 服务端已断开：回车按显示的文字上屏，C-g 丢掉"))))

(defun ime-seg-key ()
  "段里的按键都走这里。"
  (interactive)
  (if (not ime--seg)
      ;; 段刚结束（比如上一个键提交了）还没来得及关掉段内键位：照常执行
      (ime--passthrough (this-command-keys-vector))
    (ime--seg-input (ime--keys-event (this-command-keys-vector)))))

(defconst ime--system-events
  '(switch-frame select-window focus-in focus-out mouse-movement delete-frame
    iconify-frame make-frame-visible move-frame config-changed-event)
  "有段时照常处理的系统事件。")

(defun ime--wheel-event-p (type)
  "TYPE 是不是滚轮。终端里滚轮是 mouse-4 到 mouse-7。"
  (string-match-p "\\(?:wheel-\\(?:up\\|down\\|left\\|right\\)\\|mouse-[4-7]\\)\\'" (symbol-name type)))

(defun ime--click-event-p (type)
  "TYPE 是不是点完或者拖完鼠标（松开的那一下）；刚按下的 down-mouse-1 不算。"
  (let ((name (symbol-name type)))
    (and (string-match-p "\\(?:\\`\\|-\\)mouse-[0-9]+\\'" name)
         (not (string-match-p "\\(?:\\`\\|-\\)down-" name)))))

(defun ime--run-mouse (ev)
  "执行鼠标事件 EV 在没有段时的原绑定。连着滚、连着点时没有单独绑定的，用单次的。"
  (let* ((once (intern (replace-regexp-in-string "\\(?:double\\|triple\\)-" "" (symbol-name (car ev)))))
         (cmd (let ((ime--seg-here nil))
                (or (key-binding (vector ev) t) (key-binding (vector once) t)))))
    (when (commandp cmd)
      (setq this-command cmd)
      (call-interactively cmd nil (vector ev)))))

(defun ime--click (ev)
  "有段时点了鼠标：先上屏，再在点的地方照常处理 EV（和 macOS 上点别处一样）。
EV 里的位置是上屏前的，上屏的文字会把后面的字往后推，要跟着改；点在段上时光标落到上屏文字后面。"
  (let* ((buf (plist-get ime--seg :buffer))
         (spots (mapcar (lambda (p)
                          (and (posnp p)
                               (windowp (posn-window p))
                               (eq (window-buffer (posn-window p)) buf)
                               (integerp (posn-point p))
                               (with-current-buffer buf (copy-marker (posn-point p) t))))
                        (cdr ev))))
    (ime--commit-now)
    (ime--run-mouse
     (cons (car ev)
           (cl-mapcar (lambda (p spot)
                        (if (not spot)
                            p
                          (let ((pos (marker-position spot))
                                (new (copy-sequence p)))
                            (set-marker spot nil)
                            (when (integerp (nth 1 new)) (setf (nth 1 new) pos))
                            (when (nth 4 new) (setf (nth 4 new) nil)) ; 点在段上时是段的显示文字，已经没有了
                            (when (nth 5 new) (setf (nth 5 new) pos))
                            new)))
                      (cdr ev) spots)))))

(defun ime-seg-other ()
  "段里别的键（鼠标、功能键等）：系统事件和滚轮照常处理，点鼠标先上屏再照常处理，其余不起作用。"
  (interactive)
  (let* ((keys (this-command-keys-vector))
         (ev (aref keys (1- (length keys))))
         (type (if (consp ev) (car ev) ev)))
    (cond
     ((and (symbolp type)
           (or (memq type ime--system-events) (string-prefix-p "ns-" (symbol-name type))))
      (ime--passthrough keys))
     ((null ime--seg) (ime--passthrough keys))
     ((and (consp ev) (symbolp type) (ime--wheel-event-p type)) (ime--run-mouse ev))
     ((and (consp ev) (symbolp type) (ime--click-event-p type)) (ime--click ev))
     (t (ime--seg-input ev)))))

(defun ime--passthrough (keys)
  "执行 KEYS 在没有段时的原绑定。
`this-command' 也换成它：补全弹窗（company、corfu）、electric 这类靠它认出是不是在打字。"
  (let ((cmd (let ((ime--seg-here nil) (ime-mode nil)) (key-binding keys t))))
    (when (commandp cmd)
      (setq this-command cmd)
      (call-interactively cmd))))

(defun ime--key-vectors (kbd)
  "KBD（Emacs 写法）按下时实际会发来的按键序列，绑键时都要绑上；写错了是 nil。
M-S-d 在图形界面里实际发来的是 M-D；C-SPC 在终端里是 C-@。"
  (let ((v (ignore-errors (key-parse kbd))))
    (when (and v (> (length v) 0))
      (let* ((ev (aref v (1- (length v))))
             (mods (event-modifiers ev))
             (base (event-basic-type ev)))
        (cond
         ((and (memq 'shift mods) (characterp base) (<= ?a base ?z))
          (list v (vector (event-convert-list (append (remq 'shift mods) (list (upcase base)))))))
         ((equal v (key-parse "C-SPC")) (list v (key-parse "C-@")))
         (t (list v)))))))

(defvar ime--seg-map nil "有段时生效的键位，由服务端的键位表生成。")

(defun ime--build-seg-map ()
  (let ((map (make-sparse-keymap)))
    ;; 默认绑定：没列出的键都不起作用（系统事件除外，见 `ime-seg-other'）
    (define-key map [t] #'ime-seg-other)
    ;; 可打印字符
    (dolist (ch (number-sequence 32 126))
      (define-key map (vector ch) #'ime-seg-key))
    ;; Meta + 可打印字符：图形界面的 M-x 和终端的 ESC x 都存在 ESC 前缀下。
    ;; 跳过 ESC [ 和 ESC O，免得把终端还没读完的转义序列（方向键等）吞掉（v1 踩过）。
    (dolist (ch (number-sequence 32 126))
      (unless (memq ch '(?\[ ?O))
        (define-key map (vector ?\e ch) #'ime-seg-key)))
    ;; 键位表里的键（C-g、方向键、DEL、RET 等）显式绑上，不靠默认绑定：
    ;; 有显式绑定时 Emacs 不会把 <backspace> 这类键翻译成别的键
    (dolist (entry (ime--conf 'keymap))
      (dolist (k (cdr entry))
        (dolist (v (ime--key-vectors k))
          (define-key map v #'ime-seg-key))))
    (dolist (k '([backspace] [return] [kp-enter] [escape] [tab]))
      (define-key map k #'ime-seg-key))
    ;; `ime-switch' 的键（用户可能换过；默认的 M-j 上面已经绑了）
    (dolist (k (ime--switch-keys))
      (define-key map k #'ime-seg-key))
    map))

(defvar ime--emulation-alist nil)

(defun ime--rebuild-seg-map ()
  (setq ime--seg-map (ime--build-seg-map))
  (setq ime--emulation-alist `((ime--seg-here . ,ime--seg-map))))

(ime--rebuild-seg-map)
(add-to-list 'emulation-mode-map-alists 'ime--emulation-alist)

;;;; 上屏后退格撤回学习（架构第 3 节 commit.undo）
;;
;; 上屏后时间窗（undoWindowMs，默认 2 秒）内连按退格，每按一次重新计时，就告诉服务端从刚上屏那段末尾
;; 一共删了几个字，服务端按“当时上屏的就是剩下那些字”重学。按了别的键、光标挪了、换了 buffer、
;; 删到这段开头之前，就停止计数。只管最近一次上屏的那段。

(defvar ime--undo-watch nil
  "最近一次上屏的那段：plist :id :buffer :point（期望的光标）:size（期望的 buffer 大小）
:length :deleted :at（上屏或上次退格的时间）。")

(defun ime--undo-place (pos)
  "POS 和 buffer 大小，用来认出“正好退格删了一个字”。
minibuffer 里只看输入那一行，从提示文字后面算起：提示文字和下面的列表随时会变。"
  (if (minibufferp)
      (let ((start (minibuffer-prompt-end))
            (inhibit-field-text-motion t))
        (cons (- pos start) (- (save-excursion (goto-char pos) (line-end-position)) start)))
    (cons pos (buffer-size))))

(defun ime--start-undo-watch (id buf start len)
  (with-current-buffer buf
    (pcase-let ((`(,point . ,size) (ime--undo-place (+ start len))))
      (setq ime--undo-watch (list :id id :buffer buf :point point :size size
                                  :length len :deleted 0 :at (ime--now))))))

(defconst ime--backspace-events '(?\d backspace))

(defun ime--watch-undo ()
  "每个命令之后：刚才是不是从上屏那段末尾退格删了一个字。"
  (let ((w ime--undo-watch)
        (place (and ime--undo-watch (ime--undo-place (point)))))
    (when (and w (not (memq this-command '(ime-seg-key ime-seg-other))))
      (if (and (eq (current-buffer) (plist-get w :buffer))
               (memq last-command-event ime--backspace-events)
               (eq ime--link 'online)
               (<= (- (ime--now) (plist-get w :at)) (/ (ime--conf 'undoWindowMs) 1000.0))
               (< (plist-get w :deleted) (plist-get w :length))
               (= (car place) (1- (plist-get w :point)))
               (= (cdr place) (1- (plist-get w :size))))
          (let ((deleted (1+ (plist-get w :deleted))))
            (setq ime--undo-watch
                  (plist-put (plist-put (plist-put (plist-put w :deleted deleted)
                                                   :point (car place))
                                        :size (cdr place))
                             :at (ime--now)))
            (ime--send `((type . "commit.undo") (segId . ,(plist-get w :id)) (deleted . ,deleted))))
        (setq ime--undo-watch nil)))))

;;;; 兜底：段所在的 buffer 关掉或不再显示、M-x ime-reset

(defun ime--seg-buffer-killed ()
  "段所在的 buffer 被关掉、所在的 minibuffer 退出：段丢掉（在线时告诉服务端取消）。"
  (when (and ime--seg (eq (plist-get ime--seg :buffer) (current-buffer)))
    (ime--abandon-seg 'no-restore)))

(defun ime--check-seg-buffer (&rest _)
  "选中的窗口换成了别的 buffer：按现在显示的文字提交这一段（和别的输入法失去焦点时一样）。
只是换到别的 frame 或别的程序（buffer 还在选中的窗口里）时不提交。"
  (when (and ime--seg
             (not (minibufferp (window-buffer (selected-window))))
             (not (eq (window-buffer (selected-window)) (plist-get ime--seg :buffer))))
    (ime--commit-current)))

(defun ime--commit-current ()
  "提交现在的段：在线时走服务端（学习），断线时按副本上屏。"
  ;; 排着的键是在这一段里按的，先处理完再提交：丢掉的话，M-j 刚收进来的英文会没转换就上屏
  (if (ime--online-p)
      (ime--enqueue '(op "commit"))
    (ime--commit-text (alist-get 'text (plist-get ime--seg :state)))))

(defun ime--commit-now ()
  "提交现在的段，等它上了屏再返回。服务端一直没回（按键超时会判定断开）就按副本上屏。"
  (ime--commit-current)
  (while (and ime--seg (ime--online-p) (or ime--pending ime--queue))
    (accept-process-output nil 0.02))
  (when ime--seg
    (ime--commit-text (alist-get 'text (plist-get ime--seg :state)))))

(defun ime--commit-elsewhere ()
  "要在这个 buffer 里开段了，别的 buffer 里还有段：先把它上屏。
换 buffer 时本来会提交（`ime--check-seg-buffer'），但要等重画；换到另一个终端的 Frame 里，
第一个键和换 Frame 是一起来的，比重画早。在 minibuffer 里打字也不会提交原来的段，到这里才提交。"
  (when (and ime--seg (not (eq (plist-get ime--seg :buffer) (current-buffer))))
    (ime--commit-now)))

(defun ime--web-url (path)
  "服务端上网页 PATH 的地址：和 `ime-server-url' 同一个主机和端口，ws 换成 http、wss 换成 https。"
  (if (string-match "\\`ws\\(s?\\)://\\([^/?#]+\\)" ime-server-url)
      (format "http%s://%s%s" (match-string 1 ime-server-url) (match-string 2 ime-server-url) path)
    (user-error "ime: 服务端地址不对：%s" ime-server-url)))

(defun ime-open-settings ()
  "用浏览器打开设置页，在那里登录、改配置（`browse-url'）。"
  (interactive)
  (browse-url (ime--web-url "/web/settings.html")))

(defun ime-reset ()
  "出了毛病时重来：丢掉没上屏的段和排着的键，重新连接服务端。"
  (interactive)
  (ime--abandon-seg)
  (setq ime--queue nil ime--pending nil ime--resuming nil ime--undo-watch nil)
  (ime-connect)
  (message "ime: 已重来"))

;;;; 中英文状态（需求第 8 节“Emacs 里的中英文状态”、第 9 节）
;;
;; 整个 Emacs 一个手动状态 `ime--lang'（中文 / 英文）。手动状态是中文时，还要看光标前：
;; 光标在汉字后面才接着输入中文，其余地方是英文（这时用 M-j 把打好的字母转成中文）。
;; 光标颜色表示现在打字母会怎样：中文绿、英文蓝、断开红；没开 ime-mode 的 buffer 用主题的颜色。
;; 切换用 M-j（`ime-switch'，代替单按 Shift，Emacs 收不到单独按下的修饰键），见下面“M-j”一节。

(defcustom ime-chinese-context-function #'ime-chinese-context-p
  "手动状态是中文时，判断光标处该不该接着输入中文的函数，返回非 nil 表示中文。"
  :type 'function)

(defcustom ime-cursor-color-chinese "#88E098" "中文状态的光标颜色。" :type 'string)
(defcustom ime-cursor-color-english "#6CA8F0" "英文状态的光标颜色。" :type 'string)
(defcustom ime-cursor-color-disconnected "red" "没连上服务端时的光标颜色。" :type 'string)

(defun ime-chinese-context-p ()
  "光标前是汉字或中文标点就是中文，行首（缩进以内）和其余地方是英文。
数字和中文里也用半角的符号跳过，看它们前面：“有3”“六合彩-”后面接着是中文（和段里、macOS 一样，
符号和 server/src/segment/punct.ts 的 HALF_WIDTH 一致）。逗号、句号、括号这些不跳过，后面是英文。"
  (ime--with-input
    (unless (<= (point) (save-excursion (back-to-indentation) (point)))
      (save-excursion
        (skip-chars-backward "-*#+=%&@|~0-9")
        (let ((ch (char-before)))
          (and ch (string-match-p "\\cc" (string ch))))))))

(defun ime--zh-here-p ()
  (and ime--zh-here (eq (car ime--zh-here) (current-buffer)) (= (cdr ime--zh-here) (ime--input-offset))))

(defun ime--input-offset ()
  "光标离能打字的地方的开头多远（minibuffer 里的提示文字会变长变短，不能记绝对位置）。"
  (- (point) (if (minibufferp) (minibuffer-prompt-end) 0)))

(defun ime--chinese-p ()
  "现在在光标处打字母会不会开一段中文。"
  (and (eq ime--lang 'zh) (or (ime--zh-here-p) (funcall ime-chinese-context-function))))

(defun ime--theme-cursor-color ()
  (let ((color (face-background 'cursor nil t)))
    (if (and (stringp color) (not (string-prefix-p "unspecified" color)))
        color
      (face-foreground 'default nil t))))

(defvar ime--theme-cursor-color nil
  "打开第一个 ime-mode 之前的光标颜色，都关掉后还原。")

(defun ime--indicator-color ()
  (cond ((not ime-mode) (or ime--theme-cursor-color (ime--theme-cursor-color)))
        ((not (eq ime--link 'online)) ime-cursor-color-disconnected)
        ((and ime--seg (eq (plist-get ime--seg :buffer) (current-buffer)))
         (if (equal (alist-get 'lang (plist-get ime--seg :state)) "en")
             ime-cursor-color-english
           ime-cursor-color-chinese))
        ((ime--chinese-p) ime-cursor-color-chinese)
        (t ime-cursor-color-english)))

(defun ime--indicator ()
  "按当前 buffer 的状态设光标颜色（颜色没变不重设）。"
  (ignore-errors
    (let ((color (ime--indicator-color)))
      (when (and (stringp color) (not (equal color (frame-parameter nil 'cursor-color))))
        (set-cursor-color color)))))

(defun ime--flip-lang ()
  "没有段、光标前也没有字母时按 M-j：把光标颜色反过来。
绿（中文）→ 整个 Emacs 切成英文；蓝（英文）→ 切成中文，并且光标在这里时就算中文，
不管光标前是不是汉字（不然行首、空格后面切了也还是蓝的）。"
  (if (ime--chinese-p)
      (setq ime--lang 'en ime--zh-here nil)
    (setq ime--lang 'zh ime--zh-here (cons (current-buffer) (ime--input-offset))))
  (message "ime: %s" (if (ime--chinese-p) "中文" "英文"))
  (ime--indicator))

;;;; 没有段时：中文状态下的字母、反引号开启一段

(defun ime--start-fields (ch)
  "没有段时在光标处打 CH（一个字的字符串）会开的段：返回 seg.start 的字段，不开段时是 nil。"
  (cond
   ((or (not (ime--online-p)) buffer-read-only) nil)
   ((string= ch (ime--conf 'englishKey)) '((lang . "en")))
   ((and (<= ?a (aref ch 0) ?z) (ime--chinese-p)) `((keys . ,ch)))))

(defun ime-self-insert ()
  "ime-mode 里字母和反引号的命令：在线、中文状态下开启一段，否则照常输入。"
  (interactive)
  (let* ((ch last-command-event)
         (start (and (characterp ch) (ime--start-fields (string ch)))))
    (when start (ime--commit-elsewhere))
    (if (and start (not ime--seg))
        (apply #'ime--start-seg start)
      (ime--passthrough (this-command-keys-vector)))))

;; 开着 delete-selection-mode 时，选中文字再打字会换掉选中的，和 `self-insert-command' 一样
;; （有的补全、成对括号要把选中的文字包起来，那时不删）
(put 'ime-self-insert 'delete-selection
     (lambda () (not (run-hook-with-args-until-success 'self-insert-uses-region-functions))))

;;;; M-j：转换或切换中英（`ime-switch'）
;;
;; 一个键管“变成另一种语言”，代替单按 Shift：
;;   这个 buffer 没开输入法  先打开；光标前有字母或英文标点就转成一段，没有就只是打开
;;   有段                    发 toggleLang（由段内键位处理，段不断）：段里是中文就切到英文；是英文就切到中文，
;;                           光标左边紧挨着的字母（和一个英文标点）先转成中文，再按一次还原，都由服务端做
;;   光标前有字母、英文标点  把它们转成一段（英文状态下也一样，需求第 8 节）；再按一次还原，整段取消时放回原文
;;   光标前没有要转的        把光标颜色反过来（`ime--flip-lang'）
;;   断开、正在连接          不起作用，只提示（需求第 9 节“Shift 切换无效”）

(defconst ime--convert-max 100 "M-j 一次最多转几个字符（服务端 seg.start 的 text 的上限）。")

(defconst ime--brackets '((?\) . ?\() (?\] . ?\[) (?} . ?{) (?> . ?<)) "半角的右括号和它的左括号。")

(defun ime--unpaired-p (open close beg end)
  "BEG 到 END 之间 CLOSE 左边还有没配对的 OPEN。"
  (let ((depth 0))
    (dolist (ch (string-to-list (buffer-substring-no-properties beg end)))
      (cond ((eql ch open) (setq depth (1+ depth)))
            ((and (eql ch close) (> depth 0)) (setq depth (1- depth)))))
    (> depth 0)))

(defun ime--convertible-punct-p (pos)
  "POS 左边紧挨着的是不是 M-j 要跟着转成中文的英文标点。
规则和段里一样（需求第 8 节“段内切换和转换”，server/src/segment/punct.ts 的 convertSymbol），
段里看的是段的内容，这里看的是 buffer 里这一行：小数点、10:30 里的冒号不转；
右括号和引号在左边有没配对的另一半时不转，免得 foo() 变成一半全角。"
  (let ((ch (char-before pos))
        (bol (save-excursion (goto-char pos) (line-beginning-position)))
        (digit (lambda (c) (and c (<= ?0 c ?9))))
        (letter (lambda (c) (and c (or (<= ?a c ?z) (<= ?A c ?Z))))))
    (and ch
         (> pos bol)
         (memq ch (string-to-list ",.?!:;^'\"()<>[]{}$"))
         (let ((left (char-before (1- pos))))
           (cond
            ((eql ch ?.) (not (funcall digit left)))
            ((memq ch '(?, ?:)) (not (and (funcall digit left) (funcall digit (char-after pos)))))
            ((assq ch ime--brackets) (not (ime--unpaired-p (cdr (assq ch ime--brackets)) ch bol (1- pos))))
            ((memq ch '(?\" ?'))
             ;; 左边有奇数个，说明这个是右边那半；don't 里的撇号不是引号，不数
             (cl-evenp (cl-loop for i from bol below (1- pos)
                                count (and (eql (char-after i) ch)
                                           (not (and (eql ch ?')
                                                     (funcall letter (char-before i))
                                                     (< (1+ i) (1- pos))
                                                     (funcall letter (char-after (1+ i)))))))))
            (t t))))))

(defun ime--text-before-point ()
  "光标前要转换的英文：先跳过空白，再往前取连续的字母（和双拼的 ;），遇到空格、标点、汉字为止；
左边紧挨着一个英文标点时一起转。光标紧挨着英文标点、没有字母时只转这个标点。
这段字母里有大写字母时是英文单词，不转换。
返回 (起点 终点 英文)，终点是光标（跳过的空白也一起换掉）；没有要转的返回 nil，太长返回 `too-long'。"
  (ime--with-input
    (save-excursion
      (let ((end (point)) code-end beg)
        (skip-chars-backward " \t")
        (setq code-end (point))
        (skip-chars-backward "a-zA-Z;")
        ;; 分号只能是音节的第二个键：开头的分号不算编码，是普通的标点
        (while (and (< (point) code-end) (eql (char-after) ?\;)) (forward-char 1))
        (setq beg (point))
        (when (and (if (= beg code-end)
                       (= code-end end)   ; 没有字母：标点要紧挨着光标
                     (let ((case-fold-search nil))
                       (not (string-match-p "[A-Z]" (buffer-substring-no-properties beg code-end)))))
                   (progn (when (ime--convertible-punct-p beg) (setq beg (1- beg)))
                          (< beg code-end)))
          (if (> (- code-end beg) ime--convert-max)
              'too-long
            (list beg end (buffer-substring-no-properties beg code-end))))))))

;;;###autoload
(defun ime-switch ()
  "M-j：有段时切换段里的中英；没有段时把光标前的字母和英文标点转成一段，没有就切换中英（代替单按 Shift）。
这个 buffer 没开输入法时先打开。建议绑到全局：(global-set-key (kbd \"M-j\") #\\='ime-switch)"
  (interactive)
  (let ((opening (not ime-mode)))
    (when opening (ime-mode 1))
    (when (ime--online-p) (ime--commit-elsewhere))
    (cond
     ((not (ime--online-p))
      (message "ime: %s" (if (eq ime--link 'connecting)
                             "正在连接服务端，连上后再按一次"
                           "没连上服务端，只能输入英文")))
     ;; 段里按 M-j 由段内键位处理；走到这里是 M-x 调的
     (ime--seg (ime--enqueue '(op "toggleLang")))
     (t
      (let ((found (ime--text-before-point)))
        (cond
         ((and found buffer-read-only) (message "ime: buffer 是只读的"))
         ((eq found 'too-long) (message "ime: 光标前连着的字母超过 %d 个，不转换" ime--convert-max))
         (found
          ;; 原文收进一个英文段，再在段里切换：怎么转、再按一次怎么还原，都和段里按 M-j 一样，只有服务端一份规则
          (pcase-let* ((`(,beg ,end ,text) found)
                       (original (buffer-substring beg end)))
            (delete-region beg end)
            (ime--start-seg '(lang . "en") `(text . ,text))
            (setq ime--seg (plist-put ime--seg :original original))
            (ime--enqueue '(op "toggleLang"))))
         (opening (message "ime: 已打开（%s）" (if (ime--chinese-p) "中文" "英文")))
         (t (ime--flip-lang))))))))

(define-obsolete-function-alias 'ime-convert-at-point #'ime-switch "0.3.0"
  "M-j 原来只转换，现在也管切换中英。")

;;;; 没有段时的标点（需求第 7 节，架构 1.1 第 3 个 PR 的第 8 条）
;;
;; 光标是绿的（`ime--chinese-p'）时，标点出全角，直接插进 buffer，不开段。
;; 当场在客户端换，不发给服务端：光标前的整行都读得到，用不着问；撤销、覆盖模式、键盘宏、自动配对、
;; 补全弹窗都和自己打了一个全角标点一样，也不会因为服务端慢而卡住或丢键。
;;
;; 键位放在 `ime--punct-map'（`ime-mode-map' 的父键位表），用带 :filter 的绑定：
;; 只有真的要换成全角时才有绑定，别的时候这个键原来是什么就是什么，一点不碰。

(defconst ime--punct
  '((?' "‘" "’") (?\" "“" "”") (?_ . "——") (?^ . "……") (?\] . "】") (?\[ . "【") (?? . "？")
    (?> . "》") (?< . "《") (?\; . "；") (?: . "：") (?/ . "、") (?. . "。") (?, . "，")
    (?\) . "）") (?\( . "（") (?$ . "￥") (?! . "！") (?} . "』") (?{ . "『"))
  "半角 → 全角标点，引号是左右两个。
和 server/src/segment/punct.ts 的 TABLE 一致，tools/test/emacs.test.ts 会对两边。")

(defcustom ime-typing-commands '(sgml-slash nxml-electric-slash tex-insert-quote TeX-insert-quote)
  "除了 `self-insert-command' 这类，还有哪些命令是在打一个标点。
没有段时，标点键绑的是这些命令才换成全角；绑着别的命令（只读 buffer 里的快捷键这类）一律不动。
有 `delete-selection' 属性的（c-electric-* 这类）不用列，认得出来。"
  :type '(repeat function))

;; 没装的模式列着也没关系；从这些模式派生的（mhtml、js2、svelte 这类）不用列
(defcustom ime-web-modes
  '(sgml-mode html-ts-mode nxml-mode web-mode vue-mode vue-html-mode vue-ts-mode astro-ts-mode
    js-base-mode js-mode typescript-mode typescript-ts-base-mode)
  "写网页的模式。这里汉字后面的 < 和 { 多半是标签和变量，$ 是模板字符串里的 ${}，都保持半角（2026-12-25 Lenic 定）；
要全角的，打完按 M-j。"
  :type '(repeat symbol))

(defun ime--typing-command-p (cmd)
  "CMD 是不是把按的键打进 buffer 的命令。"
  (and (symbolp cmd) cmd
       (or (eq cmd 'self-insert-command)
           (memq cmd ime-typing-commands)
           ;; t 或函数：打字会换掉选中的文字；`yank'、`kill' 这些值是别的命令
           (let ((prop (get cmd 'delete-selection)))
             (or (eq prop t) (and (not (symbolp prop)) (functionp prop)))))))

(defun ime--open-half (open close full-open full-close)
  "光标左边、这一行里离光标最近的、还没配对的左半边：半角的（OPEN）是 `half'，全角的（FULL-OPEN）是 `full'，
没有是 nil。CLOSE、FULL-CLOSE 是右半边；半角引号左右是同一个字符。"
  (ime--with-input
    (let* ((end (point))
           (others (format "^%c%c%c%c" open close full-open full-close))
           (letter (lambda (c) (and c (or (<= ?a c ?z) (<= ?A c ?Z)))))
           (stack nil)
           (shut (lambda (kind) (setq stack (cl-remove kind stack :count 1)))))
      (goto-char (pos-bol))
      (while (progn (skip-chars-forward others end) (< (point) end))
        (let ((ch (char-after)))
          (cond
           ((eql ch full-open) (push 'full stack))
           ((eql ch full-close) (funcall shut 'full))
           ;; don't 里的撇号不是引号
           ((and (eql ch ?') (funcall letter (char-before)) (funcall letter (char-after (1+ (point))))))
           ((and (eql open close) (memq 'half stack)) (funcall shut 'half))
           ((eql ch open) (push 'half stack))
           (t (funcall shut 'half))))
        (forward-char 1))
      (car stack))))

(defun ime--closes-string-p (ch)
  "在代码里，光标在用引号 CH 开头的字符串里（可能是前面几行开的）：再打一个就是收尾，要用半角。"
  (and (derived-mode-p 'prog-mode)
       (let ((state (save-excursion (syntax-ppss))))
         (and (nth 3 state) (eql (char-after (nth 8 state)) ch)))))

(defun ime--file-prompt-p ()
  "在问文件名的 minibuffer 里：那里打的是路径，/ 和 . 要用半角。"
  (and (minibufferp)
       (or minibuffer-completing-file-name
           ;; ivy 的（counsel-find-file）：这个变量退出后还留着，要看现在是不是 ivy 的 minibuffer
           (and (bound-and-true-p ivy--directory) (memq 'ivy--queue-exhibit post-command-hook)))))

(defun ime--full-width (ch)
  "没有段时在光标处打标点 CH，该出的全角标点（字符串）；不是标点、该用半角时是 nil。
中文状态（光标是绿的）才换。规则和 macOS 一样：数字后面的 . , : 不换，引号按光标左边这一行配对。
Emacs 里多两条：左半边是半角的，右半边也用半角，免得代码里一半全角一半半角；
写网页时（`ime-web-modes'）< { $ 保持半角，> 和 } 只配左边已经有的《『。"
  (let ((full (cdr (assq ch ime--punct)))
        (web (and (memq ch '(?< ?> ?{ ?} ?$)) (apply #'derived-mode-p ime-web-modes))))
    (and full
         (ime--online-p)
         (not buffer-read-only)
         (not (and (memq ch '(?. ?, ?:)) (<= ?0 (or (char-before) 0) ?9)))
         (not (ime--file-prompt-p))
         (ime--chinese-p)
         (not (and web (memq ch '(?< ?{ ?$))))
         (cond
          ((consp full)
           (unless (ime--closes-string-p ch)
             (pcase (ime--open-half ch ch (aref (car full) 0) (aref (cadr full) 0))
               ('half nil)
               ('full (cadr full))
               (_ (car full)))))
          ((assq ch ime--brackets)
           (let* ((open (cdr (assq ch ime--brackets)))
                  (half (ime--open-half open ch (aref (cdr (assq open ime--punct)) 0) (aref full 0))))
             (and (if web (eq half 'full) (not (eq half 'half)))
                  full)))
          (t full)))))

(defun ime--plain-binding (ch)
  "没开输入法时 CH 这个键绑的命令。"
  (let ((ime--seg-here nil) (ime-mode nil)) (key-binding (vector ch) t)))

(defun ime--punct-filter (ch)
  "返回标点键 CH 的绑定的 :filter：这时按它会打出全角标点才算有绑定。"
  (lambda (cmd)
    (save-match-data
      (save-excursion
        ;; 选中的文字会先被换掉（delete-selection-mode）：看的是它左边
        (when (and (bound-and-true-p delete-selection-mode) (use-region-p))
          (goto-char (region-beginning)))
        (and (ime--full-width ch)
             (ime--typing-command-p (ime--plain-binding ch))
             cmd)))))

(defun ime-insert-punct ()
  "没有段时，汉字后面的标点：插进全角的。
经过这个键原来的 `self-insert-command' 插（org 的表格里是 `org-self-insert-command'），所以前缀参数、
撤销、覆盖模式、自动配对都照旧。想要半角的，\\[quoted-insert] 再按这个键。"
  (interactive)
  (let ((full (and (characterp last-command-event) (ime--full-width last-command-event)))
        (cmd (ime--plain-binding last-command-event)))
    (if (not full)
        (ime--passthrough (this-single-command-keys))
      ;; 换成打字的命令：撤销能和前后的字并在一起，补全弹窗认得出是在打字
      (unless (and (symbolp cmd) (string-suffix-p "self-insert-command" (symbol-name cmd)))
        (setq cmd 'self-insert-command))
      (setq this-command cmd)
      ;; —— 和 …… 是两个字
      (dolist (ch (string-to-list full))
        (let ((last-command-event ch)) (call-interactively cmd))))))

(put 'ime-insert-punct 'delete-selection (get 'ime-self-insert 'delete-selection))

(defvar ime-mode-map
  (let ((map (make-sparse-keymap)))
    (dolist (ch (number-sequence ?a ?z))
      (define-key map (vector ch) #'ime-self-insert))
    (define-key map "`" #'ime-self-insert)
    (define-key map (kbd "M-j") #'ime-switch)
    map)
  "ime-mode 打开、没有段时的键位。M-j 换成别的键在设置页改（emacsToggleKey，见 `ime--bind-toggle-key'）；
在这里自己绑的 `ime-switch' 也有效，段里同样能切中英。
标点在它的父键位表 `ime--punct-map' 里；不想要哪个，在这里绑成 `self-insert-command' 就行。")

(defvar ime--punct-map
  (let ((map (make-sparse-keymap)))
    (dolist (entry ime--punct)
      (define-key map (vector (car entry))
                  `(menu-item "" ime-insert-punct :filter ,(ime--punct-filter (car entry)))))
    map)
  "没有段时标点的键位。")

(set-keymap-parent ime-mode-map ime--punct-map)

(defvar ime--english-key-bound "`" "`ime-mode-map' 里现在绑着的英文段起始键。")

(defun ime--bind-english-key ()
  "设置页改了英文段的起始键（englishKey）时，`ime-mode-map' 里跟着换。用户自己绑过的键不动。"
  (let ((key (ime--conf 'englishKey)))
    (unless (equal key ime--english-key-bound)
      (when (eq (lookup-key ime-mode-map ime--english-key-bound) #'ime-self-insert)
        ;; 去掉而不是绑成 nil：绑成 nil 会挡住 `ime--punct-map' 里的标点
        (define-key ime-mode-map ime--english-key-bound nil t))
      (when (memq (lookup-key ime-mode-map key) '(nil ime-insert-punct))
        (define-key ime-mode-map key #'ime-self-insert))
      (setq ime--english-key-bound key))))

(defvar ime--toggle-key-bound "M-j" "`ime-mode-map' 里现在按配置绑着的切换键（emacsToggleKey）。")

(defun ime--bind-toggle-key ()
  "设置页改了切换中英的键（emacsToggleKey）时，`ime-mode-map' 里跟着换，开着的段也马上认。
用户自己给新的键绑过别的命令就不换，只提示。没开输入法的 buffer 里用的是用户自己的全局键位，不去改它。"
  (let* ((key (ime--conf 'emacsToggleKey))
         (new (ime--key-vectors key))
         (taken (and new (lookup-key ime-mode-map (car new)))))
    (cond
     ((equal key ime--toggle-key-bound))
     ((null new) (message "ime: 不认识的切换键 %s，还用 %s" key ime--toggle-key-bound))
     ((and taken (not (numberp taken)) (not (eq taken #'ime-switch)))
      (message "ime: %s 在 ime-mode-map 里绑着别的命令，切换中英还用 %s" key ime--toggle-key-bound))
     (t
      (dolist (v (ime--key-vectors ime--toggle-key-bound))
        (when (eq (lookup-key ime-mode-map v) #'ime-switch)
          (define-key ime-mode-map v nil)))
      (dolist (v new) (define-key ime-mode-map v #'ime-switch))
      (setq ime--toggle-key-bound key)
      (ime--rebuild-seg-map)))))

(defun ime--bind-keys ()
  "`ime-mode-map' 里归设置页管的两个键，照现在的配置绑上。"
  (ime--bind-english-key)
  (ime--bind-toggle-key))

(defun ime--any-buffer-on-p ()
  (cl-some (lambda (b) (buffer-local-value 'ime-mode b)) (buffer-list)))

;;;###autoload
(define-minor-mode ime-mode
  "remote-ime 输入法（微软双拼整句）。打开时自动连接服务端。"
  :lighter " 双"
  :keymap ime-mode-map
  (if ime-mode
      (progn
        (unless (ime--any-buffer-on-p-except (current-buffer))
          (setq ime--theme-cursor-color (ime--theme-cursor-color)))
        (add-hook 'post-command-hook #'ime--indicator)
        ;; 不管是 M-j、M-x ime-mode 还是 C-\\ 打开的，都记成这个 buffer 的输入法，C-\\ 才关得掉
        (unless (equal current-input-method "remote-ime")
          (when current-input-method (deactivate-input-method))
          (setq current-input-method "remote-ime" current-input-method-title "双")
          (setq-local deactivate-current-input-method-function #'ime-deactivate))
        (unless (or ime--want-connection (eq ime--link 'online))
          (ime-connect)))
    (when (and ime--seg (eq (plist-get ime--seg :buffer) (current-buffer)))
      (ime--abandon-seg))
    (when (equal current-input-method "remote-ime")
      (setq current-input-method nil current-input-method-title nil))
    (unless (ime--any-buffer-on-p)
      (remove-hook 'post-command-hook #'ime--indicator)))
  (ime--indicator))

(defun ime--any-buffer-on-p-except (buf)
  (cl-some (lambda (b) (and (not (eq b buf)) (buffer-local-value 'ime-mode b))) (buffer-list)))

;;;; 注册成 Emacs 输入法：(setq default-input-method "remote-ime") 后 C-\ 开关
;; C-\ 就是 Emacs 自带的 toggle-input-method，这里不改它。M-j 打开的 buffer 也记成这个输入法，C-\ 能关。

;;;###autoload
(defun ime-activate (&optional _name)
  (ime-mode 1)
  (setq-local deactivate-current-input-method-function #'ime-deactivate))

(defun ime-deactivate ()
  (ime-mode -1))

;;;###autoload
(register-input-method "remote-ime" "Chinese-GB" #'ime-activate "双" "remote-ime（微软双拼整句）")

(provide 'ime)
;;; ime.el ends here
