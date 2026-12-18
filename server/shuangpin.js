// 微软双拼编码层：按键序列 -> 全拼音节串
// 声母：zh=v, ch=i, sh=u，其余声母与键同名（零声母音节首键为韵母首字母，见下）
// 韵母键位（雾凇 double_pinyin_mspy algebra 核实）：
// iu=q ia/ua=w er/uan=r ue=t uai=y uo=o un=p ong=s iang/uang=d en=f eng=g
// ang=h an=j ai=l ei=z ie=x ui=v ou=b in=n iao=c ao=k ing=; ian=m
// 注：ing 在微软双拼是 ; 键；v 键同时是 zh 声母与 ui 韵母，按位置区分。
// ü（词库记 v）：微软双拼 ü=y（lü=ly 虑、nü=ny 女），üe=t（lüe=lt 略），
// 雾凇另派生 üe/ue 也可打 v（lv=lüe、jv=jue）、ju/qu/xu/yu 也可打 y（jy=ju）。
// ü 放 v 键是自然码的键位，不是微软双拼（2026-12-18 修正：原实现 lv 解成 lü）。
const INITIALS = { v: 'zh', i: 'ch', u: 'sh' };
const FINALS = {
  q: ['iu'], w: ['ia', 'ua'], e: ['e'], r: ['er', 'uan'], t: ['ue'],
  y: ['uai'], u: ['u'], i: ['i'], o: ['uo', 'o'], p: ['un'],
  a: ['a'], s: ['ong'], d: ['iang', 'uang'], f: ['en'], g: ['eng'],
  h: ['ang'], j: ['an'], k: ['ao'], l: ['ai'],
  z: ['ei'], x: ['ie'], c: ['iao'], v: ['ui'], b: ['ou'], n: ['in'], m: ['ian'],
  ';': ['ing'],
};
// 零声母音节（核对 pyim microsoft-shuangpin 与雾凇 double_pinyin_mspy.schema.yaml）：
// 微软双拼标准打法是 o 当零声母键：o + 韵母键，如 ol 爱、oj 安、or 儿、oo 哦、ob 欧（pyim 只认这种）；
// 雾凇另外允许 a/e 开头的音节用韵母首字母当首键（aa 啊、al 爱、ee 额……），一并保留。
const ZERO = {
  // o 当零声母键
  oa: 'a', oj: 'an', ol: 'ai', ok: 'ao', oh: 'ang', oe: 'e', oz: 'ei', of: 'en', or: 'er', og: 'eng',
  oo: 'o', ob: 'ou',
  // 韵母首字母当首键（雾凇兼容）
  aa: 'a', al: 'ai', aj: 'an', ah: 'ang', ak: 'ao',
  ee: 'e', ez: 'ei', ef: 'en', eg: 'eng', er: 'er',
};
// 落单的首键（还没打韵母键）能对应的拼音前缀：u/i/v 是 sh/ch/zh；o 是零声母键，
// 后面可以接 a/e/o 开头的任何音节；a/e 是雾凇兼容写法的首键；其余声母同名。
function partialPrefixes(key) {
  if (!key) return [];
  if (INITIALS[key]) return [INITIALS[key]];
  if (key === 'o') return ['a', 'e', 'o'];
  return [key];
}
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
      out.push(initial + f);
      // s 键是 ong，jqx 后面实际是 iong（jiong/qiong/xiong）
      if (f === 'ong' && 'jqx'.includes(initial)) out.push(initial + 'iong');
    }
    // 声母 + 单韵母 i/u 本身：如 ni = n+i, bu = b+u
    if (b === 'i' || b === 'u') out.push(initial + b);
    // ü 相关（见文件头）：词库 lü/nü 记 lv/nv、lüe/nüe 记 lve/nve；jqxy 后的 ü 记 u
    const lnV = 'ln'.includes(initial), jqxyU = 'jqxy'.includes(initial);
    if (b === 'y' && lnV) out.push(initial + 'v');              // ly 虑、ny 女
    if (b === 'y' && jqxyU) out.push(initial + 'u');            // jy=ju（雾凇派生）
    if ((b === 't' || b === 'v') && lnV) out.push(initial + 've'); // lt/lv 略、nt/nv 虐
    if (b === 'v' && jqxyU) out.push(initial + 'ue');           // jv=jue（雾凇派生）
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

module.exports = { decode, displayPinyin, partialPrefixes, INITIALS, FINALS };
