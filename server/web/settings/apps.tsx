// 应用的设置：每个应用、每个网站进入时是中文还是英文，和哪些应用算终端。

import type { AppMode, AppRow } from '../../src/learn/store.ts';

import type { FieldProps, Options } from './fields.tsx';

import { useState } from 'react';

import { Choice, Row } from './fields.tsx';

const MODES: Options<AppMode> = [
  ['last', '记住上次'],
  ['zh', '中文'],
  ['en', '英文'],
];

/** 应用名单里的一行；untouched 是没设置过也没切换过的。 */
export interface ListedApp extends AppRow {
  untouched: boolean;
}

/** 对一个应用、一个网站能做的事。 */
export interface ModeActions {
  saveMode: (id: string, mode: AppMode) => Promise<void>;
  forget: (id: string) => Promise<void>;
}

/** 名字下面的小字：bundle id 和上次的状态。 */
function about({ id, name, mode, last }: AppRow): string {
  return [name && id, mode === 'last' && last && `上次是${last === 'zh' ? '中文' : '英文'}`]
    .filter(Boolean)
    .join(' · ');
}

/** 一个应用、一个网站的一行：三选一，和“删除”。 */
function ModeRow({ item, saveMode, forget }: { item: AppRow } & ModeActions) {
  return (
    <Choice
      label={item.name ?? item.id}
      hint={about(item)}
      options={MODES}
      value={item.mode}
      initial={item.mode}
      onSave={(mode) => saveMode(item.id, mode)}
      extra={
        <button className="plain" onClick={() => forget(item.id)}>
          删除
        </button>
      }
    />
  );
}

export function AppsSection({ apps, ...actions }: { apps: ListedApp[] } & ModeActions) {
  const row = (app: ListedApp) => <ModeRow key={app.id} item={app} {...actions} />;
  // 分在哪一组只在取数据时定（app.tsx 里的 arrange），改了设置不会从眼前跳走
  const main = apps.filter((a) => !a.untouched);
  const rest = apps.filter((a) => a.untouched);
  return (
    <section aria-label="应用">
      <h2>切到一个应用时，是中文还是英文</h2>
      <p className="hint">
        “记住上次”跟着你上次在那里的状态，没切换过就是英文。选了中文或英文，每次切过去都从它开始，进去以后照样能用 Shift
        切换。 删除只是忘掉记录，下次用到这个应用时重新记。浏览器看的是下面的网站；Emacs 客户端自己管中英文，不看这里。
      </p>
      {!apps.length && <p>还没有记下应用。用 macOS 客户端切到一个应用，它就会出现在这里。</p>}
      {main.map(row)}
      {rest.length > 0 && (
        <details>
          <summary>没切换过的 {rest.length} 个应用</summary>
          {rest.map(row)}
        </details>
      )}
    </section>
  );
}

export function SitesSection({
  sites,
  forgetAll,
  ...actions
}: { sites: AppRow[]; forgetAll: () => Promise<void> } & ModeActions) {
  // 删全部要点两下：删了没法恢复
  const [asking, setAsking] = useState(false);
  return (
    <section aria-label="网站">
      <h2>浏览器里打开一个网站时，是中文还是英文</h2>
      <p className="hint">
        只有你切换过的网站，几个浏览器共用；别的网站、地址栏和新标签页都从英文开始。子域名分开算。
        这份名单看得出你去过哪些网站，不想留的可以删掉；以前的每日备份里还会有，直到备份过期。
      </p>
      {!sites.length && <p>还没有记下网站。在浏览器里切换一次中英文，那个网站就会出现在这里。</p>}
      {sites.map((site) => (
        <ModeRow key={site.id} item={site} {...actions} />
      ))}
      {sites.length > 1 && (
        <p className="actions">
          {asking ? (
            <>
              <button
                onClick={() => {
                  setAsking(false);
                  void forgetAll();
                }}
              >
                删掉全部 {sites.length} 个
              </button>
              <button className="plain" onClick={() => setAsking(false)}>
                不删了
              </button>
            </>
          ) : (
            <button className="plain" onClick={() => setAsking(true)}>
              全部删除…
            </button>
          )}
        </p>
      )}
    </section>
  );
}

type TerminalsProps = Pick<FieldProps<string[]>, 'value' | 'initial' | 'onSave'> & {
  apps: readonly AppRow[];
  /** 自带的终端 bundle id → 名字；用过的应用以客户端报的名字为准 */
  names: Readonly<Record<string, string>>;
};

export function TerminalsSection({ apps, names, value, initial, onSave }: TerminalsProps) {
  const [chosen, setChosen] = useState('');
  const nameOf = (id: string) => apps.find((a) => a.id === id)?.name ?? names[id];
  const label = (id: string) => nameOf(id) ?? id;
  // 能加的：用过的应用，和自带名单里被移除的
  const candidates = [...new Set([...apps.map((a) => a.id), ...initial])]
    .filter((id) => !value.includes(id))
    .sort((a, b) => label(a).localeCompare(label(b), 'zh'));
  // 选中的可能刚在别处删掉了
  const picked = candidates.includes(chosen) ? chosen : '';

  return (
    <section aria-label="终端">
      <h2>终端</h2>
      <p className="hint">
        在这些应用里，没上屏的字显示在输入法自己的悬浮条里，免得按键漏进命令行。加进来的应用整个都这样， 比如加了 VS
        Code，写代码的地方也会用悬浮条。
      </p>
      {value.map((id) => (
        <Row key={id} label={label(id)} hint={nameOf(id) && id} value={value} initial={value} onSave={onSave}>
          {(save) => (
            <button className="plain" onClick={() => save(value.filter((v) => v !== id))}>
              移除
            </button>
          )}
        </Row>
      ))}
      <Row
        label="加一个终端"
        hint="从用过的应用里选。新终端先在里面切到 remote-ime 一次，再回到这里就有了"
        value={value}
        initial={initial}
        onSave={onSave}
      >
        {(save) => (
          <>
            <select aria-label="要加的应用" value={picked} onChange={(e) => setChosen(e.currentTarget.value)}>
              <option value="">选一个应用</option>
              {candidates.map((id) => (
                <option key={id} value={id}>
                  {label(id)}
                </option>
              ))}
            </select>
            <button disabled={!picked} onClick={() => save([...value, picked])}>
              添加
            </button>
          </>
        )}
      </Row>
    </section>
  );
}
