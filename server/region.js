// 区域镜像（v2 §10.2 第一期，设计见 docs/v1/02-服务端设计.md §7.4，协议见 01 §8.1）。
// 纯数据结构，不碰网络与词库，方便单测；会话层（session.js）负责校验、对账与收发。
//
// 镜像 = 段列表，段文字按顺序拼起来就是前端 buffer 里的区域文字（逐码点相同）。
// 段：{ id, kind, text, len, pinyin?, syllables?, commitId?, partial? }
//   kind：word（上屏的词）/ comma（，、）/ end（句末字符与换行）/ opaque（其余非输入法文字）
//   id：段实例 id，单调递增，文字相同也不同 id；拆开的两半是新实例（第二期右关联挂起按它定案）
//   len：码点数（[...text].length），偏移一律按码点，不按 UTF-16
//   syllables：每字一个音节的数组，拆词用；null 表示拆不开（整段照常作上下文，只有被拆时两半变不透明）
//   partial：从词中间拆出的半段（第二期挂起只认整个词段）
// 所有修改函数都不改入参，返回新数组：会话层先在副本上应用、对上哈希才替换原镜像。
const crypto = require('crypto');

const COMMA_CHARS = '，、';
const END_CHARS = '。？！…；\n';
const MAX_CHARS = 1024; // 服务端硬上限（512 是前端裁剪目标，01 §8.1）
const CTX_REFERENCE_WEIGHT = 0.35; // 逗号之前的词降为参考，与 §7.2 链上下文同一口径
const MAX_CONTEXT_ITEMS = 50;

const cpLen = (s) => [...s].length;

// 区域哈希：UTF-8 的 SHA-1 取前 16 个十六进制字符（01 §8.1）
function regionHash(text) {
  return crypto.createHash('sha1').update(text, 'utf8').digest('hex').slice(0, 16);
}

// 非 Unicode 文字（lone surrogate）：前端本应先丢弃区域，服务端兜底按 invalid
const wellFormed = (s) => typeof s === 'string' && s.isWellFormed();

function createIds(start = 1) {
  let next = start;
  return () => next++;
}

const textOf = (segs) => segs.map(s => s.text).join('');
const lengthOf = (segs) => segs.reduce((a, s) => a + s.len, 0);

// 非输入法文字按字符分类：逗号、句末各自成段，其余连续字符并成一个不透明段
function classifyText(text, nextId) {
  const out = [];
  let run = '';
  const flush = () => { if (run) { out.push({ id: nextId(), kind: 'opaque', text: run, len: cpLen(run) }); run = ''; } };
  for (const ch of text) {
    if (COMMA_CHARS.includes(ch)) { flush(); out.push({ id: nextId(), kind: 'comma', text: ch, len: 1 }); }
    else if (END_CHARS.includes(ch)) { flush(); out.push({ id: nextId(), kind: 'end', text: ch, len: 1 }); }
    else run += ch;
  }
  flush();
  return out;
}

// 上屏的词段。parts：[{text, pinyin, syllables?, raw?}]；raw（整句模式的原样段）或没有拼音的记不透明。
// 逗号、句末字符在词段里也照样分类（如上屏了标点候选），免得句子边界看不见。
function wordSegments(parts, commitId, nextId) {
  const out = [];
  parts.forEach((p, i) => {
    if (!p || typeof p.text !== 'string' || !p.text) return;
    if (p.raw || typeof p.pinyin !== 'string' || !p.pinyin || [...p.text].some(ch => COMMA_CHARS.includes(ch) || END_CHARS.includes(ch))) {
      out.push(...classifyText(p.text, nextId));
      return;
    }
    const len = cpLen(p.text);
    const syllables = Array.isArray(p.syllables) && p.syllables.length === len ? [...p.syllables] : null;
    out.push({ id: nextId(), kind: 'word', text: p.text, len, pinyin: p.pinyin, syllables,
               ...(commitId ? { commitId: `${commitId}#${i}` } : {}) });
  });
  return out;
}

