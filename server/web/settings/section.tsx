// 一块设置的外壳，和各块共用的几样小东西。

import type { ReactNode } from 'react';

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card.tsx';

interface SectionProps {
  title: string;
  /** 读屏软件念的名字；标题太长时另给一个短的 */
  label?: string;
  /** 标题下面的说明 */
  hint?: ReactNode;
  children: ReactNode;
}

/** 一块设置：一张卡片，上面是标题和说明，下面是一行一行的设置。 */
export function Section({ title, label = title, hint, children }: SectionProps) {
  return (
    <section aria-label={label}>
      <Card>
        <CardHeader>
          <CardTitle className="font-semibold">
            <h2>{title}</h2>
          </CardTitle>
          {hint && <CardDescription>{hint}</CardDescription>}
        </CardHeader>
        <CardContent>{children}</CardContent>
      </Card>
    </section>
  );
}

/** 一块最下面的一排按钮，靠右。 */
export function Actions({ children }: { children: ReactNode }) {
  return <div className="mt-3 flex flex-wrap items-center justify-end gap-2">{children}</div>;
}

/** 小字说明。 */
export function Hint({ children }: { children: ReactNode }) {
  return <span className="text-muted-foreground">{children}</span>;
}

/** 单独一段的出错原因；没出错就什么都不显示。 */
export function ErrorText({ text }: { text: string }) {
  if (!text) return null;
  return (
    <p className="mt-2 text-destructive" role="alert">
      {text}
    </p>
  );
}

/** 到别的网站去的链接，在新标签页打开。 */
export function Link({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a className="text-primary underline-offset-4 hover:underline" href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}
