// 英文候选（docs/requirements.md 第 8 节“英文候选”，docs/architecture.md 4.5）。

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { Segment } from '../../src/segment/index.ts';

import { cands, make, type, view } from './fixtures.ts';

const en = (text = '', opts = {}) => {
  const h = make({ lang: 'en' }, opts);
  type(h.seg, text);
  return h;
};
const bar = (seg: Segment) => seg.state().candidates;

describe('中文候选和英文候选之间切换', () => {
  /** “GitL|喜”：左边是英文、右边是汉字，这时出中文候选（喜有 6 个同音字，两页）。 */
  const between = () => {
    const { seg } = en('GitL');
    seg.op({ op: 'toggleLang' });
    type(seg, 'xi');
    seg.op({ op: 'left' });
    assert.equal(view(seg), 'GitL|喜');
    assert.equal(bar(seg)!.pages, 2);
    return seg;
  };
  const toEnglish = (seg: Segment) => {
    seg.op({ op: 'toggleLang' }); // 有大写字母，不转换，只切到中文
    seg.op({ op: 'toggleLang' });
    return bar(seg)!;
  };

  it('中文候选翻到第二页再切成英文：从第一页开始，不出错', () => {
    const seg = between();
    seg.op({ op: 'pageNext' });
    const b = toEnglish(seg);
    assert.deepEqual(
      b.items.map((i) => i.text),
      ['GitLab'],
    );
    assert.equal(b.page, 0);
  });

  it('中文候选里移动过的高亮不带到英文候选：空格还是空格', () => {
    const seg = between();
    seg.op({ op: 'candPrev' });
    seg.op({ op: 'candNext' });
    seg.op({ op: 'candPrev' });
    assert.equal(toEnglish(seg).highlight, -1);
    seg.key(' ');
    assert.equal(view(seg), 'GitL |喜');
  });
});

describe('英文候选什么时候出', () => {
  it('打到两个字母才出，默认没有高亮，打的原样不在里面', () => {
    const { seg } = en('w');
    assert.equal(bar(seg), null);
    type(seg, 'i');
    assert.deepEqual(cands(seg), ['window', 'win', 'Windows', 'wind', 'winter']);
    type(seg, 'n');
    assert.deepEqual(cands(seg), ['window', 'Windows', 'wind', 'winter', 'wine']);
    assert.equal(bar(seg)!.highlight, -1);
    assert.equal(bar(seg)!.dismiss, true);
    assert.equal(bar(seg)!.pages, 2);
    assert.equal(bar(seg)!.items[0]!.kind, 'en');
  });

  it('不分大小写，候选用词表里的大小写；打了大写时大小写对得上的排前面', () => {
    assert.deepEqual(cands(en('git').seg), ['GitHub', 'GitLab', 'GitHub Actions']);
    assert.deepEqual(cands(en('Win').seg), ['Windows', 'window', 'win', 'wind', 'winter']);
  });

  it('打的词只差大小写的排最前面', () => {
    assert.deepEqual(cands(en('mpa').seg), ['MPa']);
    assert.deepEqual(cands(en('ai').seg), ['AI', 'air']);
  });

  it('前面的词一起当前缀，配上的多个词的候选排前面', () => {
    const { seg } = en('claude c');
    assert.deepEqual(cands(seg), ['Claude Code']);
    type(seg, 'o');
    assert.deepEqual(cands(seg), ['Claude Code', 'cold', 'code']);
    seg.op({ op: 'pick', index: 1 });
    assert.equal(view(seg), 'Claude Code|');
    const two = en('claude co').seg;
    two.op({ op: 'pick', index: 3 });
    assert.equal(view(two), 'claude code|');
  });

  it('跳过开头的括号、引号；中间有符号时最后那截也查', () => {
    const { seg } = en('(win');
    seg.key('1');
    assert.equal(view(seg), '(window|');
    const log = en('console.lo').seg;
    assert.deepEqual(cands(log), ['log', 'logic', 'login']);
    log.key('1');
    assert.equal(view(log), 'console.log|');
    assert.deepEqual(cands(en('node.j').seg), ['Node.js']);
  });

  it('空格、符号、数字后面和一个词中间都不出', () => {
    assert.equal(bar(en('win ').seg), null);
    assert.equal(bar(en('-- g').seg), null, '前面只有符号，不算两个词');
    assert.equal(bar(en('node.').seg), null);
    const { seg } = en('window');
    seg.op({ op: 'left' });
    seg.op({ op: 'left' });
    assert.equal(bar(seg), null);
    type(seg, 'n');
    assert.equal(bar(seg), null, '光标右边还是字母');
  });

  it('移动光标就收起，再打字母又出', () => {
    const { seg } = en('wi');
    seg.op({ op: 'left' });
    seg.op({ op: 'end' });
    assert.equal(bar(seg), null);
    type(seg, 'n');
    assert.ok(bar(seg));
  });

  it('中文中间切英文打：出英文候选，切回中文按中文的出', () => {
    const { seg } = make();
    type(seg, 'nihk');
    seg.op({ op: 'left' });
    assert.equal(bar(seg)!.dismiss, undefined);
    assert.equal(bar(seg)!.highlight, 0, '中文候选照旧默认高亮第一个');
    seg.op({ op: 'toggleLang' });
    type(seg, 'win');
    assert.equal(cands(seg)![0], 'window');
    seg.key('1');
    assert.equal(view(seg), '你window|好');
  });

  it('词表里的整句不出；关掉以后都不出', () => {
    assert.deepEqual(cands(en('ye').seg), ['yes']);
    assert.equal(bar(en('yes, i').seg), null);
    const { seg } = en('win', { englishCandidates: false });
    assert.equal(bar(seg), null);
    type(seg, '3');
    assert.equal(view(seg), 'win3|');
  });
});