// 把 seg 在段内偏移 k（0<k<len）处拆成两半。词段有音节就按音节拆成两个词半段，
// 拆不开的两半变不透明段；不透明段拆成两个不透明段。两半都是新实例。
function splitSegment(seg, k, nextId) {
  const chars = [...seg.text];
  const lt = chars.slice(0, k).join(''), rt = chars.slice(k).join('');
  if (seg.kind === 'word' && seg.syllables) {
    const ls = seg.syllables.slice(0, k), rs = seg.syllables.slice(k);
    return [
      { id: nextId(), kind: 'word', text: lt, len: k, pinyin: ls.join(''), syllables: ls, partial: true },
      { id: nextId(), kind: 'word', text: rt, len: chars.length - k, pinyin: rs.join(''), syllables: rs, partial: true },
    ];
  }
  return [
    { id: nextId(), kind: 'opaque', text: lt, len: k },
    { id: nextId(), kind: 'opaque', text: rt, len: chars.length - k },
  ];
}

// 保证 offset 处是段边界，返回 {segs, index}：index 是边界右侧第一段的下标。
// offset 须在 [0, 总长] 内，越界由调用方先校验。
function cutAt(segs, offset, nextId) {
  let pos = 0;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (offset === pos) return { segs, index: i };
    if (offset < pos + s.len) {
      const halves = splitSegment(s, offset - pos, nextId);
      return { segs: [...segs.slice(0, i), ...halves, ...segs.slice(i + 1)], index: i + 1 };
    }
    pos += s.len;
  }
  return { segs, index: segs.length };
}

// 在 offset 处插入 newSegs
function insertAt(segs, offset, newSegs, nextId) {
  const { segs: cut, index } = cutAt(segs, offset, nextId);
  return [...cut.slice(0, index), ...newSegs, ...cut.slice(index)];
}

// 删除 [offset, offset+count)：碰到的段在边界处拆开，残段拆不开变不透明
function removeRange(segs, offset, count, nextId) {
  if (count <= 0) return segs;
  const a = cutAt(segs, offset, nextId);
  const b = cutAt(a.segs, offset + count, nextId);
  // a.index 在 b 的拆分前后不变：第二次拆分只发生在 offset+count 处，位于 a.index 之后或恰在其上
  return [...b.segs.slice(0, a.index), ...b.segs.slice(b.index)];
}

// 一次 context.edit：从 offset 起删 deletedChars 字，再插入 text（按字符分类成非输入法段）
function applyEdit(segs, offset, deletedChars, text, nextId) {
  const removed = removeRange(segs, offset, deletedChars, nextId);
  return text ? insertAt(removed, offset, classifyText(text, nextId), nextId) : removed;
}

// 光标左侧上下文：从光标往左取段，句末段或不透明段截止；越过逗号段后更早的词降为参考。
// 光标落在词中间按音节拆、取左半（拆不开则左半是不透明段，立即截止）。
// 返回 engine 吃的 [{word, pinyin, weight}]，按先后排列，最后一项紧邻光标。
function contextsAt(segs, offset, nextId = createIds()) {
  const { segs: cut, index } = cutAt(segs, offset, nextId);
  const out = [];
  let weight = 1;
  for (let i = index - 1; i >= 0 && out.length < MAX_CONTEXT_ITEMS; i--) {
    const s = cut[i];
    if (s.kind === 'end' || s.kind === 'opaque') break;
    if (s.kind === 'comma') { weight = CTX_REFERENCE_WEIGHT; continue; }
    out.push({ word: s.text, pinyin: s.pinyin, weight });
  }
  return out.reverse();
}

// 学习用的左邻：插入点左边紧邻的若是词段（同句、不跨逗号），返回 {word, pinyin}，否则 null
function leftNeighborAt(segs, offset, nextId = createIds()) {
  const { segs: cut, index } = cutAt(segs, offset, nextId);
  const s = cut[index - 1];
  return s && s.kind === 'word' ? { word: s.text, pinyin: s.pinyin } : null;
}

module.exports = {
  COMMA_CHARS, END_CHARS, MAX_CHARS, CTX_REFERENCE_WEIGHT,
  regionHash, wellFormed, createIds, textOf, lengthOf, cpLen,
  classifyText, wordSegments, splitSegment, cutAt, insertAt, removeRange, applyEdit,
  contextsAt, leftNeighborAt,
};
