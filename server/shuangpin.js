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
  oo: 'o', ob: 'ou', ou: 'ou', // ou 雾凇双写法：ob（o 零声母键）与 ou 本身
  // 韵母首字母当首键（雾凇兼容）
  aa: 'a', al: 'ai', aj: 'an', ah: 'ang', ak: 'ao',
  ee: 'e', ez: 'ei', ef: 'en', eg: 'eng', er: 'er',
};
// 合法音节表（词库 char 层 414 个音节，2026-12-18 三审）：decode 过滤掉
// 不存在的音节（lt 的 lue、ly 的 luai 等 spurious），预览取真实音节；
// 全部选项都不合法时保留原样（生僻自造词不被误杀）。
const VALID_SYLLABLES = new Set((
  'a ai an ang ao ba bai ban bang bao bei ben ' +
  'beng bi bian biang biao bie bin bing bo bu ca cai ' +
  'can cang cao ce cei cen ceng cha chai chan chang chao ' +
  'che chen cheng chi chong chou chu chua chuai chuan chuang chui ' +
  'chun chuo ci cong cou cu cuan cui cun cuo da dai ' +
  'dan dang dao de dei den deng di dia dian diao die ' +
  'ding diu dong dou du duan dui dun duo e ei en ' +
  'eng er fa fan fang fei fen feng fiao fo fou fu ' +
  'ga gai gan gang gao ge gei gen geng gong gou gu ' +
  'gua guai guan guang gui gun guo ha hai han hang hao ' +
  'he hei hen heng hong hou hu hua huai huan huang hui ' +
  'hun huo ji jia jian jiang jiao jie jin jing jiong jiu ' +
  'ju juan jue jun ka kai kan kang kao ke kei ken ' +
  'keng kong kou ku kua kuai kuan kuang kui kun kuo la ' +
  'lai lan lang lao le lei leng li lia lian liang liao ' +
  'lie lin ling liu lo long lou lu luan lun luo lv ' +
  'lve ma mai man mang mao me mei men meng mi mian ' +
  'miao mie min ming miu mo mou mu na nai nan nang ' +
  'nao ne nei nen neng ni nian niang niao nie nin ning ' +
  'niu nong nou nu nuan nuo nv nve o ou pa pai ' +
  'pan pang pao pei pen peng pi pian piao pie pin ping ' +
  'po pou pu qi qia qian qiang qiao qie qin qing qiong ' +
  'qiu qu quan que qun ran rang rao re ren reng ri ' +
  'rong rou ru rua ruan rui run ruo sa sai san sang ' +
  'sao se sen seng sha shai shan shang shao she shei shen ' +
  'sheng shi shou shu shua shuai shuan shuang shui shun shuo si ' +
  'song sou su suan sui sun suo ta tai tan tang tao ' +
  'te tei teng ti tian tiao tie ting tong tou tu tuan ' +
  'tui tun tuo wa wai wan wang wei wen weng wo wu ' +
  'xi xia xian xiang xiao xie xin xing xiong xiu xu xuan ' +
  'xue xun ya yan yang yao ye yi yin ying yo yong ' +
  'you yu yuan yue yun za zai zan zang zao ze zei ' +
  'zen zeng zha zhai zhan zhang zhao zhe zhei zhen zheng zhi ' +
  'zhong zhou zhu zhua zhuai zhuan zhuang zhui zhun zhuo zi zong ' +
  'zou zu zuan zui zun zuo ' +
  '').split(' ').filter(Boolean));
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
    const uniq = [...new Set(out)];
    const valid = uniq.filter(x => VALID_SYLLABLES.has(x));
    return valid.length ? valid : uniq;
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

// 手工造词的拼音别名：lue/nue 是 lüe/nüe 的常见写法，词库记 lve/nve。
const SYLLABLE_ALIASES = { lue: 'lve', nue: 'nve' };

// 全拼归一第一步（word.add / word.delete 共用，00 §5.4）：小写、ü/u: 记 v，
// 去掉声调数字、空白与分隔符。lue/nue 是否转写要看字数，见 canonicalPinyin。
function normalizePinyin(p) {
  if (typeof p !== 'string') return '';
  return p.trim().toLowerCase()
    .replace(/ü/g, 'v').replace(/u:/g, 'v')
    .replace(/[1-5\s'’\-]/g, '');
}

// 把全拼串 py 切成恰好 n 个合法音节并转成词库写法（汉字词一字一音节，
// 词库 base 层 7 万词无例外），切不出返回 null。lue/nue 作为别名参与切分，
// 由字数消歧，不依赖用户写隔音符号：nue 配 1 字是 nve（虐），配 2 字是 nu+e（怒额）；
// 「西安」写 xian 配 2 字切成 xi+an 通过。优先不用别名的切法。
function canonicalPinyin(py, n) {
  if (!py || !(n > 0)) return null;
  const memo = new Map();
  const go = (i, k) => {
    if (i === py.length) return k === 0 ? '' : null;
    if (k === 0) return null;
    const key = i * 16 + k;
    if (memo.has(key)) return memo.get(key);
    let out = null;
    for (const alias of [false, true]) {
      for (let L = 1; L <= 6 && out === null && i + L <= py.length; L++) {
        const sy = py.slice(i, i + L);
        const canon = alias ? SYLLABLE_ALIASES[sy] : (VALID_SYLLABLES.has(sy) ? sy : undefined);
        if (!canon) continue;
        const rest = go(i + L, k - 1);
        if (rest !== null) out = canon + rest;
      }
      if (out !== null) break;
    }
    memo.set(key, out);
    return out;
  };
  return go(0, n);
}

// 把全拼串 py 切成恰好 n 个音节，返回词库写法的音节数组；**切法不唯一或切不出都返回 null**
// （v2 §10.2 区域镜像按音节拆词用，宁可拆不开也不用错的读音）。canonicalPinyin 从短到长
// 取第一种切法，歧义拼音会切错（fangan → fan+gan，正确是 fang+an；词库 7 万多字词里 232 例），
// 这里不能沿用。先数不用别名的切法，恰一种就用；一种都没有再数用别名的切法，恰一种才用。
// 不查词库 pinyin_seg：04 数据最小化不存该列，自造词也没有。
function uniqueSyllables(py, n) {
  if (typeof py !== 'string' || !py || !Number.isInteger(n) || n <= 0 || n > 64) return null;
  for (const alias of [false, true]) {
    const memo = new Map();
    // 返回 {count, first}：从 i 起切 k 个音节的切法数（封顶 2）与第一种切法
    const go = (i, k) => {
      if (i === py.length) return k === 0 ? { count: 1, first: [] } : { count: 0 };
      if (k === 0) return { count: 0 };
      const key = i * 128 + k;
      if (memo.has(key)) return memo.get(key);
      let count = 0, first = null;
      for (let L = 1; L <= 6 && i + L <= py.length && count < 2; L++) {
        const sy = py.slice(i, i + L);
        const canon = VALID_SYLLABLES.has(sy) ? sy : (alias ? SYLLABLE_ALIASES[sy] : undefined);
        if (!canon) continue;
        const rest = go(i + L, k - 1);
        if (!rest.count) continue;
        if (!first) first = [canon, ...rest.first];
        count += rest.count;
      }
      const out = { count: Math.min(count, 2), first };
      memo.set(key, out);
      return out;
    };
    const r = go(0, n);
    if (r.count === 1) return r.first;
    if (r.count > 1) return null;
  }
  return null;
}

module.exports = { decode, displayPinyin, partialPrefixes, normalizePinyin, canonicalPinyin, uniqueSyllables, INITIALS, FINALS };
