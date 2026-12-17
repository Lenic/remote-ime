// 微软双拼编码层：按键序列 -> 全拼音节串
// 声母：zh=v, ch=i, sh=u，其余声母与键同名（零声母音节首键为韵母首字母，见下）
// 韵母键位（雾凇 double_pinyin_mspy algebra 核实）：
// iu=q ia/ua=w er/uan=r ue=t uai=y uo=o un=p ong=s iang/uang=d en=f eng=g
// ang=h an=j ai=l ei=z ie=x ui=v ou=b in=n iao=c ao=k ing=; ian=m
// 注：ing 在微软双拼是 ; 键；v 键同时是 zh 声母与 ui 韵母，按位置区分。
const INITIALS = { v: 'zh', i: 'ch', u: 'sh' };
const FINALS = {
  q: ['iu'], w: ['ia', 'ua'], e: ['e'], r: ['er', 'uan'], t: ['ue'],
  y: ['uai'], u: ['u'], i: ['i'], o: ['uo', 'o'], p: ['un'],
  a: ['a'], s: ['ong'], d: ['iang', 'uang'], f: ['en'], g: ['eng'],
  h: ['ang'], j: ['an'], k: ['ao'], l: ['ai'],
  z: ['ei'], x: ['ie'], c: ['iao'], v: ['ui'], b: ['ou'], n: ['in'], m: ['ian'],
  ';': ['ing'],
};
// 零声母音节：首键 = 韵母首字母，次键 = 韵母键，如 ai = a+l? 微软双拼零声母：
// a->aa? 实际规则：单韵母 a/o/e 按两下同键（aa/oo/ee），ai=al? 见 pyim microsoft 方案：
// 零声母时第一键为韵母首字母。a: aa, ai: al, an: aj, ang: ah, ao: ak,
// e: ee, ei: ez, en: ef, eng: eg, er: er(同键), o: oo, ou: ob。
const ZERO = {
  aa: 'a', al: 'ai', aj: 'an', ah: 'ang', ak: 'ao',
  ee: 'e', ez: 'ei', ef: 'en', eg: 'eng', er: 'er',
  oo: 'o', ob: 'ou',
};
const INITIAL_LETTERS = 'bcdfghjklmnpqrstwxyz';

// 把双拼按键串解码为 { syllables: [全拼音节...], partial: 末尾未成对的声母键或 '' }
// 韵母多义（ia/ua 等）保留全部候选组合，由调用方生成拼音串集合匹配。
function decode(code) {
  const pairs = [];
  let i = 0;
  while (i + 1 < code.length + 1 && i + 2 <= code.length) {
    pairs.push(code.slice(i, i + 2));
    i += 2;
  }
  const partial = i < code.length ? code[i] : '';
  // 每对 -> 可能的音节列表
  const options = pairs.map((pair) => {
    if (ZERO[pair]) return [ZERO[pair]];
    const [a, b] = pair;
    const initial = INITIALS[a] || (INITIAL_LETTERS.includes(a) ? a : null);
    if (!initial) return [];
    const finals = FINALS[b] || [];
    const out = [];
    for (const f of finals) {
      // jqx + u 实际为 ü，词库拼音记 v 的情况：ju/qu/xu 词库写作 ju/qu/xu，yu 写作 yu
      out.push(initial + f);
      if (f === 'ue' && 'jqxy'.includes(initial)) out.push(initial + 'ue');
      // s 键是 ong，jqx 后面实际是 iong（jiong/qiong/xiong）
      if (f === 'ong' && 'jqx'.includes(initial)) out.push(initial + 'iong');
    }
    // 声母 + 单韵母 i/u/v 本身：如 ni = n+i, bu = b+u, lv = l+v(ü)
    if (b === 'i' || b === 'u') out.push(initial + b);
    if (b === 'v' && 'nml'.includes(initial)) out.push(initial + 'v');
    return [...new Set(out)];
  });
  // 笛卡尔积生成拼音串（多义韵母最多 2 选，音节数有限，封顶 64）
  let combos = [''];
  for (const opts of options) {
    const next = [];
    for (const c of combos) for (const o of opts) next.push(c + o);
    combos = next.slice(0, 64);
    if (!combos.length) break;
  }
  return { pinyinList: combos, partial, syllableCount: pairs.length, pairs, options };
}

// 把双拼按键串转成给人看的全拼（音节间用 ' 隔开，同 pyim 预览的剩余拼音）。
// 多义韵母取第一种；解不出的按键对原样保留；末尾未成对的声母键按声母显示（u→sh）。
function displayPinyin(code) {
  const { pairs, options, partial } = decode(code);
  const parts = pairs.map((p, i) => (options[i] && options[i][0]) || p);
  if (partial) parts.push(INITIALS[partial] || partial);
  return parts.join("'");
}

module.exports = { decode, displayPinyin, INITIALS, FINALS };
