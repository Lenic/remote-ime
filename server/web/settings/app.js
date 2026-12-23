// 设置页的入口：没登录显示登录框，登录了显示配置。

import { html, render, useEffect, useState } from '../vendor/preact-htm.js';
import * as api from './api.js';
import { arrange } from './apps.js';
import { ConfigPage } from './config.js';
import { LoginForm } from './login.js';

function App() {
  // data 是 GET /api/config、/api/apps、/api/sites 的结果合在一起：
  // { config, defaults, limits, server, apps, terminals, sites }，
  // 没登录或还没取到时是 null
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
      const [config, { apps, terminals }, { sites }] = await Promise.all([api.loadConfig(), api.loadApps(), api.loadSites()]);
      setData({ ...config, terminals, apps: arrange(apps), sites });
      setNeedLogin(false);
      setError('');
    } catch (err) {
      // 页面要的接口服务端没有：页面是新的，服务端还是更新前启动的
      if (err.status === 404) setError('服务端还是旧的，重启 pnpm server 再试');
      else if (!checkExpired(err)) setError(err.message);
    }
  }

  /** 存几项配置。出错时往外抛，由那一项自己把原因显示在旁边。 */
  async function save(patch) {
    try {
      const { config } = await api.saveConfig(patch);
      setData((d) => d && { ...d, config });
      setError('');
    } catch (err) {
      checkExpired(err);
      throw err;
    }
  }

  /** 改一个应用、一个网站进入时的中英设置。出错时和 save 一样往外抛。 */
  const modeSaver = (list, request) => async (id, mode) => {
    try {
      await request(id, mode);
      setData((d) => d && { ...d, [list]: d[list].map((x) => (x.id === id ? { ...x, mode } : x)) });
      setError('');
    } catch (err) {
      checkExpired(err);
      throw err;
    }
  };

  /** 删一个应用、一个网站的记录；不给 id 就是全部。 */
  const forgetter = (list, request) => async (id) => {
    try {
      await request(id);
      setData((d) => d && { ...d, [list]: id === undefined ? [] : d[list].filter((x) => x.id !== id) });
      setError('');
    } catch (err) {
      if (!checkExpired(err)) setError(err.message);
    }
  };

  const forApps = { saveMode: modeSaver('apps', api.saveAppMode), forget: forgetter('apps', api.forgetApp) };
  const forSites = {
    saveMode: modeSaver('sites', api.saveSiteMode),
    forget: forgetter('sites', api.forgetSite),
    forgetAll: forgetter('sites', api.forgetAllSites),
  };

  async function leave() {
    try {
      await api.logout();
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
    ${data && html`<${ConfigPage} ...${data} save=${save} forApps=${forApps} forSites=${forSites} />`}
  `;
}

document.body.replaceChildren(); // 去掉 settings.html 里“没有加载完整”那一句
render(html`<${App} />`, document.body);
