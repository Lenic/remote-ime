;;; ime.el --- 输入法 Emacs 前端 v1（连本地 Node 服务端，微软双拼） -*- lexical-binding: t; -*-
;; 默认配置对齐 Lenic 的 pyim 设置：微软双拼、每页 5 候选、单行候选显示、
;; 不用模糊音、关简码联想、光标色中文绿 #88E098 / 英文蓝 #6CA8F0 / 断连红。
;; 依赖 websocket.el。用法见 README。

(require 'cl-lib)
(require 'seq)
(require 'json)
(require 'websocket)

(defgroup ime nil "本地 Node 输入法前端。" :group 'input-method)

(defcustom ime-server-url "ws://127.0.0.1:17321" "服务端地址。" :type 'string)
(defcustom ime-password nil "连接密码（单密码，无用户名）。" :type '(choice (const nil) string))
(defcustom ime-page-size 5 "每页候选数（同 pyim-page-length）。" :type 'integer)
(defcustom ime-sentence-mode nil
  "整句模式（微软拼音式，决断 #13/#14）：开时回车整句上屏当前转换结果，
空格确认当前段推进、末段整句上屏，C-g 分层取消；
关时保留 pyim 手感，回车把已选结果 + 编码原样上屏。默认关，试手感时打开。"
  :type 'boolean)
(defcustom ime-cursor-color-chinese "#88E098" "中文输入光标色。" :type 'string)
(defcustom ime-cursor-color-english "#6CA8F0" "英文输入光标色。" :type 'string)
(defcustom ime-cursor-color-disconnected "red"
  "断连/重连失败期间的光标色；此时只能英文直通。" :type 'string)
(defcustom ime-keybindings
  '((next . "C-n") (prev . "C-p") (pageNext . "M-n") (pagePrev . "M-p")
    (select . "SPC") (backspace . "DEL") (commit . "RET") (cancel . "C-g")
    (convert . "M-j") (toggleChinese . "C-\\") (addWord . nil) (deleteWord . nil)
    (forwardChar . "C-f") (backwardChar . "C-b")
    (forwardWord . "M-f") (backwardWord . "M-b")
    (beginning . "C-a") (end . "C-e") (deleteChar . "C-d") (kill . "C-k"))
  "命令 → 快捷键（`kbd' 语法），前端本地配置。
服务端只认命令（协议 01 §3 Command），不下发、不保存键位；
改这里后 keymap 立即重建。值为 nil 表示该命令不绑键。
字母、数字选词、标点是编码输入本身，不在此列。"
  :type '(alist :key-type symbol :value-type (choice (const nil) string))
  :set (lambda (sym val)
         (set-default sym val)
         (when (fboundp 'ime--rebuild-keymaps) (ime--rebuild-keymaps))))

(defvar ime--ws nil)
(defvar ime--authed nil)
(defvar ime--token nil "服务端发的会话 token，只存内存；失效后回落密码重连。")
(defvar ime--commit-counter 0 "commitId 计数，会话内递增。")
(defvar ime--seq 0)
(defvar ime--code "" "当前组合编码（双拼按键串）。")
(defvar ime--candidates nil)
(defvar ime--page 0)
(defvar ime--has-more nil)
(defvar ime--selected 0)
(defvar ime--overlay nil)
(defvar ime--force-chinese nil "M-j 转换时强制中文，组合结束清除（同 pyim-process--force-input-chinese）。")
(defvar ime-mode)
(defvar ime--cursor nil
  "组合编码里的光标位置（按键下标）；nil 表示在末尾。M-b/M-f 按音节移动（同 Lenic 的 pyim 补丁），
只转换光标前那段，光标后的编码先保留。")
(defvar ime--pending nil
  "本次组合里已选好、还没插入正文的候选（按选择顺序）。同 pyim 的 outcome：
多步选词时选好的词留在预览里带下划线，整串确认完才一次性插入并学习；C-g 丢弃。")
(defvar ime--render-timer nil "候选迟迟不回时的兜底重画（避免中间状态闪烁）。")
(defvar ime--comp nil "服务端最近一次回的组合状态（composition.state），前端照着显示。")
(defvar ime--comp-id nil "进行中的组合 id（前端生成）。")
(defvar ime--comp-counter 0)
(defvar ime--comp-typed "" "已发出、服务端还没回状态的按键（只用于兜底显示）。")
(defvar ime--comp-committing nil "回车/标点发起的上屏：(组合 id buffer 之后要做的事)。")
(defvar ime--comp-buffer nil "进行中的组合所在的 buffer；上屏文字插到这里。")
(defvar ime--comp-unsupported nil "服务端不支持 composition 时为 t，整句模式退回逐词方式。")
(defvar ime--awaiting-first-word nil "逐词确认：等服务端告诉剩余编码首选里第一个词的长度。")
(defvar ime--selecting nil
  "是否正在候选选择中（移动过高亮或翻过页）。C-g 分层取消第一层退回组合、清掉它。")
(defcustom ime-commit-undo-window 2.0
  "上屏后多少秒内删字撤回本次学习（commit.undo，02 §6.4）。" :type 'number)
(defvar ime--undo-records nil
  "窗口内可撤回的上屏记录：(:id :buffer :start :total :deleted :time)。
整句上屏一条（commitId 为组合 id），逐词上屏每段一条；
删除感知见 `ime--after-change'，按累计删除字数发 commit.undo。")
(defvar ime--connect-timer nil "组合中等连接鉴权的看门狗，见 `ime--start-connect-wait'。")
(defcustom ime-context-enabled t "上下文联动（句内 commit 历史）开关。" :type 'boolean)
(defcustom ime-surrounding-before-max 64 "组合开始带光标前文本的最大字数，0 不带。" :type 'integer)
(defvar ime--chain-end nil
  "上一次上屏（或句内标点）结束处的 marker。下次上屏时光标不在这里、或换了 buffer，
就是断链（02 §6.2 断链不学、03 §7），先发 context.reset。")
(defvar ime--chain-counter 0)
(defvar ime--chain-id nil "当前连续输入链 id（03 §7）；断链/句完换新。")
(defvar ime--ctx-last-buffer nil)
(defvar ime--ctx-last-window nil)
(defvar ime--ctx-last-point nil)
(defvar ime--ctx-last-major nil)
(defvar ime--pending-enter nil
  "整句模式回车时光标不在末尾/候选只覆盖前段：等整串候选回来后整句上屏。")

(defvar ime--wait-op) ; 这两个定义在下面「卡死兜底」一节，消息分派里先用到
(defvar ime--wait-seq)

(defvar ime--hello-pending nil
  "已发 hello、还没收到 hello.ok 或错误回包。只有这时收到的鉴权错误才是密码/token 问题。")

(defun ime--send (obj)
  "发一条消息。鉴权完成前只发 hello：别的消息服务端只会回「未鉴权」，
而组合与查询在 `ime--on-authed' 里会重发，学习类消息离线时本就不该记。"
  (when (and ime--ws (websocket-openp ime--ws)
             (or ime--authed (equal (alist-get 'type obj) "hello")))
    (when (equal (alist-get 'type obj) "hello") (setq ime--hello-pending t))
    (websocket-send-text ime--ws (json-encode obj))))

(defcustom ime-reconnect-delays '(1 2 5 30)
  "断连后的退避重连间隔（秒），用完后一直用最后一个（03 §5）。" :type '(repeat number))
(defcustom ime-ping-interval 25 "心跳间隔（秒）。" :type 'number)
(defcustom ime-pong-timeout 60 "多少秒收不到 pong 视为断连。" :type 'number)

(defvar ime--want-connection nil "非 nil 时断连后自动重连；`ime-disconnect' 清除。")
(defvar ime--reconnect-attempt 0)
(defvar ime--reconnect-timer nil)
(defvar ime--ping-timer nil)
(defvar ime--last-pong 0)
(defvar ime--session-password nil
  "本次 Emacs 会话里输入过的密码，只存内存；`ime-password' 未设时用于自动重连。")

(defun ime--password ()
  (or ime-password ime--session-password
      (setq ime--session-password (read-passwd "输入法密码: "))))

(defun ime--config ()
  "hello 时一次同步的完整配置（协议 01 §3）；服务端只存会话内存、永不落库。"
  `((schemaVersion . 1)
    (scheme . "microsoft-shuangpin")
    (pageSize . ,ime-page-size)
    (sentenceMode . ,(if ime-sentence-mode t :json-false))
    (contextHistory . ((enabled . ,(if ime-context-enabled t :json-false))
                       (maxItems . 50) (maxChars . 512) (idleClearMs . 60000)))
    (contextAuto . t) (contextKeepSentences . 0)
    (surroundingBeforeMax . ,ime-surrounding-before-max)))

(defun ime--cancel-timers ()
  (when (timerp ime--reconnect-timer) (cancel-timer ime--reconnect-timer))
  (when (timerp ime--ping-timer) (cancel-timer ime--ping-timer))
  (setq ime--reconnect-timer nil ime--ping-timer nil))

(defun ime--schedule-reconnect ()
  "按退避间隔安排下一次重连。"
  (when (and ime--want-connection (not (timerp ime--reconnect-timer)))
    (let ((delay (nth (min ime--reconnect-attempt (1- (length ime-reconnect-delays)))
                      ime-reconnect-delays)))
      (setq ime--reconnect-attempt (1+ ime--reconnect-attempt))
      (message "ime: 连接已断开，英文直通；%s 秒后重连" delay)
      (setq ime--reconnect-timer
            (run-at-time delay nil (lambda ()
                                     (setq ime--reconnect-timer nil)
                                     (ime--open)))))))

(defun ime--ping ()
  "发心跳；超过 `ime-pong-timeout' 没有 pong 就主动断开，交给重连逻辑。"
  (if (> (- (float-time) ime--last-pong) ime-pong-timeout)
      (when ime--ws (websocket-close ime--ws))
    (ime--send `((type . "ping") (seq . 0)))))

(defun ime--open ()
  "建立一次连接；失败时安排重连。"
  (let ((old ime--ws))
    (setq ime--ws nil ime--authed nil ime--hello-pending nil)
    (when (and old (websocket-openp old)) (websocket-close old)))
  (condition-case err
      (setq ime--ws
            (websocket-open
             ime-server-url
             :on-open (lambda (ws)
                        (when (eq ws ime--ws)
                          (ime--send
                           `((type . "hello")
                             (protocol . 1)
                             (client . ((kind . "emacs") (name . "ime.el")
                                        (version . "0.1.0")))
                             (capabilities . ["candidates" "config" "commit" "composition" "wordManage" "context" "cursorTracking" "surroundingText"])
                             (commitUndo . "full")
                             (config . ,(ime--config))
                             ,@(if ime--token
                                   `((token . ,ime--token))
                                 `((password . ,(ime--password))))))))
             :on-message #'ime--on-message
             :on-close (lambda (ws)
                         ;; 只处理当前连接；主动替换掉的旧连接关闭时不触发重连
                         (when (eq ws ime--ws)
                           (setq ime--authed nil ime--ws nil)
                           (ime--abandon-composition 'flush "ime: 连接断开，组合已原样上屏")
                           (ime--indicator)
                           (when (timerp ime--ping-timer) (cancel-timer ime--ping-timer))
                           (setq ime--ping-timer nil)
                           (if ime--want-connection
                               (ime--schedule-reconnect)
                             (message "ime: 连接已断开，英文直通"))))))
    (error
     (setq ime--ws nil ime--authed nil)
     (ime--abandon-composition 'flush "ime: 连接失败，组合已原样上屏")
     (ime--indicator)
     (if ime--want-connection
         (ime--schedule-reconnect)
       (message "ime: 连接失败：%s" (error-message-string err))))))

(defun ime--on-authed ()
  "鉴权通过：重置退避、启动心跳；组合串还在就重发 query。"
  (setq ime--authed t ime--reconnect-attempt 0 ime--last-pong (float-time))
  (ime--indicator)
  (when (timerp ime--ping-timer) (cancel-timer ime--ping-timer))
  (setq ime--ping-timer (run-at-time ime-ping-interval ime-ping-interval #'ime--ping))
  (message "ime: 已连接")
  (when (> (length ime--code) 0)
    (if (ime--sentence-p)
        (ime--comp-start ime--code)
      (ime--query))))

(defun ime-connect ()
  "连接服务端并鉴权；之后断连会自动退避重连。"
  (interactive)
  (ime--cancel-timers)
  (setq ime--want-connection t ime--reconnect-attempt 0)
  (ime--open))

(defun ime-disconnect ()
  "断开服务端并停止自动重连。"
  (interactive)
  (setq ime--want-connection nil)
  (ime--cancel-timers)
  (let ((ws ime--ws))
    (setq ime--ws nil ime--authed nil)
    (when (and ws (websocket-openp ws)) (websocket-close ws)))
  (ime--abandon-composition 'flush)
  (ime--indicator)
  (message "ime: 已断开"))

(defun ime--handle-candidates (msg)
  "处理 candidates 回包：只认最新 seq 且编码与当前要转换的那段一致的回复。"
  (when (and (= (alist-get 'seq msg) ime--seq) (> (length ime--code) 0))
    (cond
     ;; 逐词确认：拿到剩余编码首选里第一个词的长度，把光标挪到它后面再查
     ((and ime--awaiting-first-word (alist-get 'firstWord msg)
           (equal (alist-get 'code msg) ime--code))
      (setq ime--awaiting-first-word nil)
      (ime--set-cursor (alist-get 'firstWord msg))
      (ime--query))  ; 不重画：等这段的候选回来再一次画好
     ;; 旧服务端不回 firstWord：退回转换剩余整串，照常显示这批候选，不卡住
     ((and ime--awaiting-first-word (equal (alist-get 'code msg) ime--code))
      (setq ime--awaiting-first-word nil)
      (ime--set-cursor nil)
      (ime--handle-candidates msg))
     ((and ime--pending-enter (equal (alist-get 'code msg) ime--code))
      (setq ime--pending-enter nil
            ime--candidates (append (alist-get 'items msg) nil))
      (ime--finish-sentence))
     ((and (not ime--awaiting-first-word) (equal (alist-get 'code msg) (ime--before)))
      (setq ime--candidates (append (alist-get 'items msg) nil)
            ime--page (alist-get 'page msg)
            ime--has-more (eq (alist-get 'hasMore msg) t)
            ime--selected 0)
      (when (timerp ime--render-timer) (cancel-timer ime--render-timer))
      (setq ime--render-timer nil)
      (ime--render)))))

(defun ime--on-message (_ws frame)
  "收到服务端消息。处理过程出任何错都不能让前端卡在组合里：
报错信息，组合中就把预览原样上屏并退出组合（同断连）。"
  (condition-case err
      (ime--dispatch (json-read-from-string (websocket-frame-text frame)))
    (error
     (message "ime: 处理服务端消息出错：%s" (error-message-string err))
     (ime--abandon-composition 'flush))))

(defun ime--dispatch (msg)
  "按类型处理一条服务端消息 MSG（已解析的 alist）。"
  (progn
    (pcase (alist-get 'type msg)
      ("hello.ok"
       (setq ime--hello-pending nil
             ime--token (alist-get 'token msg)
             ime--comp-unsupported (not (seq-contains-p (append (alist-get 'capabilities msg) nil) "composition")))
       (ime--on-authed))
      ("composition.state" (ime--comp-on-state msg))
      ("composition.committed" (ime--comp-on-committed msg))
      ("word.ok"
       (message "ime: %s「%s」"
                (pcase (alist-get 'action msg)
                  ("added" "已存词") ("unblacklisted" "已移出黑名单并存词")
                  ("blacklisted" "已删词（进黑名单）") ("userWordDeleted" "已删自造词（进黑名单）")
                  ("associationCleared" "已删词（断关联并进黑名单）")
                  ("demoted" "已降权（单字不删）") (_ "已处理"))
                (alist-get 'text msg))
       ;; 删词/降权后候选立刻刷新，免得还看到已删的词或旧排序
       (when (member (alist-get 'action msg)
                     '("blacklisted" "userWordDeleted" "associationCleared" "demoted"))
         (cond ((ime--comp-active-p) (ime--comp-op "composition.highlight" '(delta . 0)))
               ((> (length ime--code) 0) (ime--query)))))
      ("commit.undo.ok" nil) ; 撤回结果不用提示，免得打断删字
      ("pong" (setq ime--last-pong (float-time)))
      ("candidates"
       ;; 只认最新 seq 且编码与当前组合一致的回复；组合已清空/已变化时丢弃
       (ime--handle-candidates msg))
      ("error"
       (cond
        ;; 旧操作的迟到 error：组合已往下走了，不清看门狗、不降级，只提示
        ((and ime--comp-id (string-prefix-p "composition." (or (alist-get 'message msg) ""))
              (not (ime--reply-current-p msg)))
         (message "ime: %s" (alist-get 'message msg)))
        ((and ime--comp-id (ime--comp-unsupported-error-p msg) (ime--reply-current-p msg))
         ;; 服务端不认组合消息：整句模式退回逐词方式，当前编码按逐词重查
         (ime--clear-wait)
         (setq ime--comp-unsupported t ime--comp-id nil ime--comp nil)
         (message "ime: 服务端不支持整句组合，已退回逐词方式")
         (when (> (length ime--code) 0) (ime--refresh)))
        ((and ime--comp-id (string-prefix-p "composition." (or (alist-get 'message msg) "")))
         ;; 组合操作参数被拒（bad_request）：组合状态没变，只提示，不降级；服务端回了话，不算无响应
         (ime--clear-wait)
         (message "ime: %s" (alist-get 'message msg)))
        ((and ime--comp-id (equal (alist-get 'code msg) "internal")
              ime--wait-seq (eql (alist-get 'seq msg) ime--wait-seq))
         ;; 组合操作在服务端出错：服务端回了话但组合状态已不可信，立即退出。
         ;; seq 精确匹配在等的组合操作：组合中发的删词/造词等旁路命令出错不算组合出错
         ;; （不等看门狗；也免得每次 C-g 都立刻回 error、连按两次的强制退出永远触发不了）
         (ime--abandon-composition (if (equal ime--wait-op "composition.escape") 'discard 'flush)
                                   "ime: 服务端内部错误，已退出组合"))
        ((and (equal (alist-get 'code msg) "unauthorized") ime--token
              (not ime--authed) ime--hello-pending)
         ;; token 失效（服务端重启）：清掉后用密码重连一次
         (setq ime--token nil ime--hello-pending nil)
         (ime--open))
        (t
         (message "ime: %s" (alist-get 'message msg))
         ;; 鉴权失败（只认 hello 的回包）：清掉本会话缓存的密码，下次重连重新询问；
         ;; 不再自动重连以免反复报错。鉴权前别的消息的「未鉴权」报错不算——
         ;; 否则连接照样建立、却从此断线不重连（2026-12-18 冒烟发现）
         (when (and (not ime--authed) ime--hello-pending)
           (setq ime--hello-pending nil)
           (setq ime--session-password nil ime--want-connection nil)
           (ime--cancel-timers))))))))

(defun ime--comp-unsupported-error-p (msg)
  "MSG 是否表示服务端不支持整句组合：不认识组合消息类型（旧服务端），
或者 hello 没协商到 composition 能力。参数校验失败（bad_request）不算，不能因此降级。"
  (let ((code (alist-get 'code msg)) (text (or (alist-get 'message msg) "")))
    (or (and (equal code "unknown_type") (string-match-p "composition\\." text))
        (and (equal code "bad_request") (string-match-p "hello\\.capabilities" text)))))

(defun ime--cursor-pos () (or ime--cursor (length ime--code)))
(defun ime--before () "光标前要转换的编码。" (substring ime--code 0 (ime--cursor-pos)))
(defun ime--after () "光标后暂不转换的编码。" (substring ime--code (ime--cursor-pos)))

(defun ime--set-cursor (pos)
  "把光标放到 POS；到末尾或越界时记为 nil。"
  (setq ime--cursor (and pos (> pos 0) (< pos (length ime--code)) pos)))

(defun ime--boundaries ()
  "编码里各音节的结束位置：每两个按键一个音节，末尾落单的声母键单独算一个。"
  (let ((n (length ime--code)) out)
    (let ((i 2)) (while (<= i n) (push i out) (setq i (+ i 2))))
    (when (cl-oddp n) (push n out))
    (nreverse out)))

(defun ime--new-chain ()
  (setq ime--chain-id (format "emacs-chain-%d" (cl-incf ime--chain-counter))))

(defun ime--chain-continuous-p ()
  (and (markerp ime--chain-end)
       (eq (marker-buffer ime--chain-end) (current-buffer))
       (= (point) ime--chain-end)))

(defun ime--surrounding-before ()
  "光标前文本（至多 `ime-surrounding-before-max' 字）；链连续时不带，
避免与链自动组装混用同一集合判定（03 §7 两套逻辑不混用）。"
  (when (and (> ime-surrounding-before-max 0) (not (ime--chain-continuous-p)))
    (let ((text (buffer-substring-no-properties
                 (max (point-min) (- (point) ime-surrounding-before-max)) (point))))
      (unless (string-empty-p text) text))))

(defun ime--query-context-fields ()
  "query/composition 的上下文：已选未插入的词显式 context 优先；
否则带 chainId 由服务端组装句内历史；链断时带 surroundingBefore。"
  (cond
   ((not ime-context-enabled) nil)
   (ime--pending
    (let (refs)
      (dolist (item ime--pending)
        (dolist (part (or (append (alist-get 'parts item) nil) (list item)))
          (push `((text . ,(alist-get 'word part)) (pinyin . ,(alist-get 'pinyin part))) refs)))
      `((context . ,(vconcat (nreverse refs)))
        ,@(when ime--chain-id `((chainId . ,ime--chain-id))))))
   (t
    (unless ime--chain-id (ime--new-chain))
    `((chainId . ,ime--chain-id)
      ,@(let ((sb (ime--surrounding-before)))
          (when sb `((surroundingBefore . ,sb))))))))

(defun ime--comp-context-fields (new-p)
  "整句组合的上下文。NEW-P（组合第一键/整串开始）且光标不在链尾时，
先取 surroundingBefore，再断链换新 chainId：服务端学习只认新链，
不会把旧位置的链尾当相邻 prev；上屏历史也归新链，后续同句继续联动。
后续键沿用普通字段（surroundingBefore 重发同文本无害，服务端覆盖同值）。"
  (if (and new-p ime-context-enabled (not ime--pending)
           (not (ime--chain-continuous-p)))
      (let ((sb (ime--surrounding-before)))
        (ime--chain-check)
        `((chainId . ,ime--chain-id)
          ,@(when sb `((surroundingBefore . ,sb)))))
    (ime--query-context-fields)))

(defun ime--context-event (kind &rest fields)
  (when (and ime--authed ime-context-enabled)
    (setq ime--seq (1+ ime--seq))
    (ime--send `((type . "context.event") (seq . ,ime--seq) (kind . ,kind) ,@fields))))

(defun ime--query (&optional first-word)
  "查光标前那段编码的候选。FIRST-WORD 非 nil 时查整串，并问首选里第一个词的长度。"
  (setq ime--seq (1+ ime--seq))
  (ime--send `((type . "query") (seq . ,ime--seq)
               (code . ,(if first-word ime--code (ime--before)))
               (page . ,ime--page) (pageSize . ,ime-page-size)
               ,@(when first-word '((firstWord . t)))
               ,@(ime--query-context-fields))))

(defun ime--refresh ()
  "编码或光标变了：作废旧候选、重新查询。不立即重画，等回包一次画好（同 pyim 一步到位，
不闪烁）；80ms 还没回来再先显示编码，服务端慢时按键也看得见。"
  (setq ime--candidates nil ime--page 0 ime--selected 0 ime--selecting nil)
  (when (timerp ime--render-timer) (cancel-timer ime--render-timer))
  (setq ime--render-timer
        (run-with-timer 0.08 nil (let ((buf (current-buffer)))
                                   (lambda ()
                                     (setq ime--render-timer nil)
                                     (when (and (buffer-live-p buf) (> (length ime--code) 0)
                                                (not ime--candidates))
                                       (with-current-buffer buf (ime--render)))))))
  (ime--query ime--awaiting-first-word))

;; 光标处预览（同 pyim-preview）：显示「当前高亮候选 + 剩余拼音」，带下划线；
;; 候选还没回来时显示编码。用空 overlay 的 before-string 显示，不改 buffer 内容，
;; 光标落在预览之后（终端里实测，同 pyim）。
(defface ime-preview-face '((t (:underline t))) "光标处预览的 face（同 pyim-preview-face）。")

(defun ime--preview-string ()
  "同 pyim：只预览光标前那段（候选 + 这段里没转换的拼音）；光标后的编码只在选词框里显示。"
  (let ((item (nth ime--selected ime--candidates))
        (before (ime--before))
        (done (mapconcat (lambda (i) (alist-get 'word i)) ime--pending "")))
    (if (not item)
        (concat done before)
      (let* ((consumed (alist-get 'consumed item))
             (rest (cond ((alist-get 'rest item))
                         ((and (integerp consumed) (< consumed (length before)))
                          (substring before consumed))
                         (t ""))))
        (concat done (alist-get 'word item) rest)))))

(defun ime--spaced (code)
  "按两个按键一组用空格隔开（同 pyim 双拼选词框）。"
  (mapconcat #'identity (seq-partition code 2) " "))

(defun ime--code-display ()
  "选词框里的编码：光标在中间时显示「ni hk | ui jx」（同 Lenic 的 pyim 补丁）。"
  (if (string-empty-p (ime--after))
      (ime--spaced ime--code)
    (concat (ime--spaced (ime--before)) " | " (ime--spaced (ime--after)))))

(defface ime-candidate-selected-face '((t (:inverse-video t)))
  "选词框里当前高亮的候选。默认反色：有些主题（如 zenburn）的 `highlight'
背景和默认背景几乎一样，C-n/C-p 换了高亮也看不出来。")

(defun ime--echo-line (code cands)
  "选词框一行：编码用 [] 包起来，与候选之间空两格，如「[wo mf | xm zl]  1.现在 2.先」。"
  (concat "[" (string-trim (or code "")) "]  " cands))

(defun ime--echo-candidates (code cands)
  "在 echo area 显示选词框，见 `ime--echo-line'。"
  (message "%s" (ime--echo-line code cands)))

(defun ime--render ()
  "光标处显示预览（同 pyim），候选单行显示在 echo area（同 pyim one-line）。"
  (if (ime--comp-active-p)
      (ime--comp-render)
  (ime--clear-overlay)
  (when (> (length ime--code) 0)
    (setq ime--overlay (make-overlay (point) (point)))
    (overlay-put ime--overlay 'before-string
                 (propertize (ime--preview-string) 'face 'ime-preview-face)))
  (when ime--candidates
    (ime--echo-candidates
     (ime--code-display)
     (mapconcat
      (lambda (i)
        (let ((w (alist-get 'word (nth i ime--candidates))))
          (if (= i ime--selected)
              (propertize (format "%d.%s" (1+ i) w) 'face 'ime-candidate-selected-face)
            (format "%d.%s" (1+ i) w))))
      (number-sequence 0 (1- (length ime--candidates))) " ")))))

(defun ime--clear-overlay ()
  (when (overlayp ime--overlay) (delete-overlay ime--overlay) (setq ime--overlay nil)))

(defun ime--reset ()
  (setq ime--code "" ime--candidates nil ime--page 0 ime--selected 0 ime--force-chinese nil
        ime--cursor nil ime--awaiting-first-word nil ime--pending nil
        ime--selecting nil ime--pending-enter nil
        ime--comp nil ime--comp-id nil ime--comp-typed "" ime--comp-buffer nil)
  (when (timerp ime--render-timer) (cancel-timer ime--render-timer))
  (setq ime--render-timer nil)
  (ime--clear-wait)
  (when (timerp ime--connect-timer) (cancel-timer ime--connect-timer))
  (setq ime--connect-timer nil)
  (ime--clear-overlay))

;;; 卡死兜底：任何情况下（断连、服务端不回、前端出错）都不能把用户困在组合里。
;; 组合中专用 keymap 屏蔽了几乎所有按键，整句模式的 C-g/回车/编辑键又都要等服务端回包，
;; 服务端不回时就出不去。这里统一提供「退出组合」，并在各个失败点调用：
;; - 断连（on-close、连接出错、ime-disconnect）：原样上屏预览；
;; - 服务端超时不回（`ime-response-timeout'）：原样上屏预览，C-g 发起的直接丢弃；
;; - 连接迟迟建不起来（`ime-connect-timeout'）：把编码原样放回正文；
;; - 处理消息或按键命令出错：原样上屏预览；
;; - C-g 未连接时本地退出、连按两次强制丢弃，且 C-g 自身出错也退化成硬重置。

(defcustom ime-response-timeout 1.0
  "组合操作发出后多少秒没收到服务端回包就视为无响应，退出组合。" :type 'number)
(defcustom ime-connect-timeout 5.0
  "组合中（如刚打开就 M-j）等连接鉴权最多多少秒，超时把编码放回正文。" :type 'number)

(defvar ime--wait-seq nil "在等回包的最近一次组合操作的 seq；nil 表示没在等。")
(defvar ime--wait-op nil "在等回包的最近一次组合操作类型（超时时 escape 直接丢弃）。")
(defvar ime--wait-timer nil)
(defvar ime--last-cancel-time nil "上一次 C-g 的时间，判断连按两次。")

(defun ime--clear-wait ()
  "服务端回了话（或组合已结束）：停掉无响应看门狗。"
  (when (timerp ime--wait-timer) (cancel-timer ime--wait-timer))
  (setq ime--wait-timer nil ime--wait-seq nil ime--wait-op nil))

(defun ime--reply-current-p (msg)
  "MSG 是不是在等的那次组合操作（或之后）的回包：带 seq 且不早于 `ime--wait-seq'。
旧操作的迟到回包（含 error）不算，不能拿来清看门狗或改组合状态。"
  (let ((seq (alist-get 'seq msg)))
    (and ime--wait-seq (numberp seq) (>= seq ime--wait-seq))))

(defun ime--start-wait (seq op)
  "记下在等 SEQ（操作 OP）的回包，（重）启无响应看门狗。"
  (setq ime--wait-seq seq ime--wait-op op)
  (when (timerp ime--wait-timer) (cancel-timer ime--wait-timer))
  (setq ime--wait-timer (run-at-time ime-response-timeout nil #'ime--on-wait-timeout)))

(defun ime--on-wait-timeout ()
  (setq ime--wait-timer nil)
  (when ime--wait-seq
    (ime--abandon-composition (if (equal ime--wait-op "composition.escape") 'discard 'flush)
                              "ime: 服务端无响应，已退出组合")))

(defun ime--start-connect-wait ()
  "组合中还没连上：`ime-connect-timeout' 秒后仍没鉴权就把编码放回正文。"
  (unless (timerp ime--connect-timer)
    (setq ime--connect-timer
          (run-at-time ime-connect-timeout nil
                       (lambda ()
                         (setq ime--connect-timer nil)
                         (when (and (ime--composing-p) (not ime--authed))
                           (ime--abandon-composition 'raw "ime: 连不上服务端，已放回原文")))))))

(defun ime--on-command-error (data _context _signal)
  "按键命令出错兜底（挂在 `command-error-function' 前）：ime 自己的命令在组合中出错时，
退出组合免得卡住——普通错误把预览原样上屏，quit（忙时按 C-g）按取消语义丢弃。
错误信息仍由原来的函数照常显示。keymap 里的命令符号不变，不影响按键绑定。"
  (when (and (ime--composing-p)
             (symbolp this-command) this-command
             (string-prefix-p "ime" (symbol-name this-command)))
    (ime--abandon-composition (if (eq (car-safe data) 'quit) 'discard 'flush))))

(add-function :before command-error-function #'ime--on-command-error)

(defun ime--composition-buffer ()
  "进行中的组合所在 buffer：整句用 `ime--comp-buffer'，逐词用预览 overlay 所在 buffer。"
  (cond ((and ime--comp-id (buffer-live-p ime--comp-buffer)) ime--comp-buffer)
        ((and (overlayp ime--overlay) (buffer-live-p (overlay-buffer ime--overlay)))
         (overlay-buffer ime--overlay))
        (t (current-buffer))))

(defun ime--raw-code ()
  "组合的原始按键串：整句为服务端 rawCode 在光标处补上还没回包的按键；逐词为本地编码。"
  (if ime--comp-id
      (let* ((raw (or (and ime--comp (alist-get 'rawCode ime--comp)) ""))
             (cur (min (length raw) (max 0 (or (and ime--comp (alist-get 'cursor ime--comp)) (length raw))))))
        (concat (substring raw 0 cur) (or ime--comp-typed "") (substring raw cur)))
    ime--code))

(defvar ime--comp-abandoned nil
  "本地退出、服务端可能还在处理的整句组合：((组合 id . (:buffer B :start M :text T)) ...)。
超时/强制退出后服务端照样可能处理完排队的 select/commit 并学习，迟到的
composition.committed 靠这里对账（见 `ime--comp-on-abandoned-committed'）。")

(defun ime--safe-insert (text)
  "在当前 buffer 插入 TEXT；插不进去（只读 buffer、只读文本、hook 报错）时
放进 kill-ring 并提示，可 C-y 找回。返回是否插入成功。"
  (condition-case err
      (progn (insert text) t)
    (error
     (kill-new text)
     (message "ime: 无法插入（%s），「%s」已放入 kill-ring，可 C-y 找回"
              (error-message-string err) text)
     nil)))

(defun ime--remember-abandoned (id buffer start text)
  "记下本地退出的组合 ID（上屏文字 TEXT 从 START 起，插入失败时 START 为 nil）。"
  (when id
    (let ((keep (seq-take ime--comp-abandoned 7)))
      ;; 挤出去的旧记录释放 marker，不让它继续挂在 buffer 上
      (dolist (r (nthcdr 7 ime--comp-abandoned))
        (let ((m (plist-get (cdr r) :start))) (when (markerp m) (set-marker m nil))))
      (setq ime--comp-abandoned
            (cons (cons id (list :buffer buffer :start start :text text)) keep)))))

(defun ime--comp-on-abandoned-committed (msg rec)
  "本地已退出的组合 REC 迟到的上屏回包 MSG：服务端已按它学习。
正文里本地上屏的文字和服务端上屏的一致就保留学习（记撤回记录，窗口内删字照常回滚）；
不一致（预览没跟上、C-g 丢弃了）就让服务端整体撤销这次学习，正文不动。"
  (let* ((id (alist-get 'compositionId msg))
         (text (or (alist-get 'text msg) ""))
         (buf (plist-get rec :buffer)) (start (plist-get rec :start)))
    (setq ime--comp-abandoned (assoc-delete-all id ime--comp-abandoned))
    (if (and start (marker-buffer start) (buffer-live-p buf)
             (not (string-empty-p text)) (equal text (plist-get rec :text))
             ;; 正文里那段文字还在、没被删改，才算和服务端一致
             (with-current-buffer buf
               (let ((b (marker-position start)))
                 (and (<= (+ b (length text)) (point-max))
                      (equal (buffer-substring-no-properties b (+ b (length text))) text)))))
        (with-current-buffer buf
          (ime--record-undo (or (alist-get 'commitId msg) id) start (length text)))
      ;; 发 commit.undo 撤销学习（cancel 也带了 localText，服务端 60 秒内
      ;; 还会对账兜底；两边都回滚也幂等，不重复扣）
      (unless (string-empty-p text)
        (setq ime--seq (1+ ime--seq))
        (ime--send `((type . "commit.undo") (seq . ,ime--seq)
                     (commitId . ,(or (alist-get 'commitId msg) id))
                     (deletedChars . ,(length text)) (reason . "abandoned")))
        (message "ime: 组合已本地退出，服务端迟到的上屏「%s」已撤销学习" text)))
    (when (markerp start) (set-marker start nil))))

(defun ime--abandon-composition (how &optional msg)
  "不经服务端退出组合。HOW：flush 把当前预览原样上屏（整句为最后预览 + 未回包按键，
逐词为已选结果 + 编码）；raw 只把原始按键串放回正文（已选结果也保留）；discard 丢弃。
回车/标点发起的上屏还没等到回包时，flush/raw 照常执行它的后续动作（如插入标点）。
整句组合记进 `ime--comp-abandoned' 并通知服务端放弃，迟到的上屏回包再对账。
插入失败时文字进 kill-ring（`ime--safe-insert'）。
不在组合中时只清状态。MSG 非 nil 时提示。保证不抛错：出错也硬重置。"
  (condition-case nil
      (when (ime--composing-p)
        (with-current-buffer (ime--composition-buffer)
          (let* ((done (mapconcat (lambda (i) (or (alist-get 'word i) "")) ime--pending ""))
                 (text (pcase how
                         ('flush (if ime--comp-id (ime--comp-text)
                                   (concat (mapconcat (lambda (i) (or (alist-get 'word i) "")) ime--pending "")
                                           ime--code)))
                         ('raw (ime--raw-code))
                         (_ "")))
                 (id ime--comp-id)
                 (then (and (not (eq how 'discard)) (equal (car ime--comp-committing) id)
                            (nth 2 ime--comp-committing)))
                 (start (point-marker))
                 inserted)
            (when (eq how 'raw) (setq text (concat done text)))
            (setq ime--comp-committing nil)
            (ime--reset)
            (setq inserted (or (string-empty-p text) (ime--safe-insert text)))
            ;; 服务端还连着：让它放弃这个组合，并带本地实际落进正文的文字对账：
            ;; 排在前面的操作它照样处理完，若已学习且文字不一致，服务端整体
            ;; 回滚（快照保留 60 秒，不受 2 秒删字窗口限制）；插入失败按空文字算。
            (when (and id ime--authed)
              (ime--send `((type . "composition.cancel") (seq . 0) (compositionId . ,id)
                           (localText . ,(if inserted text "")))))
            (if (and id ime--authed)
                (ime--remember-abandoned id (current-buffer) (and inserted start) text)
              (set-marker start nil))
            (when (and then inserted)
              (condition-case err (funcall then)
                (error (message "ime: 上屏后续动作出错：%s" (error-message-string err)))))))
        (when msg (message "%s" msg)))
    (error (setq ime--comp-committing nil) (ime--reset))))

(defun ime--record-undo (id start total)
  "记录一次上屏供窗口内删字撤回。ID 为 commitId，START 为上屏文字起点，TOTAL 为字数。"
  (when (and id (> total 0))
    (let ((now (float-time)) keep)
      ;; 过期记录丢弃时释放 marker，不让它继续挂在 buffer 上跟着编辑挪动
      (dolist (r ime--undo-records)
        (if (< (- now (plist-get r :time)) ime-commit-undo-window)
            (push r keep)
          (ime--release-undo-record r)))
      (setq ime--undo-records
            (cons (list :id id :buffer (current-buffer)
                        :start (copy-marker start) :total total :deleted 0 :time now)
                  (nreverse keep))))))

(defun ime--release-undo-record (r)
  "释放撤回记录 R 的 marker。"
  (let ((m (plist-get r :start)))
    (when (markerp m) (set-marker m nil))))

(defun ime--after-change (beg end len)
  "删除感知（commitUndo full）：窗口内删掉刚上屏的文字时，按累计删除字数
发 commit.undo，服务端回滚被删范围涉及的段频次与段间关联增量。
退格逐字删、选中删除、选中覆盖都走这里（after-change-functions）。"
  (when (and ime--authed ime--undo-records)
    (let ((now (float-time)) keep)
      (dolist (r ime--undo-records)
        (let* ((start (and (eq (plist-get r :buffer) (current-buffer))
                           (marker-position (plist-get r :start))))
               (remaining (and start (- (plist-get r :total) (plist-get r :deleted))))
               (rec-end (and start (+ start remaining))))
          (cond
           ((>= (- now (plist-get r :time)) ime-commit-undo-window) ; 过期丢弃并释放 marker
            (ime--release-undo-record r))
           ;; 在上屏文字中间插入新字：范围对不齐，宁可漏撤不可误撤
           ((and start (= len 0) (> end beg) (> beg start) (< beg rec-end)))
           (t
            (when (and start (> len 0))
              (let ((overlap (- (min (+ beg len) rec-end) (max beg start))))
                (when (> overlap 0)
                  (let ((deleted (min (plist-get r :total)
                                      (+ (plist-get r :deleted) overlap))))
                    (when (> deleted (plist-get r :deleted))
                      (plist-put r :deleted deleted)
                      (setq ime--seq (1+ ime--seq))
                      (ime--send
                       `((type . "commit.undo") (seq . ,ime--seq)
                         (commitId . ,(plist-get r :id))
                         (deletedChars . ,deleted)
                         (reason . ,(cond ((> end beg) "selectionReplace")
                                           ((= overlap remaining) "selectionDelete")
                                           (t "backspace"))))))))))
            (push r keep)))))
      (setq ime--undo-records (nreverse keep)))))

(defvar-local ime--ctx-tail-deleting nil
  "before-change 记下的本次修改将删掉的链尾字数（只算碰到链尾的删除）。")

(defun ime--context-before-change (beg end)
  "删除推断前半段：修改范围碰到链尾（BEG < 链尾 <= END）时，记下链尾被删的字数。
链尾之前别处的删除（上面几行、句中）不算：删的不是链尾 commit。"
  (setq ime--ctx-tail-deleting
        (and ime--authed ime-context-enabled
             (markerp ime--chain-end)
             (eq (marker-buffer ime--chain-end) (current-buffer))
             (< beg ime--chain-end) (<= ime--chain-end end)
             (- ime--chain-end beg))))

(defun ime--context-after-change (_beg _end len)
  "删除推断（03 §7）：删掉链尾文字时按链尾被删字数废弃被删 commit。
刚上屏窗口内的删除已由 commit.undo 处理，这里跳过避免重复废弃。
链尾 marker 随删除自动移到删除起点，不用手动挪。"
  (let ((n ime--ctx-tail-deleting))
    (setq ime--ctx-tail-deleting nil)
    (when (and n (> len 0)
               (not (seq-some (lambda (r)
                                (and (eq (plist-get r :buffer) (current-buffer))
                                     (< (- (float-time) (plist-get r :time))
                                        ime-commit-undo-window)))
                              ime--undo-records)))
      (ime--context-event "delete" `(deletedChars . ,n)))))

(defun ime--finish (&optional raw)
  "结束组合：把已选结果（和原样上屏的 RAW 编码）一次性插入正文，
再整批通知服务端学习（带 segments，服务端 commit 时判断造词/关联）。"
  (let ((items ime--pending)
        (text (concat (mapconcat (lambda (i) (alist-get 'word i)) ime--pending "") (or raw "")))
        (start (point)))
    (ime--reset)
    (unless (string-empty-p text)
      (ime--chain-check)
      (insert text)
      (ime--chain-advance)
      ;; 整批学习并记录上屏范围，窗口内删字按字数撤回（含自动造的词）
      (when items
        (let ((id (ime--learn items (or (null raw) (string-empty-p raw)))))
          (ime--record-undo id start (length text)))))))

(defun ime--chain-check ()
  "上屏前检查是否断链：光标不在链尾或换了 buffer 就断链换新 chainId，
旧历史保留供显式 ContextRef 引用（context.reset 只断链不清历史）。"
  (unless (ime--chain-continuous-p)
    (when ime--chain-id
      (setq ime--seq (1+ ime--seq))
      (ime--send `((type . "context.reset") (seq . ,ime--seq)
                   (chainId . ,ime--chain-id) (reason . "edited"))))
    (ime--new-chain)))

(defun ime--chain-advance ()
  (setq ime--chain-end (copy-marker (point))))

(defun ime--chain-end-sentence ()
  "句末标点：通知服务端句子结束，跨句不学关联；新句换新 chainId。"
  (setq ime--seq (1+ ime--seq))
  (ime--send `((type . "context.clear") (seq . ,ime--seq) (reason . "sentenceEnd")))
  (setq ime--chain-end nil)
  (ime--new-chain))

(defun ime--learn (items auto-coin)
  "上屏后整批通知服务端学习：ITEMS 展开为 segments（整句候选按 parts 展开），
一条 commit 发出。AUTO-COIN 非 nil（无原样编码，普通/整句一致）时服务端判断：
总长 2–8 字且含单字段记自造词，无单字只记关联（02 §6.1）；有原样编码时显式发
autoCoin=false（这次输入没转换完，不造词）。返回 commitId。"
  (let ((segments (apply #'append
                         (mapcar (lambda (item)
                                   (let ((parts (append (alist-get 'parts item) nil)))
                                     (or parts (list item))))
                                 items))))
    (setq ime--commit-counter (1+ ime--commit-counter))
    (let ((id (format "emacs-%d" ime--commit-counter)))
      (ime--send `((type . "commit") (seq . ,ime--seq)
                   (commitId . ,id)
                   ,@(when ime--chain-id `((chainId . ,ime--chain-id)))
                   (text . ,(mapconcat (lambda (p) (alist-get 'word p)) segments ""))
                   (pinyin . ,(mapconcat (lambda (p) (or (alist-get 'pinyin p) "")) segments ""))
                   (segments . ,(vconcat
                                 (mapcar (lambda (p)
                                           `((text . ,(alist-get 'word p))
                                             (pinyin . ,(alist-get 'pinyin p))))
                                         segments)))
                   ;; 显式发 true/false，不依赖服务端缺省（缺省按「判断」处理）
                   (autoCoin . ,(if auto-coin t :json-false))))
      id)))

(defun ime--commit (index)
  "上屏第 INDEX 个候选（只针对光标前那段），之后按 Lenic 的 pyim 补丁放光标：
- 光标前那段还有没转换的：光标停在它们之后，光标后的编码继续保留；
- 光标前那段全部转换完、光标后还有：光标只向后移一个词（逐词确认），
  避免把后面整段拼成的整句首选一次性上屏；
- 没有编码了：结束组合，已选结果一次性插入。
选好的词先攒在 `ime--pending' 里，留在预览中带下划线（同 pyim）。"
  (let ((item (nth index ime--candidates)))
    (if (not item)
        (ime--finish)
      (let* ((before (ime--before))
             (after (ime--after))
             (consumed (alist-get 'consumed item))
             (used (if (and (integerp consumed) (< consumed (length before))) consumed (length before)))
             (untranslated (- (length before) used)))
        (setq ime--pending (append ime--pending (list item))
              ime--code (concat (substring before used) after))
        (cond
         ((string-empty-p ime--code) (ime--finish))
         ((> untranslated 0)
          (ime--set-cursor untranslated)
          (ime--refresh))
         (t
          (ime--set-cursor nil)
          (setq ime--awaiting-first-word t)
          (ime--refresh)))))))

;;; 中英文判断（与 pyim 一致）
;; pyim 的判断分两层（pyim-process-input-chinese-p）：
;; 1. 环境：没有手动切英文（ime--input-ascii），且探针没有判为英文；M-j 转换时强制中文。
;; 2. 按键：组合串为空时按键要是首字符（a-z），组合中要是后续字符（a-z 和 ;）。
;; 标点的全/半角也跟环境走：环境是英文时标点一律半角（pyim-process--punctuation-full-width-p）。

(defconst ime--first-chars "abcdefghijklmnopqrstuvwxyz" "微软双拼首字符（同 pyim）。")
(defconst ime--rest-chars "abcdefghijklmnopqrstuvwxyz;" "微软双拼后续字符（同 pyim）。")

(defvar ime--input-ascii nil "手动切到英文（同 pyim-process--input-ascii）；`ime-toggle-chinese' 切换。")

(defun ime--char-before-to-string (offset)
  "光标前第 OFFSET+1 个字符（同 pyim-char-before-to-string）。"
  (let ((pos (- (point) offset)))
    (when (> pos (point-min))
      (char-to-string (char-before pos)))))

(defun ime-probe-dynamic-english ()
  "同 `pyim-probe-dynamic-english'：
1. 从光标往前找第一个非数字字符，是中文就输入中文，否则输入英文；
2. 光标在行首（缩进之前）时，往前找第一个非空白字符判断；
3. 组合中一律中文。返回非 nil 表示输入英文。"
  (let* ((offset 0)
         (before (ime--char-before-to-string offset)))
    (while (and before (cl-search before "0123456789"))
      (cl-incf offset)
      (setq before (ime--char-before-to-string offset)))
    (if (<= (point) (save-excursion (back-to-indentation) (point)))
        (not (or (string-match-p "\\cc" (or (save-excursion
                                              (when (re-search-backward "[^[:space:]\n]" nil t)
                                                (char-to-string (char-after (point)))))
                                            ""))
                 (> (length ime--code) 0)))
      (not (or (string-match-p "\\cc" (or before ""))
               (> (length ime--code) 0))))))

(defun ime-probe-dynamic-english-bol ()
  "同 Lenic 配置里的 `my/pyim-probe-dynamic-english'：行首（缩进之前）强制英文，
不再向上一行找字符；其余同 `ime-probe-dynamic-english'。"
  (if (<= (point) (save-excursion (back-to-indentation) (point)))
      (not (> (length ime--code) 0))
    (ime-probe-dynamic-english)))

(defun ime-probe-org-structure-template ()
  "同 `pyim-probe-org-structure-template'：org-mode 里输入 <s 这类结构模板时用英文。"
  (when (eq major-mode 'org-mode)
    (let ((line-string (buffer-substring (line-beginning-position) (point))))
      (and (looking-at "[ \t]*$")
           (string-match "^[ \t]*<\\([a-zA-Z]*\\)$" line-string)))))

(defcustom ime-english-input-switch-functions
  '(ime-probe-dynamic-english-bol ime-probe-org-structure-template)
  "任一函数返回非 nil 时输入英文（同 `pyim-english-input-switch-functions'）。
默认对齐 Lenic 的 pyim 配置；想要 pyim 原版行首行为，把第一项换成 `ime-probe-dynamic-english'。"
  :type '(repeat function))

(defun ime--auto-english-p ()
  (cl-some (lambda (f) (and (functionp f) (funcall f))) ime-english-input-switch-functions))

(defun ime--chinese-env-p ()
  "环境层判断（同 pyim-process--input-chinese-predicate-1），光标颜色也用它。"
  (or ime--force-chinese
      (and (not ime--input-ascii) (not (ime--auto-english-p)))))

(defun ime--insert-pos ()
  "组合中下一个按键插入编码的位置（按键下标）。
整句模式以服务端最近的组合状态为准：状态里的 cursor + 还没回包的按键数
（没回过状态时为 0 + 已发按键数，M-j 开始的组合按键串即整串）；逐词模式为本地光标。"
  (if ime--comp-id
      (+ (or (and ime--comp (alist-get 'cursor ime--comp)) 0)
         (length (or ime--comp-typed "")))
    (ime--cursor-pos)))

(defun ime--input-chinese-p (ch)
  "按键 CH 是否进入中文组合（同 pyim-process-input-chinese-p）。
分号在微软双拼里是 ing 韵母键，只可能是音节第二键：插入位置是奇数（前面落单一个声母键）
才进编码；落在音节首键（偶数位置）时就是标点，由调用方先上屏组合再出全角「；」。"
  (and (ime--chinese-env-p)
       (if (string-empty-p ime--code)
           (seq-contains-p ime--first-chars ch)
         (and (seq-contains-p ime--rest-chars ch)
              (or (not (eq ch ?\;)) (cl-oddp (ime--insert-pos)))))))

;;; 标点（同 pyim-punctuation-dict 默认值；成对的引号左右交替）

(defvar ime--punctuation-dict
  '((?' "‘" "’") (?\" "“" "”") (?_ "——") (?^ "…") (?\] "】") (?\[ "【")
    (?@ "◎") (?? "？") (?> "》") (?= "＝") (?< "《") (?\; "；") (?: "：")
    (?/ "、") (?. "。") (?- "－") (?, "，") (?+ "＋") (?* "×") (?\) "）")
    (?\( "（") (?& "※") (?% "％") (?$ "￥") (?# "＃") (?! "！") (?` "・")
    (?~ "～") (?} "』") (?| "÷") (?{ "『"))
  "半角 → 全角标点表，与 pyim-punctuation-dict 默认值一致。")

(defvar ime--pair-open (make-hash-table) "成对标点（引号）下一次是否出左半边。")

(defun ime--punct-p (ch) (assq ch ime--punctuation-dict))

(defun ime--half-width-p (ch)
  "同 pyim-punctuation-half-width-functions 的两个探针：行首、紧跟半角标点。"
  (and (ime--punct-p ch)
       (or (string-match-p "^[ \t]*$" (buffer-substring (line-beginning-position) (point)))
           (let ((before (char-before)))
             (and before (ime--punct-p before))))))

(defun ime--full-width (ch)
  "CH 对应的全角标点；引号左右交替。"
  (let ((entry (cdr (ime--punct-p ch))))
    (if (cdr entry)
        (let ((open (gethash ch ime--pair-open t)))
          (puthash ch (not open) ime--pair-open)
          (if open (car entry) (cadr entry)))
      (car entry))))

(defun ime--handle-char (ch was-composing)
  "上屏单个按键（同 pyim-process-select-handle-char）：标点按环境决定全/半角。
WAS-COMPOSING 为非 nil 时按中文环境算（pyim 在组合中输入标点时环境恒为中文）。"
  (if (and (ime--punct-p ch)
           (not ime--input-ascii)
           (or was-composing (not (ime--auto-english-p)))
           (not (ime--half-width-p ch)))
      (insert (ime--full-width ch))
    (insert ch))
  (when (ime--punct-p ch)
    ;; 句末标点断句；逗号/顿号前文降权；其他标点链不断，只推进链尾
    (cond ((memq ch '(?. ?! ?? ?\; ?^)) (ime--chain-end-sentence))
          ((memq ch '(?, ?/)) (ime--context-event "comma") (ime--chain-advance))
          (t (ime--chain-advance)))))

;;; 按键

(defun ime--commit-or-flush ()
  "组合中：有候选就上屏当前候选，没候选就把编码原样上屏（同 pyim 候选退化为编码本身）。
返回是否处于组合中。剩余编码（候选只覆盖前段时）也原样上屏，不丢按键。"
  (when (> (length ime--code) 0)
    (if ime--candidates
        (let ((item (nth ime--selected ime--candidates))
              (before (ime--before)))
          (let* ((consumed (alist-get 'consumed item))
                 (used (if (and (integerp consumed) (< consumed (length before))) consumed (length before))))
            (setq ime--pending (append ime--pending (list item)))
            (ime--finish (concat (substring before used) (ime--after)))))
      (ime--finish ime--code))
    t))

(defun ime--self-insert ()
  "字母、; 和标点键（同 pyim-self-insert-command）。"
  (interactive)
  (let ((ch last-command-event))
    (cond
     ;; 断连：英文直通（03 §5，打字不能断）；整句模式按最后的预览原样上屏
     ((not ime--authed)
      (when (> (length ime--code) 0)
        (if ime--comp-id
            (let ((text (ime--comp-text))) (ime--reset) (insert text))
          (ime--finish ime--code)))
      (insert ch))
     ((and (ime--sentence-p) (ime--input-chinese-p ch))
      (ime--comp-insert ch))
     ((ime--comp-active-p)
      (ime--comp-commit (lambda () (ime--handle-char ch t))))
     ((ime--input-chinese-p ch)
      ;; 插在光标处（同 pyim 在 entered buffer 的光标处插入）
      (let ((pos (ime--cursor-pos)))
        (setq ime--code (concat (substring ime--code 0 pos) (string ch) (substring ime--code pos))
              ime--page 0)
        (when ime--cursor (ime--set-cursor (1+ pos))))
      (ime--refresh))
     (t (ime--handle-char ch (ime--commit-or-flush))))))

(defun ime--backspace ()
  (interactive)
  (if (ime--comp-active-p)
      (ime--comp-op "composition.backspace")
  (if (> (length ime--code) 0)
      (let ((pos (ime--cursor-pos)))
        (setq ime--code (concat (substring ime--code 0 (1- pos)) (substring ime--code pos))
              ime--page 0)
        ;; 光标退到开头时改为转换整串（同 pyim 光标在开头的行为）
        (ime--set-cursor (and ime--cursor (1- pos)))
        (if (> (length ime--code) 0) (ime--refresh) (ime--reset)))
    (call-interactively #'backward-delete-char-untabify))))

(defun ime--select-digit ()
  (interactive)
  (let ((n (- last-command-event ?1)))
    (cond ((ime--comp-active-p)
           (ime--comp-op "composition.select" `(index . ,n)))
          ((and ime--candidates (< n (length ime--candidates)))
           (ime--commit n))
          ;; 组合中但候选还没回来/无候选：不要把数字漏进正文，组合串还挂着
          ((> (length ime--code) 0)
           (message "ime: 无候选，退格删编码或 C-g 取消"))
          (t (insert (string last-command-event))))))

(defun ime--space ()
  (interactive)
  (cond ((ime--comp-active-p) (ime--comp-op "composition.select"))
        (ime--candidates (ime--commit ime--selected))
        ((> (length ime--code) 0)
         (message "ime: 无候选，退格删编码或 C-g 取消"))
        (t (insert " "))))

(defun ime--finish-sentence ()
  "整句上屏：已选结果 + 当前整串首选 + 首选没覆盖的末尾按键原样（不丢按键），并学习。
无候选时编码原样上屏。"
  (let* ((item (car ime--candidates))
         (consumed (alist-get 'consumed item)))
    (if (not item)
        (ime--finish ime--code)
      (setq ime--pending (append ime--pending (list item)))
      (ime--finish (if (and (integerp consumed) (< consumed (length ime--code)))
                       (substring ime--code consumed)
                     "")))))

(defun ime--return ()
  "组合中回车：整句模式开时整句上屏当前转换结果（决断 #14，光标不在末尾也可以，
先查整串候选再上屏）；关时已选结果 + 编码原样上屏（pyim 手感）。
不在组合中照常换行，仅组合激活时拦截回车。"
  (interactive)
  (cond
   ((string-empty-p ime--code)
    (call-interactively (or (lookup-key (current-global-map) (kbd "RET")) #'newline)))
   ((ime--comp-active-p) (ime--comp-commit))
   ((not ime-sentence-mode) (ime--finish ime--code))
   ;; 候选已覆盖整串且光标在末尾：直接整句上屏
   ((and ime--candidates (string-empty-p (ime--after))
         (let ((consumed (alist-get 'consumed (car ime--candidates))))
           (or (not (integerp consumed)) (>= consumed (length ime--code)))))
    (ime--finish-sentence))
   ;; 光标在中间或候选只覆盖前段：查整串，回来再整句上屏
   (t (setq ime--pending-enter t ime--awaiting-first-word nil)
      (ime--set-cursor nil)
      (setq ime--page 0)
      (ime--query)
      (message "ime: 整句上屏…"))))

(defun ime--cancel ()
  "C-g 分层取消（微软拼音 Esc 语义，Emacs 里用 C-g 承接）：
候选选择中先退回组合（高亮/页码复位，组合与已选结果保留）；
否则取消整句（丢弃已选结果，不插入不学习，同 pyim-quit-clear）。
局部编辑回滚层等服务端组合状态落地时补（v2 §1）。整句模式关时保持一层取消。
C-g 永远能退出组合（卡死兜底）：
- 没连上服务端：本地退出，把原始编码放回正文（M-j 转换时编码已从正文删掉，不能丢）；
- 连着但服务端没回：`ime-response-timeout' 后看门狗本地丢弃；
- 上一次 C-g 还没等到回包又在 0.5 秒内按了一次：直接本地丢弃
  （服务端正常时每层都有回包，快速连按仍是逐层取消）；
- 本函数出任何错都退化成硬重置。"
  (interactive)
  (condition-case err
      (let* ((now (float-time))
             (double (and ime--last-cancel-time (< (- now ime--last-cancel-time) 0.5)
                          (equal ime--wait-op "composition.escape"))))
        (setq ime--last-cancel-time now)
        (cond
         ((and double (ime--composing-p))
          (ime--abandon-composition 'discard "ime: 已强制退出组合"))
         ((and (not ime--authed) (ime--composing-p))
          (ime--abandon-composition 'raw "ime: 未连接服务端，已退出组合并放回编码"))
         ((ime--comp-active-p)
          (ime--comp-op "composition.escape"))
         ((and ime-sentence-mode ime--selecting (> (length ime--code) 0))
          (setq ime--selecting nil ime--selected 0 ime--page 0)
          (ime--query)
          (ime--render))
         (t (ime--reset)
            (message ""))))
    (error
     (setq ime--comp-committing nil)
     (ime--reset)
     (message "ime: 取消时出错，已重置：%s" (error-message-string err)))))

(defun ime--local-move (target)
  "逐词模式：组合光标移到 TARGET（按键下标，nil 为末尾）并重查。最多退到第一个音节后面。"
  (let ((first (car (ime--boundaries))))
    (ime--set-cursor (and target (max first target)))
    (ime--refresh)))

(defun ime-backward-syllable ()
  "组合中光标后退：整句模式按词（段），逐词模式按音节、最多退到第一个音节后面
（同 Lenic 的 my/pyim-backward-imelem）。只在组合中生效（见 `ime--composing-map'）。"
  (interactive)
  (if (ime--comp-active-p)
      (ime--comp-op "composition.move" '(unit . "word") '(delta . -1))
    (ime--local-move (or (car (last (seq-filter (lambda (b) (< b (ime--cursor-pos))) (ime--boundaries)))) 0))))

(defun ime-forward-syllable ()
  "组合中光标前进：整句模式按词（段），逐词模式按音节。"
  (interactive)
  (if (ime--comp-active-p)
      (ime--comp-op "composition.move" '(unit . "word") '(delta . 1))
    (ime--local-move (seq-find (lambda (b) (> b (ime--cursor-pos))) (ime--boundaries)))))

(defun ime-backward-char ()
  "组合中光标后退一个字（C-b）：整句模式按字，逐词模式按音节。"
  (interactive)
  (if (ime--comp-active-p)
      (ime--comp-op "composition.move" '(unit . "char") '(delta . -1))
    (ime-backward-syllable)))

(defun ime-forward-char ()
  "组合中光标前进一个字（C-f）。"
  (interactive)
  (if (ime--comp-active-p)
      (ime--comp-op "composition.move" '(unit . "char") '(delta . 1))
    (ime-forward-syllable)))

(defun ime-beginning ()
  "组合光标到开头（C-a）。逐词模式到第一个音节后面。"
  (interactive)
  (if (ime--comp-active-p)
      (ime--comp-op "composition.move" '(to . "start"))
    (ime--local-move 0)))

(defun ime-end ()
  "组合光标到末尾（C-e）。"
  (interactive)
  (if (ime--comp-active-p)
      (ime--comp-op "composition.move" '(to . "end"))
    (ime--local-move nil)))

(defun ime--local-delete (end)
  "逐词模式：删掉组合光标到 END 的编码，删空即结束组合。"
  (let ((pos (ime--cursor-pos)))
    (when (< pos (length ime--code))
      (setq ime--code (concat (substring ime--code 0 pos) (substring ime--code end)))
      (ime--set-cursor pos)
      (if (> (length ime--code) 0) (ime--refresh) (ime--reset)))))

(defun ime-delete-char ()
  "删掉组合光标处的字（C-d）；光标在末尾时不动，删空即取消。"
  (interactive)
  (if (ime--comp-active-p)
      (ime--comp-op "composition.delete" '(to . "char"))
    (ime--local-delete (or (seq-find (lambda (b) (> b (ime--cursor-pos))) (ime--boundaries))
                           (length ime--code)))))

(defun ime-kill ()
  "删掉组合光标处到末尾的所有字（C-k）；删空即取消。"
  (interactive)
  (if (ime--comp-active-p)
      (ime--comp-op "composition.delete" '(to . "end"))
    (ime--local-delete (length ime--code))))

(defun ime--composing-p ()
  "是否有还没上屏的输入（逐词或整句模式）。"
  (or (> (length ime--code) 0) (and ime--comp-id t)))

(defun ime--passthrough (key)
  "执行 KEY 在没有 ime-mode 时的原绑定。"
  (let ((cmd (let ((ime-mode nil)) (key-binding key))))
    (when (commandp cmd) (call-interactively cmd))))

(defun ime--commit-then (fn)
  "把屏幕上现在的组合原样上屏，再执行 FN。整句模式上屏要等服务端回文字，FN 在插入后执行。"
  (cond
   ((and (ime--comp-active-p) ime--authed) (ime--comp-commit fn))
   (ime--comp-id ; 断连：按最后的预览上屏
    (let ((text (ime--comp-text))) (ime--reset) (insert text))
    (funcall fn))
   (t (ime--commit-or-flush) (funcall fn))))

(defun ime-toggle-input-method-committing ()
  "组合中按 C-\\：把屏幕上的组合原样上屏，再照常切换输入法。"
  (interactive)
  (let ((keys (this-command-keys-vector))
        (buf (current-buffer)))
    (ime--commit-then (lambda () (with-current-buffer buf (ime--passthrough keys))))))

(defconst ime--system-events
  '(switch-frame select-window focus-in focus-out mouse-movement delete-frame
    iconify-frame make-frame-visible move-frame config-changed-event)
  "组合中照常处理的系统事件（窗口/frame 切换、焦点等）；鼠标点击和滚轮不在其中。")

(defun ime--system-event-p (event)
  (let ((type (if (consp event) (car event) event)))
    (and (symbolp type)
         (or (memq type ime--system-events)
             (string-prefix-p "ns-" (symbol-name type))))))

(defun ime--current-keys ()
  "当前命令的按键序列（单独包一层，测试里可替换）。"
  (this-command-keys-vector))

(defun ime--swallow ()
  "组合中屏蔽我们没定义的按键：什么都不做，只把候选重画回来（按键可能清掉了 echo area）。
系统事件（切换窗口/frame、焦点、macOS 的 ns-* 事件）照常交给原绑定。
没连上服务端时不吞：先把预览原样上屏退出组合，再把这个键放回输入队列，
按原绑定重新执行（C-x 这类前缀键也能接着读后续按键），保证断连时 C-x、M-x 可用。"
  (interactive)
  (cond
   ((ime--system-event-p last-input-event)
    (ime--passthrough (this-command-keys-vector)))
   ((not ime--authed)
    (let ((keys (ime--current-keys)))
      (ime--abandon-composition 'flush "ime: 未连接服务端，组合已原样上屏")
      (setq unread-command-events
            (append (listify-key-sequence keys) unread-command-events))))
   (t (ime--render))))

(defun ime--move (delta)
  (if (ime--comp-active-p)
      (ime--comp-op "composition.highlight" `(delta . ,delta))
  (when ime--candidates
    (setq ime--selected (mod (+ ime--selected delta) (length ime--candidates))
          ime--selecting t)
    (ime--render))))

(defun ime--page-turn (delta)
  (if (ime--comp-active-p)
      (ime--comp-op "composition.highlight" `(page . ,delta))
  (let ((next (+ ime--page delta)))
    (when (and (>= next 0) (or (< delta 0) ime--has-more))
      (setq ime--page next ime--selecting t) (ime--query)))))

(defun ime-add-word ()
  "把当前已选结果 + 高亮候选存为用户词（命令 addWord，默认不绑键）。
普通模式造词已改为 commit 时自动判断（02 §6.1），不用快捷键；
本命令保留作兜底，用户可在 `ime-keybindings' 里自行绑键。
整句模式不造词、只用关联（v2 §8.1，Lenic 2026-12-18 定），
组合中调用只提示、不发消息。长度 2–8 字，服务端再校验一次。"
  (interactive)
  (cond
   ((ime--comp-active-p)
    (message "ime: 整句模式只用关联，不造词（切到逐词模式再存词）"))
   ((not ime--authed) (message "ime: 未连接服务端"))
   (t
    (let* ((item (nth ime--selected ime--candidates))
           (items (append ime--pending (and item (list item))))
           (text (mapconcat (lambda (i) (alist-get 'word i)) items ""))
           (pinyin (mapconcat (lambda (i) (or (alist-get 'pinyin i) "")) items "")))
      (cond
       ((null items) (message "ime: 没有可存的词（先选好字再按造词键）"))
       ((or (< (length text) 2) (> (length text) 8))
        (message "ime: 造词长度须为 2–8 字（当前 %d 字）" (length text)))
       ((string-empty-p pinyin) (message "ime: 候选没有拼音，存不了"))
       (t (setq ime--seq (1+ ime--seq))
          (ime--send `((type . "word.add") (seq . ,ime--seq)
                       (text . ,text) (pinyin . ,pinyin)))))))))

(defun ime-delete-word ()
  "删当前高亮候选（命令 deleteWord，默认不绑键，Lenic 2026-12-18 定）。
只给命令不预绑快捷键，用户可在 `ime-keybindings' 里自行绑
（如 (deleteWord . \"C-d\")，但注意与组合中 deleteChar 冲突时后绑者为准）。
判定在服务端（02 §6.3）：关联、自造词、预置学习记录一次删净，
最后统一进黑名单；前端只报 text/pinyin，组合候选带 parts。
整句组合中删光标处高亮候选，逐词模式删当前页高亮候选。"
  (interactive)
  (cond
   ((not ime--authed) (message "ime: 未连接服务端"))
   (t
    (let ((item (if (ime--comp-active-p)
                    (let ((cands (append (alist-get 'candidates ime--comp) nil)))
                      (nth (or (alist-get 'selected ime--comp) 0) cands))
                  (nth ime--selected ime--candidates))))
      (if (null item)
          (message "ime: 没有高亮候选可删")
        (let ((text (or (alist-get 'text item) (alist-get 'word item)))
              (pinyin (alist-get 'pinyin item))
              (parts (append (alist-get 'parts item) nil)))
          (if (or (null text) (null pinyin) (string-empty-p pinyin))
              (message "ime: 候选没有拼音，删不了")
            (setq ime--seq (1+ ime--seq))
            (ime--send
             `((type . "word.delete") (seq . ,ime--seq)
               (text . ,text) (pinyin . ,pinyin)
               ,@(when (> (length parts) 1)
                   `((parts . ,(vconcat
                                (mapcar (lambda (pt)
                                          `((text . ,(or (alist-get 'text pt)
                                                         (alist-get 'word pt)))
                                            (pinyin . ,(alist-get 'pinyin pt))))
                                        parts))))))))))))))

(defun ime--find-entered-at-point ()
  "同 pyim-process--find-entered-at-point：取光标前（行首到光标）末尾一串编码字符，
允许夹 ' 和 - 以及尾随空格。返回 (编码 . 要删的字符数)。"
  (let ((case-fold-search nil)
        (line (buffer-substring-no-properties (line-beginning-position) (point))))
    (when (string-match "[abcdefghijklmnopqrstuvwxyz;'-]+ *$" line)
      (let* ((raw (replace-regexp-in-string "^[-']+" "" (match-string 0 line)))
             (code (replace-regexp-in-string "[ '-]+" "" raw)))
        (when (> (length code) 0)
          (cons code (length raw)))))))

;;;###autoload
(defun ime-convert-string-at-point ()
  "把光标前的英文串转成编码，立即进入待确认（同 `pyim-convert-string-at-point'）。
光标前是标点时改为全/半角互换。没开 `ime-mode' 时先打开。"
  (interactive)
  ;; 同 pyim--activate-pyim：没开就先打开输入法
  (unless ime-mode (activate-input-method "ime"))
  (let* ((before (char-before))
         (full (and before (ime--half-of-full before))))
    (cond
     ((> (length ime--code) 0) (message "ime: 正在组合中"))
     ;; 光标前是半角标点 → 全角
     ((and before (ime--punct-p before))
      (delete-char -1) (insert (ime--full-width before)))
     ;; 光标前是全角标点 → 半角
     (full (delete-char -1) (insert full))
     ;; 刚打开、连接还在建立时不拒绝：编码先挂着，鉴权通过后 `ime--on-authed' 会重发 query
     ((and (not ime--authed) (not ime--want-connection)) (message "ime: 未连接服务端"))
     (t
      (let ((found (ime--find-entered-at-point)))
        (if (not found)
            (message "ime: 光标前没有可转换的编码")
          (delete-char (- (cdr found)))
          (if (ime--sentence-p)
              (progn (setq ime--force-chinese t) (ime--comp-start (car found)))
            (setq ime--code (car found) ime--page 0 ime--force-chinese t)
            (ime--render)
            (ime--query)
            (unless ime--authed (ime--start-connect-wait)))))))))

(defun ime--half-of-full (char)
  "CHAR 是全角标点时返回对应的半角字符串。"
  (let ((s (char-to-string char)) result)
    (dolist (e ime--punctuation-dict result)
      (when (member s (cdr e)) (setq result (char-to-string (car e)))))))

(defun ime-toggle-chinese ()
  "手动切换中英文（同 pyim-process-toggle-input-ascii）。"
  (interactive)
  (setq ime--input-ascii (not ime--input-ascii))
  (ime--reset)
  (ime--indicator)
  (message "ime: %s" (if ime--input-ascii "英文" "中文（按上下文自动切换）")))

(defun ime--key (command)
  "命令 COMMAND 在 `ime-keybindings' 里配的键（kbd 语法），没配返回 nil。"
  (cdr (assq command ime-keybindings)))

(defun ime--bind (map command fn &optional composing)
  "把 COMMAND 配的键绑到 FN；COMPOSING 时带组合中过滤器。"
  (when-let* ((key (ime--key command)))
    (define-key map (kbd key)
                (if composing `(menu-item "" ,fn :filter ime--when-composing) fn))))

(defun ime--build-mode-map ()
  (let ((map (make-sparse-keymap)))
    (dolist (ch (append (number-sequence ?a ?z) (number-sequence ?A ?Z)
                        (mapcar #'car ime--punctuation-dict)))
      (define-key map (string ch) #'ime--self-insert))
    (dolist (ch (number-sequence ?1 ?9))
      (define-key map (string ch) #'ime--select-digit))
    (ime--bind map 'select #'ime--space)
    (ime--bind map 'backspace #'ime--backspace)
    (ime--bind map 'commit #'ime--return)
    ;; cancel：整句模式下分层取消；关时已选结果与编码一起丢弃（同 pyim-quit-clear）
    (ime--bind map 'cancel #'ime--cancel)
    ;; convert 同 Lenic 的 pyim 配置（M-j 绑 pyim-convert-string-at-point）
    (ime--bind map 'convert #'ime-convert-string-at-point)
    map))

(defvar ime-mode-map (ime--build-mode-map))

;;; 组合中专用键位：有还没上屏的输入（预览带下划线）时生效，屏蔽其余所有按键。
;; 每个绑定都带 :filter，不在组合中时过滤成 nil，按键照常落到其他 keymap 的原绑定，
;; 所以这些命令不必自己判断「不在组合中就透传」。父 keymap 是 `ime-mode-map'，
;; 字母、数字、空格、退格、回车、C-g、M-j 等明确绑定优先于这里的默认绑定 [t]。

(defun ime--when-composing (cmd)
  "keymap 过滤器：组合中返回 CMD，否则 nil（当作没绑定）。"
  (and (ime--composing-p) cmd))

(defun ime-next-candidate () "组合中高亮下一个候选（C-n）。" (interactive) (ime--move 1))
(defun ime-previous-candidate () "组合中高亮上一个候选（C-p）。" (interactive) (ime--move -1))
(defun ime-next-page () "组合中候选下一页（M-n）。" (interactive) (ime--page-turn 1))
(defun ime-previous-page () "组合中候选上一页（M-p）。" (interactive) (ime--page-turn -1))

(defun ime--build-composing-map ()
  (let ((map (make-sparse-keymap)))
    (set-keymap-parent map ime-mode-map)
    ;; 终端里 Meta 键以 ESC 前缀发来，逐个屏蔽 ESC + 可打印字符。不能用默认绑定 [?\e t]：
    ;; 那样 `ESC [' 就成了完整按键，终端转义序列（kkp 的 `ESC [ 98 ; 3 u'、方向键等）
    ;; 还没读完就被吞掉，剩下的数字、分号被当成选词和标点。所以跳过序列开头 `[' `O'，
    ;; 也不碰 ESC ESC；已配成命令键的 Meta 键（如 M-j/M-b）留给命令绑定。
    (let ((meta-keys (delq nil (mapcar (lambda (b)
                                         (when (and (cdr b) (string-prefix-p "M-" (cdr b))
                                                    (= (length (cdr b)) 3))
                                           (aref (cdr b) 2)))
                                       ime-keybindings))))
      (dolist (ch (number-sequence 32 127))
        (unless (memq ch (append '(?\[ ?O) meta-keys))
          (define-key map (vector ?\e ch) '(menu-item "" ime--swallow :filter ime--when-composing)))))
    (define-key map [t] '(menu-item "" ime--swallow :filter ime--when-composing))
    (ime--bind map 'forwardChar #'ime-forward-char t)
    (ime--bind map 'backwardChar #'ime-backward-char t)
    (ime--bind map 'forwardWord #'ime-forward-syllable t)
    (ime--bind map 'backwardWord #'ime-backward-syllable t)
    (ime--bind map 'beginning #'ime-beginning t)
    (ime--bind map 'end #'ime-end t)
    (ime--bind map 'deleteChar #'ime-delete-char t)
    (ime--bind map 'kill #'ime-kill t)
    (ime--bind map 'next #'ime-next-candidate t)
    (ime--bind map 'prev #'ime-previous-candidate t)
    (ime--bind map 'pageNext #'ime-next-page t)
    (ime--bind map 'pagePrev #'ime-previous-page t)
    (ime--bind map 'toggleChinese #'ime-toggle-input-method-committing t)
    ;; addWord 默认不绑键（造词走 commit 自动判断）；用户绑了也只在逐词模式生效
    (ime--bind map 'addWord #'ime-add-word t)
    ;; deleteWord 默认不绑键（只给命令，Lenic 2026-12-18 定）；用户绑了在组合中删高亮候选
    (ime--bind map 'deleteWord #'ime-delete-word t)
    map))

(defvar ime--composing-map (ime--build-composing-map)
  "组合中专用键位，见上方说明。由 `ime-keybindings' 生成，改配置后重建。")

(defun ime--rebuild-keymaps ()
  "`ime-keybindings' 改动后重建两个 keymap 并更新已生效的引用。"
  (setq ime-mode-map (ime--build-mode-map)
        ime--composing-map (ime--build-composing-map))
  (when (boundp 'ime--emulation-alist)
    (setcdr (assq 'ime-mode ime--emulation-alist) ime--composing-map))
  (when-let* ((cell (assq 'ime-mode minor-mode-map-alist)))
    (setcdr cell ime-mode-map)))

(defvar ime--emulation-alist `((ime-mode . ,ime--composing-map))
  "放进 `emulation-mode-map-alists'，优先级高于其他 minor mode 的 keymap。")
(add-to-list 'emulation-mode-map-alists 'ime--emulation-alist)

;;; 光标颜色（同 Lenic 的 my/pyim-indicator-with-cursor-color）
;; 主题色 = 当前 buffer 没开 ime-mode；蓝色 = 开着、输入英文；绿色 = 开着、输入中文；
;; 红色 = 开着但断连/重连未成功，只能英文直通。
;; 和 pyim 一样挂在 post-command-hook 上，每条命令后按当前环境重设。

(defun ime--theme-cursor-color ()
  "当前主题的光标颜色（同 pyim 配置里的做法）：cursor face 背景色，缺省用前景色。"
  (let ((color (face-background 'cursor nil t)))
    (if (and (stringp color) (not (string-prefix-p "unspecified" color)))
        color
      (face-foreground 'default nil t))))

(defun ime--indicator-color ()
  (cond ((not ime-mode) (ime--theme-cursor-color))
        ;; 断连/重连失败期间只能英文直通，红色明确区别于正常英文蓝
        ((not ime--authed) ime-cursor-color-disconnected)
        ((ime--chinese-env-p) ime-cursor-color-chinese)
        (t ime-cursor-color-english)))

(defun ime--indicator ()
  (ignore-errors
    (let ((color (ime--indicator-color)))
      ;; 图形界面下颜色没变不重设，避免无谓刷新；终端下照常设
      ;; （Lenic 的 pkg-terminal.el 靠它把颜色同步到终端，并已按终端去重）
      (unless (and (display-graphic-p) (equal color (frame-parameter nil 'cursor-color)))
        (set-cursor-color color)))))

(defun ime--context-post-command ()
  "光标/焦点事件上报（03 §7）：切 buffer/窗口/major mode 只发 context.event
断链换新 chainId（Emacs 无 App 状态，不发 capabilities.update，03 §6）；
上下/鼠标移动只降权参考；左右移动按距链尾字数推断。组合中不报。"
  (ignore-errors
    (when (and ime--authed ime-context-enabled ime-mode
               (string-empty-p ime--code) (not ime--comp-id))
      (cond
       ((or (not (eq (current-buffer) ime--ctx-last-buffer))
            (not (eq (selected-window) ime--ctx-last-window))
            (not (eq major-mode ime--ctx-last-major)))
        (when ime--ctx-last-buffer
          (ime--context-event "bufferChanged")
          (setq ime--chain-end nil)
          (ime--new-chain)))
       ((and ime--ctx-last-point (/= (point) ime--ctx-last-point)
             (markerp ime--chain-end)
             (eq (marker-buffer ime--chain-end) (current-buffer)))
        (cond
         ((memq this-command '(next-line previous-line scroll-up-command scroll-down-command
                               mouse-set-point mouse-drag-region mwheel-scroll))
          (ime--context-event "moveUpDownMouse"))
         ((< (point) ime--chain-end)
          (ime--context-event "moveLeftRight" `(distance . ,(- ime--chain-end (point))))
          (setq ime--chain-end (copy-marker (point))))
         ((> (point) ime--chain-end)
          (ime--context-event "moveLeftRight" `(distance . ,(- ime--chain-end (point)))))))))
    (setq ime--ctx-last-buffer (current-buffer)
          ime--ctx-last-window (selected-window)
          ime--ctx-last-point (point)
          ime--ctx-last-major major-mode)))

(defun ime--any-buffer-on-p ()
  (seq-some (lambda (b) (buffer-local-value 'ime-mode b)) (buffer-list)))

;;;###autoload
(define-minor-mode ime-mode
  "本地 Node 输入法（微软双拼），中英文切换规则同 pyim 动态英文探针。开启时自动连接服务端。"
  :lighter " IME"
  :keymap ime-mode-map
  (if ime-mode
      (progn (unless (or ime--authed ime--want-connection) (ime-connect))
             (add-hook 'post-command-hook #'ime--indicator)
             (add-hook 'post-command-hook #'ime--context-post-command)
             (add-hook 'after-change-functions #'ime--after-change nil t)
             (add-hook 'before-change-functions #'ime--context-before-change nil t)
             (add-hook 'after-change-functions #'ime--context-after-change nil t)
             (ime--indicator))
    (ime--reset)
    (remove-hook 'after-change-functions #'ime--after-change t)
    (remove-hook 'before-change-functions #'ime--context-before-change t)
    (remove-hook 'after-change-functions #'ime--context-after-change t)
    (setq ime--force-chinese nil)
    ;; 直接 M-x ime-mode 关掉时，同步清掉输入法状态（不调 deactivate-input-method，免得递归）
    (when (equal current-input-method "ime")
      (setq current-input-method nil current-input-method-title nil))
    ;; 其他 buffer 都没开时停掉指示器，恢复主题光标色（同 pyim-indicator--stop-daemon）
    (unless (ime--any-buffer-on-p)
      (remove-hook 'post-command-hook #'ime--indicator)
      (remove-hook 'post-command-hook #'ime--context-post-command))
    (ime--indicator)))

;;; 整句组合会话（微软拼音式，protocol §1.4.2，v2 §1.6 第 2、3 步）
;; 服务端是唯一真相源（决断 #12）：原始编码、光标、分段、锁定、候选、高亮翻页、
;; 预览与光标位置都由服务端算好，前端只把按键翻译成操作发出去、按回包显示。
;; 编码方案相关的逻辑只在服务端实现一次，各客户端都适用。
;; 前端只保留两件宿主相关的事：按光标前文字判断中英文/标点全半角，以及把文字插入 buffer。

(defface ime-preview-locked-face '((t (:underline t :weight bold)))
  "整句模式里已锁定（用户确认过）的段。")

(defun ime--sentence-p ()
  "整句组合是否生效：整句模式开，且服务端支持。"
  (and ime-sentence-mode (not ime--comp-unsupported)))

(defun ime--comp-active-p () (and (ime--sentence-p) ime--comp-id t))

(defun ime--comp-op (type &rest fields)
  "发一个组合操作。不立即重画，等状态回来一次画好；80ms 没回来先把刚打的键接在旧预览后面。"
  (setq ime--seq (1+ ime--seq))
  (ime--send `((type . ,type) (seq . ,ime--seq) (compositionId . ,ime--comp-id) ,@fields))
  ;; 卡死兜底：连着就等回包（超时退出组合），没连上就等鉴权（超时放回编码）
  (if ime--authed
      (ime--start-wait ime--seq type)
    (ime--start-connect-wait))
  (when (timerp ime--render-timer) (cancel-timer ime--render-timer))
  (setq ime--render-timer
        (run-with-timer 0.08 nil (let ((buf (current-buffer)))
                                   (lambda ()
                                     (setq ime--render-timer nil)
                                     (when (and (buffer-live-p buf) ime--comp-id)
                                       (with-current-buffer buf (ime--render))))))))

(defun ime--comp-begin ()
  (unless ime--comp-id
    (setq ime--comp-id (format "emacs-c%d" (cl-incf ime--comp-counter))
          ime--comp nil ime--comp-typed "" ime--comp-buffer (current-buffer))))

(defun ime--comp-insert (ch)
  (let ((new-p (not ime--comp-id)))
    (ime--comp-begin)
    ;; 只用来判断「正在组合」（中英探针、后续字符）；真正的编码以服务端为准
    (when (string-empty-p ime--code) (setq ime--code (string ch)))
    (setq ime--comp-typed (concat ime--comp-typed (string ch)))
    (apply #'ime--comp-op "composition.key" `(key . ,(string ch))
           (ime--comp-context-fields new-p))))

(defun ime--comp-start (code)
  "整串开始组合（M-j 转换、重连恢复）。"
  (setq ime--comp-id nil)
  (ime--comp-begin)
  (setq ime--code code ime--comp-typed code)
  (apply #'ime--comp-op "composition.start" `(code . ,code)
         (ime--comp-context-fields t)))

(defun ime--comp-text ()
  "当前整句文字（断连时原样上屏用）：最后一次预览 + 还没回包的按键。"
  (concat (mapconcat (lambda (p) (alist-get 'text p)) (append (alist-get 'preview ime--comp) nil) "")
          (or ime--comp-typed "")))

(defun ime--comp-commit (&optional then)
  "整句上屏：服务端按顺序处理完前面所有按键后回上屏文字，前端插入。THEN 在插入后执行（如标点）。"
  (setq ime--comp-committing (list ime--comp-id (current-buffer) then))
  (ime--comp-op "composition.commit"))

(defun ime--comp-on-state (msg)
  "收到组合状态：只认最新一次操作的回包。
先对账再动看门狗：seq 不早于在等的操作、且是当前组合（或组合已结束）的回包才算回了话，
错 id 的旧回包不能清掉当前组合的看门狗。"
  (when (and (ime--reply-current-p msg) ime--comp-id
             (or (not (eq (alist-get 'active msg) t))
                 (equal (alist-get 'compositionId msg) ime--comp-id)))
    (ime--clear-wait))
  (when (and (eql (alist-get 'seq msg) ime--seq) ime--comp-id)
    (if (not (eq (alist-get 'active msg) t))
        (progn (ime--reset) (message ""))
      (when (equal (alist-get 'compositionId msg) ime--comp-id)
        (setq ime--comp msg ime--comp-typed ""
              ime--code (alist-get 'rawCode msg))
        (when (timerp ime--render-timer) (cancel-timer ime--render-timer))
        (setq ime--render-timer nil)
        (ime--render)))))

(defun ime--comp-on-committed (msg)
  "整句上屏回包：插入服务端给的文字（学习已在服务端完成），再执行后续动作。
上屏可能由回车/标点发起（`ime--comp-committing' 里带后续动作），也可能是空格/数字在
最后一段确认时由服务端直接完成，两种都要插入。"
  (let* ((id (alist-get 'compositionId msg))
         (rec (and ime--comp-committing (equal (car ime--comp-committing) id) ime--comp-committing))
         (buf (cond (rec (nth 1 rec))
                    ((equal id ime--comp-id) ime--comp-buffer)))
         (abandoned (and (not rec) (not (equal id ime--comp-id))
                         (cdr (assoc id ime--comp-abandoned)))))
    (when (or rec (equal id ime--comp-id)) (ime--clear-wait))
    (when abandoned (ime--comp-on-abandoned-committed msg abandoned))
    (when (and buf (buffer-live-p buf))
      (when rec (setq ime--comp-committing nil))
      (with-current-buffer buf
        (when (equal ime--comp-id id) (ime--reset))
        (let ((text (alist-get 'text msg)) (start (point)))
          (unless (string-empty-p text)
            ;; 不在这里 chain-check：学习已在服务端按组合的 chainId 完成，
            ;; 此时换链会让刚上屏的历史成孤儿；断链判断在组合第一键已做
            ;; （`ime--comp-context-fields'），这里只推进链尾
            (if (ime--safe-insert text)
                (progn
                  (ime--chain-advance)
                  ;; 整句一条记录：窗口内删几个字，服务端回滚涉及的段间关联
                  (ime--record-undo (or (alist-get 'commitId msg) id) start (length text)))
              ;; 插不进正文：服务端已学了，撤销这次学习，免得正文和学习对不上
              (setq ime--seq (1+ ime--seq))
              (ime--send `((type . "commit.undo") (seq . ,ime--seq)
                           (commitId . ,(or (alist-get 'commitId msg) id))
                           (deletedChars . ,(length text)) (reason . "insertFailed")))
              (setq rec (and rec (list (car rec) (nth 1 rec) nil))))))
        (when (nth 2 rec) (funcall (nth 2 rec)))
        (when ime--comp-id (ime--render))))))

(defun ime--comp-preview ()
  "光标处预览：服务端给的各段文字，锁定段加粗；cursorOffset 处画光标。"
  (let* ((parts (mapcar (lambda (p) (propertize (alist-get 'text p) 'face
                                                (if (eq (alist-get 'locked p) t) 'ime-preview-locked-face 'ime-preview-face)))
                        (append (alist-get 'preview ime--comp) nil)))
         (str (concat (apply #'concat parts)
                      (propertize (or ime--comp-typed "") 'face 'ime-preview-face)))
         (off (alist-get 'cursorOffset ime--comp)))
    (when (and (integerp off) (< off (length str)))
      ;; 用整数 1 而不是 t：值为 t 时，光标后面还有正文（行中间，如 `<!-- … -->' 里）
      ;; Emacs 不认，光标仍画在预览末尾；整数 N 表示 point 在 [overlay 起点, 起点+N) 时
      ;; 光标画在这个字上，行中间、行尾都生效（tmux 里量 cursor_x 验证过）。
      (put-text-property off (1+ off) 'cursor 1 str))
    str))

(defun ime--comp-render ()
  (ime--clear-overlay)
  (setq ime--overlay (make-overlay (point) (point)))
  (overlay-put ime--overlay 'before-string (ime--comp-preview))
  (let ((cands (append (alist-get 'candidates ime--comp) nil))
        (sel (alist-get 'selected ime--comp)))
    (when cands
      (ime--echo-candidates
       (alist-get 'codeDisplay ime--comp)
       (mapconcat (lambda (i)
                    (let ((w (format "%d.%s" (1+ i) (alist-get 'text (nth i cands)))))
                      (if (eql i sel) (propertize w 'face 'ime-candidate-selected-face) w)))
                  (number-sequence 0 (1- (length cands))) " ")))))

;;; 注册为 Emacs 输入法（同 pyim）：(setq default-input-method "ime") 后用 C-\ 切换

;;;###autoload
(defun ime-activate (&optional _name)
  "`register-input-method' 的激活函数：打开 `ime-mode'。"
  (ime-mode 1)
  (setq-local deactivate-current-input-method-function #'ime-deactivate))

(defun ime-deactivate ()
  (ime-mode -1))

;;;###autoload
(register-input-method "ime" "Chinese-GB" #'ime-activate "中" "本地 Node 输入法（微软双拼）")

(provide 'ime)
;;; ime.el ends here
