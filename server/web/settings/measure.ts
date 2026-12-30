// 量网络来回：照打字的快慢一次一次地问，再把数字变成一句话。页面在 roundtrip.tsx，这里不碰页面，测试直接用。

/** 量几次。加上间隔一共 20 秒：iPhone 最快 30 秒没人碰就锁屏，要在那以前量完。 */
export const TIMES = 100;

/**
 * 隔多久问一次，约等于一秒打 5 个键。不一口气连着问：那样 Wi-Fi 一直醒着，量出来比真的打字快，
 * 手机的 Wi-Fi 没事做时会打盹省电。
 */
const GAP_MS = 200;

/** 多慢算“一下”：到这里手上就觉得出来了。 */
export const SLOW_MS = 100;

/** 至少量到这么多次才下结论。 */
const ENOUGH = 20;

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((ok) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      ok();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done);
  });

export interface MeasureOptions {
  /** 停：问到一半的那次由 ask 自己停 */
  signal: AbortSignal;
  /** 每量到一次，花了几毫秒 */
  onSample: (ms: number) => void;
  times?: number;
  gapMs?: number;
}

/** 一次一次地问。前一次回来了才问下一次；ask 出错就停，错误往外抛。 */
export async function measure(
  ask: () => Promise<unknown>,
  { signal, onSample, times = TIMES, gapMs = GAP_MS }: MeasureOptions,
): Promise<void> {
  await ask(); // 第一次可能要先建立连接，不算
  for (let i = 0; i < times; i++) {
    await wait(gapMs, signal);
    if (signal.aborted) return;
    const started = performance.now();
    await ask();
    onSample(performance.now() - started);
  }
}

export interface Summary {
  count: number;
  p50: number;
  p95: number;
  /** 超过 SLOW_MS 的有几次 */
  slow: number;
}

export function summarize(samples: readonly number[]): Summary {
  const s = [...samples].sort((a, b) => a - b);
  const at = (p: number) => s[Math.ceil(s.length * p) - 1] ?? 0;
  return { count: s.length, p50: at(0.5), p95: at(0.95), slow: s.filter((n) => n > SLOW_MS).length };
}

/** 对打字意味着什么。界线是估的，依据见 docs/architecture.md 7.2。 */
export function verdict({ count, p50, p95 }: Summary): string {
  if (count < ENOUGH) return '次数太少，看不出来，再量一次。';
  if (p50 > 80) return '每个字都会慢半拍。';
  if (p95 > 150) return '平时还行，但常常会卡一下。';
  if (p50 > 40 || p95 > 80) return '能用，偶尔会觉得慢一下。';
  return '网络不会让人觉得慢。';
}
