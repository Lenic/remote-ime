// 各种输入控件。每个控件都是一行：左边名字和说明，右边是能改的东西，改完马上存。
// 控件共同的属性见 FieldProps。

import type { ReactNode } from 'react';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { messageOf } from './api.ts';

/** 控件都收这几个属性。T 是存的值的类型。 */
export interface FieldProps<T> {
  /** 名字 */
  label: string;
  /** 名字下面的小字说明 */
  hint?: ReactNode;
  /** 现在的值 */
  value: T;
  /** 默认值；和现在的值不同时，旁边出现“恢复默认” */
  initial: T;
  /** 存新值；存失败时抛错，这一行把原因显示出来 */
  onSave: (value: T) => Promise<unknown>;
  /** 排在最右边的别的按钮（比如“删除”） */
  extra?: ReactNode;
}

/** 几选一的选项：[值, 显示的字]。 */
export type Options<T extends string> = readonly (readonly [value: T, text: string])[];

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** 单独一段的出错原因；没出错就什么都不显示。 */
export function ErrorText({ text }: { text: string }) {
  if (!text) return null;
  return (
    <p className="error" role="alert">
      {text}
    </p>
  );
}

type RowState = { kind: 'idle' } | { kind: 'saved' } | { kind: 'error'; message: string };

/**
 * 一行的外壳，所有控件共用：名字、说明、恢复默认、“已保存”和出错的原因。
 * children 是一个函数：收到 save(新值)，返回右边的控件。
 */
export function Row<T>({
  label,
  hint,
  value,
  initial,
  onSave,
  extra,
  children,
}: FieldProps<T> & { children: (save: (next: T) => void) => ReactNode }) {
  const [state, setState] = useState<RowState>({ kind: 'idle' });
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function save(next: T) {
    clearTimeout(timer.current);
    if (same(next, value)) return setState({ kind: 'idle' });
    try {
      await onSave(next);
      setState({ kind: 'saved' });
      timer.current = setTimeout(() => setState({ kind: 'idle' }), 1500);
    } catch (err) {
      setState({ kind: 'error', message: messageOf(err) });
    }
  }

  return (
    <div className="row" role="group" aria-label={label}>
      <div className="about">
        <div className="label">{label}</div>
        {hint && <div className="hint">{hint}</div>}
        {state.kind === 'error' && (
          <div className="error" role="alert">
            {state.message}
          </div>
        )}
      </div>
      <div className="control">
        <span className="saved" role="status">
          {state.kind === 'saved' && '已保存'}
        </span>
        {!same(value, initial) && (
          <button className="plain" onClick={() => save(initial)}>
            恢复默认
          </button>
        )}
        {children(save)}
        {extra}
      </div>
    </div>
  );
}

/** 开关。 */
export function Toggle(props: FieldProps<boolean>) {
  return (
    <Row {...props}>
      {(save) => (
        <input
          type="checkbox"
          role="switch"
          aria-label={props.label}
          checked={props.value}
          onChange={(e) => save(e.currentTarget.checked)}
        />
      )}
    </Row>
  );
}

/** 几选一。 */
export function Choice<T extends string>({ options, ...props }: FieldProps<T> & { options: Options<T> }) {
  return (
    <Row {...props}>
      {(save) => (
        <div className="choice">
          {options.map(([v, text]) => (
            <button key={v} aria-pressed={v === props.value} onClick={() => save(v)}>
              {text}
            </button>
          ))}
        </div>
      )}
    </Row>
  );
}

/** 几选一，选项多、排成一排放不下时用下拉框。 */
export function Select<T extends string>({ options, ...props }: FieldProps<T> & { options: Options<T> }) {
  return (
    <Row {...props}>
      {(save) => (
        <select aria-label={props.label} value={props.value} onChange={(e) => save(e.currentTarget.value as T)}>
          {options.map(([v, text]) => (
            <option key={v} value={v}>
              {text}
            </option>
          ))}
        </select>
      )}
    </Row>
  );
}

/** 几个里选任意个。options 是值的列表，存的时候按这里的顺序。 */
export function Several({ options, ...props }: FieldProps<string[]> & { options: readonly string[] }) {
  const flip = (v: string) => options.filter((o) => (o === v) !== props.value.includes(o));
  return (
    <Row {...props}>
      {(save) => (
        <div className="choice">
          {options.map((v) => (
            <button key={v} aria-pressed={props.value.includes(v)} onClick={() => save(flip(v))}>
              {v}
            </button>
          ))}
        </div>
      )}
    </Row>
  );
}

/** 输入框自己的属性：多宽，右边的单位。 */
interface InputProps {
  size?: number;
  unit?: string;
}

/**
 * 输入框，文字和数字都用它。打字时只改页面上的草稿，按回车或离开输入框才存；存失败时草稿留着，改完再试。
 * show 把值变成框里的文字，parse 反过来；parse 可以抛错，说明哪里不对。
 *
 * React 的 onChange 和浏览器原生的 change 不一样，每打一个字就触发，所以存不能写在 onChange 里。
 */
export function ParsedField<T>({
  show,
  parse,
  size = 6,
  unit,
  ...props
}: FieldProps<T> & InputProps & { show: (value: T) => string; parse: (text: string) => T }) {
  const shown = show(props.value);
  const [draft, setDraft] = useState(shown);
  const tried = useRef(shown); // 上次拿去存的文字：没再改过就不重复存
  // 值从别处变了（恢复默认、别的窗口改的），框里跟着变。
  // 用 useLayoutEffect 和新值一起画：useEffect 要等画完才跑，这中间打的字会被旧值盖掉
  useLayoutEffect(() => {
    setDraft(shown);
    tried.current = shown;
  }, [shown]);

  function leave(input: HTMLInputElement, save: (text: string) => void) {
    // 只是切到了别的窗口，焦点还算在这个框里：可能才打了一半，先不存
    if (document.activeElement === input) return;
    if (input.value === tried.current) return;
    tried.current = input.value;
    save(input.value);
  }

  return (
    <Row
      {...props}
      value={shown}
      initial={show(props.initial)}
      onSave={async (text: string) => props.onSave(parse(text))}
    >
      {(save) => (
        <>
          <input
            type="text"
            size={size}
            aria-label={props.label}
            autoCapitalize="off"
            autoComplete="off"
            spellCheck={false}
            value={draft}
            onChange={(e) => setDraft(e.currentTarget.value)}
            onBlur={(e) => leave(e.currentTarget, save)}
            onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && e.currentTarget.blur()}
          />
          {unit && <span className="unit">{unit}</span>}
        </>
      )}
    </Row>
  );
}

/** 文字：填什么就存什么。 */
export function TextField(props: FieldProps<string> & InputProps) {
  return <ParsedField {...props} show={(value) => value} parse={(text) => text} />;
}

/** 数字。limits 是 [最小, 最大]；scale 是存的值和显示的值差几倍（存毫秒、显示秒就是 1000）。 */
export function NumberField({
  limits: [min, max],
  scale = 1,
  hint,
  ...props
}: FieldProps<number> & InputProps & { limits: readonly [min: number, max: number]; scale?: number; hint?: string }) {
  const range = `${min / scale} 到 ${max / scale}`;
  return (
    <ParsedField
      {...props}
      hint={hint ? `${hint}（${range}）` : range}
      show={(v) => String(v / scale)}
      parse={(s) => {
        const n = Math.round(Number(s) * scale);
        if (!s.trim() || !(n >= min && n <= max)) throw new Error(`要填 ${range} 之间的数`);
        return n;
      }}
    />
  );
}