describe('英文候选的高亮、空格和回车', () => {
  it('没有高亮时空格就是空格：能打只是候选前缀的词', () => {
    const { seg } = en('the');
    assert.deepEqual(cands(seg), ['there']);
    type(seg, ' ');
    assert.equal(view(seg), 'the |');
    assert.deepEqual(seg.key(' '), {
      type: 'committed',
      text: 'the',
      units: 'the'.split('').map((text) => ({ kind: 'en', text })),
    });
  });

  it('C-f 从第一个开始高亮，空格选中，不加空格，候选收起；再按空格是空格', () => {
    const { seg } = en('git');
    seg.op({ op: 'candNext' });
    assert.equal(bar(seg)!.highlight, 0);
    seg.op({ op: 'candNext' });
    assert.equal(bar(seg)!.highlight, 1);
    seg.key(' ');
    assert.equal(view(seg), 'GitLab|');
    assert.equal(bar(seg), null);
    seg.key(' ');
    assert.equal(view(seg), 'GitLab |');
  });

  it('在第一个上按 C-b、按 C-g 都回到没有高亮；没有高亮时按 C-b 不动', () => {
    for (const op of ['candPrev', 'undoLock'] as const) {
      const { seg } = en('git');
      seg.op({ op: 'candNext' });
      seg.op({ op });
      assert.equal(bar(seg)!.highlight, -1);
    }
    const { seg } = en('git');
    seg.op({ op: 'candPrev' });
    assert.equal(bar(seg)!.highlight, -1);
  });

  it('翻页不会带出高亮；高亮走到页边照样翻页', () => {
    const { seg } = en('win');
    seg.op({ op: 'pageNext' });
    assert.deepEqual([bar(seg)!.page, bar(seg)!.highlight], [1, -1]);
    seg.op({ op: 'candPrev' });
    assert.deepEqual([bar(seg)!.page, bar(seg)!.highlight], [0, 4]);
    seg.op({ op: 'candNext' });
    assert.deepEqual([bar(seg)!.page, bar(seg)!.highlight], [1, 0]);
    seg.op({ op: 'pagePrev' });
    assert.deepEqual([bar(seg)!.page, bar(seg)!.highlight], [0, 0]);
  });

  it('接着打字高亮就没了；有高亮时回车按打的原样上屏', () => {
    const { seg } = en('wi');
    seg.op({ op: 'candNext' });
    type(seg, 'n');
    assert.equal(bar(seg)!.highlight, -1);
    seg.op({ op: 'candNext' });
    const r = seg.op({ op: 'commit' });
    assert.equal(r.type === 'committed' && r.text, 'win');
  });
});

