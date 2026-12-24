// 每天把词库加密备份到自己的 Cloudflare R2，几台电脑的词库经过它合并：连接、看成功没有、从上面取回来。
// 密钥和口令只往服务端送，服务端从不发回来，所以这里显示不了已经存着的。

import { html, useEffect, useState } from '../vendor/preact-htm.js';

import * as api from './api.js';
import { NumberField, TextField, Toggle } from './fields.js';
import { Confirm, Replaced } from './transfer.js';

const GUIDE = 'https://github.com/Lenic/remote-ime/blob/main/docs/r2-setup.md';

const timeOf = (ms) => new Date(ms).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
const sizeOf = (bytes) =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** 连接用的几个框。已经连着时密钥和口令可以空着，沿用原来的。 */
function ConnectForm({ settings, limits, busy, onSubmit, onCancel }) {
  const [form, setForm] = useState({
    endpoint: settings?.endpoint ?? '',
    bucket: settings?.bucket ?? '',
    accessKeyId: '',
    secretAccessKey: '',
    passphrase: '',
  });
  const [shown, setShown] = useState(false);
  const keep = settings && '不改就空着';
  const field = (name, label, { hint, secret, placeholder } = {}) => html`
    <label>
      <span>${label}</span>
      ${hint && html`<span class="hint">${hint}</span>`}
      <input
        type=${secret && !shown ? 'password' : 'text'}
        name=${name}
        autocapitalize="off"
        autocomplete=${secret ? 'new-password' : 'off'}
        spellcheck=${false}
        placeholder=${placeholder ?? ''}
        value=${form[name]}
        onInput=${(e) => setForm({ ...form, [name]: e.currentTarget.value })}
      />
    </label>
  `;
  return html`
    <form class="connect" onSubmit=${(e) => {
      e.preventDefault();
      onSubmit(form);
    }}>
      ${field('endpoint', 'S3 地址', { hint: '建完令牌那一页最下面的地址，或者只填账户 ID', placeholder: 'https://….r2.cloudflarestorage.com' })}
      ${field('bucket', '存储桶的名字')}
      ${field('accessKeyId', 'Access Key ID', { placeholder: settings ? `${settings.key}，${keep}` : '' })}
      ${field('secretAccessKey', 'Secret Access Key', { secret: true, placeholder: keep })}
      ${field('passphrase', '加密口令', {
        secret: true,
        placeholder: keep,
        hint: `自己定，至少 ${limits.passphrase} 个字符，两台电脑填同一个。另外存一份：忘了口令，R2 上的备份就再也打不开`,
      })}
      <label class="check"><input type="checkbox" checked=${shown} onChange=${(e) => setShown(e.currentTarget.checked)} /> 显示密钥和口令</label>
      <p class="actions">
        <button disabled=${busy}>${busy ? '正在试…' : '连接并备份'}</button>
        ${onCancel && html`<button type="button" class="plain" disabled=${busy} onClick=${onCancel}>不改了</button>`}
      </p>
    </form>
  `;
}

/** 合并的情况，一句话。 */
function mergeState({ at, peers }) {
  if (!at) return '服务端启动后还没有合并过';
  const names = peers.map((p) => p || '一台不知道名字的电脑');
  return `${timeOf(at)}合并过，${names.length ? `现在算上了${names.map((n) => `“${n}”`).join('、')}` : '还没有别的电脑'}`;
}

/** R2 上每台电脑有哪几天的备份，选一份恢复。 */
function BackupList({ devices, busy, onPick }) {
  const [chosen, setChosen] = useState({}); // 每台电脑选中的日期，没选过就是最新的
  if (!devices.length) return html`<p>R2 上还没有备份。</p>`;
  return devices.map(({ device, backups }) => {
    const name = device.name ?? '名字打不开的电脑（口令和这台不同）';
    const date = backups.some((b) => b.date === chosen[device.id]) ? chosen[device.id] : backups[0].date;
    return html`
      <div class="row" role="group" aria-label=${name} key=${device.id}>
        <div class="about">
          <div class="label">${name}${device.mine && '（这台）'}</div>
          <div class="hint">${backups.length} 份，最近一份是 ${timeOf(backups[0].at)} 传的</div>
        </div>
        <div class="control">
          <select aria-label="哪天的备份" value=${date} onChange=${(e) => setChosen({ ...chosen, [device.id]: e.currentTarget.value })}>
            ${backups.map((b) => html`<option key=${b.date} value=${b.date}>${b.date}（${sizeOf(b.size)}）</option>`)}
          </select>
          <button class="plain" disabled=${busy} onClick=${() => onPick({ device: device.id, date }, name)}>恢复…</button>
        </div>
      </div>
    `;
  });
}

