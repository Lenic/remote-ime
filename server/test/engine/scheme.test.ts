// 双拼方案（server/src/engine/scheme.ts）：内置的七份布局，和读布局文件的规则。

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { BUILTIN_SCHEMES, builtinScheme, LayoutError, MSPY, parseLayout, SYLLABLES } from '../../src/engine/scheme.ts';
import { PairTable } from '../../src/engine/shuangpin.ts';

test('全拼音节转微软双拼两键', () => {
  const cases: [string, string][] = [
    ['zhuang', 'vd'],
    ['chi', 'ii'],
    ['shi', 'ui'],
    ['xiong', 'xs'],
    ['ying', 'y;'],
    ['lv', 'ly'],
    ['nve', 'nv'],
    ['lve', 'lv'],
    ['jue', 'jt'],
    ['yue', 'yt'],
    ['ju', 'ju'],
    ['er', 'or'],
    ['a', 'oa'],
    ['ai', 'ol'],
    ['ang', 'oh'],
    ['ou', 'ob'],
    ['o', 'oo'],
    ['luo', 'lo'],
    ['lo', 'lo'],
    ['xian', 'xm'],
    ['kuai', 'ky'],
  ];
  for (const [py, keys] of cases) assert.equal(MSPY.encode(py), keys, py);
});

test('不认识的音节返回 null', () => {
  assert.equal(MSPY.encode('zhx'), null);
  assert.equal(MSPY.encode('b'), null);
  assert.equal(MSPY.encode('m'), null);
});

test('微软：分号只能跟在能拼 ing 的声母后面', () => {
  for (const c of 'abcdefghijklmnopqrstuvwxyz') {
    const ini = { v: 'zh', i: 'ch', u: 'sh' }[c] ?? c;
    const real = ['b', 'p', 'm', 'd', 't', 'n', 'l', 'j', 'q', 'x', 'y'].includes(ini);
    assert.equal(MSPY.takesSemicolon(c), real, c);
    if (real) assert.equal(MSPY.encode(`${ini}ing`), `${c};`);
  }
  assert.equal(MSPY.takesSemicolon(''), false);
});

describe('内置的方案', () => {
  // 每种挑几个最容易弄错的：翘舌音、ing、ü、复韵母和零声母。键位对照了 libime、rime、libpinyin、Shuang 里的表
  const SAMPLES: Record<(typeof BUILTIN_SCHEMES)[number], string> = {
    mspy: 'zhong=vs chuang=id shi=ui xing=x; bin=bn lv=ly lve=lv nve=nv jue=jt hui=hv liu=lq ai=ol er=or',
    flypy: 'zhong=vs chuang=il shi=ui xing=xk bin=bb lv=lv lve=lt jue=jt hui=hv liu=lq hao=hc ai=ai ang=ah er=er',
    ziranma: 'zhong=vs chuang=id shi=ui xing=xy bin=bn lv=lv lve=lt jue=jt hui=hv liu=lq ai=ai ang=ah er=er',
    sogou: 'zhong=vs chuang=id shi=ui xing=x; bin=bn lv=ly lve=lt jue=jt hui=hv liu=lq ai=ol er=or',
    abc: 'zhong=as chuang=et shi=vi xing=xy bin=bc lv=lv lve=lm jue=jm hui=hm liu=lr zha=aa che=ee ai=ol er=or',
    ziguang: 'zhong=uh chuang=ag shi=ii xing=x; bin=by lv=lv lve=ln jue=jn hui=hn liu=lj zhu=uu ai=op er=oj',
    jiajia: 'zhong=vy chuang=uh shi=ii xing=xq bin=bl lv=lv lve=lx jue=jx hui=hv liu=ln ai=as en=er er=eq ou=op',
  };
  // 零声母各家不一样：微软、搜狗、智能 ABC、紫光是 o 加韵母的键，小鹤、自然码照全拼，拼音加加是首字母加韵母的键
  const ZEROS: typeof SAMPLES = {
    mspy: 'a=oa ai=ol an=oj ang=oh ao=ok e=oe ei=oz en=of eng=og er=or o=oo ou=ob',
    flypy: 'a=aa ai=ai an=an ang=ah ao=ao e=ee ei=ei en=en eng=eg er=er o=oo ou=ou',
    ziranma: 'a=aa ai=ai an=an ang=ah ao=ao e=ee ei=ei en=en eng=eg er=er o=oo ou=ou',
    sogou: 'a=oa ai=ol an=oj ang=oh ao=ok e=oe ei=oz en=of eng=og er=or o=oo ou=ob',
    abc: 'a=oa ai=ol an=oj ang=oh ao=ok e=oe ei=oq en=of eng=og er=or o=oo ou=ob',
    ziguang: 'a=oa ai=op an=or ang=os ao=oq e=oe ei=ok en=ow eng=ot er=oj o=oo ou=oz',
    jiajia: 'a=aa ai=as an=af ang=ag ao=ad e=ee ei=ew en=er eng=et er=eq o=oo ou=op',
  };
  for (const id of BUILTIN_SCHEMES) {
    test(`${builtinScheme(id).name}：每个音节正好一个编码，只有 lo 对应两个音节`, () => {
      const s = builtinScheme(id);
      assert.deepEqual(s.missing, []);
      const table = new PairTable(SYLLABLES, s);
      assert.equal(table.size, SYLLABLES.length - 1);
      for (const py of SYLLABLES) assert.equal(s.codes(py).length, 1, `${py}：${s.codes(py).join('、')}`);
      assert.deepEqual(s.shared, [['lo', ['lo', 'luo']]]);
      for (const pair of `${SAMPLES[id]} ${ZEROS[id]}`.split(' ')) {
        const [py, code] = pair.split('=') as [string, string];
        assert.equal(s.encode(py), code, py);
      }
      assert.equal(s.usesSemicolon, ['mspy', 'sogou', 'ziguang'].includes(id));
    });
  }

  test('没有把分号当编码的方案，分号永远不是音节的第二个键', () => {
    for (const c of 'abcdefghijklmnopqrstuvwxyz') assert.equal(builtinScheme('flypy').takesSemicolon(c), false);
  });
});

