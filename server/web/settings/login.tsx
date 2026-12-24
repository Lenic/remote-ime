// 登录框：密码就是 pnpm server 第一次启动时设的那个。

import type { SubmitEvent } from 'react';

import { useState } from 'react';

import { login, messageOf } from './api.ts';
import { ErrorText } from './fields.tsx';

export function LoginForm({ onDone }: { onDone: () => Promise<void> }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: SubmitEvent) {
    e.preventDefault(); // 不让浏览器按老办法提交表单、刷新页面
    setBusy(true);
    try {
      await login(password);
      await onDone();
    } catch (err) {
      setError(messageOf(err));
      setPassword('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="login" onSubmit={submit}>
      <h1>remote-ime 设置</h1>
      <label>
        服务端密码
        <input
          type="password"
          name="password"
          autoComplete="current-password"
          autoFocus
          required
          value={password}
          onChange={(e) => setPassword(e.currentTarget.value)}
        />
      </label>
      <button disabled={busy}>登录</button>
      <ErrorText text={error} />
      <p className="hint">
        和客户端连接用的是同一个密码。忘了的话，用 <code>pnpm server --set-password</code> 重设。
      </p>
    </form>
  );
}