describe('英文候选和数字', () => {
  it('数字选候选；没有这么多个时照常输入', () => {
    const { seg } = en('git');
    seg.key('2');
    assert.equal(view(seg), 'GitLab|');
    const more = en('git').seg;
    more.key('4');
    assert.equal(view(more), 'git4|');
    const zero = en('git').seg;
    zero.key('0');
    assert.equal(view(zero), 'git0|');
  });

  it('C-g 收起以后数字照常输入，打完这个词才再出', () => {
    const { seg } = en('mp');
    seg.op({ op: 'undoLock' });
    assert.equal(bar(seg), null);
    type(seg, '3');
    assert.equal(view(seg), 'mp3|');
    seg.op({ op: 'deleteLeft' });
    assert.equal(bar(seg), null, '删回 mp 还是收着');
    type(seg, '4 wi');
    assert.equal(view(seg), 'mp4 wi|');
    assert.ok(bar(seg));
  });

  it('候选条还没显示时（unseen）：数字照打，C-g 收着不出、直接撤上一次选的', () => {
    const { seg } = en('mp');
    seg.key('3', true);
    assert.equal(view(seg), 'mp3|');
    const git = en('git').seg;
    git.key('1');
    type(git, ' gi');
    git.op({ op: 'undoLock' }, true);
    assert.equal(view(git), 'git| gi', '光标回到选的地方，和收起以后再按一样');
    assert.equal(bar(git), null);
  });

  it('按错数字选了候选：C-g 换回打的字母，接着打数字', () => {
    const { seg } = en('see mp');
    seg.key('3');
    assert.equal(view(seg), 'see MPa|');
    seg.op({ op: 'undoLock' });
    assert.equal(view(seg), 'see mp|');
    assert.equal(bar(seg), null);
    seg.key('3');
    assert.equal(view(seg), 'see mp3|');
  });

  it('选完接着打字或删字，候选再出', () => {
    const { seg } = en('git');
    seg.key('1');
    assert.equal(view(seg), 'GitHub|');
    seg.op({ op: 'deleteLeft' });
    assert.deepEqual(cands(seg), ['GitHub', 'GitHub Actions']);
    seg.key('2');
    assert.equal(view(seg), 'GitHub Actions|');
  });

  it('C-g 按先后撤：中文锁定和英文候选混着也对；改过的词跳过', () => {
    const { seg } = make();
    type(seg, 'nihk');
    seg.op({ op: 'left' });
    seg.key('1'); // 锁定“好”：整段是一个词“你好”，词的边界不变，整个词锁住
    seg.op({ op: 'toggleLang' });
    type(seg, 'git1');
    assert.equal(view(seg), '[你好]GitHub|');
    seg.op({ op: 'undoLock' });
    assert.equal(view(seg), '[你好]git|');
    seg.op({ op: 'undoLock' });
    assert.equal(view(seg), '你|好git');

    const edited = en('git1').seg;
    edited.op({ op: 'deleteLeft' });
    edited.op({ op: 'undoLock' }); // 收起候选
    edited.op({ op: 'undoLock' }); // 选的词已经改过，没有可撤的
    assert.equal(view(edited), 'GitHu|');
  });

  it('开着候选重连：段还在，候选等下一个字母再出，数字照常输入', () => {
    const h = en('git');
    const s = h.seg.state();
    const seg = Segment.resume(h.deps, { lang: s.lang, cursor: s.cursor, units: s.units });
    assert.equal(bar(seg), null);
    seg.key('2');
    assert.equal(view(seg), 'git2|');
  });

  it('在段中间打英文时重连：不变成中文候选，接着打字英文候选再出', () => {
    const h = make();
    type(h.seg, 'xihr');
    h.seg.op({ op: 'start' });
    h.seg.op({ op: 'toggleLang' });
    type(h.seg, 'gi');
    const s = h.seg.state();
    assert.equal(s.typingEn, true);
    const back = (typingEn: boolean) =>
      Segment.resume(h.deps, {
        lang: s.lang,
        cursor: s.cursor,
        units: s.units,
        ...(typingEn ? { typingEn: true as const } : {}),
      });
    const seg = back(true);
    assert.equal(bar(seg), null);
    seg.key('t');
    assert.deepEqual(cands(seg), ['GitHub', 'GitLab', 'GitHub Actions']);
    // 只是把光标移到那里：照旧出中文候选
    const moved = back(false);
    assert.equal(bar(moved)!.dismiss, undefined);
    assert.equal(moved.state().typingEn, undefined);
  });
});

