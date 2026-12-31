// 设置页的最外层：没登录显示登录框，登录了显示配置。取数据、存数据都在这里。

import type { AppMode, AppRow } from '../../src/learn/store.ts';
import type { ConfigPatch } from '../../src/net/config.ts';

import type { ListedApp, PageData } from './page.ts';

import { useEffect, useState } from 'react';

import * as api from './api.ts';
import { LoginForm } from './login.tsx';
import { Link } from './section.tsx';
import { SettingsTabs } from './tabs.tsx';
import { Button } from './ui/button.tsx';

/** 服务端给的列表整理成好显示的：按名字排，没设置过也没切换过的（进去就是英文）标成 untouched，收进折叠栏。 */
function arrange(apps: readonly AppRow[]): ListedApp[] {
  return apps
    .map((a) => ({ ...a, untouched: a.mode === 'last' && a.last !== 'zh' }))
    .sort((a, b) => (a.name ?? a.id).localeCompare(b.name ?? b.id, 'zh'));
}

/** 改名单里的行：给一个函数，收到现在的行，返回改过的。 */
type Edit<R> = (edit: (rows: R[]) => R[]) => void;

export function App() {
  const [data, setData] = useState<PageData | null>(null); // 没登录或还没取到时是 null
  const [needLogin, setNeedLogin] = useState(false);
  const [error, setError] = useState('');

  /** 任何一个请求都可能发现登录过期了：过期就回到登录框，别的错误交给调用的地方处理。 */
  function checkExpired(err: unknown): boolean {
    if (!(err instanceof api.ApiError) || err.status !== 401) return false;
    setData(null);
    setNeedLogin(true);
    return true;
  }

  async function load() {
    try {
      const [config, { apps, terminals }, { sites }] = await Promise.all([
        api.loadConfig(),
        api.loadApps(),
        api.loadSites(),
      ]);
      setData({ ...config, terminals, apps: arrange(apps), sites, stamp: Date.now() });
      setNeedLogin(false);
      setError('');
    } catch (err) {
      if (!checkExpired(err)) setError(api.messageOf(err));
    }
  }

  /** 存几项配置。出错时往外抛，由那一项自己把原因显示在旁边。 */
  async function save(patch: ConfigPatch) {
    try {
      const { config } = await api.saveConfig(patch);
      setData((d) => d && { ...d, config });
      setError('');
    } catch (err) {
      checkExpired(err);
      throw err;
    }
  }

  const editApps: Edit<ListedApp> = (edit) => setData((d) => d && { ...d, apps: edit(d.apps) });
  const editSites: Edit<AppRow> = (edit) => setData((d) => d && { ...d, sites: edit(d.sites) });

  /** 改一个应用、一个网站进入时的中英设置。出错时和 save 一样往外抛。 */
  const modeSaver =
    <R extends AppRow>(edit: Edit<R>, request: (id: string, mode: AppMode) => Promise<unknown>) =>
    async (id: string, mode: AppMode) => {
      try {
        await request(id, mode);
        edit((rows) => rows.map((x) => (x.id === id ? { ...x, mode } : x)));
        setError('');
      } catch (err) {
        checkExpired(err);
        throw err;
      }
    };

  /** 删一个应用、一个网站的记录，或者全部；request 去删，keep 说删完还留哪些。 */
  async function forget<R extends AppRow>(edit: Edit<R>, request: Promise<unknown>, keep: (row: R) => boolean) {
    try {
      await request;
      edit((rows) => rows.filter(keep));
      setError('');
    } catch (err) {
      if (!checkExpired(err)) setError(api.messageOf(err));
    }
  }

  const forApps = {
    saveMode: modeSaver(editApps, api.saveAppMode),
    forget: (id: string) => forget(editApps, api.forgetApp(id), (x) => x.id !== id),
  };
  const forSites = {
    saveMode: modeSaver(editSites, api.saveSiteMode),
    forget: (id: string) => forget(editSites, api.forgetSite(id), (x) => x.id !== id),
    forgetAll: () => forget(editSites, api.forgetAllSites(), () => false),
  };

  async function leave() {
    try {
      await api.logout();
      setData(null);
      setNeedLogin(true);
    } catch (err) {
      if (!checkExpired(err)) setError(api.messageOf(err));
    }
  }

  // 打开时取一次；从别的标签页、别的程序切回来时再取一次，免得显示的是旧的
  useEffect(() => {
    void load();
    const onVisible = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  if (needLogin) return <LoginForm onDone={load} />;
  return (
    <>
      <header className="flex items-center justify-between gap-4">
        <h1 className="text-xl font-semibold">remote-ime 设置</h1>
        {data && (
          <div className="flex items-center gap-2">
            <Link href="./typing.html">远程打字</Link>
            <Button variant="ghost" onClick={leave}>
              退出登录
            </Button>
          </div>
        )}
      </header>
      {error && (
        <p className="mt-2 text-destructive" role="alert">
          {error}{' '}
          <Button variant="outline" size="sm" onClick={load}>
            重试
          </Button>
        </p>
      )}
      {data && (
        <>
          <main>
            <p className="mt-1 mb-5 text-muted-foreground">
              改完马上保存，所有客户端跟着生效。正在打的那一段不变，从下一段开始用新的。
            </p>
            <SettingsTabs
              {...data}
              save={save}
              forApps={forApps}
              forSites={forSites}
              checkExpired={checkExpired}
              reload={load}
            />
          </main>
          <footer className="mt-8 space-y-1 text-xs text-muted-foreground">
            <p>
              服务端 {data.server.name} {data.server.version}
            </p>
            <p>
              词库和英文词表来自 <Link href="https://github.com/amzxyz/rime_wanxiang">万象拼音</Link>（作者
              amzxyz），授权 <Link href="https://creativecommons.org/licenses/by/4.0/deed.zh-hans">CC BY 4.0</Link>
              。整句小模型来自 <Link href="https://github.com/shenmin/cassotis-ime">言泉输入法</Link>，授权{' '}
              <Link href="https://www.gnu.org/licenses/gpl-3.0.html">GPL-3.0</Link>。
            </p>
          </footer>
        </>
      )}
    </>
  );
}
