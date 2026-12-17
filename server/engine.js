// 候选查询引擎：整串匹配 + 长串切分（整句首选 + 逐词前段），与 WebSocket 层解耦便于测试
// 长串规则见 docs/tech-proposal-v0.md §3：候选第一项给整句结果，其余给逐词切分；
// 选中只覆盖前段的候选时带 consumed（protocol-sync-spec-v1 §1.3），前端上屏该段、剩余编码继续组合。
const { decode, INITIALS } = require('./shuangpin');

const MAX_WORD_SYLLABLES = 8;   // 单个词最多跨几个音节
const MAX_SPAN_COMBOS = 16;     // 多义韵母在一个跨度内最多展开几种拼音
const WORD_PENALTY = 10;        // 每多切一个词的额外代价，偏向更长的词
const PREFIX_PER_LENGTH = 8;    // 逐词候选：每种长度最多给几个词
const PREFIX_SINGLE_CHARS = 30; // 逐词候选：首音节单字最多给几个

function createEngine({ dict, user }) {
  const qExact = dict.prepare('SELECT word,pinyin,freq,layer FROM dict WHERE pinyin=? ORDER BY freq DESC LIMIT ?');
  const qPrefix = dict.prepare('SELECT word,pinyin,freq,layer FROM dict WHERE pinyin>=? AND pinyin<? ORDER BY freq DESC LIMIT ?');
  const hi = p => p.slice(0, -1) + String.fromCharCode(p.charCodeAt(p.length - 1) + 1);
  const qUser = user.prepare('SELECT word,pinyin,freq FROM user_words WHERE deleted=0 AND pinyin LIKE ? ORDER BY freq DESC LIMIT ?');
  const qUserExact = user.prepare('SELECT word,pinyin,freq FROM user_words WHERE deleted=0 AND pinyin=? ORDER BY freq DESC LIMIT ?');
  const userScore = f => 60 + f * 5; // 用户词加权（与整串匹配一致）

  // 单字母预计算缓存：每字母单字/词两条热度序列
  // 注意 u/i/v 是双拼声母键（sh/ch/zh），词库拼音里没有以 u/i/v 开头的音节，
  // 必须按映射后的声母查，否则单按 u/i/v 只会出英文词、没有汉字。
  const singleCache = {};
  for (const letter of 'abcdefghijklmnopqrstuvwxyz') {
    const prefix = INITIALS[letter] || letter;
    const wordLayers = INITIALS[letter] ? "layer='base'" : "layer IN ('base','en','emoji')";
    const dedupe = rows => [...new Map(rows.map(r => [r.word, r])).values()];
    singleCache[letter] = {
      chars: dedupe(dict.prepare("SELECT word,pinyin,freq,layer FROM dict WHERE layer='char' AND pinyin LIKE ? ORDER BY freq DESC LIMIT 120").all(prefix + '%')),
      words: dedupe(dict.prepare(`SELECT word,pinyin,freq,layer FROM dict WHERE ${wordLayers} AND pinyin LIKE ? ORDER BY freq DESC LIMIT 80`).all(prefix + '%')),
    };
  }

  // 精确拼音 -> 中文词（预置 base/char + 用户词），按分数降序；结果缓存（词库只读，用户词变化时清空）
  const exactCache = new Map();
  function exactWords(py) {
    let rows = exactCache.get(py);
    if (rows) return rows;
    const m = new Map();
    for (const r of qExact.all(py, 30)) {
      if (r.layer !== 'base' && r.layer !== 'char') continue;
      if (!m.has(r.word) || r.freq > m.get(r.word).score) m.set(r.word, { ...r, score: r.freq });
    }
    for (const r of qUserExact.all(py, 10)) {
      const score = Math.min(100, userScore(r.freq));
      if (!m.has(r.word) || score > m.get(r.word).score) m.set(r.word, { ...r, layer: 'user', score });
    }
    rows = [...m.values()].sort((a, b) => b.score - a.score);
    if (exactCache.size > 20000) exactCache.clear();
    exactCache.set(py, rows);
    return rows;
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

  // 跨度 [i,j) 的最佳词，以及所有词（逐词候选用）
  function spanWords(options, i, j) {
    const m = new Map();
    for (const py of spanPinyins(options, i, j))
      for (const r of exactWords(py))
        if (!m.has(r.word) || r.score > m.get(r.word).score) m.set(r.word, r);
    return [...m.values()].sort((a, b) => b.score - a.score);
  }

  // 动态规划切分：代价 = Σ(100 - 分数 + WORD_PENALTY)，从音节 0 走到能到达的最远位置
  function segment(options) {
    const n = options.length;
    const best = new Array(n + 1).fill(null);
    best[0] = { cost: 0, words: [] };
    for (let i = 0; i < n; i++) {
      if (!best[i]) continue;
      for (let j = i + 1; j <= Math.min(n, i + MAX_WORD_SYLLABLES); j++) {
        const top = spanWords(options, i, j)[0];
        if (!top) continue;
        const cost = best[i].cost + (100 - top.score) + WORD_PENALTY;
        if (!best[j] || cost < best[j].cost) best[j] = { cost, words: [...best[i].words, top] };
      }
    }
    for (let k = n; k > 0; k--) if (best[k]) return { reach: k, words: best[k].words };
    return null;
  }

  // 整串匹配（原有逻辑）：整串精确 + 前缀补全；末尾有未成对声母时按前缀匹配
  function wholeMatches(pinyinList, partial) {
    const seen = new Map();
    for (const py of pinyinList) {
      if (!py) continue;
      const rows = partial
        ? qPrefix.all(py + partial, hi(py + partial), 60)
        : [...qExact.all(py, 60), ...qPrefix.all(py, hi(py), 60)];
      for (const r of rows) {
        const exact = r.pinyin === py ? 20 : 0;
        const prev = seen.get(r.word);
        const score = r.freq + exact;
        if (!prev || score > prev.score) seen.set(r.word, { ...r, score, exact: !partial && r.pinyin === py });
      }
      for (const r of qUser.all(py + partial + '%', 20)) { // 末尾声母键也要参与用户词前缀匹配
        const prev = seen.get(r.word);
        const score = userScore(r.freq);
        if (!prev || score > prev.score) seen.set(r.word, { ...r, layer: 'user', score, exact: !partial && r.pinyin === py });
      }
    }
    return [...seen.values()].sort((a, b) => b.score - a.score);
  }

  function queryCandidates(code, page, pageSize) {
    // 单字母规则：每页前3/5单字、其余词；第二页次级；第三页起只单字
    if (code.length === 1 && singleCache[code]) {
      const { chars, words } = singleCache[code];
      const charCount = Math.round(pageSize * 3 / 5);
      let items;
      if (page >= 2) items = chars.slice(page * charCount, page * charCount + pageSize);
      else items = [
        ...chars.slice(page * charCount, page * charCount + charCount),
        ...words.slice(page * (pageSize - charCount), page * (pageSize - charCount) + (pageSize - charCount)),
      ];
      return { items, hasMore: chars.length > (page + 1) * charCount };
    }
    const { pinyinList, partial: partialKey, options } = decode(code);
    // 末尾未成对的是声母键，u/i/v 要先映射成 sh/ch/zh 才能做拼音前缀匹配
    const partial = INITIALS[partialKey] || partialKey;
    const whole = wholeMatches(pinyinList, partial);

    let list;
    if (options.length < 2) {
      list = whole; // 一个音节（或一个音节 + 声母）：保持原有行为
    } else {
      const out = [];
      const seen = new Set();
      const push = (r, consumed, parts) => {
        if (seen.has(r.word)) return;
        seen.add(r.word);
        out.push({ ...r, consumed, parts });
      };
      // 1. 整串精确匹配（一个词就覆盖全部音节）
      for (const r of whole) if (r.exact) push(r, code.length);
      // 2. 整句：切分覆盖到的部分（末尾的单个声母键留给下一轮）
      const seg = segment(options);
      if (seg && seg.words.length > 1) {
        push({ word: seg.words.map(w => w.word).join(''), pinyin: seg.words.map(w => w.pinyin).join(''), layer: 'sentence' },
             seg.reach === options.length && !partialKey ? code.length : seg.reach * 2,
             seg.words.map(w => ({ word: w.word, pinyin: w.pinyin })));
      }
      // 3. 整串前缀补全（比输入更长的词，或带末尾声母的匹配）
      for (const r of whole) if (!r.exact) push(r, code.length);
      // 4. 逐词：从开头切出的前段词，长的在前；单音节给单字
      for (let j = Math.min(options.length, MAX_WORD_SYLLABLES); j >= 1; j--) {
        const words = spanWords(options, 0, j);
        const limit = j === 1 ? PREFIX_SINGLE_CHARS : PREFIX_PER_LENGTH;
        const consumed = j === options.length && !partialKey ? code.length : j * 2;
        for (const r of words.slice(0, limit)) push(r, consumed);
      }
      list = out;
    }
    return {
      items: list.slice(page * pageSize, page * pageSize + pageSize),
      hasMore: list.length > (page + 1) * pageSize, total: list.length,
    };
  }

  return { queryCandidates, clearCache: () => exactCache.clear() };
}

module.exports = { createEngine };
