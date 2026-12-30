// 设置页的几个 Tab。

import type { ReactNode } from 'react';

import type { PageProps } from './page.ts';

import { useCallback, useEffect, useState } from 'react';

import { AppsSection, PanelAppsSection, SitesSection } from './apps.tsx';
import { CloudSection } from './cloud.tsx';
import { ConnectionSection, DisplaySection, InputSection, SegmentKeysSection, ToggleKeySection } from './config.tsx';
import { TabScope } from './fields.tsx';
import { RemoteSection } from './remote.tsx';
import { RerankSection } from './rerank.tsx';
import { ShuangpinSection } from './shuangpin.tsx';
import { TransferSection } from './transfer.tsx';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs.tsx';
import { WordsSection } from './words.tsx';

interface TabSpec {
  /** 写在网址里：settings.html#keys */
  id: string;
  label: string;
  sections: readonly ((props: PageProps) => ReactNode)[];
}

/** 有哪些 Tab、每个 Tab 里放哪几块，只在这里定：想挪一块，把它的名字挪到另一行就行。 */
const TABS: readonly [TabSpec, ...TabSpec[]] = [
  { id: 'general', label: '常用', sections: [ShuangpinSection, RerankSection, DisplaySection, InputSection] },
  { id: 'keys', label: '按键', sections: [ToggleKeySection, SegmentKeysSection] },
  { id: 'apps', label: '应用和网站', sections: [AppsSection, SitesSection, PanelAppsSection] },
  { id: 'words', label: '词库和备份', sections: [WordsSection, CloudSection, TransferSection] },
  { id: 'advanced', label: '高级', sections: [ConnectionSection, RemoteSection] },
];

/** 网址里写的是哪个 Tab；没写、写错了就是第一个。 */
const tabInUrl = () => (TABS.find((t) => `#${t.id}` === location.hash) ?? TABS[0]).id;

/** 当前的 Tab 记在网址里：刷新还在这里，浏览器的后退键回到上一个，也能存成书签。 */
function useTabInUrl() {
  const [tab, setTab] = useState(tabInUrl);
  useEffect(() => {
    const onChange = () => {
      // 按后退键换 Tab 时，光标可能还在输入框里：先离开它，填了的才会存
      if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
      setTab(tabInUrl());
    };
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  const go = (id: string) => {
    location.hash = id; // 会触发上面的 hashchange
  };
  return [tab, go] as const;
}

export function SettingsTabs(props: PageProps) {
  const [tab, go] = useTabInUrl();
  // 哪些行没存成，“Tab 的 id + 空格 + 行的 id”，见 fields.tsx 的 TabScope
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const report = useCallback((key: string, on: boolean) => {
    setFailed((old) => {
      const next = new Set(old);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);

  return (
    <Tabs value={tab} onValueChange={go} className="gap-4">
      <TabsList className="w-full">
        {TABS.map(({ id, label }) => (
          <TabsTrigger key={id} value={id} className="data-active:bg-card">
            {label}
            {[...failed].some((key) => key.startsWith(`${id} `)) && (
              <span
                role="img"
                aria-label="有没存上的"
                title="有没存上的"
                className="size-1.5 rounded-full bg-destructive"
              />
            )}
          </TabsTrigger>
        ))}
      </TabsList>
      {TABS.map(({ id, sections }) => (
        // keepMounted：没在看的 Tab 只是藏起来，填了一半的内容、选中的词换回来还在。
        // hidden 自己给：Base UI 要等一两帧才藏旧的（留给退场动画），这中间两个 Tab 的内容叠着，会闪一下
        <TabsContent key={id} value={id} keepMounted hidden={id !== tab} className="space-y-4">
          <TabScope value={{ tab: id, report }}>
            {sections.map((Section, i) => (
              <Section key={i} {...props} />
            ))}
          </TabScope>
        </TabsContent>
      ))}
    </Tabs>
  );
}
