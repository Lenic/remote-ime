// “量一下来回”：在手机上打开设置页点一下，看从那台设备打字，网络要花多久。

import type { RerankStatus } from '../../src/rerank/index.ts';

import type { PageProps } from './page.ts';

import { useEffect, useRef, useState } from 'react';

import * as api from './api.ts';
import { Line } from './fields.tsx';
import { measure, SLOW_MS, summarize, TIMES, verdict } from './measure.ts';
import { ms } from './rerank.tsx';
import { Button } from './ui/button.tsx';

/** 一次最多等多久，再久就当连接断了。 */
const TIMEOUT_MS = 5000;

export function RoundTrip({ checkExpired }: Pick<PageProps, 'checkExpired'>) {
  const [samples, setSamples] = useState<readonly number[]>([]);
  const [server, setServer] = useState<RerankStatus['timing'] | null>(null);
  const [error, setError] = useState('');
  const [running, setRunning] = useState<AbortController | null>(null);
  const current = useRef<AbortController | null>(null);

  useEffect(() => {
    // 切到别的应用、锁屏以后浏览器会把页面停住，那时量的不算数
    const onHide = () => {
      if (!document.hidden || !current.current) return;
      current.current.abort();
      setError('页面没在前台，停下了，再量一次');
    };
    document.addEventListener('visibilitychange', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      current.current?.abort();
    };
  }, []);

  const start = async () => {
    const stop = new AbortController();
    current.current = stop;
    setRunning(stop);
    setSamples([]);
    setServer(null);
    setError('');
    const { signal } = stop;
    try {
      await measure(() => api.ping(AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)])), {
        signal,
        onSample: (n) => setSamples((old) => [...old, n]),
      });
      if (!signal.aborted) setServer((await api.loadRerank()).status?.timing ?? null);
    } catch (err) {
      if (signal.aborted || checkExpired(err)) return;
      const lost = err instanceof api.ApiError && err.status === 0;
      setError(lost ? '没有回应，停下了：网络断了，或者服务端停了' : api.messageOf(err));
    } finally {
      current.current = null;
      setRunning(null);
    }
  };

  const sum = summarize(samples);
  return (
    <Line
      label="从这台设备打字，网络要多久"
      hint={
        running ? (
          `正在量，第 ${samples.length} 次，共 ${TIMES} 次，约 20 秒。别切走，也别锁屏`
        ) : sum.count ? (
          <>
            <strong className="font-medium text-foreground">{verdict(sum)}</strong>
            <br />
            网络来回：一半在 {ms(sum.p50)}以内，95% 在 {ms(sum.p95)}以内
            <br />
            超过 {SLOW_MS} 毫秒的：{sum.count} 次里有 {sum.slow} 次
            {server && server.count > 0 && (
              <>
                <br />
                服务端算一个字另要：一半在 {ms(server.p50)}以内，95% 在 {ms(server.p95)}以内（最近 {server.count} 个字）
              </>
            )}
          </>
        ) : (
          '在手机这样的别的设备上打开这一页再量。照打字的快慢问服务端 100 次，约 20 秒，不影响正在打的字'
        )
      }
      error={error}
    >
      {running ? (
        <Button variant="outline" size="sm" onClick={() => running.abort()}>
          停
        </Button>
      ) : (
        <Button variant="outline" size="sm" onClick={() => void start()}>
          {sum.count ? '再量一次' : '量一下来回'}
        </Button>
      )}
    </Line>
  );
}
