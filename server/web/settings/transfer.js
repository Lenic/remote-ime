// 导出和导入：把词库、应用的设置和配置存成一个 JSON 文件，或者用这样一个文件整个换掉现在的。

import { html, useRef, useState } from '../vendor/preact-htm.js';
import * as api from './api.js';

/** 导入前的对照表：[服务端回的名字, 显示的名字]。 */
const PARTS = [
  ['words', '学到的词'],
  ['pairs', '词的搭配'],
  ['hidden', '删掉的系统词'],
  ['apps', '应用的中英设置'],
  ['sites', '网站的中英设置'],
  ['config', '改过的配置'],
];

/** 让浏览器把一段文字存成文件。 */
function saveFile(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000); // 马上收回的话，有的浏览器还没来得及存
}

/** 本地的日期 2026-12-23。 */
function today() {
  const d = new Date();
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
}

const cell = (tally, part) => (part === 'words' ? `${tally.words}（自造 ${tally.made}）` : tally[part]);

/** reload：导入以后整页重新取一遍。 */
export function TransferSection({ checkExpired, reload }) {
  const [sites, setSites] = useState(false);
  const [asking, setAsking] = useState(null); // 选好了文件、等你点确认：{ name, text, exportedAt, file, now }
  const [done, setDone] = useState(null); // 导入完了：{ backup, ignored }
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const picker = useRef(null);

  /** 一次只做一件事；出错时写在下面。 */
  async function run(work) {
    setBusy(true);
    setError('');
    setDone(null);
    try {
      await work();
    } catch (err) {
      if (!checkExpired(err)) setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const exportAll = () => run(async () => saveFile(`remote-ime-${today()}.json`, JSON.stringify(await api.exportData(sites))));

  const choose = (input) => run(async () => {
    const [chosen] = input.files;
    if (!chosen) return;
    setAsking(null);
    const text = await chosen.text();
    input.value = ''; // 再选同一个文件也要有反应
    setAsking({ name: chosen.name, text, ...(await api.checkImport(text)) });
  });

  const importAll = () => run(async () => {
    const result = await api.importData(asking.text);
    setAsking(null);
    await reload();
    setDone(result);
  });

  return html`
    <section aria-label="导出和导入">
      <h2>导出和导入</h2>
      <p class="hint">
        导出的文件里有用户词库、应用的中英设置和这一页的配置，没有密码。里面看得出你常打哪些词，别随便发给别人。
        导入是整个换掉，不是合并；换之前会自动备份一份。
      </p>
      <div class="bar">
        <label class="check">
          <input type="checkbox" checked=${sites} onChange=${(e) => setSites(e.currentTarget.checked)} />
          <span>连网站的中英设置一起导出 <span class="hint">看得出你去过哪些网站</span></span>
        </label>
        <span>
          <button disabled=${busy} onClick=${exportAll}>导出</button>
          ${' '}<button class="plain" disabled=${busy} onClick=${() => picker.current.click()}>导入…</button>
          <input ref=${picker} type="file" accept=".json,application/json" aria-label="要导入的文件" hidden onChange=${(e) => choose(e.currentTarget)} />
        </span>
      </div>
      ${error && html`<p class="error" role="alert">${error}</p>`}
      ${asking && html`
        <div class="confirm" role="group" aria-label="确认导入">
          <p>用“${asking.name}”换掉现在的数据？${asking.exportedAt && `它是 ${new Date(asking.exportedAt).toLocaleString('zh-CN')} 导出的。`}</p>
          <table>
            <thead><tr><th></th><th>现在</th><th>换成</th></tr></thead>
            <tbody>
              ${PARTS.map(([part, label]) => html`
                <tr key=${part}>
                  <th scope="row">${label}</th>
                  <td>${cell(asking.now, part)}</td>
                  <td>${asking.file[part] === null ? '文件里没有，不变' : cell(asking.file, part)}</td>
                </tr>
              `)}
            </tbody>
          </table>
          <p class="actions">
            <button disabled=${busy} onClick=${importAll}>备份并导入</button>
            <button class="plain" disabled=${busy} onClick=${() => setAsking(null)}>不导入了</button>
          </p>
        </div>
      `}
      ${done && html`
        <p role="status">
          导入好了。原来的数据备份在 <code>${done.backup}</code>，和每日备份一样留 30 天。
          ${done.ignored.length > 0 && `有 ${done.ignored.length} 项配置这个版本用不上，跳过了：${done.ignored.join('、')}。`}
        </p>
      `}
    </section>
  `;
}
