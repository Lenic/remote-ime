# 输入法第一版实现方案（2026-12-16 早上交付）

Rayleigh 安排：今晚出第一版，只做微软双拼 + Emacs 前端，其它不管；
早上给具体实现方案，下午 1 点后交付实现试用。

## 范围

做：Node 服务端（WebSocket、单密码鉴权、SQLite 词库约 10 万、微软双拼
编码层、query/commit 协议、单字母候选规则、用户词学习、键位配置下发）、
Emacs 前端（参考其 emacs-config 的 pyim 配置，默认设置对齐现状）。
不做：小鹤/自然码、Chrome 插件、远端同步、普通窗口前端、形码。

## 架构与协议

Emacs 前端 --WebSocket/JSON--> 本地 Node 服务端 --SQLite--> dict.db（预置）
                                                        \-> user.db（用户词+设置）
- 一帧一条 JSON；query 带 seq，前端只认最新回复。
- hello 带单密码（无用户名），服务端 scrypt 哈希校验，通过后下发配置
  （微软双拼、每页 5、C-f/b/n/p 键位）与会话 token。
- 未鉴权或密码错一律拒绝。

## 词库

雾凇：8105 单字 8,757 + base 按权重前 70,000 + 英文 21,357 + emoji 2,000
= 102,114 条，SQLite 8.05MB。freq log 归一化 0–100，英文/emoji 固定低频
不霸榜。GPL-3.0 个人自用无义务。简繁显示转换 v1 未做（雾凇走 OpenCC，
后续加）。

## 双拼编码层

微软双拼：zh=v ch=i sh=u；韵母 iu=q ia/ua=w er/uan=r ue=t uai=y uo=o
un=p ong=s iang/uang=d en=f eng=g ang=h an=j ai=l ei=z ie=x ui=v ou=b
in=n iao=c ao=k ing=; ian=m。按键成对解码为全拼音节，多义韵母生成
拼音串集合匹配；末尾未成对声母按前缀匹配。例 nihk→nihao→你好。

## 候选规则

整串精确优先 + 前缀补全，用户词加权。单字母：每页前 3/5 单字、其余词，
第二页次级，第三页起只单字；单字/词两条热度序列启动时预计算缓存。

## Emacs 前端（对齐 pyim 现状）

其配置核实：microsoft-shuangpin、pyim-page-length 5、one-line 单行候选、
tooltip 关、模糊音关、简码联想关、光标色中文 #88E098/英文 #6CA8F0、
动态英文探针。v1 前端：minor mode 拦截字母与 ;，overlay 显示组合串，
echo area 单行候选，数字/空格选词，C-f/b 移动、C-n/p 翻页（无组合透传），
退格/回车/C-g，中英文切换改光标色，断连英文直通。依赖 websocket.el。

## 自测结果

服务端实测（本机）：未鉴权拒绝、错密码拒绝、正确密码 hello.ok；
nihk→你好、vsgo→中国、womf→我们、xtxi→学习 首选正确；
单字母 z 第一页 3 单字+2 词、第三页全单字；commit 学习生效；
查询耗时 0–1ms。Emacs 前端当时本机无 Emacs 环境未字节编译，
已于同日上午补上字节编译与端到端实测，见下节。

## 试用前复查修复（2026-12-16 上午）

交付前又实测了一轮，修掉试用第一分钟就会碰到的几个问题：
- 单按 u/i/v（双拼 sh/ch/zh 声母键）原先只出英文词（Uber/Ian/vac），
  没有汉字——单字母缓存按原始字母查拼音前缀，而词库没有 u/i/v 开头的音节。
  现按映射声母查：u→是/说/上、i→成/长/出、v→这/中/只，仍是 3 单字+2 词。
- 组合中途末尾声母键 u/i/v 的前缀匹配同样断的（niv 查不到「你这」），已映射。
- jqx 后 s 键补 iong（js→囧、qs→穷，原先 jong/qong 查无此音节）。
- Emacs 前端补中文标点：中文状态转全角、行首或紧跟标点半角（同 pyim 两个
  半角探针）、引号左右交替、组合中按标点先上屏候选；; 无组合时出「；」、
  组合中仍是 ing 键。原先标点全是英文半角，和 pyim 手感差最远。
- 组合中候选未回来/无候选时按数字、空格原先会把字符漏进正文，现只提示。
- 关 ime-mode 恢复主题光标色（主题色=没开输入法，同 pyim 现状）；
  C-f/b/n/p 按组合串判断透传，不再看候选是否已回来。
服务端修复已在隔离副本实测（未污染交付目录、无测试 user.db）。
ime.el 已装 Emacs 29.3 字节编译通过（无警告），10 项逻辑测试全过
（标点全/半角、引号交替、; 双角色、组合中数字/空格不漏字、选词上屏）；
又用真 websocket.el 与真服务端做了端到端：连接鉴权后打 nihk 空格选词、
逗号、vsgo 空格、句号，上屏「你好，中国。」，单按 u 候选为是/说/上/守法/收购。
剩下的只有 Rayleigh 本机（macOS Emacs + 其配置）试用手感。

## 交付物

~/workspace/ime/：server/（server.js、shuangpin.js、dict.db、package.json）、
emacs/ime.el、tools/build-dict.js、README.md（启动与试用步骤）。

## 前端路线决定（2026-12-16 Rayleigh 授权自选）

选**自己实现前端**（独立 minor mode），不挂载 pyim。理由：
1. MVP 只验证实用性与手感，独立前端已实现且协议直连服务端，路径最短；
2. 挂载 pyim 需适配其 scheme/candidates/dcache 内部 API（其配置里已有大量
   advice 补丁，内部耦合深），且本机无 Emacs 环境无法验证，风险高、慢；
3. 手感参数已按 pyim 现状对齐（微软双拼、5 候选、单行、光标色），
   验证结论可迁移；若 MVP 通过，再评估挂载 pyim 复用其探针/造词等成熟逻辑。
