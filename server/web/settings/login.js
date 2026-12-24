// 登录框：密码就是 pnpm server 第一次启动时设的那个。

import { html, useState } from '../vendor/preact-htm.js';

import { login } from './api.js';

export function LoginForm({ onDone }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault(); // 不让浏览器按老办法提交表单、刷新页面
    setBusy(true);
    try {
      await login(password);
      await onDone();
    } catch (err) {
      setError(err.message);
      setPassword('');
    } finally {
      setBusy(false);
    }
  }

  return html`
    <form class="login" onSubmit=${submit}>
      <h1>remote-ime 设置</h1>
      <label>
        服务端密码
        <input
          type="password"
          name="password"
          autocomplete="current-password"
          autofocus
          required
          value=${password}
          onInput=${(e) => setPassword(e.currentTarget.value)}
        />
      </label>
      <button disabled=${busy}>登录</button>
      ${error && html`<p class="error" role="alert">${error}</p>`}
      <p class="hint">和客户端连接用的是同一个密码。忘了的话，用 <code>pnpm server --set-password</code> 重设。</p>
    </form>
  `;
}
