// 远程打字的网页（docs/architecture.md 3.4）的入口：选目标的下拉框，和一个收键的框。
//
// 框只是样子像输入框，里面不能编辑：光标在能编辑的框里时，这台电脑的输入法会先把键拿走。
// 框里也不显示字，段和候选都在目标那台设备上。

import type { KeyboardEvent, ReactNode } from 'react';

import type { TypingDevice, TypingState } from '../../src/net/api-types.ts';

import { CSPProvider } from '@base-ui/react/csp-provider';
import { cn } from 'cn';
import { StrictMode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';

import { LoginForm } from './login.tsx';
import { Link } from './section.tsx';
import { keyAction, LoneTap, TOGGLE } from './typing-keys.ts';
import { useTypingLink } from './typing-link.ts';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select.tsx';

const note = (d: TypingDevice) => (!d.receive ? '还不能接收' : d.online ? '在线' : '不在线');

interface PickerProps {
  devices: readonly TypingDevice[];
  chosen: string | null;
  onChoose: (id: string) => void;
}

function DevicePicker({ devices, chosen, onChoose }: PickerProps) {
  // 重连会改变先后。打开的那一刻排好，开着时不动，免得要点的那个跑掉；在不在线照样更新
  const [frozen, setFrozen] = useState<readonly string[] | null>(null);
  const rows = frozen ? frozen.flatMap((id) => devices.find((d) => d.id === id) ?? []) : devices;
  return (
    <Select
      items={devices.map((d) => ({ value: d.id, label: d.name }))}
      value={chosen}
      onValueChange={(id) => id !== null && onChoose(id)}
      onOpenChange={(open) => setFrozen(open ? devices.map((d) => d.id) : null)}
    >
      <SelectTrigger aria-label="打到哪台设备上" className="w-full">
        <SelectValue placeholder="还没有能接收的设备" />
      </SelectTrigger>
      <SelectContent className="w-auto min-w-(--anchor-width)">
        {rows.map((d) => (
          <SelectItem key={d.id} value={d.id} disabled={!d.receive}>
            <span className={cn('size-2 rounded-full', d.online ? 'bg-success' : 'border border-muted-foreground')} />
            {d.name}
            <span className="text-muted-foreground">{note(d)}</span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** 框里写什么；on 是正在收键。 */
function boxText(state: TypingState, target: TypingDevice | undefined, focused: boolean, on: boolean): string {
  if (!target) return '先选一台设备';
  if (!target.online) return `${target.name} 不在线`;
  if (on) return `正在打字，字显示在 ${target.name} 上`;
  if (state.typing === 'other') return '另一个网页正在用，点这里换过来';
  return focused ? '停下了，点这里接着打' : '点这里开始打字';
}

/** children 是框下面的说明；再下面是临时的提醒。 */
function TypingBox({
  state,
  send,
  children,
}: {
  state: TypingState;
  send: ReturnType<typeof useTypingLink>['send'];
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const tap = useRef(new LoneTap());
  const [focused, setFocused] = useState(false);
  /** 刚点进来、服务端还没回话 */
  const [starting, setStarting] = useState(false);
  const [hint, setHint] = useState('');

  const { keys } = state;
  const target = state.devices.find((d) => d.id === state.chosen);
  const on = focused && !!target?.online && (starting || state.typing === 'you');

  const start = () => {
    setStarting(true);
    setHint('');
    send({ type: 'focus' });
  };
  // 服务端回话了，以它说的为准
  useEffect(() => setStarting(false), [state]);

  const onKeyDown = (e: KeyboardEvent) => {
    tap.current.down(e.nativeEvent, keys.toggle);
    if (!on) return;
    const action = keyAction(e.nativeEvent, keys);
    if (action === 'leave') return;
    e.preventDefault();
    if (action === 'paste') return setHint('粘贴还送不过去：剪贴板在这台电脑上');
    if (action === 'swallow') return;
    setHint('');
    send({ type: 'key', key: action.send, at: e.timeStamp });
  };
  const onKeyUp = (e: KeyboardEvent) => {
    // 接管时中间按的字母网页看不见，Shift+A 会被当成单按：由 macOS 客户端认
    if (tap.current.up(e.nativeEvent) && on && !state.captured) send({ type: 'key', key: TOGGLE, at: e.timeStamp });
  };

  return (
    <>
      <div
        ref={box}
        // macOS 客户端靠它找这个框在屏幕的哪里（clients/macos 的 BrowserPages）
        id="typing-box"
        tabIndex={0}
        role="application"
        aria-label="打字的框"
        aria-disabled={!target?.online}
        data-on={on}
        onFocus={() => {
          setFocused(true);
          start();
        }}
        onBlur={() => {
          setFocused(false);
          setStarting(false);
          tap.current.reset();
          send({ type: 'blur' });
        }}
        onPointerDown={() => {
          tap.current.cancel();
          // 光标本来就在框里，被另一个网页换走了：再点一下换回来
          if (focused && state.typing !== 'you') start();
        }}
        onKeyDown={onKeyDown}
        onKeyUp={onKeyUp}
        className={cn(
          'flex h-10 cursor-text items-center rounded-lg border border-input bg-card px-3 text-muted-foreground outline-none select-none',
          on && 'border-ring text-foreground ring-3 ring-ring/50',
          target && !target.online && 'cursor-default bg-muted',
        )}
      >
        <span className="truncate">{boxText(state, target, focused, on)}</span>
      </div>
      {/* macOS 客户端的提示浮在这里（HintPanel.pin），不放字 */}
      <div className="h-5" />
      {children}
      <p className="min-h-5 text-xs text-muted-foreground" role="status">
        {hint}
      </p>
    </>
  );
}

function TypingPage() {
  const { state, needLogin, error, send, connect } = useTypingLink();
  if (needLogin) return <LoginForm title="remote-ime 远程打字" onDone={connect} />;
  return (
    <main className="mx-auto max-w-sm space-y-3">
      <h1 className="text-xl font-semibold">远程打字</h1>
      {error && (
        <p className="text-destructive" role="alert">
          {error}
        </p>
      )}
      {state && (
        <>
          <DevicePicker devices={state.devices} chosen={state.chosen} onChoose={(id) => send({ type: 'choose', id })} />
          <TypingBox state={state} send={send}>
            <p className="text-xs text-muted-foreground">
              点别的地方就停下，打了一半的字照显示的上屏。
              {state.captured
                ? '按键由 macOS 客户端接管，⌘N 也送得过去。'
                : '⌘N 归浏览器：往后翻候选按 PageDown 或 ⌥N。'}
              <Link href="./settings.html">设置</Link>
            </p>
          </TypingBox>
        </>
      )}
    </main>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <CSPProvider disableStyleElements>
      <TypingPage />
    </CSPProvider>
  </StrictMode>,
);
