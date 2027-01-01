// 手机上用哪份配置：照上次连着的电脑的，双拼方案可以另选。手机自己转换（main.ts）和“按一遍”（practice.ts）都用。

import type { Config } from '../../../server/src/net/config.ts';

import { checkConfig, DEFAULT_CONFIG } from '../../../server/src/net/config.ts';

/**
 * raw 是电脑给的 config 那一帧，没连过是空的；scheme 是手机上选的方案，空的是和电脑一样。
 * 电脑的版本可能和这里的不同：认得的、合法的才用。
 */
export function phoneConfig(raw: string, scheme: string): { computer: Config; phone: Config } {
  const given = raw ? ((JSON.parse(raw) as { config?: Partial<Config> }).config ?? {}) : {};
  const next = { ...DEFAULT_CONFIG };
  for (const [k, v] of Object.entries(given)) {
    if (!(k in DEFAULT_CONFIG)) continue;
    try {
      checkConfig({ [k]: v });
      Object.assign(next, { [k]: v });
    } catch {
      // 不认识的值：用默认的
    }
  }
  const choose = (id: string): Config => {
    const c = { ...next, shuangpin: id } as Config;
    try {
      checkConfig({ shuangpin: c.shuangpin });
      if (id !== 'custom' || c.shuangpinLayout) return c;
    } catch {
      // 以后去掉了的方案
    }
    return { ...next, shuangpin: DEFAULT_CONFIG.shuangpin };
  };
  const computer = choose(next.shuangpin);
  return { computer, phone: scheme ? choose(scheme) : computer };
}