describe('英文词的学习', () => {
  const learn = (h: ReturnType<typeof make>, text: string, english = true) => {
    const seg = new Segment(h.deps, { lang: 'en' });
    type(seg, text);
    const r = seg.op({ op: 'commit' });
    if (r.type !== 'committed') throw new Error(r.type);
    return h.learner.learn(r.units, true, english);
  };
  const words = (h: ReturnType<typeof make>) =>
    h.store.snapshot().words.map((w) => `${w.text}×${w.count}${w.made ? '造' : ''}`);

  it('裸域名、文件名、版本号、哈希不记；Node.js 这样的名字照记', () => {
    const h = make();
    learn(h, 'www.example.org example.com sub.domain.co.jp file.tar.gz v1.2.3 a1b2c3d');
    assert.deepEqual(words(h), []);
    learn(h, 'Deno.js README.md ASP.NET U.S.A.');
    assert.deepEqual(words(h).sort(), ['ASP.NET×1造', 'Deno.js×1造', 'README.md×1造', 'U.S.A×1造']);
  });

  it('词表里没有的记成自造词，保留大小写，下次就出', () => {
    const h = make();
    learn(h, 'kubectl, (iTerm2) UTF8!');
    assert.deepEqual(words(h).sort(), ['UTF8×1造', 'iTerm2×1造', 'kubectl×1造']);
    const seg = new Segment(h.deps, { lang: 'en' });
    type(seg, 'utf');
    assert.deepEqual(cands(seg), ['UTF8']);
  });

  it('常打的排前面', () => {
    const h = make();
    for (let i = 0; i < 3; i++) learn(h, 'winner');
    const seg = new Segment(h.deps, { lang: 'en' });
    type(seg, 'win');
    assert.equal(cands(seg)![0], 'winner');
  });

  it('句首大写的算到小写的词上；词表里本来就大写的不变', () => {
    const h = make();
    learn(h, 'There Windows Claude Kubectl kubectl Kubectl');
    assert.deepEqual(words(h).sort(), ['Claude×1', 'Kubectl×2造', 'Windows×1', 'kubectl×1造', 'there×1']);
  });

  it('纯数字、单个字母、网址、路径、邮箱、很长的串、编号不记', () => {
    const h = make();
    learn(h, `2026 a 3.14 https://a.bc/de src/main.ts me@a.com ${'x'.repeat(31)} id20261222 10:30 -- c++`);
    assert.deepEqual(words(h), ['c++×1造']);
  });

  it('关掉英文候选时不学英文', () => {
    const h = make();
    learn(h, 'kubectl', false);
    assert.deepEqual(words(h), []);
  });

  it('上屏后退格撤回：删到一半的词不学，前面的词还算', () => {
    const h = make();
    const r = learn(h, 'winner kubectl');
    h.learner.undo(r, 2);
    assert.deepEqual(words(h), ['winner×1']);
    h.learner.undo(r, 8);
    assert.deepEqual(words(h), ['winner×1']);
    h.learner.undo(r, 9);
    assert.deepEqual(words(h), []);
    const comma = learn(h, 'winner,');
    h.learner.undo(comma, 1);
    assert.deepEqual(words(h), ['winner×1'], '只删了逗号');
  });

  it('M-S-d 删高亮的候选：自造词真删，词表里的隐藏；没有高亮不起作用', () => {
    const h = make();
    learn(h, 'gitt');
    const seg = new Segment(h.deps, { lang: 'en' });
    type(seg, 'git');
    assert.deepEqual(cands(seg)![0], 'gitt');
    seg.op({ op: 'deleteWord' });
    assert.equal(cands(seg)![0], 'gitt');
    seg.op({ op: 'candNext' });
    seg.op({ op: 'deleteWord' });
    assert.deepEqual(cands(seg), ['GitHub', 'GitLab', 'GitHub Actions']);
    assert.equal(bar(seg)!.highlight, -1);
    assert.deepEqual(h.store.snapshot(), { words: [], pairs: [], hidden: [] });
    seg.op({ op: 'candNext' });
    seg.op({ op: 'deleteWord' });
    assert.deepEqual(cands(seg), ['GitLab', 'GitHub Actions']);
    learn(h, 'GitHub');
    assert.deepEqual(cands(seg), ['GitLab', 'GitHub Actions'], '删掉的不会因为又打了一次就回来');
  });

  it('删掉词表里的词以后，句首大写的也不学回来', () => {
    const h = make();
    h.learner.english.remove('window');
    learn(h, 'Window window');
    assert.deepEqual(words(h), []);
  });

  it('正在打英文、候选没开着时 M-S-d 不起作用，不会删旁边的中文词；移开光标以后照旧删', () => {
    const h = make();
    const { seg } = h;
    type(seg, 'woxihr');
    seg.op({ op: 'wordLeft' });
    seg.key('1'); // 锁定“喜欢”，左边打了英文也还是一个词
    seg.op({ op: 'wordLeft' });
    assert.equal(view(seg), '我·|[喜欢]');
    seg.op({ op: 'toggleLang' });
    type(seg, 'git1'); // 刚选完一个候选
    seg.op({ op: 'deleteWord' });
    type(seg, ' mp');
    seg.op({ op: 'undoLock' }); // 收起候选
    seg.op({ op: 'deleteWord' });
    assert.equal(view(seg), '我GitHub mp|[喜欢]');
    assert.equal(h.deleted.length, 0);
    seg.op({ op: 'right' });
    seg.op({ op: 'deleteWord' });
    assert.deepEqual(
      h.deleted.map((d) => d.text),
      ['喜欢'],
    );
  });
});

