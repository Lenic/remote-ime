// 局域网连接：开没开，别的设备填哪个地址、核对哪个指纹，从那台设备打字网络要多久。
// 开关是启动服务端时的参数，这里只看不改。

import type { PageProps } from './page.ts';

import { Line } from './fields.tsx';
import { RoundTrip } from './roundtrip.tsx';
import { Section } from './section.tsx';

export function RemoteSection({ remote, checkExpired }: PageProps) {
  if (!remote)
    return (
      <Section
        title="局域网连接"
        hint={
          <>
            没有开，只有这台电脑能连。要让同一个网络里的别的设备连上，用 <code>pnpm server --remote</code> 启动服务端。
          </>
        }
      >
        {null}
      </Section>
    );
  return (
    <Section title="局域网连接" hint="同一个网络里的别的设备能连上，内容是加密的。">
      <Line label="地址" hint={remote.urls.join('，') || '没有找到局域网地址'}>
        {null}
      </Line>
      <Line
        label="证书指纹"
        hint={
          <>
            <span className="font-mono break-all">{remote.fingerprint}</span>
            <br />
            别的设备第一次连接时核对，一样才是连到了这台电脑
          </>
        }
      >
        {null}
      </Line>
      <RoundTrip checkExpired={checkExpired} />
    </Section>
  );
}
