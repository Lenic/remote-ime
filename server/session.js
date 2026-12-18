// 会话/协议层：hello 协商、内存 token、会话 config、error code、候选双发。
// 与 engine.js（候选查询/学习）并列，server.js 只做装配（DB、密码、监听）。
// 协议见 docs/v1/01-协议接口.md；实际差异见 docs/v1/05-实现现状.md §2。
const crypto = require('crypto');

// 服务端当前实际启用的能力，不提前宣称未实现的能力。appState（每 App 策略/
// 管理页面）未做不宣称；capabilities.update 只做清历史 + 回 app.state 供其它
// 前端过渡，Emacs 按 03 §6 不发它（无 App 状态）。
const SERVER_CAPABILITIES = ['candidates', 'config', 'commit', 'composition', 'wordManage',
  'context', 'cursorTracking', 'surroundingText'];

// 只给已实现字段的默认值；未实现功能（模糊音、简繁、App 策略等）不预置
// 默认值，前端在 hello 里带了仍按开放对象透传保留。
const DEFAULT_CONFIG = {
  schemaVersion: 1,
  scheme: 'microsoft-shuangpin',
  pageSize: 5,
  commitUndoWindowMs: 2000, // 上屏后删字撤回学习的窗口（02 §6.4）
  contextHistory: { enabled: true, maxItems: 50, maxChars: 512, idleClearMs: 60000 },
  contextAuto: true,
  contextKeepSentences: 0,
  sentenceBoundary: '。？！…；\n',
  surroundingBeforeMax: 64,
  // 键位不在 config 里：服务端只认命令（01 §3 Command），命令→快捷键
  // 是前端本地配置，服务端不下发、不保存键位。
};

// config 只存会话内存、永不落库；未知字段保留透传（01 §3 开放对象）。
function mergeConfig(base, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return structuredClone(base);
  const out = { ...structuredClone(base), ...structuredClone(patch) };
  if (base.contextHistory || patch.contextHistory)
    out.contextHistory = { ...(base.contextHistory || {}), ...(patch.contextHistory || {}) };
  delete out.keybindings; // 旧前端带的键位不回显、不保存（见上）
  return out;
}

// 候选新字段（01 §6）与旧字段双发：旧前端读 word/layer，新前端读
// text/source/type/freq。freq 直接用 engine 的真实排序分（预置档 0–100、
// 用户档 101 起），不再做映射伪造。consumed/parts/rest 原样透传。
// 双发退场条件见 05-实现现状 §2.2。
function candidateOut(i) {
  const source = i.layer === 'user' ? 'user'
    : i.layer === 'en' ? 'en'
    : i.layer === 'emoji' ? 'emoji'
    // 带用户学习证据（段间关联）的组合/整句与自造词一样归 user（试用期也算）；
    // 无关联的整句归 preset。构成见 parts
    : i.layer === 'sentence' && (i.learned || (i.score ?? 0) >= 101) ? 'user' : 'preset';
  const type = i.layer === 'en' ? 'english'
    : i.layer === 'emoji' ? 'symbol'
    : [...i.word].length === 1 ? 'char' : 'word';
  return {
    text: i.word, pinyin: i.pinyin, freq: i.score ?? i.freq ?? 0, source, type,
    word: i.word, layer: i.layer,
    ...(i.consumed !== undefined && { consumed: i.consumed }),
    ...(i.parts && { parts: i.parts }),
    ...(i.rest && { rest: i.rest }),
  };
}

// ---- 整句组合会话（protocol §1.4.2）----
// 编辑后锁定段的位移：编辑区间之前的保留，之后的按增量平移，重叠的解锁
// （平移后不在音节边界上的，由 engine.compose 的有效性检查丢掉）。
function shiftLocks(locks, editAt, removed, inserted) {
  const oldEnd = editAt + removed, delta = inserted - removed;
  const out = [];
  for (const l of locks) {
    if (l.end <= editAt) out.push(l);
    else if (l.start >= oldEnd) out.push({ ...l, start: l.start + delta, end: l.end + delta });
  }
  return out;
}

// 每个字在编码里的起点（C-f/C-b 按字移动、C-d 删字用）：汉字段每两个键一个字；
// 原样段（解不出的按键、落单的声母键）每个键显示成一个字母；字数和音节数对不上的段（英文、表情）整段算一个。
function charStops(segments) {
  const stops = [];
  for (const sg of segments) {
    const keys = sg.end - sg.start;
    if (sg.raw) for (let p = sg.start; p < sg.end; p++) stops.push(p);
    else if (keys % 2 === 0 && [...sg.text].length === keys / 2) for (let p = sg.start; p < sg.end; p += 2) stops.push(p);
    else stops.push(sg.start);
  }
  return stops;
}