/** stamp 变了就重新取；reload：恢复以后整页重新取一遍。 */
export function CloudSection({ stamp, checkExpired, reload }) {
  const [cloud, setCloud] = useState(null); // GET /api/cloud 的结果
  const [editing, setEditing] = useState(false);
  const [mismatch, setMismatch] = useState(null); // 口令对不上时填的那一份，等你点确认
  const [leaving, setLeaving] = useState(false);
  const [devices, setDevices] = useState(null);
  const [asking, setAsking] = useState(null); // 选好了备份、等你点确认：{ which, name, exportedAt, file, now }
  const [done, setDone] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.loadCloud().then(setCloud, (err) => checkExpired(err) || setError(err.message));
  }, [stamp]);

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

  const backup = async () => {
    try {
      setCloud(await api.backupToCloud());
    } catch {
      setCloud(await api.loadCloud()); // 原因在 status 里，和自动备份失败时显示在同一个地方
    }
    setDevices((d) => d && null);
  };

  const sync = async () => {
    try {
      setCloud(await api.syncCloud());
      await reload(); // 用户词库那一栏跟着变
    } catch {
      setCloud(await api.loadCloud()); // 原因在 merge 里
    }
  };

  const connect = (input, force = false) =>
    run(async () => {
      setMismatch(null);
      let linked;
      try {
        linked = await api.connectCloud({ ...input, force });
      } catch (err) {
        if (err.body?.code === 'passphrase') setMismatch(input);
        throw err;
      }
      setCloud(linked);
      setEditing(false);
      await backup();
      if (linked.merge.on) await sync();
    });

  const disconnect = () =>
    run(async () => {
      setLeaving(false);
      setCloud(await api.disconnectCloud());
      setDevices(null);
      setAsking(null);
    });

  const pick = (which, name) => run(async () => setAsking({ which, name, ...(await api.checkRestore(which)) }));

  const restoreIt = () =>
    run(async () => {
      const result = await api.restore(asking.which);
      setAsking(null);
      await reload();
      setDone(result);
    });

  const change = (name) => async (value) => {
    try {
      setCloud(await api.changeCloud({ [name]: value }));
    } catch (err) {
      checkExpired(err);
      throw err;
    }
  };

  if (!cloud)
    return html`<section aria-label="备份到 R2"><h2>每天备份到 Cloudflare R2</h2>${error && html`<p class="error" role="alert">${error}</p>`}</section>`;
  const { device, settings, status, merge, limits, defaults } = cloud;
  return html`
    <section aria-label="备份到 R2">
      <h2>每天备份到 Cloudflare R2</h2>
      <p class="hint">
        把学到的词、应用的中英设置和这一页的配置加密后传到你自己的 R2，每天一份，换电脑、词库坏了都能取回来。
        几台电脑连同一个存储桶，学到的词会合在一起。不传密码和网站名单。${settings ? '最近 3 天里传成功过，本机就只留最近 3 份备份。' : html`怎么开通、密钥在哪里拿，见<a href=${GUIDE} target="_blank" rel="noreferrer">步骤</a>。`}
      </p>
      <${TextField}
        label="这台电脑的名字"
        hint="几台电脑的备份放在一起，靠它分清是哪台的"
        size="16"
        value=${device.name}
        initial=${device.name}
        onSave=${change('name')}
      />
      ${
        settings &&
        !editing &&
        html`
        <div class="row" role="group" aria-label="备份情况">
          <div class="about">
            <div class="label">${status.last ? `上次备份成功：${timeOf(status.last.at)}` : '还没有备份成功过'}</div>
            <div class="hint">存储桶 ${settings.bucket}，密钥 ${settings.key}</div>
            ${status.error && html`<div class="error" role="alert">${timeOf(status.error.at)}没有成功：${status.error.message}。每 10 分钟会再试一次。</div>`}
          </div>
          <div class="control"><button disabled=${busy} onClick=${() => run(backup)}>${busy || status.running ? '请稍等…' : '现在备份'}</button></div>
        </div>
        <${NumberField} label="R2 上留最近几份" hint="一天一份，只管这台电脑的" unit="份" size="3" value=${settings.keep} initial=${defaults.keep} limits=${limits.keep} onSave=${change('keep')} />
        <${Toggle}
          label="和别的电脑合并词库"
          hint=${html`
            次数加在一起；在一台上删掉的词，别的也删；导入、恢复备份时，几台一起换。关掉以后，已经合进来的词留着。
            ${merge.on && html`<br />${mergeState(merge)}。`}
            ${merge.error && html`<span class="error" role="alert">${timeOf(merge.error.at)}没有成功：${merge.error.message}。会自动再试。</span>`}
          `}
          value=${merge.on}
          initial=${merge.on}
          onSave=${async (on) => {
            await change('merge')(on);
            if (on) await sync();
          }}
          extra=${merge.on && html`<button class="plain" disabled=${busy} onClick=${() => run(sync)}>现在合并</button>`}
        />
        <p class="actions">
          ${
            leaving
              ? html`
              <span class="hint">会删掉这台电脑上存的密钥和口令，R2 上的备份不动。</span>
              <button disabled=${busy} onClick=${disconnect}>断开</button>
              <button class="plain" onClick=${() => setLeaving(false)}>不断开</button>
            `
              : html`
              <button class="plain" disabled=${busy} onClick=${() => run(async () => setDevices((await api.listCloudBackups()).devices))}>看 R2 上的备份</button>
              <button class="plain" disabled=${busy} onClick=${() => setEditing(true)}>改连接…</button>
              <button class="plain" disabled=${busy} onClick=${() => setLeaving(true)}>断开…</button>
            `
          }
        </p>
      `
      }
      ${
        !asking &&
        merge.replaced.map(
          (r) => html`
        <div class="row" role="group" aria-label="跟着换过" key=${r.at}>
          <div class="about">
            “${r.name || '另一台电脑'}”导入或恢复过备份，这台的词库在 ${timeOf(r.at)}跟着换了。
            <div class="hint">换之前的备份在 <code>${r.backup}</code>，过些天和每日备份一起清掉。</div>
          </div>
          <div class="control"><button class="plain" disabled=${busy} onClick=${() => pick({ undo: r.at })}>换回来…</button></div>
        </div>
      `,
        )
      }
      ${
        (!settings || editing) &&
        html`
        ${!settings && status.error && html`<p class="error" role="alert">${status.error.message}</p>`}
        <${ConnectForm} settings=${settings} limits=${limits} busy=${busy} onSubmit=${(form) => connect(form)} onCancel=${
          settings &&
          (() => {
            setEditing(false);
            setMismatch(null);
            setError('');
          })
        } />
      `
      }
      ${error && html`<p class="error" role="alert">${error}</p>`}
      ${
        mismatch &&
        html`
        <p class="actions">
          <span class="hint">用新口令的话，用旧口令传的那些备份就打不开了。</span>
          <button disabled=${busy} onClick=${() => connect(mismatch, true)}>还是用这个口令</button>
        </p>
      `
      }
      ${settings && devices && html`<${BackupList} devices=${devices} busy=${busy} onPick=${pick} />`}
      ${
        asking &&
        html`
        <${Confirm} label="确认恢复" tallies=${asking} act="备份并恢复" busy=${busy} onYes=${restoreIt} onNo=${() => setAsking(null)}>
          用${asking.which.undo ? '跟着换之前自动做' : `“${asking.name}”${asking.which.date} `}的备份换掉这台电脑现在的数据？${merge.on && '开着合并，别的电脑学到的词也会一起换掉。'}
        <//>
      `
      }
      ${done && html`<${Replaced} what="恢复" ...${done} />`}
    </section>
  `;
}
