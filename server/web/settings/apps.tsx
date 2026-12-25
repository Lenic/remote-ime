// 应用的设置：每个应用、每个网站进入时是中文还是英文，和哪些应用始终用普通模式（终端）。

import type { AppMode, AppRow } from '../../src/learn/store.ts';

import type { Options } from './fields.tsx';
import type { ListedApp, ModeActions, PageProps } from './page.ts';

import { ChevronRightIcon } from 'lucide-react';
import { Fragment, useState } from 'react';

import { Choice, Dropdown, Row, Toggle } from './fields.tsx';
import { Actions, Section } from './section.tsx';
import { Button } from './ui/button.tsx';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from './ui/collapsible.tsx';

const MODES: Options<AppMode> = [
  ['last', '记住上次'],
  ['zh', '中文'],
  ['en', '英文'],
];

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
        <Button variant="ghost" size="sm" onClick={() => forget(item.id)}>
          删除
        </Button>
      }
    />
  );
}

export function AppsSection({ apps, forApps }: PageProps) {
  const row = (app: ListedApp) => <ModeRow key={app.id} item={app} {...forApps} />;
  // 分在哪一组只在取数据时定（app.tsx 里的 arrange），改了设置不会从眼前跳走
  const main = apps.filter((a) => !a.untouched);
  const rest = apps.filter((a) => a.untouched);
  return (
    <Section
      title="切到一个应用时，是中文还是英文"
      label="应用"
      hint="“记住上次”跟着你上次在那里的状态，没切换过就是英文。选了中文或英文，每次切过去都从它开始，进去以后照样能用 Shift 切换。删除只是忘掉记录，下次用到这个应用时重新记。浏览器看的是下面的网站；Emacs 客户端自己管中英文，不看这里。"
    >
      {!apps.length && <p>还没有记下应用。用 macOS 客户端切到一个应用，它就会出现在这里。</p>}
      {main.map(row)}
      {rest.length > 0 && (
        <Collapsible className="border-t pt-3 first:border-t-0 first:pt-0">
          <CollapsibleTrigger className="group flex items-center gap-1 text-muted-foreground hover:text-foreground">
            <ChevronRightIcon className="size-4 transition-transform group-aria-expanded:rotate-90" />
            没切换过的 {rest.length} 个应用
          </CollapsibleTrigger>
          <CollapsibleContent className="mt-2">{rest.map(row)}</CollapsibleContent>
        </Collapsible>
      )}
    </Section>
  );
}

export function SitesSection({ sites, forSites: { forgetAll, ...actions } }: PageProps) {
  // 删全部要点两下：删了没法恢复
  const [asking, setAsking] = useState(false);
  return (
    <Section
      title="浏览器里打开一个网站时，是中文还是英文"
      label="网站"
      hint="只有你切换过的网站，几个浏览器共用；别的网站、地址栏和新标签页都从英文开始。子域名分开算。这份名单看得出你去过哪些网站，不想留的可以删掉；以前的每日备份里还会有，直到备份过期。"
    >
      {!sites.length && <p>还没有记下网站。在浏览器里切换一次中英文，那个网站就会出现在这里。</p>}
      {sites.map((site) => (
        <ModeRow key={site.id} item={site} {...actions} />
      ))}
      {sites.length > 1 && (
        <Actions>
          {asking ? (
            <>
              <Button
                variant="destructive"
                onClick={() => {
                  setAsking(false);
                  void forgetAll();
                }}
              >
                删掉全部 {sites.length} 个
              </Button>
              <Button variant="outline" onClick={() => setAsking(false)}>
                不删了
              </Button>
            </>
          ) : (
            <Button variant="outline" onClick={() => setAsking(true)}>
              全部删除…
            </Button>
          )}
        </Actions>
      )}
    </Section>
  );
}

export function PanelAppsSection({ apps, terminals, config, defaults, save }: PageProps) {
  const [chosen, setChosen] = useState<string | null>(null);
  const value = config.panelApps;
  const initial = defaults.panelApps;
  const { notTerminals } = config;
  const onSave = (panelApps: string[]) =>
    // 移走的应用不再记着是不是终端，以后加回来从头选
    save({ panelApps, notTerminals: notTerminals.filter((id) => panelApps.includes(id)) });
  // 用过的应用以客户端报的名字为准，没用过的自带终端用服务端给的
  const nameOf = (id: string) => apps.find((a) => a.id === id)?.name ?? terminals[id];
  const label = (id: string) => nameOf(id) ?? id;
  // 能加的：用过的应用，和自带名单里被移除的
  const candidates = [...new Set([...apps.map((a) => a.id), ...initial])]
    .filter((id) => !value.includes(id))
    .sort((a, b) => label(a).localeCompare(label(b), 'zh'));
  // 选中的可能刚在别处删掉了
  const picked = chosen !== null && candidates.includes(chosen) ? chosen : null;

  return (
    <Section
      title="始终用普通模式的应用"
      label="普通模式"
      hint="在这些应用里，没上屏的字总是显示在输入法自己的悬浮条里，不管“常用”里选的是内嵌还是普通。终端一定要这样，免得按键漏进命令行。加进来的应用整个都算，比如加了 VS Code，写代码的地方也会用悬浮条。"
    >
      {value.map((id) => (
        <Fragment key={id}>
          <Row label={label(id)} hint={nameOf(id) && id} value={value} initial={value} onSave={onSave}>
            {(save) => (
              <Button variant="ghost" size="sm" onClick={() => save(value.filter((v) => v !== id))}>
                移除
              </Button>
            )}
          </Row>
          {!(id in terminals) && (
            <Toggle
              label={`${label(id)}是终端`}
              hint="开着时，粘贴的内容里的换行在上屏时换成空格，免得命令马上执行。聊天、写字的应用可以关掉"
              value={!notTerminals.includes(id)}
              initial={!notTerminals.includes(id)}
              onSave={(on) => save({ notTerminals: on ? notTerminals.filter((v) => v !== id) : [...notTerminals, id] })}
            />
          )}
        </Fragment>
      ))}
      <Row
        label="加一个应用"
        hint="从用过的应用里选。没用过的先在里面切到 remote-ime 一次，再回到这里就有了"
        value={value}
        initial={initial}
        onSave={onSave}
      >
        {(save) => (
          <>
            <Dropdown
              label="要加的应用"
              placeholder="选一个应用"
              options={candidates.map((id) => [id, label(id)])}
              value={picked}
              onPick={setChosen}
            />
            <Button disabled={picked === null} onClick={() => picked !== null && save([...value, picked])}>
              添加
            </Button>
          </>
        )}
      </Row>
    </Section>
  );
}