describe('读布局文件', () => {
  test('只写和默认不同的：单字母的声母、韵母就是它自己，零声母标识默认是 o', () => {
    const s = parseLayout('zh=V\nang=H');
    assert.equal(s.name, '自定义');
    assert.deepEqual(
      ['zhang', 'ba', 'bi', 'nv', 'a', 'ang'].map((x) => s.encode(x)),
      ['vh', 'ba', 'bi', 'nv', 'oa', 'oh'],
    );
    assert.ok(s.missing.includes('ai') && s.missing.includes('sha') && !s.missing.includes('zha'));
  });

  test('大小写、空白、注释、空行、分节标题、BOM 和 Windows 的换行都不要紧', () => {
    const s = parseLayout('\ufeff[方案]\r\n方案名称=我的\r\n\r\n# 注释\r\n  Zh = v \r\nANG=h\r\nü=y');
    assert.equal(s.name, '我的');
    assert.equal(s.encode('zhang'), 'vh');
    assert.equal(s.encode('lv'), 'ly');
  });

  test('一个声母、韵母可以有几个键，先写的是最常用的；[音节] 里的另外加上', () => {
    const s = parseLayout('ch=i\nch=u\nan=j\nan=f\nju=jv\nchi=vv');
    assert.deepEqual(s.codes('chan'), ['ij', 'if', 'uj', 'uf']);
    assert.deepEqual(s.codes('ju'), ['ju', 'jv']);
    assert.deepEqual(s.codes('chi'), ['ii', 'ui', 'vv']);
  });

  test('üe 只写了 ue 或 ve 时两个都用它；nue、jve 这样的写法也认', () => {
    assert.equal(parseLayout('ue=t').encode('nve'), 'nt');
    assert.equal(parseLayout('ve=t').encode('jue'), 'jt');
    assert.deepEqual(parseLayout('ue=t\nve=v').codes('nve'), ['nv']);
    const s = parseLayout('ue=t\nnue=nn\njv=jy');
    assert.deepEqual(s.codes('nve'), ['nt', 'nn']);
    assert.deepEqual(s.codes('ju'), ['ju', 'jy']);
  });

  test('零声母标识里的 *：单字母重复，两个字母照全拼，也能首字母加韵母的键', () => {
    const s = parseLayout('=O*\nang=H\nai=L\nen=R\ner=Q');
    assert.deepEqual(s.codes('a'), ['aa', 'oa']);
    assert.deepEqual(s.codes('ang'), ['ah', 'oh']);
    assert.deepEqual(s.codes('ai'), ['ai', 'al', 'ol']);
    // 照全拼的 er 和 en 的键撞了：以按键为准
    assert.deepEqual(s.codes('en'), ['en', 'er', 'or']);
    assert.deepEqual(s.codes('er'), ['eq', 'oq']);
    assert.deepEqual(parseLayout('=*\nang=H').codes('ang'), ['ah']);
  });

  test('零声母标识写成空的：没有标识，零声母全照 [音节] 里写的', () => {
    const s = parseLayout('=\nang=H\nang=ah\nai=ai');
    assert.deepEqual(s.codes('ang'), ['ah']);
    assert.deepEqual(s.codes('ai'), ['ai']);
    assert.ok(s.missing.includes('a'));
  });

  test('分号能当韵母的键；几个韵母放在一个键上时说得出哪些编码对应几个音节', () => {
    const s = parseLayout('ui=;\nin=b\ning=b');
    assert.equal(s.encode('hui'), 'h;');
    assert.ok(s.usesSemicolon && s.takesSemicolon('h') && !s.takesSemicolon('b'));
    assert.deepEqual(
      s.shared.find(([code]) => code === 'xb'),
      ['xb', ['xin', 'xing']],
    );
  });

  test('写错的那一行说得出是第几行、错在哪', () => {
    const cases: [string, RegExp][] = [
      ['[声母]\nzh V', /^布局第 2 行“zh V”：没有等号/],
      ['\n\nzz=V', /^布局第 3 行“zz=V”：“zz”不是声母也不是韵母/],
      ['ang=hhh', /第 1 行.*一个或两个键/],
      ['ang=', /第 1 行.*一个或两个键/],
      ['ang=1', /第 1 行.*只能用字母和分号/],
      ['ch=;', /第 1 行.*不能当声母/],
      ['=;', /第 1 行.*零声母标识/],
      ['zh=v\nxyz=ab', /第 2 行.*“xyz”不是一个音节/],
      ['ying=;y', /第 1 行.*分号只能当第二个键/],
      ['', /一个键位都没有/],
      ['方案名称=微软\n# 没了', /一个键位都没有/],
      ['#'.repeat(9000), /太长/],
    ];
    for (const [text, message] of cases) {
      assert.throws(
        () => parseLayout(text),
        (err) => err instanceof LayoutError && message.test(err.message),
        text.slice(0, 20),
      );
    }
  });
});
