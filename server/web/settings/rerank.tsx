// 整句小模型：最多等多久，和它现在怎么样（开没开起来、占多少内存、每个键花多久）。

import type { RerankStatus } from '../../src/rerank/index.ts';

import type { PageProps } from './page.ts';

import { useCallback, useEffect, useState } from 'react';

import * as api from './api.ts';
import { Line, NumberField } from './fields.tsx';
import { Actions, ErrorText, Link, Section } from './section.tsx';
import { Button } from './ui/button.tsx';

const GUIDE = 'https://github.com/Lenic/remote-ime/blob/main/docs/faq.md#79-整句小模型没装上慢或者占内存';

export const ms = (n: number) => `${n < 10 ? n.toFixed(1) : Math.round(n)} 毫秒`;

/** 现在怎么样，一句话。 */
function stateText({ state, reason, loadMs, memory }: RerankStatus): string {
  switch (state) {
    case 'off':
      return '没有在跑';
    case 'missing':
      return '还没装，只按词频转换，错得多：在仓库目录里跑一次 pnpm data model，再重启服务端';
    case 'starting':
      return '正在读模型……';
    case 'failed':
      return `开不起来，只按词频转换，错得多。原因：${reason ?? '不清楚'}`;
    case 'ready':
      return [
        '正在用',
        ...(memory ? [`占内存 ${Math.round(memory / 1024 / 1024)} MB`] : []),
        ...(loadMs === undefined ? [] : [`启动时读了 ${(loadMs / 1000).toFixed(1)} 秒`]),
      ].join('，');
  }
}

function timingText({ count, p50, p95, max, late }: RerankStatus['timing']): string {
  if (!count) return '还没有数：打几句中文再来看';
  const over = late ? `；其中 ${late} 次没等到，先出了没挑过的` : '';
  return `最近 ${count} 次：一半在 ${ms(p50)}以内，95% 在 ${ms(p95)}以内，最慢 ${ms(max)}${over}`;
}

export function RerankSection({ config, defaults, limits, stamp, save, checkExpired }: PageProps) {
  const [status, setStatus] = useState<RerankStatus | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(
    async (request: () => Promise<{ status: RerankStatus | null }>) => {
      try {
        setStatus((await request()).status);
        setError('');
      } catch (err) {
        if (!checkExpired(err)) setError(api.messageOf(err));
      }
    },
    [checkExpired],
  );
  const starting = status?.state === 'starting';
  useEffect(() => {
    void load(api.loadRerank);
  }, [load, stamp]);
  // 正在读模型时隔一秒再看一次
  useEffect(() => {
    if (!starting) return;
    const timer = setInterval(() => void load(api.loadRerank), 1000);
    return () => clearInterval(timer);
  }, [starting, load]);

  return (
    <Section
      title="整句小模型"
      hint={
        <>
          一串编码有很多种转法，本机的小模型看哪种读起来最顺，候选的顺序也由它排。它参考这个应用里刚打的最后 180
          个字，只在内存里，服务端停了就没有；不联网，锁定的词不会动。<Link href={GUIDE}>慢了怎么办</Link>
        </>
      }
    >
      <NumberField
        label="每个字最多等它多久"
        hint="到了时间还没挑完，就先出没挑过的，不会一直卡着；它挑好的留给下一个字用。不会超过“按键多久没回应算断开”的一半"
        unit="毫秒"
        value={config.rerankWaitMs}
        initial={defaults.rerankWaitMs}
        limits={limits.rerankWaitMs}
        onSave={(rerankWaitMs) => save({ rerankWaitMs })}
      />
      {status && (
        <>
          <Line label="现在" hint={stateText(status)}>
            {null}
          </Line>
          <Line label="打完一个字到显示，花了多久" hint={timingText(status.timing)}>
            {null}
          </Line>
          <Actions>
            <Button variant="outline" size="sm" onClick={() => void load(api.resetRerank)}>
              从头数
            </Button>
            <Button variant="outline" size="sm" onClick={() => void load(api.loadRerank)}>
              刷新
            </Button>
          </Actions>
        </>
      )}
      <ErrorText text={error} />
    </Section>
  );
}