function createSessionManager({
  engine, checkPassword, presetVersion = 0,
  helloTimeoutMs = 5000, authMaxFailures = 5, authLockMs = 60000,
}) {
  // token 只存内存（决断 #3）：服务端重启全部失效，前端回落密码重连。
  const tokens = new Set();
  const issueToken = () => {
    const token = crypto.randomBytes(32).toString('hex');
    tokens.add(token);
    return token;
  };
  const sessions = new Set(); // 已连接会话，供 config 广播

  function handleConnection(ws) {
    // 每连接一个会话：config、能力、上下文、鉴权失败计数只存内存，互不干扰。
    // 鉴权限速按连接计数不按 IP：本地单用户全是 127.0.0.1，按 IP 会误锁
    // 所有前端；代价是断开重连可重置计数，本地场景接受这个取舍（02 §3）。
    const session = {
      ws, authed: false, config: structuredClone(DEFAULT_CONFIG), capabilities: [],
      authFailures: 0, authLocks: 0, lockedUntil: 0,
      history: [], // commit 历史（只存内存）：{commitId,chainId,word,pinyin,at,weight,closed}
      chainId: null, chainReference: false, // 当前连续输入链；reference=上下/鼠标移动后只降权参考
      boundaryAfter: false, // 逗号后：前文降权，且不跨逗号记相邻关联
      lastActivityAt: Date.now(), appId: null,
      autoChainSeq: 0, // 不带 chainId 的前端：断链后换新的自动链 id，旧链历史不再自动联动
      comp: null, // 进行中的组合 {id, rawCode, locks, history, cursor, version}（只存内存）
      undoSnapshots: new Map(), // commitId -> {snapshot, text, undoExpiresAt, expiresAt}，只存内存
      cancelledComps: new Map(), // compositionId -> {expiresAt}：本地已退出的组合，同 id 迟到操作一律忽略
    };
    sessions.add(session);
    // ---- 上下文联动完整版（02 §7）：句内全保留、逗号降权、句末断开、
    // 删除/左右移动推断、上下/鼠标只参考、capabilities.update/context.clear
    // 整表清空、60 秒无 query 活动清空。历史只存内存、永不落库。
    const histCfg = () => session.config.contextHistory || {};
    const clearHistory = () => { session.history = []; session.chainId = null;
      session.chainReference = false; session.boundaryAfter = false; };
    const touchActivity = () => {
      const idle = histCfg().idleClearMs ?? 60000;
      if (idle > 0 && Date.now() - session.lastActivityAt > idle) clearHistory();
      session.lastActivityAt = Date.now();
    };
    const pruneHistory = () => {
      const maxItems = histCfg().maxItems ?? 50, maxChars = histCfg().maxChars ?? 512;
      while (session.history.length > maxItems) session.history.shift();
      while (session.history.reduce((a, e) => a + [...e.word].length, 0) > maxChars
             && session.history.length) session.history.shift();
    };
    const addHistory = (entry) => {
      if (histCfg().enabled === false) return;
      session.history.push({ weight: 1, closed: false, at: Date.now(), ...entry });
      pruneHistory();
    };
    // 当前链自动组装的 context（句内全保留，权重已含逗号降权/参考降权）
    const chainContexts = (chainId) => {
      if (!session.config.contextAuto || histCfg().enabled === false) return [];
      const id = chainId || session.chainId;
      if (!id || id !== session.chainId) return [];
      const ref = session.chainReference ? 0.35 : 1;
      // closed 是句完保留的降权参考（contextKeepSentences>0），跨链也参与；
      // 当前链条目照常。reset 后 chainId 为空、上面已返回，不自动联动
      return session.history.filter(e => e.chainId === id || e.closed)
        .map(e => ({ word: e.word, pinyin: e.pinyin, weight: e.weight * ref }));
    };
    // 学习用的相邻 prev：链尾且未降权/未跨逗号/未参考化才记关联
    const learnPrev = (chainId) => {
      if (session.chainReference || session.boundaryAfter) return null;
      const id = chainId || session.chainId;
      const tail = [...session.history].reverse().find(e => e.chainId === id && !e.closed);
      return tail && tail.weight >= 1 ? { word: tail.word, pinyin: tail.pinyin } : null;
    };
    // 解析 query 的 context 来源，手动显式 > surroundingBefore > 链自动（prev 已退场，不再读取）
    const resolveContexts = (msg) => {
      touchActivity();
      if (Array.isArray(msg.context) && msg.context.length) {
        const out = [];
        for (const ref of msg.context.slice(0, 50)) {
          if (!ref || typeof ref !== 'object') continue;
          const w = typeof ref.weight === 'number' ? Math.min(2, Math.max(0, ref.weight)) : 1;
          if (ref.commitId) {
            const e = session.history.find(h => h.commitId === ref.commitId);
            if (e) out.push({ word: e.word, pinyin: e.pinyin, weight: w * e.weight });
          } else if (typeof ref.text === 'string' && ref.text && typeof ref.pinyin === 'string' && ref.pinyin) {
            out.push({ word: ref.text.slice(0, 64), pinyin: ref.pinyin, weight: w });
          } else if (typeof ref.text === 'string' && ref.text) {
            out.push(...engine.contextsFromText(ref.text.slice(0, 64), 8, session.config.sentenceBoundary)
              .map(c => ({ ...c, weight: w })));
          }
        }
        return out;
      }
      if (typeof msg.surroundingBefore === 'string' && msg.surroundingBefore
          && session.capabilities.includes('surroundingText')) {
        const max = session.config.surroundingBeforeMax ?? 64;
        if (max > 0) return engine.contextsFromText(msg.surroundingBefore.slice(-max), 8, session.config.sentenceBoundary);
      }
      const auto = chainContexts(msg.chainId);
      if (auto.length) return auto;
      return [];
    };
    const sentenceEnd = () => {
      const keep = session.config.contextKeepSentences ?? 0;
      if (keep > 0) { // 保留最近 keep 句降权参考，其余清掉
        for (const e of session.history) { e.closed = true; e.weight = Math.min(e.weight, 0.2); }
        session.chainId = null; session.chainReference = false; session.boundaryAfter = false;
      } else clearHistory();
    };
    // 上下/鼠标移动后只降权参考：把当前链已有条目权重降到 0.35 并设
    // boundaryAfter（不跨参考点记相邻关联）；之后新 commit 权重为 1，
    // 再下一个 commit 恢复与它记关联，旧条目保持降权不回升
    const referenceDowngrade = () => {
      for (const e of session.history) if (e.chainId === session.chainId && !e.closed)
        e.weight = Math.min(e.weight, 0.35);
      session.boundaryAfter = true;
    };
    // 删除/左移推断：从链尾按字数废弃被删 commit（部分碰到也废弃该条）
    const invalidateTail = (chars) => {
      let n = Math.max(0, Math.floor(chars) || 0);
      while (n > 0 && session.history.length) {
        const tail = session.history[session.history.length - 1];
        if (tail.chainId !== session.chainId) break;
        session.history.pop();
        n -= [...tail.word].length;
      }
      session.boundaryAfter = false;
    };
    // commit/composition 带 chainId 时采纳为当前链；换链即解除参考/逗号降权状态
    const adoptChain = (chainId) => {
      if (typeof chainId === 'string' && chainId) {
        if (chainId !== session.chainId) {
          session.chainId = chainId; session.chainReference = false; session.boundaryAfter = false;
        }
      } else if (!session.chainId) session.chainId = `auto-${++session.autoChainSeq}`;
      return session.chainId;
    };
    // 整批/整句上屏逐段进历史，commitId 用 `${id}#${i}`，undo/cancel 按 id 前缀整批废弃
    const addSegmentsHistory = (id, segments) => {
      segments.forEach((sg, i) => {
        const text = sg.text ?? sg.word;
        if (!sg.raw && sg.pinyin && text)
          addHistory({ commitId: id ? `${id}#${i}` : null, chainId: session.chainId,
                       word: text, pinyin: sg.pinyin });
      });
      session.boundaryAfter = false;
    };
    const removeHistoryFor = (ids) => {
      session.history = session.history.filter(e => !ids.includes(e.commitId)
        && !(typeof e.commitId === 'string' && ids.some(id => e.commitId.startsWith(id + '#'))));
    };
    const send = (o) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(o)); };
    // 记本次学习增量快照，窗口内删字按删除字数回滚（commit.undo）。
    // 快照本身保留 60 秒：composition.cancel 带本地上屏文字对账时（前端超时
    // 本地退出、服务端已学习），不受 2 秒删字窗口限制（2026-12-18 三审）。
    const rememberUndo = (commitId, snapshot, text) => {
      if (!commitId || !snapshot) return;
      const nowMs = Date.now();
      for (const [id, e] of session.undoSnapshots) if (e.expiresAt <= nowMs) session.undoSnapshots.delete(id);
      session.undoSnapshots.set(commitId, { snapshot, text,
        undoExpiresAt: nowMs + (session.config.commitUndoWindowMs ?? 2000),
        expiresAt: nowMs + 60e3 });
    };
    // cancel 对账：本地上屏文字与服务端学习文字一致保留学习，不一致整体回滚
    // （回滚对象是服务端自己的 snapshot，不信任前端文字做任何学习）。幂等。
    const reconcileCancel = (id, localText) => {
      const entry = session.undoSnapshots.get(id);
      if (!entry || entry.text === undefined || entry.text === localText) return false;
      const total = entry.snapshot.segments.reduce((a, sg) => a + sg.chars, 0);
      const r = engine.rollbackLearn(entry.snapshot, total);
      if (r.applied) removeHistoryFor([id]); // 回滚的学习不再作上下文
      return r.applied;
    };
    const sendError = (code, message, seq, extra = {}) =>
      send({ type: 'error', ...(seq !== undefined ? { seq } : {}), code, message, ...extra });

    // 单个连接的协议错误（如 websocket.el 关闭时发未加掩码的帧）只断开该连接；
    // 不监听 error 时 Node 会把它当未处理异常，整个服务端进程退出。
    ws.on('error', (err) => {
      console.error(`连接错误，已断开该连接: ${err.code || err.message}`);
      ws.terminate();
    });

    // 连接后 5 秒内未 hello 关连接（01 §4）。
    const helloTimer = setTimeout(() => { if (!session.authed) ws.close(); }, helloTimeoutMs);

    ws.on('message', (data) => {
      let msg;
      try { msg = JSON.parse(data); } catch { return sendError('bad_request', '消息不是合法 JSON'); }
      if (!msg || typeof msg.type !== 'string') return sendError('bad_request', '缺少 type', msg && msg.seq);

      if (msg.type === 'hello') {
        if (msg.protocol !== undefined && msg.protocol !== 1) {
          sendError('protocol_unsupported', `不支持的协议版本: ${msg.protocol}`, msg.seq);
          return ws.close();
        }
        const lockedMs = Math.max(0, session.lockedUntil - Date.now());
        if (lockedMs > 0) {
          return sendError('rate_limited', '鉴权失败次数过多，请稍后再试', msg.seq, { retryAfterMs: lockedMs });
        }
        const tokenOk = typeof msg.token === 'string' && tokens.has(msg.token);
        if (!tokenOk && !checkPassword(msg.password)) {
          session.authFailures += 1;
          if (session.authFailures >= authMaxFailures) {
            session.authLocks += 1;
            session.lockedUntil = Date.now() + authLockMs * 2 ** (session.authLocks - 1);
            session.authFailures = 0;
            return sendError('rate_limited', '鉴权失败次数过多，请稍后再试', msg.seq,
                             { retryAfterMs: session.lockedUntil - Date.now() });
          }
          return sendError('unauthorized', '密码错误或 token 已失效', msg.seq);
        }
        session.authFailures = 0;
        if (tokenOk) tokens.delete(msg.token); // token 轮换：旧的作废，只认新发的
        session.authed = true;
        clearTimeout(helloTimer);
        session.config = mergeConfig(DEFAULT_CONFIG, msg.config);
        const baseline = Array.isArray(msg.capabilities) ? msg.capabilities : SERVER_CAPABILITIES;
        session.capabilities = SERVER_CAPABILITIES.filter(c => baseline.includes(c));
        return send({
          type: 'hello.ok',
          protocol: 1,
          server: { name: 'ime-server', version: '0.1.0' },
          token: issueToken(),
          capabilities: session.capabilities,
          config: session.config,
          presetVersion,
          resetVersion: 0,
          version: 1, // 过渡兼容：旧前端读 version
        });
      }

      if (!session.authed) return sendError('unauthorized', '未鉴权，请先 hello', msg.seq);

      try {
        if (msg.type === 'query') {
          if (typeof msg.code !== 'string') return sendError('bad_request', 'query.code 必须是字符串', msg.seq);
          const page = Number.isInteger(msg.page) && msg.page >= 0 ? msg.page : 0;
          const pageSize = Number.isInteger(msg.pageSize) && msg.pageSize > 0
            ? msg.pageSize : session.config.pageSize;
          const t = Date.now();
          const contexts = resolveContexts(msg);
          const ctx = { contexts };
          const r = engine.queryCandidates(msg.code, page, pageSize, ctx);
          send({ type: 'candidates', seq: msg.seq, code: msg.code, page, pageSize,
                 items: r.items.map(candidateOut), contextUsed: contexts.length,
                 hasMore: r.hasMore, total: r.total ?? r.items.length, ms: Date.now() - t,
                 // 前端逐词确认时问：这段编码首选里第一个词占几个按键
                 ...(msg.firstWord && { firstWord: engine.firstWordKeys(msg.code, ctx) }) });
        } else if (msg.type === 'commit') {
          // 新字段 text，旧前端发 word，双收。
          const text = typeof msg.text === 'string' ? msg.text : msg.word;
          if (typeof text !== 'string' || !text || typeof msg.pinyin !== 'string' || !msg.pinyin) {
            return sendError('bad_request', 'commit 需要 text/word 与 pinyin', msg.seq);
          }
          touchActivity();
          adoptChain(msg.chainId);
          // 整批上屏带 segments（本次选好的段）：服务端 commit 时统一判断
          // 造词还是只记关联（02 §6.1，普通/整句一致）。无 segments 的
          // 旧式单段 commit 照旧只学本词。整句组合走 composition，同一判断。
          // 学习用的相邻 prev 只取链尾未降权项：跨逗号/参考/断链不记关联。
          if (msg.segments !== undefined) {
            if (!Array.isArray(msg.segments) || !msg.segments.length || msg.segments.length > 32
                || msg.segments.some(sg => !sg || typeof sg.text !== 'string' || !sg.text
                                           || typeof sg.pinyin !== 'string' || !sg.pinyin)) {
              return sendError('bad_request', 'commit.segments 须为 [{text,pinyin}] 非空数组', msg.seq);
            }
            const { snapshot, coined } =
              engine.learnSegments(msg.segments, learnPrev(msg.chainId), { autoCoin: msg.autoCoin !== false });
            rememberUndo(msg.commitId, snapshot, text);
            addSegmentsHistory(msg.commitId, msg.segments);
            return send({ type: 'commit.ok', seq: msg.seq,
                          ...(msg.commitId ? { commitId: msg.commitId } : {}),
                          ...(coined ? { coined } : {}) });
          }
          rememberUndo(msg.commitId, engine.learn(text, msg.pinyin, learnPrev(msg.chainId)), text);
          addHistory({ commitId: msg.commitId || null, chainId: session.chainId, word: text, pinyin: msg.pinyin });
          session.boundaryAfter = false;
          send({ type: 'commit.ok', seq: msg.seq, ...(msg.commitId ? { commitId: msg.commitId } : {}) });
        } else if (msg.type === 'commit.undo') {
          // 上屏后窗口内删字：deletedChars 为从末尾累计删掉的字数，
          // 回滚被删范围涉及的段频次与段间关联增量（02 §6.4）。
          // 超窗口/未知 id/重复 undo 不报错，applied:false（幂等）。
          const ids = Array.isArray(msg.commitIds) ? msg.commitIds
            : (msg.commitId ? [msg.commitId] : []);
          if (!ids.length) return sendError('bad_request', 'commit.undo 需要 commitId', msg.seq);
          if (msg.deletedChars !== undefined && (!Number.isInteger(msg.deletedChars) || msg.deletedChars < 0)) {
            return sendError('bad_request', 'commit.undo.deletedChars 必须是非负整数', msg.seq);
          }
          let applied = false;
          for (const id of ids) {
            const entry = session.undoSnapshots.get(id);
            if (!entry) continue;
            if (entry.undoExpiresAt <= Date.now()) continue; // 快照留给 cancel 对账，删字窗口已过
            const r = engine.rollbackLearn(entry.snapshot, msg.deletedChars);
            if (r.applied) applied = true;
          }
          if (applied) { // 删掉的词不再作上下文，免得学到假关联
            removeHistoryFor(ids);
            if (msg.deletedChars === undefined) session.boundaryAfter = false;
          }
          send({ type: 'commit.undo.ok', seq: msg.seq, commitId: ids[0], applied });
        } else if (msg.type === 'word.add') {
          // 手工造词（01 §9）：普通（逐词）模式与网页工具入口；整句模式不造词、只用关联（v2 §8.1）
          if (!session.capabilities.includes('wordManage')) {
            return sendError('bad_request', 'word.add 需在 hello.capabilities 声明 wordManage', msg.seq);
          }
          const r = engine.addWord(msg.text, msg.pinyin);
          if (!r.ok) return sendError('bad_request', r.error, msg.seq);
          send({ type: 'word.ok', seq: msg.seq, action: r.unblacklisted ? 'unblacklisted' : 'added', text: r.text, pinyin: r.pinyin });
        } else if (msg.type === 'word.delete') {
          // 删词（01 §9、02 §6.3）：来源判定在服务端，前端只报 text/pinyin/parts；单字只降权（demoted）
          if (!session.capabilities.includes('wordManage')) {
            return sendError('bad_request', 'word.delete 需在 hello.capabilities 声明 wordManage', msg.seq);
          }
          if (msg.parts !== undefined && !Array.isArray(msg.parts)) {
            return sendError('bad_request', 'word.delete.parts 须为数组', msg.seq);
          }
          const r = engine.deleteWord(msg.text, msg.pinyin, msg.parts);
          if (!r.ok) return sendError('bad_request', r.error, msg.seq);
          // 删掉的词也不再作上下文（关联已清，历史留着只会占句内集合）
          session.history = session.history.filter(e => !(e.word === r.text && e.pinyin === r.pinyin));
          send({ type: 'word.ok', seq: msg.seq, action: r.action, text: r.text, pinyin: r.pinyin });
        } else if (msg.type.startsWith('composition.')) {
          handleComposition(msg);
        } else if (msg.type === 'context.clear') {
          // sentenceEnd 只清当前句（keepSentences>0 时降权保留）；其余整表+断链
          if (msg.reason === 'sentenceEnd') sentenceEnd(); else clearHistory();
          touchActivity();
        } else if (msg.type === 'context.reset') {
          // 只断链不清历史：停自动联动，手动 ContextRef 仍可引用
          session.chainId = null; session.chainReference = false; session.boundaryAfter = false;
          touchActivity();
        } else if (msg.type === 'context.event') {
          // Emacs 上报的光标/删除/标点事件（03 §7）：kind 见 01 §8
          touchActivity();
          switch (msg.kind) {
            case 'comma': // 逗号/顿号：前文降权为参考，不跨逗号记相邻关联
              for (const e of session.history) if (e.chainId === session.chainId && !e.closed)
                e.weight = Math.min(e.weight, 0.35);
              session.boundaryAfter = true; break;
            case 'sentenceEnd': sentenceEnd(); break;
            case 'delete': invalidateTail(msg.deletedChars ?? msg.count ?? 1); break;
            case 'moveLeftRight': // 左右移动：按距链尾字数推断仍可用的 commit
              if (Number.isInteger(msg.distance) && msg.distance > 0) invalidateTail(msg.distance);
              else if (Number.isInteger(msg.distance) && msg.distance < 0) referenceDowngrade();
              break;
            case 'moveUpDownMouse': referenceDowngrade(); break; // 只降权参考，不断链
            case 'focusChanged': case 'bufferChanged':
              session.chainId = null; session.chainReference = false; session.boundaryAfter = false; break;
            default: return sendError('bad_request', `未知 context.event kind: ${msg.kind}`, msg.seq);
          }
        } else if (msg.type === 'capabilities.update') {
          // 切 App/焦点：整表清空 commit 历史并断链（02 §7.1）。
          // App 策略/管理页面是后续批次，这里只裁剪能力并回当前状态，不落库。
          clearHistory(); touchActivity();
          const actual = Array.isArray(msg.capabilities) ? msg.capabilities : session.capabilities;
          session.capabilities = session.capabilities.filter(c => actual.includes(c));
          session.appId = msg.app && typeof msg.app.id === 'string' ? msg.app.id : session.appId;
          send({ type: 'app.state', seq: msg.seq, appId: session.appId,
                 policy: 'remember', mode: msg.mode === 'en' ? 'en' : 'zh',
                 capabilities: session.capabilities,
                 commitUndo: msg.commitUndo || 'none' });
        } else if (msg.type === 'config.update') {
          if (!msg.config || typeof msg.config !== 'object' || Array.isArray(msg.config)) {
            return sendError('bad_request', 'config.update 需要 config 对象', msg.seq);
          }
          session.config = mergeConfig(session.config, msg.config);
          if (histCfg().enabled === false) clearHistory(); else pruneHistory();
          // 广播给其它已鉴权前端参考采纳，不强制覆盖（01 §10）。
          for (const other of sessions) {
            if (other !== session && other.authed && other.ws.readyState === other.ws.OPEN) {
              other.ws.send(JSON.stringify({ type: 'config', config: session.config }));
            }
          }
        } else if (msg.type === 'ping') {
          send({ type: 'pong', seq: msg.seq });
        } else {
          sendError('unknown_type', `未知消息类型: ${msg.type}`, msg.seq);
        }
      } catch (err) {
        console.error('ime server error:', err);
        sendError('internal', '服务端内部错误', msg.seq);
      }
    });
    // ---- 整句组合会话：服务端是唯一真相源（决断 #12），前端只发操作、按回包显示 ----
    // 组合状态 {id, rawCode, cursor, locks, history, selected, selecting, version} 只存内存。
    // 编码方案相关的一切（音节边界、分段、候选、高亮翻页、预览、光标落在第几个字）都在这里算，
    // 各客户端不必重复实现。
    const pageSizeOf = () => session.config.pageSize || 5;

    function compView() {
      const c = session.comp;
      // 不在这里丢掉暂时没对齐的锁定：在中间逐键补打一个音节时，打第一个键后后面的锁定
      // 会错开半个音节，打第二个键又对齐了。解码只用有效的（engine 内部过滤），状态里保留。
      // 单字平时有上限；翻页翻过末页后（fullVersion 等于当前版本）才不设上限。
      // 任何编辑、移光标、确认都会让 version 变化，自动回到有上限的列表。
      return engine.compose(c.rawCode, c.locks, c.cursor,
                            c.contexts || chainContexts(c.chainId),
                            { fullChars: c.fullVersion === c.version, pageSize: pageSizeOf() });
    }

    function sendCompState(seq, r) {
      const c = session.comp;
      if (!c) return send({ type: 'composition.state', seq, active: false, compositionId: null });
      r = r || compView();
      const size = pageSizeOf();
      if (c.selected >= r.candidates.length) c.selected = 0;
      const page = Math.floor(c.selected / size);
      // 光标落在预览的第几个字（光标在末尾时为 null）：每个汉字对应一个音节，原样段每键一字
      let cursorOffset = null;
      if (c.cursor < c.rawCode.length) {
        cursorOffset = 0;
        for (const sg of r.segments) {
          if (c.cursor >= sg.end) cursorOffset += [...sg.text].length;
          else { cursorOffset += Math.min([...sg.text].length, sg.raw ? c.cursor - sg.start : (c.cursor - sg.start) >> 1); break; }
        }
      }
      // 选词框里的编码：两键一组，光标在中间时用 | 标出（同 Lenic 的 pyim 补丁）
      const spaced = (x) => (x.match(/.{1,2}/g) || []).join(' ');
      const before = c.rawCode.slice(0, c.cursor), after = c.rawCode.slice(c.cursor);
      send({
        type: 'composition.state', seq, active: true, compositionId: c.id, stateVersion: c.version,
        rawCode: c.rawCode, cursor: c.cursor, cursorOffset,
        preview: r.segments.map(sg => ({ text: sg.text, locked: sg.locked })),
        codeDisplay: after ? [spaced(before), '|', spaced(after)].filter(Boolean).join(' ') : spaced(c.rawCode),
        // start：候选自己的起点，只在不同于当前候选位置时给（末尾跨段整词，v2 §1.8），旧前端忽略
        candidates: r.candidates.slice(page * size, page * size + size)
          .map(i => ({ ...candidateOut(i), keys: i.keys, ...(i.start !== undefined && i.start !== r.candidatesAt && { start: i.start }) })),
        page, hasMore: r.candidates.length > (page + 1) * size || !!r.moreCandidates,
        selected: c.selected - page * size, selecting: c.selecting, canUndo: c.history.length > 0,
      });
    }

    function compCommit(seq) {
      const c = session.comp;
      const r = compView();
      // 只有最终确认（上屏）才学习；组合/锁定过程中不记（Lenic 2026-12-18 定）。
      // 自学习判断与普通模式统一：含单字段且总长 2–8 字记自造词，否则记关联
      // （artificial 左半边不算单字段，engine.learnSegments 内判断）。
      // 没有任何锁定（没选过词，回车或末段空格照单全收自动切分）是弱确认：
      // 只记关联、热度减半、次数不加（v2 §1.6 第 4 步，Lenic 2026-12-18 定）。
      // 相邻 prev 只取链尾未降权项，跨逗号/参考/断链不记关联。
      touchActivity();
      const weak = c.locks.length === 0;
      const { snapshot, coined } = engine.learnSegments(r.segments, learnPrev(c.chainId), { weak });
      const text = r.segments.map(sg => sg.text).join('');
      adoptChain(c.chainId);
      addSegmentsHistory(c.id, r.segments);
      rememberUndo(c.id, snapshot, text); // commitId 用组合 id，前端删字时带回
      // cancel 先到的组合在 handleComposition 的 guard 处就被忽略、到不了这里；
      // 本地退出后的对账在 cancel 处理里做（commit 先到、cancel 后到时回滚）。
      session.comp = null;
      return send({ type: 'composition.committed', seq, compositionId: c.id, commitId: c.id, text,
                    ...(coined ? { coined } : {}) });
    }

    // 编辑编码：锁定段平移或解锁，高亮复位
    function compEdit(c, rawCode, editAt, removed, inserted, cursor) {
      c.locks = shiftLocks(c.locks, editAt, removed, inserted);
      c.rawCode = rawCode; c.cursor = cursor; c.selected = 0; c.selecting = false; c.version += 1;
    }

    function handleComposition(msg) {
      if (!session.capabilities.includes('composition')) {
        return sendError('bad_request', '整句组合需在 hello.capabilities 声明 composition', msg.seq);
      }
      if (typeof msg.compositionId !== 'string') return sendError('bad_request', 'composition 消息需要 compositionId', msg.seq);
      // 本地已退出的组合：迟到操作一律忽略（防 cancel 后 select 再学习）；
      // cancel 本身幂等，重复 cancel 不重复回滚。
      const nowMs = Date.now();
      for (const [id, e] of session.cancelledComps) if (e.expiresAt <= nowMs) session.cancelledComps.delete(id);
      if (msg.type === 'composition.cancel') {
        if (msg.localText !== undefined && (typeof msg.localText !== 'string' || [...msg.localText].length > 1024))
          return sendError('bad_request', 'composition.cancel.localText 须为不超过 1024 字的字符串', msg.seq);
        const prev = session.cancelledComps.get(msg.compositionId);
        if (!prev) {
          // 已学习的按本地文字对账；缺省 localText（旧前端）不对账，保持旧行为
          if (msg.localText !== undefined) reconcileCancel(msg.compositionId, msg.localText);
          session.cancelledComps.set(msg.compositionId, { expiresAt: nowMs + 60e3 });
        }
        if (session.comp && session.comp.id === msg.compositionId) session.comp = null;
        return sendCompState(msg.seq);
      }
      if (session.cancelledComps.has(msg.compositionId)) return sendCompState(msg.seq);
      let c = session.comp;
      // 新组合：第一条消息带新 id 时自动开始；旧 id 的迟到消息丢弃（回最新状态）
      const fresh = () => ({ id: msg.compositionId, rawCode: '', cursor: 0, locks: [], history: [], selected: 0, selecting: false, version: 0 });
      if (!c || c.id !== msg.compositionId) {
        if (msg.type !== 'composition.key' && msg.type !== 'composition.start') return sendCompState(msg.seq);
        c = session.comp = fresh();
      }
      if (typeof msg.chainId === 'string' && msg.chainId) {
        c.chainId = msg.chainId;
        if (msg.chainId !== session.chainId) { session.chainId = msg.chainId; session.chainReference = false; }
      }
      if (msg.context || msg.surroundingBefore) c.contexts = resolveContexts(msg);
      else touchActivity();
      switch (msg.type) {
        case 'composition.start': { // 整串开始（M-j 转换、重连恢复）
          if (typeof msg.code !== 'string' || !msg.code) return sendError('bad_request', 'composition.start 需要 code', msg.seq);
          compEdit(c, msg.code, 0, c.rawCode.length, msg.code.length, msg.code.length);
          c.locks = []; c.history = [];
          return sendCompState(msg.seq);
        }
        case 'composition.key': { // 在光标处插入一个键
          if (typeof msg.key !== 'string' || msg.key.length !== 1) return sendError('bad_request', 'composition.key 需要单个字符 key', msg.seq);
          compEdit(c, c.rawCode.slice(0, c.cursor) + msg.key + c.rawCode.slice(c.cursor), c.cursor, 0, 1, c.cursor + 1);
          return sendCompState(msg.seq);
        }
        case 'composition.backspace': { // 删光标前一个键；删空等于取消
          if (c.cursor > 0) compEdit(c, c.rawCode.slice(0, c.cursor - 1) + c.rawCode.slice(c.cursor), c.cursor - 1, 1, 0, c.cursor - 1);
          if (!c.rawCode) session.comp = null;
          return sendCompState(msg.seq);
        }
        case 'composition.move': { // 移光标：to=start/end 到头尾；unit=char 按字；unit=word 按词（段）
          if (msg.to !== undefined && msg.to !== 'start' && msg.to !== 'end')
            return sendError('bad_request', 'composition.move 的 to 只能是 start/end', msg.seq);
          if (!msg.to) {
            if (msg.unit !== 'char' && msg.unit !== 'word')
              return sendError('bad_request', 'composition.move 的 unit 只能是 char/word', msg.seq);
            if (!Number.isInteger(msg.delta) || msg.delta === 0)
              return sendError('bad_request', 'composition.move 的 delta 必须是非零整数', msg.seq);
          }
          const segs = compView().segments;
          const len = c.rawCode.length;
          let target;
          if (msg.to === 'start') target = 0;
          else if (msg.to === 'end') target = len;
          else if (msg.unit === 'char') {
            // 按字：停在每个字的开头，光标在末尾时 C-b 退到最后一个字上；走过最后一个字回到末尾
            const stops = charStops(segs);
            if (msg.delta < 0) target = [...stops].reverse().find(p => p < c.cursor);
            else { target = stops.find(p => p > c.cursor); if (target === undefined) target = len; }
          } else {
            // 按词：总停在词的开头。光标在末尾时最后一段就是当前编辑段，
            // 所以 M-b 直接退到倒数第二段；M-f 走到最后一段时回到末尾。
            const starts = segs.map(sg => sg.start);
            const lastStart = starts.length ? starts[starts.length - 1] : 0;
            const current = c.cursor >= len ? lastStart : c.cursor;
            if (msg.delta < 0) target = [...starts].reverse().find(p => p < current);
            else { target = starts.find(p => p > current); if (target === undefined || target === lastStart) target = len; }
          }
          if (target !== undefined && target !== c.cursor) { c.cursor = target; c.selected = 0; c.selecting = false; c.version += 1; }
          return sendCompState(msg.seq);
        }
        case 'composition.delete': { // C-d 删光标处的字（to=char）；C-k 删光标到末尾（to=end）；删空等于取消
          if (msg.to !== 'char' && msg.to !== 'end')
            return sendError('bad_request', 'composition.delete 的 to 只能是 char/end', msg.seq);
          const len = c.rawCode.length;
          let end = len;
          if (msg.to === 'char') { end = charStops(compView().segments).find(p => p > c.cursor); if (end === undefined) end = len; }
          if (c.cursor < len) compEdit(c, c.rawCode.slice(0, c.cursor) + c.rawCode.slice(end), c.cursor, end - c.cursor, 0, c.cursor);
          if (!c.rawCode) session.comp = null;
          return sendCompState(msg.seq);
        }
        case 'composition.highlight': { // 换高亮（delta，0=只刷新状态，如删词后）或翻页（page），二选一
          const hasPage = msg.page !== undefined, hasDelta = msg.delta !== undefined;
          if (hasPage === hasDelta || (hasPage && (!Number.isInteger(msg.page) || msg.page === 0))
              || (hasDelta && !Number.isInteger(msg.delta)))
            return sendError('bad_request', 'composition.highlight 需要整数 delta 或非零整数 page（二选一）', msg.seq);
          let r = compView();
          const n = r.candidates.length;
          if (n) {
            if (Number.isInteger(msg.page)) {
              const size = pageSizeOf();
              const p = Math.floor(c.selected / size) + msg.page;
              if (p * size >= n && r.moreCandidates) { // 翻过末页：接上剩下的单字再翻
                c.fullVersion = c.version;
                r = compView();
              }
              if (p >= 0 && p * size < r.candidates.length) c.selected = p * size;
            } else if (Number.isInteger(msg.delta)) c.selected = ((c.selected + msg.delta) % n + n) % n;
            c.selecting = true;
          }
          return sendCompState(msg.seq);
        }
        case 'composition.select': { // 确认：index 为当前页内下标（数字键），缺省为高亮项（空格）
          const r = compView();
          const size = pageSizeOf();
          if (msg.index !== undefined && (!Number.isInteger(msg.index) || msg.index < 0))
            return sendError('bad_request', 'composition.select 的 index 必须是非负整数', msg.seq);
          // 按了这一页没有的数字键（如每页 5 个时按 7、末页不满），或没有候选时按空格：
          // 是正常的用户操作，同 pyim 什么都不做，照常回状态，不当作协议错误
          if (msg.index !== undefined && msg.index >= size) return sendCompState(msg.seq, r);
          const idx = Number.isInteger(msg.index) ? Math.floor(c.selected / size) * size + msg.index : c.selected;
          const cand = r.candidates[idx];
          if (!cand) return sendCompState(msg.seq, r);
          const at = r.candidatesAt;
          const segs = r.segments;
          const isLast = segs.length && segs[segs.length - 1].start === at;
          const seg = segs.find(sg => sg.start === at);
          const start = cand.start ?? at; // 末尾跨段整词从前一段起（v2 §1.8）
          const isCurrent = seg && start === at && seg.text === cand.word && seg.end - seg.start === cand.keys;
          // 决断 #14：最后一段确认当前文字 = 整句上屏
          if (isCurrent && isLast) return compCommit(msg.seq);
          // 否则选中即锁定，其余未锁定段重新解码，光标推进到这段之后；
          // 锁定到了末尾（整串都确认完）才整句上屏，选了更短的词就继续编辑剩下的部分
          // 关联组合按构成 parts 拆成多个锁定段（上屏逐段学习，同普通模式组合，v2 §1.8）
          const lock = { start, end: start + cand.keys, word: cand.word, pinyin: cand.pinyin };
          const newLocks = [];
          if (cand.parts && cand.parts.length > 1) {
            let p = start;
            for (const part of cand.parts) { newLocks.push({ start: p, end: p + part.keys, word: part.word, pinyin: part.pinyin }); p += part.keys; }
          } else newLocks.push(lock);
          c.history.push(c.locks);
          c.locks = [...c.locks.filter(l => l.end <= lock.start || l.start >= lock.end), ...newLocks];
          // 在词中间选字（C-f/C-b 停在词里）：同一个词里光标左边的字按原样锁住，
          // 不然它会单独重新解码成别的字（「实践」改「践」时「实」变成「是」）。
          // 这段是系统切出来的（artificial），不是用户逐字拼的：上屏时不算自动造词
          // 判断里的单字段（v2 §1.8，Muse 审 PR #8）
          const host = segs.find(sg => sg.start < start && start < sg.end && !sg.raw);
          if (host) {
            const syl = engine.splitSyllables(c.rawCode, host.start, host.end, host.pinyin, host.text);
            if (syl) {
              const k = (start - host.start) / 2;
              c.locks.push({ start: host.start, end: start, word: [...host.text].slice(0, k).join(''), pinyin: syl.slice(0, k).join(''), artificial: true });
            }
          }
          c.cursor = Math.min(c.rawCode.length, lock.end);
          c.selected = 0; c.selecting = false; c.version += 1;
          return c.cursor >= c.rawCode.length ? compCommit(msg.seq) : sendCompState(msg.seq);
        }
        case 'composition.commit': // 回车：整句上屏
          return compCommit(msg.seq);
        case 'composition.escape': // C-g 分层：候选选择中 → 退回；有锁定 → 撤销最近一次；否则取消整句
          if (c.selecting) { c.selected = 0; c.selecting = false; c.version += 1; }
          else if (c.history.length) { c.locks = c.history.pop(); c.version += 1; }
          else session.comp = null;
          return sendCompState(msg.seq);
        case 'composition.cancel': // 已在上方统一处理（带本地文字对账）
          return sendCompState(msg.seq);
        default:
          return sendError('unknown_type', `未知消息类型: ${msg.type}`, msg.seq);
      }
    }

    ws.on('close', () => { clearTimeout(helloTimer); sessions.delete(session); });
  }

  return { handleConnection };
}

module.exports = { createSessionManager, candidateOut, mergeConfig, shiftLocks, charStops, DEFAULT_CONFIG, SERVER_CAPABILITIES };
