// 设置页的入口：没登录显示登录框，登录了显示配置。

import { html, render, useEffect, useState } from '../vendor/preact-htm.js';
import { loadConfig, logout, saveConfig } from './api.js';
import { ConfigPage } from './config.js';
import { LoginForm } from './login.js';

function App() {
  // data 是 GET /api/config 的结果：{ config, defaults, limits, server }，没登录或还没取到时是 null
  const [data, setData] = useState(null);
  const [needLogin, setNeedLogin] = useState(false);
  const [error, setError] = useState('');

  /** 任何一个请求都可能发现登录过期了：过期就回到登录框，别的错误交给调用的地方处理。 */
  function checkExpired(err) {
    if (err.status !== 401) return false;
    setData(null);
    setNeedLogin(true);
    return true;
  }

  async function load() {
    try {
      setData(await loadConfig());
      setNeedLogin(false);
      setError('');
    } catch (err) {
      if (!checkExpired(err)) setError(err.message);
    }
  }

  /** 存几项配置。出错时往外抛，由那一项自己把原因显示在旁边。 */
  async function save(patch) {
    try {
      const { config } = await saveConfig(patch);
      setData((d) => d && { ...d, config });
      setError('');
    } catch (err) {
      checkExpired(err);
      throw err;
    }
  }

  async function leave() {
    try {
      await logout();
      setData(null);
      setNeedLogin(true);
    } catch (err) {
      if (!checkExpired(err)) setError(err.message);
    }
  }

  // 打开时取一次；从别的标签页、别的程序切回来时再取一次，免得显示的是旧的
  useEffect(() => {
    load();
    const onVisible = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  if (needLogin) return html`<${LoginForm} onDone=${load} />`;
  return html`
    <header>
      <h1>remote-ime 设置</h1>
      ${data && html`<button class="plain" onClick=${leave}>退出登录</button>`}
    </header>
    ${error && html`<p class="error" role="alert">${error} <button class="plain" onClick=${load}>重试</button></p>`}
    ${data && html`<${ConfigPage} ...${data} save=${save} />`}
  `;
}

render(html`<${App} />`, document.body);
