// 候选查询引擎：整串匹配 + 长串切分（整句首选 + 逐词前段），与 WebSocket 层解耦便于测试
// - 长串规则见 docs/tech-proposal-v0.md §3：候选第一项给整句结果，其余给逐词切分；
//   选中只覆盖前段的候选时带 consumed（protocol-sync-spec-v1 §1.3），前端上屏该段、剩余编码继续组合。
// - 统一层级统一评分见 docs/v1/02-服务端设计.md §5.2（Lenic 2026-12-18 定）：
//   预置词、自造词、关联组合放同一池按统一分数排序，不分类配额；
//   预置 0–100，用户档 101 起，单字排在所有词之后。
// - 学习所得统一评分（02 §5.3，Lenic 2026-12-18 定）：自造词与关联组合用同一个
//   learnedScore——试用期（用过 1 次）在预置档、随衰减下沉；用过 2 次转正进用户档，
//   之后照样衰减、可跌出用户档；只有手工造词（word.add）保留 101 下限。
// - 关联热度见 02 §6.2：先后上屏的两个词记 (prev → next) 热度与次数，不设上限，
//   与自造词频次同款累加/衰减；排序与整句切分都参考它，上一次上屏的词作为句首上下文。
const { decode, displayPinyin, partialPrefixes, normalizePinyin, canonicalPinyin, INITIALS } = require('./shuangpin');

const MAX_WORD_SYLLABLES = 8;   // 单个词最多跨几个音节
const MAX_SPAN_COMBOS = 16;     // 多义韵母在一个跨度内最多展开几种拼音
const WORD_PENALTY = 10;        // 切分：每多一个词的额外代价，偏向更长的词
const CHAR_PENALTY = 8;         // 切分：单字词的额外代价，防止常用单字进用户档后把整句拆碎
const BEAM = 8;                 // 切分：每个位置保留的候选路径数
const PREFIX_PER_LENGTH = 8;    // 逐词候选：每种长度最多给几个词
const PREFIX_SINGLE_CHARS = 30; // 逐词候选：首音节单字最多给几个
const TAIL_SPAN_WORDS = 3;      // 整句末尾跨段整词（v2 §1.8）：最多补几个双字词

const DAY = 86400e3;
const HALF_LIFE = 30 * DAY;     // 用户词频与关联热度的半衰期
const USER_TIER = 101;          // 用户档起点（只有手工造词保留它作下限）
const CONFIRM_USES = 2;         // 学习所得（自造词/关联组合）用过几次转正进用户档
const WEAK_ASSOC_HEAT = 0.5;    // 整句弱确认（没锁定直接上屏）记关联的热度，正常为 1；次数不加（v2 §1.6 第 4 步）
const TENTATIVE_BASE = 70;      // 试用期分数（预置档前 15% 左右），按衰减后频次等比下沉
const DEMOTE_PENALTY = 200;     // 删单字=降权：分数减这么多，排到同音单字最后
const ASSOC_RANK_W = 15;        // 排序：上下文关联加分系数（预置档内，封顶不跨用户档）
const ASSOC_DP_W = 25;          // 切分：关联热度减代价系数
const USER_DP_BONUS = 5;        // 切分：用户词在原词频上的加分
const USER_ONLY_BASE = 80;      // 切分：词库里没有的用户自造词按这个词频算
const PRESET_LEARN_BONUS_CAP = 10; // 预置词被上屏学习后的档内加分上限（不进用户档，见 learn）
const ASSOC_PRUNE_EPS = 0.01;   // 启动清理：衰减后热度低于此值的关联行删掉（数据最小化）
const EXACT_CACHE_TTL = 3600e3; // 精确拼音缓存有效期：分数含时间衰减，过期重算（1 小时内衰减 <0.1%）

const decay = (v, updatedAt, now) => v * Math.pow(0.5, Math.max(0, now - (updatedAt || now)) / HALF_LIFE);
const wkey = (text, pinyin) => text + '\t' + pinyin;
// 汉字词一字一音节（词库 base 层 7 万词无例外）：匹配时字数须等于占的音节数，
// 否则拼音串去掉分隔符后的歧义会串（xian 一个音节「先」与两个音节「西安」）。
// 含英文/数字/符号的词不按这条过滤。返回字数，非纯汉字返回 0。
const HAN = /^\p{Script=Han}+$/u;
const hanChars = w => (HAN.test(w) ? [...w].length : 0);

function ensureSchema(user) {
  user.exec(`CREATE TABLE IF NOT EXISTS user_words(
      id INTEGER PRIMARY KEY, word TEXT, pinyin TEXT, freq REAL DEFAULT 1,
      updated_at INTEGER, deleted INTEGER DEFAULT 0,
      manual INTEGER DEFAULT 0, uses INTEGER DEFAULT 1, UNIQUE(word, pinyin));
    CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
    -- 用户关联热度：列名与 docs/v1/04 §6 的 ime.db associations 一致，便于以后迁移
    CREATE TABLE IF NOT EXISTS associations(
      prev_text TEXT NOT NULL, prev_pinyin TEXT NOT NULL,
      next_text TEXT NOT NULL, next_pinyin TEXT NOT NULL,
      heat REAL NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL,
      uses INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY(prev_text, prev_pinyin, next_text, next_pinyin));
    CREATE INDEX IF NOT EXISTS idx_assoc_prev ON associations(prev_pinyin, prev_text);
    -- 黑名单：删掉的词（02 §6.3），查询时过滤；用户再次拼出来（自学习）或手工造词时移出
    -- created_at：进黑名单时间；pinned：用户标记不可自动移除。两列给 v2 的
    -- 黑名单过期（v2 §8.6）预留，当前只记录不生效
    CREATE TABLE IF NOT EXISTS blacklist(
      word TEXT NOT NULL, pinyin TEXT NOT NULL,
      created_at INTEGER, pinned INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(word, pinyin));
    -- 降权单字：单字不删只降权（02 §6.3），排到同音单字最后；再次选中即取消
    CREATE TABLE IF NOT EXISTS demoted(
      word TEXT NOT NULL, pinyin TEXT NOT NULL, PRIMARY KEY(word, pinyin));`);
  // 旧 user.db 补列：manual（手工造词标记）默认 0；uses（使用次数，转正用）默认 1
  const cols = user.prepare('PRAGMA table_info(user_words)').all().map(r => r.name);
  if (!cols.includes('manual')) user.exec('ALTER TABLE user_words ADD COLUMN manual INTEGER DEFAULT 0');
  if (!cols.includes('uses')) user.exec('ALTER TABLE user_words ADD COLUMN uses INTEGER DEFAULT 1');
  const bcols = user.prepare('PRAGMA table_info(blacklist)').all().map(r => r.name);
  if (!bcols.includes('created_at')) user.exec('ALTER TABLE blacklist ADD COLUMN created_at INTEGER');
  if (!bcols.includes('pinned')) user.exec('ALTER TABLE blacklist ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0');
  const acols = user.prepare('PRAGMA table_info(associations)').all().map(r => r.name);
  if (!acols.includes('uses')) user.exec('ALTER TABLE associations ADD COLUMN uses INTEGER NOT NULL DEFAULT 1');
  // 删词改为彻底删除（黑名单即删除记录）：旧版留下的墓碑行清掉
  user.exec('DELETE FROM user_words WHERE deleted=1');
  // 旧版删单字会进黑名单（单字从此消失且无法恢复）：迁到降权表
  user.exec(`INSERT OR IGNORE INTO demoted(word,pinyin) SELECT word,pinyin FROM blacklist WHERE length(word)=1;
    DELETE FROM blacklist WHERE length(word)=1;`);
}

