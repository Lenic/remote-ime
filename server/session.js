// 会话/协议层：hello 协商、内存 token、会话 config、error code、候选双发。
// 与 engine.js（候选查询/学习）并列，server.js 只做装配（DB、密码、监听）。
// 协议见 docs/v1/01-协议接口.md；实际差异见 docs/v1/05-实现现状.md §2。
const crypto = require('crypto');

// 服务端当前实际启用的能力；context/appState/wordManage 等随后续批次再加，
// 不提前宣称未实现的能力。
const SERVER_CAPABILITIES = ['candidates', 'config', 'commit'];

// 只给已实现字段的默认值；未实现功能（模糊音、简繁、App 策略、context 历史、
// commit.undo 等）不预置默认值，前端在 hello 里带了仍按开放对象透传保留。
const DEFAULT_CONFIG = {
  schemaVersion: 1,
  scheme: 'microsoft-shuangpin',
  pageSize: 5,
  keybindings: {
    next: 'C-f', prev: 'C-b', pageNext: 'C-n', pagePrev: 'C-p',
    select: 'SPC', cancel: 'C-g', toggleChinese: 'C-\\',
  },
};

// config 只存会话内存、永不落库；未知字段保留透传（01 §3 开放对象）。
function mergeConfig(base, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return structuredClone(base);
  const out = { ...structuredClone(base), ...structuredClone(patch) };
  if (base.keybindings && patch.keybindings
      && typeof patch.keybindings === 'object' && !Array.isArray(patch.keybindings)) {
    out.keybindings = { ...structuredClone(base.keybindings), ...structuredClone(patch.keybindings) };
  }
  return out;
}

// 候选新字段（01 §6）与旧字段双发：旧前端读 word/layer，新前端读
// text/source/type/freq。freq 直接用 engine 的真实排序分（预置档 0–100、
// 用户档 101 起），不再做映射伪造。consumed/parts/rest 原样透传。
// 双发退场条件见 05-实现现状 §2.2。
function candidateOut(i) {
  const source = i.layer === 'user' ? 'user'
    : i.layer === 'en' ? 'en'
    : i.layer === 'emoji' ? 'emoji' : 'preset'; // sentence 整句也归 preset，构成见 parts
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
      last: null, // 上一次上屏的词 {word, pinyin, at}；60 秒无新上屏、句末标点、断链时清空
    };
    sessions.add(session);
    const CONTEXT_TTL = 60e3;
    const prevWord = () => (session.last && Date.now() - session.last.at < CONTEXT_TTL ? session.last : null);
    const send = (o) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(o)); };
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
          // 上下文：前端显式给的 prev（多步选词里已选、还没插入的词）优先，
          // 否则用本会话上一次上屏的词。prev 是 context 引用机制落地前的过渡字段（01 §6）。
          const ctx = { prev: msg.prev && msg.prev.word && msg.prev.pinyin ? msg.prev : prevWord() };
          const r = engine.queryCandidates(msg.code, page, pageSize, ctx);
          send({ type: 'candidates', seq: msg.seq, code: msg.code, page, pageSize,
                 items: r.items.map(candidateOut),
                 hasMore: r.hasMore, total: r.total ?? r.items.length, ms: Date.now() - t,
                 // 前端逐词确认时问：这段编码首选里第一个词占几个按键
                 ...(msg.firstWord && { firstWord: engine.firstWordKeys(msg.code, ctx) }) });
        } else if (msg.type === 'commit') {
          // 新字段 text，旧前端发 word，双收。
          const text = typeof msg.text === 'string' ? msg.text : msg.word;
          if (typeof text !== 'string' || !text || typeof msg.pinyin !== 'string' || !msg.pinyin) {
            return sendError('bad_request', 'commit 需要 text/word 与 pinyin', msg.seq);
          }
          engine.learn(text, msg.pinyin, prevWord());
          session.last = { word: text, pinyin: msg.pinyin, at: Date.now() };
          send({ type: 'commit.ok', seq: msg.seq, ...(msg.commitId ? { commitId: msg.commitId } : {}) });
        } else if (msg.type === 'context.clear' || msg.type === 'context.reset') {
          // clear：句子结束；reset：断链（切 buffer、移动光标）。v1 两者都清空上一次上屏的词
          session.last = null;
        } else if (msg.type === 'config.update') {
          if (!msg.config || typeof msg.config !== 'object' || Array.isArray(msg.config)) {
            return sendError('bad_request', 'config.update 需要 config 对象', msg.seq);
          }
          session.config = mergeConfig(session.config, msg.config);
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
    ws.on('close', () => { clearTimeout(helloTimer); sessions.delete(session); });
  }

  return { handleConnection };
}

module.exports = { createSessionManager, candidateOut, mergeConfig, DEFAULT_CONFIG, SERVER_CAPABILITIES };
