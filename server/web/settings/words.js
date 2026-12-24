// 用户词库：学到了哪些词，删掉学错的，恢复用 M-S-d 删掉的系统词。
// 词可能有几万个，搜索、排序、分页都由服务端做，这里一次只拿一页。

import { html, useEffect, useState } from '../vendor/preact-htm.js';

import * as api from './api.js';

const PAGE_SIZE = 20;

/** 四类词：名字、说明、对选中的词做什么。 */
const KINDS = {
  made: {
    label: '自造词',
    about: '系统词库里没有、从你逐字选出来的字里记下的词。删掉就没了，以后再这样选出来还会记。',
    act: '删除',
    remove: api.forgetWords,
  },
  sys: {
    label: '系统词',
    about: '系统词库里有的词，记着你用过几次，用得多的排前面。忘掉以后照样打得出来，只是不再优先。',
    act: '忘掉',
    remove: api.forgetWords,
  },
  en: {
    label: '英文',
    about: '你打过的英文词。英文词表里有的，删掉只是忘掉次数，照样出现在候选里。',
    act: '删除',
    remove: api.forgetWords,
  },
  hidden: {
    label: '删掉的',
    about: '你打字时从系统词库里删掉的词，不再出现在候选里。恢复以后和没删过一样，次数从头记。',
    act: '恢复',
    remove: api.restoreWords,
  },
};

const keyOf = (w) => `${w.pinyin}\t${w.text}`;
const pinyinOf = (w) => (w.pinyin === '@en' ? '' : w.pinyin.replace(/v/g, 'ü'));
const dateOf = (seconds) => new Date(seconds * 1000).toLocaleDateString('zh-CN');

/** stamp 变了就重新取：页面从别处切回来、导入了别的数据。 */
export function WordsSection({ stamp, checkExpired }) {
  const [view, setView] = useState({ kind: 'made', q: '', sort: 'last', page: 0 });
  const [draft, setDraft] = useState(''); // 搜索框里的字，停一下才真的去搜
  const [data, setData] = useState(null); // { counts, words }，加上取的是哪一类 kind
  const [picked, setPicked] = useState(new Set());
  const [changes, setChanges] = useState(0); // 在这里删过几次
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  /** 换一类、换一页、换个搜索词：选中的都不算了，免得删掉看不见的词。 */
  function go(patch) {
    setView((v) => ({ ...v, page: 0, ...patch }));
    setPicked(new Set());
    setNote('');
  }

  function fail(err) {
    if (!checkExpired(err)) setError(err.message);
  }

  useEffect(() => {
    if (draft === view.q) return;
    const timer = setTimeout(() => go({ q: draft }), 200);
    return () => clearTimeout(timer);
  }, [draft]);

  useEffect(() => {
    let stale = false; // 又换了一次条件：先发的请求后回来，不能盖掉新的
    api.loadWords({ ...view, offset: view.page * PAGE_SIZE, limit: PAGE_SIZE }).then(
      (got) => {
        if (stale) return;
        const last = Math.max(0, Math.ceil(got.counts[view.kind] / PAGE_SIZE) - 1);
        if (view.page > last) return setView({ ...view, page: last }); // 最后一页删空了
        setData({ ...got, kind: view.kind });
        setError('');
      },
      (err) => stale || fail(err),
    );
    return () => {
      stale = true;
    };
  }, [view, changes, stamp]);

  const kind = KINDS[view.kind];
  const words = data?.kind === view.kind ? data.words : []; // 刚换了一类、还没取到时先空着
  const chosen = words.filter((w) => picked.has(keyOf(w)));
  const total = data?.counts[view.kind] ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  function flip(w) {
    const next = new Set(picked);
    if (!next.delete(keyOf(w))) next.add(keyOf(w));
    setPicked(next);
  }

  async function removeChosen() {
    setBusy(true);
    try {
      const { count } = await kind.remove(chosen);
      setPicked(new Set());
      setNote(`${kind.act}了 ${count} 个`);
      setError('');
      setChanges((n) => n + 1);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  return html`
    <section aria-label="用户词库">
      <h2>用户词库</h2>
      <div class="bar">
        <div class="choice">
          ${Object.entries(KINDS).map(
            ([k, { label }]) => html`
            <button key=${k} aria-pressed=${k === view.kind} onClick=${() => go({ kind: k })}>${label} ${data?.counts[k]}</button>
          `,
          )}
        </div>
        <input
          type="search"
          aria-label="搜索用户词库"
          placeholder="搜汉字、全拼或声母"
          autocapitalize="off"
          autocomplete="off"
          spellcheck=${false}
          value=${draft}
          onInput=${(e) => setDraft(e.currentTarget.value)}
        />
      </div>
      <p class="hint">${kind.about}${view.kind !== 'hidden' && '含这个词的搭配也一起忘掉。'}</p>
      ${error && html`<p class="error" role="alert">${error}</p>`}
      ${data && !total && html`<p>${view.q ? '没有搜到。' : '这里还没有词。'}</p>`}
      ${
        total > 0 &&
        html`
        <div class="bar">
          <label class="check">
            <input
              type="checkbox"
              checked=${words.length > 0 && chosen.length === words.length}
              onChange=${(e) => setPicked(new Set(e.currentTarget.checked ? words.map(keyOf) : []))}
            />
            选中这一页
          </label>
          ${
            view.kind !== 'hidden' &&
            html`
            <select aria-label="排序" value=${view.sort} onChange=${(e) => go({ sort: e.currentTarget.value })}>
              <option value="last">最近用的在前</option>
              <option value="count">次数多的在前</option>
            </select>
          `
          }
        </div>
        <ul class="words">
          ${words.map(
            (w) => html`
            <li key=${keyOf(w)}>
              <label class="check">
                <input type="checkbox" checked=${picked.has(keyOf(w))} onChange=${() => flip(w)} />
                <span class="word">${w.text}</span>
                <span class="hint">${pinyinOf(w)}</span>
                ${w.count !== undefined && html`<span class="hint when">${w.count} 次 · ${dateOf(w.last)}</span>`}
              </label>
            </li>
          `,
          )}
        </ul>
      `
      }
      ${
        (total > 0 || note) &&
        html`
        <div class="bar">
          <span>
            <button disabled=${!chosen.length || busy} onClick=${removeChosen}>${kind.act}选中的 ${chosen.length} 个</button>
            ${' '}<span class="saved" role="status">${note}</span>
          </span>
          ${
            pages > 1 &&
            html`
            <span class="pages">
              <button class="plain" disabled=${view.page === 0} onClick=${() => go({ page: view.page - 1 })}>上一页</button>
              ${' '}${view.page + 1} / ${pages}${' '}
              <button class="plain" disabled=${view.page + 1 >= pages} onClick=${() => go({ page: view.page + 1 })}>下一页</button>
            </span>
          `
          }
        </div>
      `
      }
    </section>
  `;
}
