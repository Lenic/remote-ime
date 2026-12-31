// 登录框：密码就是 pnpm server 第一次启动时设的那个。

import type { SubmitEvent } from 'react';

import { useState } from 'react';

import { login, messageOf } from './api.ts';
import { Button } from './ui/button.tsx';
import { Card, CardContent, CardHeader, CardTitle } from './ui/card.tsx';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from './ui/field.tsx';
import { Input } from './ui/input.tsx';

interface LoginFormProps {
  title?: string;
  onDone: () => Promise<void>;
}

export function LoginForm({ title = 'remote-ime 设置', onDone }: LoginFormProps) {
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
    <Card className="mx-auto mt-[12vh] max-w-sm">
      <CardHeader>
        <CardTitle>
          <h1>{title}</h1>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit}>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="password">服务端密码</FieldLabel>
              <Input
                id="password"
                type="password"
                name="password"
                autoComplete="current-password"
                autoFocus
                required
                aria-invalid={!!error}
                value={password}
                onChange={(e) => setPassword(e.currentTarget.value)}
              />
              {error && <FieldError>{error}</FieldError>}
            </Field>
            <Button type="submit" disabled={busy}>
              登录
            </Button>
            <FieldDescription>
              和客户端连接用的是同一个密码。忘了的话，用 <code>pnpm server --set-password</code> 重设。
            </FieldDescription>
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  );
}