function createEngine({ dict, user, now = () => Date.now() }) {
  ensureSchema(user);
  const qExact = dict.prepare('SELECT word,pinyin,freq,layer FROM dict WHERE pinyin=? ORDER BY freq DESC LIMIT ?');
  const qPrefix = dict.prepare('SELECT word,pinyin,freq,layer FROM dict WHERE pinyin>=? AND pinyin<? ORDER BY freq DESC LIMIT ?');
  const hi = p => p.slice(0, -1) + String.fromCharCode(p.charCodeAt(p.length - 1) + 1);
  const qUser = user.prepare('SELECT word,pinyin,freq,updated_at,manual,uses FROM user_words WHERE deleted=0 AND pinyin LIKE ? ORDER BY freq DESC LIMIT ?');
  const qUserExact = user.prepare('SELECT word,pinyin,freq,updated_at,manual,uses FROM user_words WHERE deleted=0 AND pinyin=? ORDER BY freq DESC LIMIT ?');
  const qUserGet = user.prepare('SELECT freq,updated_at,manual,uses FROM user_words WHERE word=? AND pinyin=? AND deleted=0');
  // 自动学习与回滚都走这条：manual 不动（只有 word.add 打 manual），uses 由调用方算好
  const qUserPut = user.prepare(`INSERT INTO user_words(word,pinyin,freq,updated_at,deleted,uses) VALUES(?,?,?,?,0,?)
    ON CONFLICT(word,pinyin) DO UPDATE SET freq=excluded.freq, updated_at=excluded.updated_at, deleted=0, uses=excluded.uses`);
  // 手工造词（word.add）：manual=1 是与自动学习的区别——同词是预置词时也进用户档，且保留 101 下限
  const qAddPut = user.prepare(`INSERT INTO user_words(word,pinyin,freq,updated_at,deleted,manual,uses) VALUES(?,?,?,?,0,1,?)
    ON CONFLICT(word,pinyin) DO UPDATE SET freq=excluded.freq, updated_at=excluded.updated_at, deleted=0, manual=1, uses=excluded.uses`);
  const qPresetGet = dict.prepare('SELECT word,pinyin,freq,layer FROM dict WHERE word=? AND pinyin=? ORDER BY freq DESC LIMIT 1');
  const qAssocPut = user.prepare(`INSERT INTO associations(prev_text,prev_pinyin,next_text,next_pinyin,heat,updated_at,uses) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(prev_text,prev_pinyin,next_text,next_pinyin) DO UPDATE SET heat=excluded.heat, updated_at=excluded.updated_at, uses=excluded.uses`);

  // 学习所得统一评分（02 §5.3，Lenic 2026-12-18 定）：自造词与关联组合共用。
  // v 为按半衰期 30 天衰减后的频次/热度，uses 为累计使用次数（不衰减）：
  // - 试用期（uses < 2）：预置档 TENTATIVE_BASE × min(1, v)，一个月后减半，误选的会自己沉下去；
  // - 转正（uses ≥ 2）：101 + 10·log2(v)，每过一个半衰期掉 10 分，可跌出用户档；
  // - 手工造词（manual）：转正公式但保留 101 下限（明确动作注册的词不被时间冲掉）。
  // 预置词被学习不走这里（presetLearnScore，只在档内小幅加分）。
  const learnedScore = (v, uses, manual) => {
    const confirmed = USER_TIER + 10 * Math.log2(Math.max(v, 1e-6));
    if (manual) return Math.max(USER_TIER, confirmed);
    if ((uses || 0) >= CONFIRM_USES) return Math.max(0, confirmed);
    return TENTATIVE_BASE * Math.min(1, v);
  };
  const rowScore = r => learnedScore(decay(r.freq, r.updated_at, now()), r.uses, r.manual);
  const presetLearnScore = (presetFreq, freq, updatedAt) =>
    Math.min(100, presetFreq + Math.min(PRESET_LEARN_BONUS_CAP, 2 * Math.log2(1 + decay(freq, updatedAt, now()))));

  // 关联热度常驻内存（只有用户层，预期量级为用户实际搭配数，量小）：
  // prevKey -> Map(nextKey -> {heat, updatedAt})。
  // 启动先清理衰减到接近 0 的行，避免表与内存无界增长（数据最小化）。
  const qAssocDel = user.prepare(`DELETE FROM associations
    WHERE prev_text=? AND prev_pinyin=? AND next_text=? AND next_pinyin=?`);
  const assoc = new Map();
  for (const r of user.prepare('SELECT * FROM associations WHERE heat > 0').all()) {
    if (decay(r.heat, r.updated_at, now()) < ASSOC_PRUNE_EPS) {
      qAssocDel.run(r.prev_text, r.prev_pinyin, r.next_text, r.next_pinyin);
      continue;
    }
    const pk = wkey(r.prev_text, r.prev_pinyin);
    if (!assoc.has(pk)) assoc.set(pk, new Map());
    assoc.get(pk).set(wkey(r.next_text, r.next_pinyin), { heat: r.heat, updatedAt: r.updated_at, uses: r.uses ?? 1 });
  }
  function assocEntry(prev, next) {
    if (!prev) return null;
    const m = assoc.get(wkey(prev.word, prev.pinyin));
    return (m && m.get(wkey(next.word, next.pinyin))) || null;
  }
  function assocHeat(prev, next) {
    const a = assocEntry(prev, next);
    return a ? decay(a.heat, a.updatedAt, now()) : 0;
  }
  // 上下文为多项 contexts（句内全保留/逗号降权，02 §7）：
  // 每项 {word,pinyin,weight}，关联加分按权重叠加；学习仍只记相邻一对。
  const normContexts = (ctx) => {
    if (Array.isArray(ctx)) return ctx.filter(c => c && c.word && c.pinyin);
    if (ctx && Array.isArray(ctx.contexts)) return ctx.contexts.filter(c => c && c.word && c.pinyin);
    if (ctx && ctx.word && ctx.pinyin) return [ctx];
    return [];
  };
  // 关联记的是「A 后面紧跟 B」，句内越往前的词越不是相邻证据：按距链尾的
  // 词数衰减（链尾 ×1，往前每词 ×CTX_DIST_DECAY），紧邻词始终占主导。
  // contexts 按先后排列（最后一项是光标前紧邻的词）。
  const CTX_DIST_DECAY = 0.35;
  const ctxWeight = (contexts, i) => (contexts[i].weight ?? 1) * CTX_DIST_DECAY ** (contexts.length - 1 - i);
  const assocHeatCtx = (contexts, next) =>
    contexts.reduce((a, c, i) => a + ctxWeight(contexts, i) * assocHeat(c, next), 0);
  const ctxBonus = (prev, r) => ASSOC_RANK_W * Math.log2(1 + assocHeatCtx(normContexts(prev), r));

  // 黑名单常驻内存集合（02 §5.2）：候选生成时 O(1) 过滤，不进热路径 SQL。
  const blacklist = new Set(user.prepare('SELECT word,pinyin FROM blacklist').all()
    .map(r => wkey(r.word, r.pinyin)));
  const isBlacklisted = (word, pinyin) => blacklist.has(wkey(word, pinyin));
  user.prepare('UPDATE blacklist SET created_at=? WHERE created_at IS NULL').run(now());
  // 重复删同一词刷新 created_at（续期）：过期按最近一次删除算（2026-12-18 定）
  const qBlackIns = user.prepare(`INSERT INTO blacklist(word,pinyin,created_at) VALUES(?,?,?)
    ON CONFLICT(word,pinyin) DO UPDATE SET created_at=excluded.created_at`);
  const qBlackPut = { run: (word, pinyin) => qBlackIns.run(word, pinyin, now()) };
  const qBlackDel = user.prepare('DELETE FROM blacklist WHERE word=? AND pinyin=?');
  const qBlackGet = user.prepare('SELECT created_at, pinned FROM blacklist WHERE word=? AND pinyin=?');
  // 撤回移出黑名单时原样恢复原行（created_at/pinned 都不刷新、不丢失）
  const qBlackRestore = user.prepare(`INSERT INTO blacklist(word,pinyin,created_at,pinned) VALUES(?,?,?,?)
    ON CONFLICT(word,pinyin) DO UPDATE SET created_at=excluded.created_at, pinned=excluded.pinned`);
  // 不变量：移出黑名单必清证据——能拼成该词的关联链一并断掉，黑名单期间
  // 攒下的关联不能让它直接转正。收进 unblacklist 内部，所有移出路径
  // （再次拼出、手工造词、将来黑名单过期）自动满足，不靠调用方记得调
  // （2026-12-18 三审：手工造词路径曾漏清）。
  // 返回被移出的原行 {created_at, pinned}（不在黑名单返回 null）：调用方
  // 若要支持撤回（再次拼出移出、2 秒内删字），把原行存进 snapshot，
  // rollback 时原样恢复——撤回是回到学习前状态，pinned 不能被洗掉、
  // created_at 不能被刷新（显式删词才续期）。
  // 用户标记不可移除（pinned）的黑名单词任何路径都不移出：再次拼出、手工造词、
  // 将来过期都不行，只能在管理页取消标记（Lenic 2026-12-18 定，v2 §8.6）
  const isPinned = (word, pinyin) => {
    if (!isBlacklisted(word, pinyin)) return false;
    const row = qBlackGet.get(word, pinyin);
    return !!(row && row.pinned);
  };
  const unblacklist = (word, pinyin) => {
    if (!isBlacklisted(word, pinyin) || isPinned(word, pinyin)) return null;
    blacklist.delete(wkey(word, pinyin));
    const row = qBlackGet.get(word, pinyin) || { created_at: null, pinned: 0 };
    qBlackDel.run(word, pinyin);
    clearAssocChains(word, pinyin);
    exactCache.delete(pinyin);
    return row;
  };

  // 降权单字（02 §6.3）：单字不删只降权，常驻内存集合；再次选中（learn）即取消。
  const demoted = new Set(user.prepare('SELECT word,pinyin FROM demoted').all()
    .map(r => wkey(r.word, r.pinyin)));
  const isDemoted = (word, pinyin) => demoted.size > 0 && demoted.has(wkey(word, pinyin));
  const qDemotePut = user.prepare('INSERT OR IGNORE INTO demoted(word,pinyin) VALUES(?,?)');
  const qDemoteDel = user.prepare('DELETE FROM demoted WHERE word=? AND pinyin=?');
  // 候选/切分里给降权单字减分：排到同音单字最后，切分也尽量不用它
  const demoteAdj = r => (isDemoted(r.word, r.pinyin) ? { ...r, score: (r.score ?? r.freq) - DEMOTE_PENALTY } : r);

  // 单字母预计算缓存：每字母单字/词两条热度序列
  // 注意 u/i/v 是双拼声母键（sh/ch/zh），词库拼音里没有以 u/i/v 开头的音节，
  // 必须按映射后的声母查，否则单按 u/i/v 只会出英文词、没有汉字。
  const singleCache = {};
  for (const letter of 'abcdefghijklmnopqrstuvwxyz') {
    // o 是零声母键：单按 o 时给 a/e/o 开头的音节（同 pyim 微软双拼）
    const prefixes = partialPrefixes(letter);
    const wordLayers = INITIALS[letter] || letter === 'o' ? "layer='base'" : "layer IN ('base','en','emoji')";
    const dedupe = rows => [...new Map(rows.map(r => [r.word, r])).values()];
    const byFreq = rows => rows.sort((a, b) => b.freq - a.freq);
    const qc = dict.prepare("SELECT word,pinyin,freq,layer FROM dict WHERE layer='char' AND pinyin LIKE ? ORDER BY freq DESC LIMIT 120");
    const qw = dict.prepare(`SELECT word,pinyin,freq,layer FROM dict WHERE ${wordLayers} AND pinyin LIKE ? ORDER BY freq DESC LIMIT 80`);
    singleCache[letter] = {
      chars: dedupe(byFreq(prefixes.flatMap(p => qc.all(p + '%')))).slice(0, 120),
      words: dedupe(byFreq(prefixes.flatMap(p => qw.all(p + '%')))).slice(0, 80),
    };
  }

  // 精确拼音 -> 中文词（预置 base/char + 学习记录）。score：预置为词频，
  // 自造词为用户档分数，学过的预置词为词频 + 档内加分（不进用户档）；
  // presetFreq 留给切分用。结果缓存，学习后只失效该拼音；分数含时间衰减，
  // 缓存超过 EXACT_CACHE_TTL 就重算，长期不重启也不会一直用旧分数。
  const exactCache = new Map();
  function exactWords(py) {
    const hit = exactCache.get(py);
    if (hit && now() - hit.at < EXACT_CACHE_TTL) return hit.rows;
    const m = new Map();
    for (const r of qExact.all(py, 30)) {
      if (r.layer !== 'base' && r.layer !== 'char') continue;
      if (isBlacklisted(r.word, r.pinyin)) continue; // 黑名单查询时过滤（02 §6.3）
      if (!m.has(r.word)) m.set(r.word, { ...r, score: r.freq, presetFreq: r.freq });
    }
    for (const r of qUserExact.all(py, 10)) {
      if (isBlacklisted(r.word, r.pinyin)) continue; // 黑名单词的学习记录也不露面
      const p = m.get(r.word);
      if (p && r.manual) { // 手工造过的预置词：进用户档（明确动作注册，v2 §8.1）
        m.set(r.word, { word: r.word, pinyin: r.pinyin, layer: 'user', score: rowScore(r),
                        presetFreq: p.presetFreq, userFreq: decay(r.freq, r.updated_at, now()) });
      } else if (p) { // 预置词自动学习：只在档内加分，layer 仍是预置层
        m.set(r.word, { ...p, score: presetLearnScore(p.presetFreq, r.freq, r.updated_at),
                        userFreq: decay(r.freq, r.updated_at, now()) });
      } else { // 自造词：统一评分（试用期在预置档，转正进用户档）
        m.set(r.word, { word: r.word, pinyin: r.pinyin, layer: 'user', score: rowScore(r),
                        presetFreq: null, userFreq: decay(r.freq, r.updated_at, now()) });
      }
    }
    const rows = [...m.values()].map(demoteAdj).map(r => ({ ...r, hanN: hanChars(r.word) }))
      .sort((a, b) => b.score - a.score);
    if (exactCache.size > 20000) exactCache.clear();
    exactCache.set(py, { at: now(), rows });
    return rows;
  }

  // 一个音节的全部单字（不限条数，按词频）：候选列表末尾补齐用，保证任何字都能翻页选到。
  // 切分仍用 exactWords（有上限，保证速度）；这里只给候选列表。
  const qChars = dict.prepare("SELECT word,pinyin,freq,layer FROM dict WHERE layer='char' AND pinyin=? ORDER BY freq DESC");
  const charsCache = new Map();
  function syllableChars(options, i) {
    const m = new Map();
    for (const py of spanPinyins(options, i, i + 1)) {
      let rows = charsCache.get(py);
      if (!rows) { rows = qChars.all(py); charsCache.set(py, rows); }
      for (const r of rows) {
        if (isBlacklisted(r.word, r.pinyin)) continue;
        const score = r.freq - (isDemoted(r.word, r.pinyin) ? DEMOTE_PENALTY : 0);
        if (!m.has(r.word) || score > m.get(r.word).score) m.set(r.word, { ...r, score });
      }
    }
    return [...m.values()].sort((a, b) => b.score - a.score);
  }

  // options[i..j) 的拼音展开（多义韵母），封顶
  function spanPinyins(options, i, j) {
    let combos = [''];
    for (let k = i; k < j; k++) {
      const next = [];
      for (const c of combos) for (const o of options[k]) next.push(c + o);
      combos = next.slice(0, MAX_SPAN_COMBOS);
      if (!combos.length) break;
    }
    return combos;
  }

  // 跨度 [i,j) 的所有词，按分数降序
  function spanWords(options, i, j) {
    const m = new Map();
    for (const py of spanPinyins(options, i, j))
      for (const r of exactWords(py)) {
        if (r.hanN && r.hanN !== j - i) continue; // 字数与音节数对不上（xian 一个音节不出「西安」）
        if (!m.has(r.word) || r.score > m.get(r.word).score) m.set(r.word, r);
      }
    return [...m.values()].sort((a, b) => b.score - a.score);
  }

  // 切分里一条关联边的加分（v2 §1.9）。加分按边累加，切得越碎边越多：两个单字
  // 之间多出的一条边，可能让「先|在」反超同跨度上用户真正常用的「现在」。
  // 所以单字→单字的边只算超出同跨度双字词使用证据的那部分：
  //   W·max(0, log2(1+边热度) − log2(1+该跨度双字词的最大用户频次))
  // 同跨度没有用过的双字词时照常全额（空→隙 对 空袭）；词→单字、单字→词不受影响
  // （「又|觉得」「初始|值」这类正常搭配，全局打折会选错字）。
  // spanUser(i)：音节 [i-1, i+1) 上双字词的最大用户频次，每次切分内缓存。
  // 两字拼起来恰好是这个词（没→有 对 没有）也算：文字相同，整词切得更干净，
  // 碎段上屏还会触发自动造词、再加强单字关联。
  const isSingle = w => !!w && [...w.word].length === 1;
  function spanUserFreq(options) {
    const memo = new Map();
    return i => {
      if (!memo.has(i)) {
        let u = 0;
        for (const r of spanWords(options, i - 1, i + 1)) if (r.hanN === 2 && (r.userFreq || 0) > u) u = r.userFreq;
        memo.set(i, u);
      }
      return memo.get(i);
    };
  }
  // inner：prevW 是本次切分里的前一段（不是上一次上屏的词），且两段都未锁定；i 为 w 的起始音节
  function assocDpBonus(prevW, w, heat, spanUser, i, inner) {
    if (!(heat > 0)) return 0;
    let x = Math.log2(1 + heat);
    if (inner && i >= 1 && isSingle(prevW) && isSingle(w)) {
      const u = spanUser(i);
      if (u > 0) x = Math.max(0, x - Math.log2(1 + u));
    }
    return ASSOC_DP_W * x;
  }

  // 切分里一个词的代价（不含关联）
  function wordCost(r, syllables) {
    let f;
    if (r.layer === 'user') {
      const base = r.presetFreq == null ? USER_ONLY_BASE : r.presetFreq;
      f = Math.min(100, base + USER_DP_BONUS + 2 * Math.log2(1 + (r.userFreq || 0)));
      // 试用期/衰减到预置档的自造词：切分也按它的实际分数，不比候选排序更占优
      if (r.score < USER_TIER) f = Math.min(f, r.score);
    } else f = Math.min(100, r.score ?? r.freq); // 预置词含档内学习加分（降权单字为负分）
    return (100 - f) + WORD_PENALTY + (syllables === 1 ? CHAR_PENALTY : 0);
  }

  // 整句切分：带关联的束搜索。代价 = Σ词代价 − 关联加分；prev 为上一次上屏的词（句首上下文）
  function segment(options, prev) {
    const contexts = normContexts(prev);
    const n = options.length;
    const beams = Array.from({ length: n + 1 }, () => []);
    // 句首上下文是多项 contexts（句内全保留/降权），只影响第一个词的切分代价；
    // 组合自身的学习证据（assocV/assocUses）仍只看内部段间，不被上下文污染
    beams[0] = [{ cost: 0, words: [], last: null, assocV: Infinity, assocUses: Infinity }];
    const spanUser = spanUserFreq(options);
    for (let i = 0; i < n; i++) {
      if (!beams[i].length) continue;
      for (let j = i + 1; j <= Math.min(n, i + MAX_WORD_SYLLABLES); j++) {
        const words = spanWords(options, i, j);
        if (!words.length) continue;
        for (const path of beams[i]) {
          for (const w of words) {
            const a = path.last ? assocEntry(path.last, w) : null;
            const heat = a ? decay(a.heat, a.updatedAt, now())
              : (path.words.length ? 0 : assocHeatCtx(contexts, w));
            const cost = path.cost + wordCost(w, j - i) - assocDpBonus(path.last, w, heat, spanUser, i, path.words.length > 0);
            // 组合自身的学习证据只看内部段间（上下文那一对只影响切分代价）：
            // 取各段间热度与次数的最小值——整条组合被用过几次，与自造词的频次/次数同口径
            const internal = path.words.length > 0;
            beams[j].push({ cost, words: [...path.words, { ...w, syllables: j - i }], last: w,
                            assocV: internal ? Math.min(path.assocV, heat) : path.assocV,
                            assocUses: internal ? Math.min(path.assocUses, a ? a.uses : 0) : path.assocUses });
          }
        }
        // 剪枝：按代价保留前 BEAM 条，同一末词只留最优；另外保留最多 2 条段间全程
        // 有关联的路径：它们是关联组合候选的来源，代价没进前列（如同跨度有更常用的
        // 自造词，见 assocDpBonus）也要留在候选池里按统一分数竞争（02 §5.2）
        const seen = new Set();
        const sorted = beams[j].sort((a, b) => a.cost - b.cost)
          .filter(p => { const k = wkey(p.last.word, p.last.pinyin); if (seen.has(k)) return false; seen.add(k); return true; });
        beams[j] = sorted.slice(0, BEAM);
        beams[j].push(...sorted.slice(BEAM)
          .filter(p => p.words.length > 1 && p.assocV > 0 && Number.isFinite(p.assocV)).slice(0, 2));
      }
    }
    // paths：同覆盖范围的备选切分（已按代价排序）；候选生成用它把带关联热度的
    // 备选切分与预置词、自造词放同一池按统一分数排序（02 §5.2、§6.2）
    for (let k = n; k > 0; k--) if (beams[k].length)
      return { reach: k, words: beams[k][0].words, paths: beams[k] };
    return null;
  }

  // 预置行缓存：dict.db 进程内不变，整串精确/前缀查询的结果可直接复用。
  // 单音节前缀（如 xi 前缀 4085 行）每次扫表排序约 6.3ms，缓存后约 0.19ms；
  // 代价是每个新前缀第一次仍要付那一次扫描。用户行不进缓存、每次现查，
  // 所以学习（自造词、预置词档内加分）立即生效，不被缓存挡住。
  const presetCache = new Map();
  function presetRows(kind, key) {
    const ck = kind + '\t' + key;
    let rows = presetCache.get(ck);
    if (!rows) {
      rows = kind === 'exact' ? qExact.all(key, 60) : qPrefix.all(key, hi(key), 60);
      if (presetCache.size > 20000) presetCache.clear();
      presetCache.set(ck, rows);
    }
    return rows;
  }

  // 整串匹配：整串精确 + 前缀补全；末尾有未成对声母时按前缀匹配
  // 排序：整串精确在前，同覆盖内按统一分数（用户档 101 起自然在预置档之前）
  // syllables：已解出的音节数，末尾落单声母键再算一个。汉字词字数须不少于它；
  // 拼音与输入完全相同的（不是更长的补全）字数还须正好相等：xian 一个音节不出「西安」。
  function wholeMatches(pinyinList, partials, prev, syllables) {
    const partial = partials.length > 0;
    const need = syllables + (partial ? 1 : 0);
    const fits = (w, rowPy, py) => {
      const k = hanChars(w);
      return !k || (k >= need && (partial || rowPy !== py || k === need));
    };
    const isExact = (w, rowPy, py) => { const k = hanChars(w); return !partial && rowPy === py && (!k || k === need); };
    const seen = new Map();
    for (const py of pinyinList) {
      if (!py) continue;
      const rows = partial
        ? partials.flatMap(pp => presetRows('prefix', py + pp))
        : [...presetRows('exact', py), ...presetRows('prefix', py)];
      for (const r of rows) {
        if (isBlacklisted(r.word, r.pinyin) || !fits(r.word, r.pinyin, py)) continue;
        const prevSeen = seen.get(r.word);
        const score = r.freq - (isDemoted(r.word, r.pinyin) ? DEMOTE_PENALTY : 0);
        if (!prevSeen || score > prevSeen.score)
          seen.set(r.word, { ...r, score, exact: isExact(r.word, r.pinyin, py) });
      }
      for (const r of (partial ? partials : ['']).flatMap(pp => qUser.all(py + pp + '%', 20))) { // 末尾声母键也要参与学习记录前缀匹配
        if (isBlacklisted(r.word, r.pinyin) || !fits(r.word, r.pinyin, py)) continue;
        const preset = qPresetGet.get(r.word, r.pinyin);
        const score = (preset && !r.manual ? presetLearnScore(preset.freq, r.freq, r.updated_at) : rowScore(r))
          - (isDemoted(r.word, r.pinyin) ? DEMOTE_PENALTY : 0);
        const prevSeen = seen.get(r.word);
        if (!prevSeen || score > prevSeen.score)
          seen.set(r.word, { word: r.word, pinyin: r.pinyin, layer: preset && !r.manual ? preset.layer : 'user',
                             score, exact: isExact(r.word, r.pinyin, py) });
      }
    }
    return [...seen.values()].sort(rankCmp(prev));
  }

  // 统一评分（Lenic 2026-12-18 定）：预置词、自造词、关联组合同一层级、同一池，
  // 只看统一分数排序，不再分类配额、不拆分已有词与关联词。
  // 分数本身即量纲：预置 0–100，自造词与关联组合按同一热度公式进用户档 101 起；
  // 上下文关联加分只在预置档内生效（封顶 100，不跨用户档，保量级分档决断）。
  // 覆盖程度是匹配质量、不是词的类别：整串精确（coverage 0）> 前缀补全（1）>
  // 前段词（2，前段越长越前），同覆盖内只比统一分数（原整串精确优先保留）。
  // 单字排在所有词之后（词语总在单字前），单字之间按统一分数。
  const rankScore = (prev, r) => {
    const base = r.score ?? r.freq ?? 0;
    const withCtx = base + ctxBonus(prev, r);
    return base >= USER_TIER ? withCtx : Math.min(100, withCtx);
  };
  const rankCmp = prev => (a, b) =>
    (b.exact === true) - (a.exact === true) ||
    rankScore(prev, b) - rankScore(prev, a);
  const isChar = r => [...r.word].length === 1;
  function sortUnified(list, prev) {
    return list
      .map((r, i) => [r, i])
      .sort(([a, ai], [b, bi]) =>
        isChar(a) - isChar(b) ||
        (a.coverage ?? 0) - (b.coverage ?? 0) ||
        (b.consumed ?? 0) - (a.consumed ?? 0) ||
        rankScore(prev, b) - rankScore(prev, a) ||
        ai - bi)
      .map(([r]) => { const { coverage, ...rest } = r; return rest; });
  }

  // ctx.contexts：句内多项上下文（带权重）；旧 ctx.prev 已退场。
  // 空 code + context = 联想下一词（01 §6）：候选由关联表生成。
  function predictNext(contexts, page, pageSize) {
    // 联想预测的是「紧跟光标的下一个词」，关联记的是「紧跟某词」：只有链尾的
    // 后继是直接证据，前文各词的后继只作补位。所以按上下文分层：每个上下文词的
    // 后继是一层，层的先后看该词的有效权重 ctxWeight（weight × 距链尾衰减），
    // 常规链上就是链尾先、往前依次补位；显式 context 把链尾权重压得比前文还低时
    // 照权重来。层内按统一 learnedScore 排——同一层的后继共享同一个权重，
    // 权重不改层内先后，所以不拿权重去缩放热度。不能把各层热度按权重缩放后混排：
    // 缩放只压热度、压不了使用次数，远处转正的后继（101 档）照样压过链尾试用期
    // 的后继（70 档）。单字仍排在所有词之后。
    const m = new Map();
    contexts.forEach((c, ci) => {
      if (!((c.weight ?? 1) > 0)) return;
      const dist = contexts.length - 1 - ci, tw = ctxWeight(contexts, ci);
      const nexts = assoc.get(wkey(c.word, c.pinyin));
      if (!nexts) return;
      for (const [nk, a] of nexts) {
        const [word, pinyin] = nk.split('\t');
        if (isBlacklisted(word, pinyin)) continue; // 删词黑名单全覆盖，联想也不露面
        const heat = decay(a.heat, a.updatedAt, now());
        // 与关联组合同一 learnedScore（试用期/转正/衰减，02 §5.2），不另设联想档；
        // 降权单字同口径减分、排在词后
        const score = learnedScore(heat, a.uses, false)
          - (isDemoted(word, pinyin) ? DEMOTE_PENALTY : 0);
        const old = m.get(nk);
        const better = !old || tw > old.tw || (tw === old.tw && (dist < old.dist
          || (dist === old.dist && score > old.score)));
        if (better) m.set(nk, { word, pinyin, layer: 'user', heat, score, dist, tw });
      }
    });
    const list = [...m.values()].sort((a, b) =>
      isChar(a) - isChar(b) || b.tw - a.tw || a.dist - b.dist || b.score - a.score)
      .map(({ dist, tw, ...r }) => r);
    return { items: list.slice(page * pageSize, page * pageSize + pageSize),
             hasMore: list.length > (page + 1) * pageSize, total: list.length };
  }

  // surroundingBefore 文本 -> 上下文词：从尾部按已知词（用户词优先、长词优先）
  // 切出最后几个词。周围文本没有拼音，靠词面反查；查不到的尾字跳过。
  const qByWord = dict.prepare('SELECT word,pinyin,freq,layer FROM dict WHERE word=? ORDER BY freq DESC LIMIT 5');
  const qUserByWord = user.prepare('SELECT word,pinyin FROM user_words WHERE deleted=0 AND word=? LIMIT 1');
  function contextsFromText(text, maxItems = 8, sentenceBoundary = '。？！…；\n') {
    const chars = [...String(text || '')];
    const out = [];
    let end = chars.length;
    let weight = 0.5; // 周围文本是参考逻辑，权重低于链内 commit；跨逗号再降权
    while (end > 0 && out.length < maxItems) {
      // 句末标点之前的不再取（跨句断开）；文本正好以句末标点结尾时无上下文
      if (sentenceBoundary.includes(chars[end - 1])) break;
      if ('，、'.includes(chars[end - 1])) { weight *= 0.35; end -= 1; continue; }
      let found = null;
      for (let len = Math.min(8, end); len >= 1; len--) {
        const w = chars.slice(end - len, end).join('');
        if ([...w].some(ch => sentenceBoundary.includes(ch) || '，、'.includes(ch))) continue; // 词不跨标点边界
        const ur = qUserByWord.get(w);
        const r = (ur && !isBlacklisted(w, ur.pinyin)) ? ur
          : qByWord.all(w).find(x => !isBlacklisted(w, x.pinyin));
        if (r) { found = { word: w, pinyin: r.pinyin, weight }; end -= len; break; }
      }
      if (!found) end -= 1; // 标点/未知字：跳过继续往前找
      else out.unshift(found);
    }
    return out;
  }

  function queryCandidates(code, page, pageSize, ctx = {}) {
    const contexts = normContexts(ctx);
    const prev = contexts.length ? contexts : null;
    if (!code) return predictNext(contexts, page, pageSize);
    // 单字母：同样词语总在单字前——词按频次排完才轮到单字（各自预计算缓存序列）
    if (code.length === 1 && singleCache[code]) {
      const { chars, words } = singleCache[code];
      let list = singleCache[code].merged;
      if (!list) {
        const seenW = new Set(words.map(r => r.word));
        list = [...words, ...chars.filter(r => !seenW.has(r.word))];
        singleCache[code].merged = list;
      }
      if (blacklist.size) list = list.filter(r => !isBlacklisted(r.word, r.pinyin));
      // 降权单字挪到最后（02 §6.3），其余顺序不变
      if (demoted.size) list = [...list.filter(r => !isDemoted(r.word, r.pinyin)), ...list.filter(r => isDemoted(r.word, r.pinyin))];
      return { items: list.slice(page * pageSize, page * pageSize + pageSize),
               hasMore: list.length > (page + 1) * pageSize, total: list.length };
    }
    const { pinyinList, partial: partialKey, options } = decode(code);
    // 末尾未成对的是声母键，u/i/v 要先映射成 sh/ch/zh 才能做拼音前缀匹配
    // 末尾未成对的首键按前缀匹配：u/i/v 映射成 sh/ch/zh，o（零声母键）对应 a/e/o
    const whole = wholeMatches(pinyinList, partialPrefixes(partialKey), prev, options.length);

    let list;
    if (options.length < 2) {
      list = whole; // 一个音节（或一个音节 + 声母）
    } else {
      const out = [];
      const seen = new Set();
      // rest：候选只覆盖前段时，剩余编码的全拼显示（前端光标处预览用，同 pyim）
      const push = (r, consumed, parts, coverage) => {
        if (seen.has(r.word)) return;
        seen.add(r.word);
        const rest = consumed < code.length ? displayPinyin(code.slice(consumed)) : undefined;
        out.push({ ...r, consumed, ...(parts && { parts }), rest, coverage });
      };
      // 以下四类来源（整串精确、整句/关联组合、前缀补全、前段词）全部进同一池，
      // 最后由 sortUnified 按覆盖程度 + 统一分数排序，不按来源分类配额。
      // 1. 整串精确匹配（一个词就覆盖全部音节）
      for (const r of whole) if (r.exact) push(r, code.length, undefined, 0);
      // 2. 整句与关联组合：最优切分照旧；带关联热度的备选切分也进同一池
      // （组合不造词条，靠 parts 逐段学习，02 §6.2）。组合的学习证据 = 各段间
      // 热度/次数的最小值（整条组合用过几次），套与自造词同一个 learnedScore
      // （试用期在预置档、用过 2 次转正进用户档、照样衰减）；分数不低于构成词
      // 均值（封顶 100），有学习证据不会比没证据更靠后。
      // 段间没有全程关联的备选切分不给，避免候选被任意切法淹没；关联备选最多 2 条。
      // 未转正（仍在预置档）的备选切分，均值保底不高于最优切分：均值只防它
      // 沉到无证据的词后面，不能靠几个高频单字拉高均值反超切分结果（v2 §1.9）；
      // 学习分本身不受封顶，试用期证据照常可压过低频预置词（空→隙 70 对空袭 60）。
      const seg = segment(options, prev);
      if (seg) {
        let assocGiven = 0;
        let bestScore = Infinity;
        seg.paths.forEach((path, idx) => {
          // 组合整体在黑名单（删词最后统一进黑名单，02 §6.3）时不露面：
          // 重新学习段间关联也不能让已删组合换个身份回来。黑名单的最优
          // 切分不记 bestScore：删掉最优后备选居首是合理的，不封顶。
          if (isBlacklisted(path.words.map(w => w.word).join(''),
                            path.words.map(w => w.pinyin).join(''))) return;
          if (path.words.length < 2) {
            // 最优切分是单个词时也要记 bestScore，否则未转正备选组合
            // 靠高频单字均值反超整词（如学一次是→先，uixm 是先压实现）
            if (idx === 0) {
              const w = path.words[0];
              bestScore = Math.min(100, w.score ?? w.freq ?? 0);
            }
            return;
          }
          const learned = path.assocV > 0 && Number.isFinite(path.assocV);
          if (idx > 0 && !learned) return;
          if (idx > 0 && ++assocGiven > 2) return;
          const full = seg.reach === options.length && !partialKey;
          const avg = Math.min(100, path.words.reduce((a, w) => a + Math.min(100, w.score ?? w.freq ?? 0), 0) / path.words.length);
          const learnScore = learned ? learnedScore(path.assocV, path.assocUses, false) : 0;
          // 备选切分的均值保底封顶到最优切分（最优是单个词时 bestScore 同样
          // 已记）；学习分不封顶，转正组合与试用期证据都照常竞争
          const cappedAvg = idx === 0 ? avg : Math.min(avg, bestScore);
          const score = learned ? Math.max(cappedAvg, learnScore) : cappedAvg;
          if (idx === 0) bestScore = score;
          push({ word: path.words.map(w => w.word).join(''), pinyin: path.words.map(w => w.pinyin).join(''), layer: 'sentence',
                 score,
                 ...(learned && { learned: true }) },
               full ? code.length : seg.reach * 2,
               // keys：该词占的按键数（音节数 × 2），前端「逐词确认」时用来移动光标
               path.words.map(w => ({ word: w.word, pinyin: w.pinyin, keys: w.syllables * 2 })),
               full ? 0 : 2);
        });
      }
      // 3. 整串前缀补全（比输入更长的词，或带末尾声母的匹配）
      for (const r of whole) if (!r.exact) push(r, code.length, undefined, 1);
      // 4. 逐词：从开头切出的前段词，长的在前；同长度内按统一分数排序；单音节给单字
      for (let j = Math.min(options.length, MAX_WORD_SYLLABLES); j >= 1; j--) {
        const words = spanWords(options, 0, j).sort(rankCmp(prev));
        const limit = j === 1 ? PREFIX_SINGLE_CHARS : PREFIX_PER_LENGTH;
        const consumed = j === options.length && !partialKey ? code.length : j * 2;
        for (const r of words.slice(0, limit)) push(r, consumed, undefined, consumed === code.length ? 0 : 2);
      }
      list = sortUnified(out, prev);
    }
    // 多音节已在上面统一排序（单字在所有词之后）；单音节保持精确匹配优先
    // （单字是精确匹配、词只是前缀补全，否则常用字被前缀词挤出第一页）
    // 单字平时有上限；翻页翻到最后一页（及以后）时才把首音节剩下的单字接在末尾，
    // 前面各页不变，任何字都能翻页选到（单个落单声母键不补）
    if ((page + 1) * pageSize >= list.length && options.length >= 1 && !(options.length === 1 && partialKey)) {
      const seen = new Set(list.map(r => r.word));
      const rest = options.length > 1 ? displayPinyin(code.slice(2)) : undefined;
      const tail = syllableChars(options, 0).filter(r => !seen.has(r.word))
        .map(r => (options.length > 1 ? { ...r, consumed: 2, rest } : { ...r, exact: true }));
      if (tail.length) list = [...list, ...tail];
    }
    return {
      items: list.slice(page * pageSize, page * pageSize + pageSize),
      hasMore: list.length > (page + 1) * pageSize, total: list.length,
    };
  }

  // 上屏学习（02 §6.1、§6.2）：学习计数按衰减后 +1、使用次数 +1 存 user_words；
  // 排序时区分预置/自造（见 presetLearnScore/learnedScore）：预置词只在档内小幅加分、
  // 不进用户档；词库没有的词走统一评分（试用期 → 用过 2 次转正）。
  // prev 有效时记 (prev → 本词) 关联热度与次数 +1（与自造词频次同款累加/衰减，不封顶）。
  // 再次选中降权单字即取消降权（02 §6.3）。
  // 返回本次增量快照（commit.undo 用，02 §6.4）：2 秒内删字时按快照回滚，不动历史积累。
  const qUserDel = user.prepare('DELETE FROM user_words WHERE word=? AND pinyin=?');
  function demote(word, pinyin) {
    demoted.add(wkey(word, pinyin)); qDemotePut.run(word, pinyin);
    exactCache.delete(pinyin);
  }
  function undemote(word, pinyin) {
    if (!demoted.delete(wkey(word, pinyin))) return false;
    qDemoteDel.run(word, pinyin);
    exactCache.delete(pinyin);
    return true;
  }
  function learn(word, pinyin, prev) {
    const chars = [...word].length;
    if (isBlacklisted(word, pinyin)) // 黑名单词不学习，免得学习记录让它换个身份露面
      return { segments: [{ word, pinyin, chars, freqDelta: 0 }], assocs: [] };
    const t = now();
    const old = qUserGet.get(word, pinyin);
    const before = old ? decay(old.freq, old.updated_at, t) : 0;
    qUserPut.run(word, pinyin, before + 1, t, (old ? old.uses ?? 1 : 0) + 1);
    const undemoted = undemote(word, pinyin);
    const snapshot = {
      segments: [{ word, pinyin, chars, freqDelta: 1, existed: !!old, undemoted }],
      assocs: [],
    };
    const a = addAssoc(prev, word, pinyin, t, false);
    if (a) snapshot.assocs.push(a);
    exactCache.delete(pinyin); // 只失效受影响的拼音，不全清（逐词 commit 是高频路径）
    return snapshot;
  }

  // 记 (prev → 本词) 一次关联，返回快照项（commit.undo 用）；prev 无效返回 null。
  // 正常：热度衰减后 +1（与自造词频次一致，不封顶）、次数 +1。
  // weak（整句弱确认，v2 §1.6 第 4 步）：热度只加 WEAK_ASSOC_HEAT、次数不加，
  // 光靠照单全收的自动切分永远转不了正，要用户主动选中一次才算数。
  function addAssoc(prev, word, pinyin, t, weak) {
    if (!prev || !prev.word || !prev.pinyin) return null;
    const pk = wkey(prev.word, prev.pinyin), nk = wkey(word, pinyin);
    if (!assoc.has(pk)) assoc.set(pk, new Map());
    const a = assoc.get(pk).get(nk);
    const heatBefore = a ? decay(a.heat, a.updatedAt, t) : 0;
    const heat = heatBefore + (weak ? WEAK_ASSOC_HEAT : 1);
    const uses = (a ? a.uses ?? 1 : 0) + (weak ? 0 : 1);
    assoc.get(pk).set(nk, { heat, updatedAt: t, uses });
    qAssocPut.run(prev.word, prev.pinyin, word, pinyin, heat, t, uses);
    return { prev: { word: prev.word, pinyin: prev.pinyin }, next: { word, pinyin },
             heatDelta: heat - heatBefore, existed: !!a, prevSeg: -1, nextSeg: 0,
             ...(weak ? { weak: true } : {}) };
  }

  // 回滚一行学习记录的一次增量：频次减 delta、次数减 1；本次新建且已归零的删行。
  // manual 一律不动（自动学习从不改 manual，只有 word.add 打）。
  function rollbackRow(word, pinyin, freqDelta, existed, t) {
    const cur = qUserGet.get(word, pinyin);
    if (!cur) return;
    const freq = Math.max(0, decay(cur.freq, cur.updated_at, t) - freqDelta);
    const uses = Math.max(0, (cur.uses ?? 1) - 1);
    if (!existed && !cur.manual && (freq <= 1e-9 || uses === 0)) qUserDel.run(word, pinyin);
    else qUserPut.run(word, pinyin, freq, t, uses);
    exactCache.delete(pinyin);
  }

  // 按删除字数回滚一次学习的增量（commit.undo）：deletedChars 是从上屏文字
  // 末尾累计删掉的字数（退格逐字删、选中删除整段都归到这个数）。
  // 被删范围碰到的段：回滚该段频次/次数增量（含取消的降权），以及以它为任一端的
  // 段间关联增量；没碰到的段与关联保留。自动造词与「再次拼出而移出黑名单」
  // 删掉任一字就整体回滚（造词撤销、重新进黑名单）。同一快照可多次调用，已回滚的不重复。
  function rollbackLearn(snapshot, deletedChars) {
    if (!snapshot || !snapshot.segments) return { applied: false, rolledAssocs: 0, rolledSegments: 0 };
    const total = snapshot.segments.reduce((a, sg) => a + sg.chars, 0);
    const deleted = deletedChars === undefined ? total
      : Math.max(0, Math.min(total, Math.floor(deletedChars) || 0));
    if (!deleted) return { applied: false, rolledAssocs: 0, rolledSegments: 0 };
    const from = total - deleted; // 被删范围 [from, total)
    const touched = new Set();
    let pos = 0;
    snapshot.segments.forEach((sg, i) => {
      if (pos + sg.chars > from) touched.add(i);
      pos += sg.chars;
    });
    const t = now();
    let rolledSegments = 0, rolledAssocs = 0;
    if (snapshot.coined && !snapshot.coined.rolled) {
      const cg = snapshot.coined;
      cg.rolled = true; rolledSegments++;
      rollbackRow(cg.word, cg.pinyin, cg.freqDelta, cg.existed, t);
    }
    if (snapshot.unblacklisted && !snapshot.unblacklisted.rolled) {
      const ub = snapshot.unblacklisted;
      ub.rolled = true;
      blacklist.add(wkey(ub.word, ub.pinyin));
      qBlackRestore.run(ub.word, ub.pinyin, ub.createdAt ?? t, ub.pinned ?? 0);
      exactCache.delete(ub.pinyin);
      clearAssocChains(ub.word, ub.pinyin); // 重新进黑名单：同删词一样断掉能拼成它的关联链
    }
    snapshot.segments.forEach((sg, i) => {
      if (!touched.has(i) || sg.rolled || !sg.freqDelta) return;
      sg.rolled = true; rolledSegments++;
      rollbackRow(sg.word, sg.pinyin, sg.freqDelta, sg.existed, t);
      if (sg.undemoted) demote(sg.word, sg.pinyin);
    });
    for (const a of snapshot.assocs) {
      if (a.rolled || !(touched.has(a.prevSeg) || touched.has(a.nextSeg))) continue;
      a.rolled = true; rolledAssocs++;
      const pk = wkey(a.prev.word, a.prev.pinyin), nk = wkey(a.next.word, a.next.pinyin);
      const cur = assoc.get(pk) && assoc.get(pk).get(nk);
      if (!cur) continue;
      const heat = decay(cur.heat, cur.updatedAt, t) - a.heatDelta;
      const uses = a.weak ? (cur.uses ?? 1) : Math.max(0, (cur.uses ?? 1) - 1); // 弱确认没加次数
      if (heat <= 1e-9 || (!a.existed && uses === 0)) {
        assoc.get(pk).delete(nk); qAssocDel.run(a.prev.word, a.prev.pinyin, a.next.word, a.next.pinyin);
      } else {
        assoc.get(pk).set(nk, { heat, updatedAt: t, uses });
        qAssocPut.run(a.prev.word, a.prev.pinyin, a.next.word, a.next.pinyin, heat, t, uses);
      }
    }
    return { applied: rolledSegments + rolledAssocs > 0, rolledAssocs, rolledSegments };
  }

  // 首选里第一个词占的按键数（同 Lenic pyim 补丁的 my/pyim-next-word-imelem-count）：
  // 首选是整句时取第一个词，否则首选覆盖多少就是多少。
  function firstWordKeys(code, ctx = {}) {
    const top = queryCandidates(code, 0, 1, ctx).items[0];
    if (!top) return code.length;
    if (top.parts && top.parts.length) return Math.min(code.length, top.parts[0].keys);
    return Math.min(code.length, top.consumed || code.length);
  }

  // ---- 整句组合会话（protocol §1.4.2，v2 §1.6 第 2、3 步）----
  // 位置一律按「按键下标」计：第 i 个音节占 [2i, 2i+2)，末尾落单的声母键占 [2n, 2n+1)。
  // locks：用户锁定的段 {start, end, word, pinyin}，是硬约束：文字与边界固定，
  // 其余部分在锚点之间重新解码（改了前面的段，后面的切分会跟着变）。

  const RAW_COST = 200; // 解不出的音节原样保留时的代价，保证整串总能覆盖

  // 有效锁定：落在音节边界上（或正好是末尾声母键）、不越界、互不重叠
  function validLocks(code, locks, n, partialKey) {
    const ok = (locks || []).filter(l =>
      l && Number.isInteger(l.start) && Number.isInteger(l.end) && l.start < l.end && l.end <= code.length &&
      ((l.start % 2 === 0 && l.end % 2 === 0 && l.end <= 2 * n) ||
       (partialKey && l.start === 2 * n && l.end === 2 * n + 1)));
    ok.sort((a, b) => a.start - b.start);
    const out = [];
    for (const l of ok) if (!out.length || l.start >= out[out.length - 1].end) out.push(l);
    return out;
  }

  // 带锁定约束的束搜索切分，返回覆盖整串的段
  function composeSegments(code, options, partialKey, locks, prev) {
    const contexts = normContexts(prev);
    const n = options.length;
    const lockAt = new Map(locks.map(l => [l.start, l]));
    const nextLockStart = (from) => { let m = Infinity; for (const l of locks) if (l.start > from && l.start < m) m = l.start; return m; };
    const beams = Array.from({ length: n + 1 }, () => []);
    // 多项 contexts 只给第一段加分（原样段之后 last=null 不再重复加）
    beams[0] = [{ cost: 0, segs: [], last: null }];
    const spanUser = spanUserFreq(options);
    // 前一段是本次组合里未锁定的段：锁定段（及以锁定段结尾的边）的跨度不能
    // 被别的词覆盖，同跨度的双字词不构成对手，不做 assocDpBonus 的证据比较
    const innerFree = path => path.segs.length > 0 && !path.segs[path.segs.length - 1].locked;
    const headHeat = (path, w) => path.last ? assocHeat(path.last, w)
      : (path.segs.length ? 0 : assocHeatCtx(contexts, w));
    const prune = (j) => {
      const seen = new Set();
      beams[j] = beams[j].sort((a, b) => a.cost - b.cost)
        .filter(p => { const k = p.last ? wkey(p.last.word, p.last.pinyin) : ''; if (seen.has(k)) return false; seen.add(k); return true; })
        .slice(0, BEAM);
    };
    for (let i = 0; i < n; i++) {
      if (!beams[i].length) continue;
      const lock = lockAt.get(2 * i);
      if (lock && lock.end <= 2 * n) { // 锁定段：强制路径
        const j = lock.end / 2;
        const w = { word: lock.word, pinyin: lock.pinyin };
        for (const path of beams[i])
          beams[j].push({ cost: path.cost - assocDpBonus(path.last, w, headHeat(path, w), spanUser, i, false),
                          segs: [...path.segs, { start: 2 * i, end: lock.end, word: lock.word, pinyin: lock.pinyin, locked: true,
                                                 ...(lock.artificial && { artificial: true }) }],
                          last: w });
        prune(j);
        continue;
      }
      // 不能跨过后面锁定段的起点
      const limit = Math.min(n, i + MAX_WORD_SYLLABLES, Math.floor(nextLockStart(2 * i) / 2));
      let any = false;
      for (let j = i + 1; j <= limit; j++) {
        const words = spanWords(options, i, j);
        if (!words.length) continue;
        any = true;
        for (const path of beams[i])
          for (const w of words)
            beams[j].push({ cost: path.cost + wordCost(w, j - i) - assocDpBonus(path.last, w, headHeat(path, w), spanUser, i, innerFree(path)),
                            segs: [...path.segs, { start: 2 * i, end: 2 * j, word: w.word, pinyin: w.pinyin, layer: w.layer, score: w.score }],
                            last: w });
        prune(j);
      }
      if (!any) { // 这个音节解不出：按键原样作一段
        for (const path of beams[i])
          beams[i + 1].push({ cost: path.cost + RAW_COST,
                              segs: [...path.segs, { start: 2 * i, end: 2 * i + 2, word: code.slice(2 * i, 2 * i + 2), pinyin: '', raw: true }],
                              last: null });
        prune(i + 1);
      }
    }
    const segs = n ? (beams[n][0] ? beams[n][0].segs : []) : [];
    if (partialKey) { // 末尾落单的声母键：锁定了就用锁定的字，否则原样显示
      const lock = lockAt.get(2 * n);
      segs.push(lock ? { start: 2 * n, end: 2 * n + 1, word: lock.word, pinyin: lock.pinyin, locked: true }
                     : { start: 2 * n, end: 2 * n + 1, word: partialKey, pinyin: '', raw: true });
    }
    return segs;
  }

  // 光标处的候选：从 at 开始的各种长度的词。当前段同长度的在前（当前文字排第一），
  // 其余长度长的在前；不跨过后面锁定段的起点。keys 为候选占的按键数。
  // 光标停在词中间（v2 §1.8）：上下文取光标前同一个词里的字；另从光标到下一个
  // 锁定段起点（没有则到句尾）这段编码按普通模式的候选池补进关联组合（最多 2 个，
  // 保证进第一页）；与当前显示文字相同的候选放第一页末位。
  // 光标在末尾（v2 §1.8 末尾跨段整词）：最后两段都是未锁定的单字时，补上覆盖
  // 这两段的双字词，排在当前文字之后、单字之前；这类候选带 start（自己的起点）。
  // 组合候选带 parts（会话层按它拆成多个锁定段）。
  function composeCandidates(code, options, partialKey, locks, segs, at, prev, fullChars, cc = {}) {
    const n = options.length;
    const seg = segs.find(sg => sg.start === at);
    const host = seg ? null : segs.find(sg => sg.start < at && at < sg.end && !sg.raw);
    const before = segs.find(sg => sg.end === at && !sg.raw);
    let ctx = before ? { word: before.word, pinyin: before.pinyin } : prev;
    let hostLeft = null, hostRest = null;
    if (host) {
      const syl = splitSyllables(code, host.start, host.end, host.pinyin, host.word);
      if (syl) {
        const k = (at - host.start) / 2, chars = [...host.word];
        hostLeft = { word: chars.slice(0, k).join(''), pinyin: syl.slice(0, k).join('') };
        hostRest = { word: chars.slice(k).join(''), keys: host.end - at };
        ctx = hostLeft; // 光标前同一个词里的字：选中后会被原样锁定，就是实际上文
      }
    }
    const out = [];
    const seen = new Set();
    let moreChars = false;
    const push = (r, keys, extra) => {
      if (seen.has(r.word)) return;
      seen.add(r.word);
      out.push({ word: r.word, pinyin: r.pinyin, layer: r.layer, score: r.score ?? r.freq, keys, ...extra });
    };
    let stop = Infinity;
    for (const l of locks) if (l.start > at && l.start < stop) stop = l.start;
    if (partialKey && at === 2 * n) { // 落单声母键：按声母前缀给单字和词
      const c = singleCache[partialKey];
      const demotedLast = rows => [...rows.filter(r => !isDemoted(r.word, r.pinyin)), ...rows.filter(r => isDemoted(r.word, r.pinyin))];
      if (c) { demotedLast(c.chars.filter(r => !isBlacklisted(r.word, r.pinyin))).slice(0, 20).forEach(r => push(r, 1)); c.words.filter(r => r.layer === 'base' && !isBlacklisted(r.word, r.pinyin)).slice(0, 10).forEach(r => push(r, 1)); }
    } else if (at % 2 === 0 && at < 2 * n) {
      const i = at / 2;
      const maxL = Math.min(n - i, MAX_WORD_SYLLABLES, Math.floor((stop - at) / 2));
      const curL = seg && !seg.raw && seg.end % 2 === 0 ? (seg.end - seg.start) / 2 : 0;
      const lengths = [];
      if (curL >= 1 && curL <= maxL) lengths.push(curL);
      for (let L = maxL; L >= 1; L--) if (L !== curL) lengths.push(L);
      for (const L of lengths) {
        const words = spanWords(options, i, i + L).sort(rankCmp(ctx));
        words.slice(0, L === curL ? 10 : (L === 1 ? 20 : 8)).forEach(r => push(r, 2 * L));
      }
      // 词中间：光标到下一个锁定段（没有则句尾，不含末尾落单声母）这段编码的普通模式
      // 候选池，取其中的关联组合与词（单字已在上面给出）；排除比这段编码更长的前缀补全
      // 与只覆盖到声母的匹配：汉字数须正好等于占的音节数
      if (host) {
        const subEnd = Math.min(stop, 2 * n);
        if (subEnd - at >= 4) {
          for (const r of queryCandidates(code.slice(at, subEnd), 0, 200, ctx || {}).items) {
            const keys = r.consumed;
            if (!(keys >= 4 && keys % 2 === 0 && keys <= subEnd - at) || hanChars(r.word) !== keys / 2) continue;
            const combo = r.parts && r.parts.length > 1;
            push(r, keys, combo ? { parts: r.parts.map(p => ({ word: p.word, pinyin: p.pinyin, keys: p.keys })),
                                    ...(r.learned && { learned: true }) } : undefined);
          }
        }
      }
      // 单字平时有上限；fullChars（翻页翻过了末页）时把这个音节剩下的单字接在末尾
      if (maxL >= 1) {
        const rest = syllableChars(options, i).filter(r => !seen.has(r.word));
        if (fullChars) rest.forEach(r => push(r, 2));
        else moreChars = rest.length > 0;
      }
    }
    let list = out;
    if (seg) {
      // 当前段文字排第一（空格 = 确认当前）
      const k = list.findIndex(c => c.word === seg.word && c.keys === seg.end - seg.start);
      if (k > 0) list.unshift(...list.splice(k, 1));
      // 末尾跨段整词（空袭问题）：只在光标在末尾、只往回跨一段
      const prevSeg = segs[segs.length - 2];
      const single = s => s && !s.raw && !s.locked && s.end - s.start === 2 && [...s.word].length === 1;
      if (cc.atEnd && segs[segs.length - 1] === seg && single(seg) && single(prevSeg) && prevSeg.end === seg.start) {
        const i0 = prevSeg.start / 2;
        const pb = segs.find(sg => sg.end === prevSeg.start && !sg.raw);
        const pctx = pb ? { word: pb.word, pinyin: pb.pinyin } : (prevSeg.start === 0 ? prev : null);
        const cross = spanWords(options, i0, i0 + 2)
          .filter(r => r.hanN === 2 && r.word !== prevSeg.word + seg.word && !seen.has(r.word))
          .sort(rankCmp(pctx)).slice(0, TAIL_SPAN_WORDS)
          .map(r => ({ word: r.word, pinyin: r.pinyin, layer: r.layer, score: r.score ?? r.freq, keys: 4, start: prevSeg.start }));
        cross.forEach(r => seen.add(r.word));
        const pos = list.length && list[0].word === seg.word ? 1 : 0;
        list.splice(pos, 0, ...cross);
      }
    } else if (host) {
      // 词在单字前；词之间长的在前、同长度按统一分数（v1/02 §5.2）。单字保持原顺序
      // （补齐的单字只接在末尾）。关联组合最多 2 个，保证在第一页；与当前显示文字
      // 相同的（光标到词尾的剩余部分，或光标到下一个锁定段/句尾的整段）放第一页末位
      const subEnd = Math.min(stop, 2 * n);
      const tail = segs.filter(sg => sg.start >= host.end && sg.end <= subEnd).map(sg => sg.word).join('');
      const isCur = c => hostRest && ((c.word === hostRest.word && c.keys === hostRest.keys) ||
                                      (c.word === hostRest.word + tail && c.keys === subEnd - at));
      const cur = list.filter(isCur);
      const others = list.filter(c => !isCur(c));
      const words = others.filter(c => !isChar(c)).map((r, i) => [r, i])
        .sort(([a, ai], [b, bi]) => b.keys - a.keys || rankScore(ctx, b) - rankScore(ctx, a) || ai - bi)
        .map(([r]) => r);
      const combos = words.filter(c => c.parts).slice(0, 2);
      const ordered = [...words.filter(c => !c.parts || combos.includes(c)), ...others.filter(isChar)];
      // 每页很小时组合与「当前文字放第一页末位」不可兼得：组合优先（停在词中间就是要看
      // 替代），当前文字排在第一页剩下的位置，放不下的溢出到第二页开头
      const size = Math.max(1, cc.pageSize || 5);
      const room = size - Math.min(cur.length, Math.max(0, size - combos.length));
      const first = [];
      let free = room - combos.length;
      for (const c of ordered) {
        if (first.length >= room) break;
        if (combos.includes(c)) first.push(c);
        else if (free > 0) { first.push(c); free--; }
      }
      list = [...first, ...cur, ...ordered.filter(c => !first.includes(c))];
    }
    if (fullChars) return { list, more: false };
    return { list: list.slice(0, 60), more: moreChars || list.length > 60 };
  }

  // 组合解码：返回段、光标处候选及候选起点。cursor 在末尾时候选给最后一段。
  // opts.fullChars：候选不设单字上限（会话层在翻页翻过末页时才传）；
  // opts.pageSize：每页候选数（词中间时「当前文字放第一页末位」、组合保底用，缺省 5）
  function compose(code, locks = [], cursor = code.length, prev = null, opts = {}) {
    if (!code) return { segments: [], candidates: [], candidatesAt: 0 };
    const { options, partial: partialKey } = decode(code);
    const n = options.length;
    const vlocks = validLocks(code, locks, n, partialKey);
    const segs = composeSegments(code, options, partialKey, vlocks, prev);
    let at;
    if (cursor >= code.length) at = segs.length ? segs[segs.length - 1].start : 0;
    else at = Math.min(cursor - (cursor % 2), partialKey ? 2 * n : 2 * n - 2);
    const { list: candidates, more: moreCandidates } =
      composeCandidates(code, options, partialKey, vlocks, segs, at, prev, !!opts.fullChars,
                        { atEnd: cursor >= code.length, pageSize: opts.pageSize });
    return {
      segments: segs.map(sg => ({ start: sg.start, end: sg.end, code: code.slice(sg.start, sg.end),
                                  text: sg.word, pinyin: sg.pinyin, locked: !!sg.locked, raw: !!sg.raw,
                                  ...(sg.artificial && { artificial: true }) })),
      candidates, moreCandidates, candidatesAt: at, locks: vlocks,
    };
  }

  // 把一段 [start, end) 的拼音串拆成逐音节的拼音（每两个按键一个音节）。
  // 多义韵母按段里实际的拼音串回溯匹配；字数和音节数对不上（英文、表情）或拆不开时返回 null。
  function splitSyllables(code, start, end, pinyin, text) {
    if (start % 2 || end % 2 || end <= start) return null;
    const n = (end - start) / 2;
    if (text !== undefined && [...text].length !== n) return null;
    const { options } = decode(code.slice(start, end));
    const out = [];
    const dfs = (i, pos) => {
      if (i === n) return pos === pinyin.length;
      for (const o of options[i] || []) {
        if (pinyin.startsWith(o, pos)) { out.push(o); if (dfs(i + 1, pos + o.length)) return true; out.pop(); }
      }
      return false;
    };
    return dfs(0, 0) ? out : null;
  }

  // 组合上屏学习：只在整句最终确认（上屏）时调用，组合/锁定过程中不记关联
  // （Lenic 2026-12-18 定）。逐段按顺序学（原样段不学但占字数，供按删除
  // 字数定位），段间记关联；返回 {last, snapshot}，snapshot 供 commit.undo。
  // 自学习统一判断（Lenic 2026-12-18 定，普通/整句两模式一致，不用快捷键）：
  // commit 上屏组合总长 2–8 字且包含单字段（如空+隙）→ 拼成的整体记为
  // 自造词（试用期，用过 2 次转正进用户档，02 §5.3）；无单字段（多个词连接，
  // 如我们+学习）→ 只记关联。整句模式在最终确认上屏时走同一逻辑。
  // 黑名单（02 §6.3）：只有满足造词条件的再次拼出（逐字拼出：含单字段、2–8 字）
  // 才移出黑名单并从试用期重新开始。黑名单期间关联照常学（长组合不误伤短组合），
  // 移出时先断掉能拼成该词的关联链，期间攒下的证据不能让它直接转正。
  // 原样段打断关联：它两边的词不算相邻。造词增量进 snapshot.coined，2 秒内删字回滚。
  // opts.autoCoin=false（前端有原样编码时显式发）不造词也不移出黑名单。
  // opts.weak（整句弱确认：上屏时没有任何用户锁定，照单全收自动切分，v2 §1.6
  // 第 4 步，Lenic 2026-12-18 定）：不学段频次、不造词、不移出黑名单、不取消降权，
  // 只记段间关联且热度减半、次数不加（见 addAssoc），免得自动切分的错误被强化。
  function learnSegments(segments, prev, opts = {}) {
    const snapshot = { segments: [], assocs: [] };
    let coinable = null;
    if (opts.autoCoin !== false && !opts.weak && segments.length >= 2 && segments.every(sg => !sg.raw && sg.pinyin)) {
      const text = segments.map(sg => sg.text).join('');
      const pinyin = segments.map(sg => sg.pinyin).join('');
      const len = [...text].length;
      // 单字段须是用户拼/选出来的：词中间选词时系统原样锁住的左半边（artificial）不算
      if (len >= 2 && len <= 8 && segments.some(sg => [...sg.text].length === 1 && !sg.artificial)
          && !/\s/.test(text) && /^[a-z]+$/.test(pinyin)) coinable = { text, pinyin, len };
    }
    // 先移出黑名单、断掉黑名单期间攒下的能拼成它的关联链，再逐段学：
    // 本次段间关联从零记起（试用期）。学习记录在删词时已清空，所以回来后
    // 从试用期重新开始，不会直接置顶。
    const ubRow = coinable && unblacklist(coinable.text, coinable.pinyin);
    if (ubRow) {
      snapshot.unblacklisted = { word: coinable.text, pinyin: coinable.pinyin,
                                 createdAt: ubRow.created_at, pinned: ubRow.pinned };
      exactCache.delete(coinable.pinyin);
    }
    let last = prev || null, lastSeg = -1;
    segments.forEach((sg, i) => {
      if (sg.raw || !sg.pinyin) {
        snapshot.segments.push({ word: sg.text, pinyin: sg.pinyin || '', chars: [...sg.text].length, freqDelta: 0 });
        last = null; lastSeg = -1; // 原样段两边的词不相邻，不能当关联端点
        return;
      }
      if (opts.weak) {
        // 段本身不学（freqDelta 0，只占字数供删字定位）；黑名单词同 learn 不记关联
        snapshot.segments.push({ word: sg.text, pinyin: sg.pinyin, chars: [...sg.text].length, freqDelta: 0 });
        const a = !isBlacklisted(sg.text, sg.pinyin) && addAssoc(last, sg.text, sg.pinyin, now(), true);
        if (a) snapshot.assocs.push({ ...a, prevSeg: lastSeg, nextSeg: i });
      } else {
        const one = learn(sg.text, sg.pinyin, last);
        snapshot.segments.push(one.segments[0]);
        for (const a of one.assocs) snapshot.assocs.push({ ...a, prevSeg: lastSeg, nextSeg: i });
      }
      last = { word: sg.text, pinyin: sg.pinyin }; lastSeg = i;
    });
    let coined = null;
    // 仍在黑名单里（pinned 不移出）的不造词，免得学习记录换个身份露面
    if (coinable && !isBlacklisted(coinable.text, coinable.pinyin)) {
      // 造词只记学习（频次、次数 +1），manual 不动：是预置词就按预置词档内加分，
      // 不是就按统一评分从试用期开始（用过 2 次转正）
      const { text, pinyin, len } = coinable;
      const t = now();
      const old = qUserGet.get(text, pinyin);
      const freq = (old ? decay(old.freq, old.updated_at, t) : 0) + 1;
      qUserPut.run(text, pinyin, freq, t, (old ? old.uses ?? 1 : 0) + 1);
      exactCache.delete(pinyin);
      if (!qPresetGet.get(text, pinyin)) coined = text;
      snapshot.coined = { word: text, pinyin, chars: len, freqDelta: 1, existed: !!old };
    }
    return { last, snapshot, coined };
  }

  // 手工造词（word.add，01 §9；分工见 v2 §8.1）：网页工具等明确动作的入口，
  // 与 commit 自动造词并存。用户词进 101 档（含同词是预置词时，manual 标记区分
  // 自动学习）；已存在则衰减后计数 +1 加分。编码归一为全拼无调（00 §5.4）：
  // 去空格/分隔符/声调数字，ü 记 v。长度 2–8 字，防把整句存成词。
  // 返回 {ok:true, text, pinyin, score} 或 {ok:false, error}（会话层转 bad_request）。
  function addWord(text, pinyin) {
    if (typeof text !== 'string' || typeof pinyin !== 'string')
      return { ok: false, error: 'word.add 需要 text 与 pinyin' };
    const word = text.trim();
    let py = normalizePinyin(pinyin);
    const len = [...word].length;
    if (len < 2 || len > 8) return { ok: false, error: `造词长度须为 2–8 字（当前 ${len} 字）` };
    if (/\s/.test(word)) return { ok: false, error: '造词不能含空白' };
    if (!/^[a-z]+$/.test(py)) return { ok: false, error: 'pinyin 须为全拼无调字母（ü 记 v）' };
    // 汉字词：切成恰好字数个音节并转成词库写法（lue→lve 等），切不出就拒绝，
    // 免得存一条永远打不出来的词
    if (hanChars(word)) {
      const canon = canonicalPinyin(py, len);
      if (!canon) return { ok: false, error: `拼音「${py}」切不成 ${len} 个音节，与字数对不上` };
      py = canon;
    }
    if (isPinned(word, py))
      return { ok: false, error: `「${word}」是标记为不可移除的黑名单词，需先在管理页取消标记` };
    const t = now();
    const unblacklisted = !!unblacklist(word, py); // 手工再造自动移出黑名单
    const old = qUserGet.get(word, py);
    const freq = (old ? decay(old.freq, old.updated_at, t) : 0) + 1;
    const uses = (old ? old.uses ?? 1 : 0) + 1;
    qAddPut.run(word, py, freq, t, uses);
    exactCache.delete(py);
    return { ok: true, text: word, pinyin: py, score: learnedScore(freq, uses, true), unblacklisted };
  }

  // 删词（02 §6.3，01 §9）：来源判定在服务端，前端只报 text/pinyin（及构成 parts）。
  // 统一自学习后同一候选可能同时是自造词又有关联组合（commit 含单字段时
  // 两样都记），也可能是预置词 + 段间关联，所以删词不能只查一头就返回：
  // 关联（parts 段间 + 能拼成该词的关联链 + 以它为两端的关联）、自造词与
  // 预置学习记录全部彻底删除（不留墓碑，黑名单即删除记录），最后统一进黑名单，
  // 避免自动再次出现（Lenic 2026-12-18 定）。action 只报主要语义供前端提示：
  // 预置词 blacklisted / 自造词 userWordDeleted / 纯关联组合 associationCleared /
  // 单字 demoted。移出黑名单只有两条路：用户再次拼出来（learnSegments，回到试用期）
  // 或手工造词（word.add）；单页候选 learn 不移出（黑名单词不露面也选不到）。
  // 单字不删、不进黑名单，只降权（排到同音单字最后），再次选中即取消（learn）。
  const qUserRow = user.prepare('SELECT freq,updated_at,manual,deleted FROM user_words WHERE word=? AND pinyin=?');
  // 删词的拼音归一与造词一致；切不出音节时保留原样（删除要宽松，能删掉旧数据）
  const normPinyin = (p, text) => {
    const py = normalizePinyin(p);
    const n = typeof text === 'string' ? hanChars(text.trim()) : 0;
    return (n && canonicalPinyin(py, n)) || py;
  };
  function clearAssocPair(prev, next) {
    const pk = wkey(prev.word, prev.pinyin), nk = wkey(next.word, next.pinyin);
    const m = assoc.get(pk);
    if (!m || !m.has(nk)) return false;
    m.delete(nk);
    qAssocDel.run(prev.word, prev.pinyin, next.word, next.pinyin);
    return true;
  }
  function clearAssocsOf(word, pinyin) {
    const k = wkey(word, pinyin);
    assoc.delete(k);
    for (const [pk, m] of assoc) if (m.delete(k) && !m.size) assoc.delete(pk);
    user.prepare('DELETE FROM associations WHERE (prev_text=? AND prev_pinyin=?) OR (next_text=? AND next_pinyin=?)')
      .run(word, pinyin, word, pinyin);
  }
  // 清掉所有能拼成 (word,pinyin) 的关联链：候选是自造词/预置词时前端不带
  // parts，只删词条的话段间关联（空→隙、空→隙→间……）还会把组合顶回来。
  // 沿关联图按 text/pinyin 前缀 DFS，拼满的链整条断掉。返回断掉的边数。
  function clearAssocChains(word, pinyin) {
    const edges = [];
    const visit = (text, py, lastKey, chain) => {
      const m = assoc.get(lastKey);
      if (!m) return;
      for (const nk of m.keys()) {
        const [nw, np] = nk.split('\t');
        const t2 = text + nw, p2 = py + np;
        if (t2 === word && p2 === pinyin) edges.push([...chain, [lastKey, nk]]);
        else if (word.startsWith(t2) && pinyin.startsWith(p2)) visit(t2, p2, nk, [...chain, [lastKey, nk]]);
      }
    };
    for (const pk of assoc.keys()) {
      const [pw, pp] = pk.split('\t');
      if (pw !== word && word.startsWith(pw) && pinyin.startsWith(pp)) visit(pw, pp, pk, []);
    }
    let cleared = 0;
    for (const chain of edges)
      for (const [pk, nk] of chain) {
        const [pw, pp] = pk.split('\t'), [nw, np] = nk.split('\t');
        if (clearAssocPair({ word: pw, pinyin: pp }, { word: nw, pinyin: np })) cleared++;
      }
    return cleared;
  }
  function deleteWord(text, pinyin, parts) {
    if (typeof text !== 'string' || !text.trim()) return { ok: false, error: 'word.delete 需要 text' };
    const word = text.trim();
    const py = normPinyin(pinyin, word);
    if (!/^[a-z]+$/.test(py)) return { ok: false, error: 'pinyin 须为全拼无调字母（ü 记 v）' };
    const validParts = Array.isArray(parts)
      ? parts.filter(pt => pt && typeof pt.text === 'string' && /^[a-z]+$/.test(normPinyin(pt.pinyin, pt.text)))
             .map(pt => ({ word: pt.text.trim(), pinyin: normPinyin(pt.pinyin, pt.text) }))
      : [];
    const row = qUserRow.get(word, py);
    const preset = qPresetGet.get(word, py);
    if ([...word].length === 1) { // 单字：只降权，不删不进黑名单
      if (!preset && !row) return { ok: false, error: `字不存在：${word}` };
      demote(word, py);
      return { ok: true, action: 'demoted', text: word, pinyin: py, demoted: true };
    }
    const coined = !!(row && !row.deleted && (row.manual || !preset));
    // 1. 关联：parts 段间 + 能拼成该词的关联链（前端没带 parts 时靠链查找），
    //    组成词本身不受影响
    let cleared = 0;
    for (let i = 0; i + 1 < validParts.length; i++)
      if (clearAssocPair(validParts[i], validParts[i + 1])) cleared++;
    cleared += clearAssocChains(word, py);
    if (!cleared && !coined && !preset && validParts.length < 2 && !isBlacklisted(word, py))
      return { ok: false, error: `词不存在：${word}` };
    // 2. 自造词 / 预置学习记录彻底删除（移出黑名单时从零开始，旧分不复活），
    //    并清以它为两端的全部关联
    if (row) qUserDel.run(word, py);
    clearAssocsOf(word, py);
    // 3. 最后统一进黑名单：所有删词路径都走，查询时过滤，避免再次出现
    blacklist.add(wkey(word, py));
    qBlackPut.run(word, py);
    exactCache.delete(py); charsCache.delete(py);
    const action = preset ? 'blacklisted' : coined ? 'userWordDeleted' : 'associationCleared';
    return { ok: true, action, text: word, pinyin: py, blacklisted: true };
  }

  return { queryCandidates, firstWordKeys, learn, rollbackLearn, assocHeat, addWord, deleteWord, compose, learnSegments, splitSyllables, contextsFromText, predictNext, clearCache: () => exactCache.clear() };
}

module.exports = { createEngine, ensureSchema };