describe('从应用里收进来的英文（seg.start 的 text，Emacs 没有段时的 M-j）', () => {
  const convert = (text: string, context = '') => {
    const { seg } = make({ lang: 'en', text, context });
    seg.op({ op: 'toggleLang' });
    return seg;
  };

  it('字母和一个英文标点一起转，再按一次还原，留在中文', () => {
    const seg = convert(',nihk');
    assert.equal(view(seg), '，你好|');
    assert.equal(seg.state().lang, 'zh');
    seg.op({ op: 'toggleLang' });
    assert.equal(view(seg), ',nihk|');
    assert.equal(seg.state().lang, 'zh');
    type(seg, 'wo');
    assert.equal(view(seg), ',nihk我|');
  });

  it('只有标点也转，句号不提交', () => {
    assert.equal(view(convert(',')), '，|');
    assert.equal(view(convert('.')), '。|');
  });

  it('右引号看段前面同一行里的左引号', () => {
    assert.equal(view(convert('"', '“你好')), '”|');
    assert.equal(view(convert('"', '“\n你好')), '“|');
  });

  it('刚收进来时不出候选；到段首接着打是中文', () => {
    const { seg } = make({ lang: 'en', text: 'git' });
    assert.equal(bar(seg), null);
    const zh = convert('nihk');
    zh.op({ op: 'start' });
    assert.equal(zh.state().lang, 'zh');
  });
});
