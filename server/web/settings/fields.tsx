// 各种输入控件。每个控件都是一行：左边名字和说明，右边是能改的东西，改完马上存。
// 控件共同的属性见 FieldProps。

import type { ReactNode } from 'react';

import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';

import { messageOf } from './api.ts';
import { Hint } from './section.tsx';
import { Button } from './ui/button.tsx';
import { Field, FieldContent, FieldDescription, FieldError, FieldTitle } from './ui/field.tsx';
import { Input } from './ui/input.tsx';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select.tsx';
import { Switch } from './ui/switch.tsx';
import { ToggleGroup, ToggleGroupItem } from './ui/toggle-group.tsx';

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

/**
 * 这一行在哪个 Tab 里。填完直接点别的 Tab 时，没存成的原因留在看不见的地方，
 * 所以要告诉外面（tabs.tsx），由它在 Tab 上标出来。
 */
export const TabScope = createContext<{ tab: string; report: (key: string, failed: boolean) => void }>({
  tab: '',
  report: () => {},
});

function useReportFailed(failed: boolean) {
  const { tab, report } = useContext(TabScope);
  const id = useId();
  useEffect(() => {
    if (!failed) return;
    const key = `${tab} ${id}`;
    report(key, true);
    return () => report(key, false);
  }, [failed, tab, id, report]);
}

type RowState = { kind: 'idle' } | { kind: 'saved' } | { kind: 'error'; message: string };

interface LineProps {
  label: string;
  /** 名字显示成什么；不给就是 label */
  title?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  /** 右边的东西 */
  children: ReactNode;
}

/** 一行的样子：左边名字、说明和出错的原因，右边是控件。窗口窄、放不下时控件换到下一行。 */
export function Line({ label, title = label, hint, error, children }: LineProps) {
  return (
    <Field
      orientation="horizontal"
      aria-label={label}
      className="flex-wrap justify-between gap-x-6 gap-y-2 border-t py-3 first:border-t-0 last:pb-0 has-[>[data-slot=field-content]]:items-center"
    >
      <FieldContent className="basis-56 gap-1 wrap-anywhere">
        <FieldTitle>{title}</FieldTitle>
        {hint && <FieldDescription className="group-has-data-horizontal/field:text-wrap">{hint}</FieldDescription>}
        {error && <FieldError>{error}</FieldError>}
      </FieldContent>
      <div data-slot="control" className="ml-auto flex flex-wrap items-center justify-end gap-2">
        {children}
      </div>
    </Field>
  );
}

/**
 * 能改的一行，所有控件共用：在 Line 上加了恢复默认、“已保存”和出错的原因。
 * children 是一个函数：收到 save(新值) 和上次有没有存成，返回右边的控件。
 */
export function Row<T>({
  label,
  hint,
  value,
  initial,
  onSave,
  extra,
  children,
}: FieldProps<T> & { children: (save: (next: T) => void, failed: boolean) => ReactNode }) {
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

  const failed = state.kind === 'error';
  useReportFailed(failed);

  return (
    <Line label={label} hint={hint} error={failed && state.message}>
      <span className="text-success" role="status">
        {state.kind === 'saved' && '已保存'}
      </span>
      {!same(value, initial) && (
        <Button variant="ghost" size="sm" onClick={() => save(initial)}>
          恢复默认
        </Button>
      )}
      {children(save, failed)}
      {extra}
    </Line>
  );
}

/** 开关。 */
export function Toggle(props: FieldProps<boolean>) {
  return (
    <Row {...props}>
      {(save) => <Switch aria-label={props.label} checked={props.value} onCheckedChange={(on) => save(on)} />}
    </Row>
  );
}

/** 选中的按钮用强调色：shadcn 默认只换成浅灰，一眼看不出选了哪个。 */
const PRESSED =
  'aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground aria-pressed:hover:bg-primary/90';

/** 几选一的一排按钮，连在一起。 */
export function Buttons<T extends string>({
  options,
  value,
  onPick,
}: {
  options: Options<T>;
  value: T;
  onPick: (value: T) => void;
}) {
  return (
    <ToggleGroup
      variant="outline"
      spacing={0}
      value={[value]}
      // 再点一次选中的那个会变成一个都没选，不理它
      onValueChange={([next]) => next !== undefined && onPick(next as T)}
    >
      {options.map(([v, text]) => (
        <ToggleGroupItem key={v} value={v} className={PRESSED}>
          {text}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/** 几选一。 */
export function Choice<T extends string>({ options, ...props }: FieldProps<T> & { options: Options<T> }) {
  return <Row {...props}>{(save) => <Buttons options={options} value={props.value} onPick={save} />}</Row>;
}

interface DropdownProps<T extends string> {
  label: string;
  options: Options<T>;
  /** null 是还没选 */
  value: T | null;
  onPick: (value: T) => void;
  /** 还没选时显示的字 */
  placeholder?: string;
}

/** 下拉框。 */
export function Dropdown<T extends string>({ label, options, value, onPick, placeholder }: DropdownProps<T>) {
  const items = options.map(([v, text]) => ({ value: v, label: text }));
  return (
    <Select items={items} value={value} onValueChange={(next) => next !== null && onPick(next)}>
      <SelectTrigger aria-label={label} className="max-w-56">
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent className="w-auto min-w-(--anchor-width)">
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** 几选一，选项多、排成一排放不下时用下拉框。 */
export function DropdownField<T extends string>({ options, ...props }: FieldProps<T> & { options: Options<T> }) {
  return (
    <Row {...props}>
      {(save) => <Dropdown label={props.label} options={options} value={props.value} onPick={save} />}
    </Row>
  );
}

/** 几个里选任意个，按钮分开排。options 是值的列表，存的时候按这里的顺序。 */
export function Several({ options, ...props }: FieldProps<string[]> & { options: readonly string[] }) {
  return (
    <Row {...props}>
      {(save) => (
        <ToggleGroup
          multiple
          variant="outline"
          spacing={1}
          className="flex-wrap justify-end"
          value={props.value}
          onValueChange={(picked) => save(options.filter((o) => picked.includes(o)))}
        >
          {options.map((v) => (
            <ToggleGroupItem key={v} value={v} className={PRESSED}>
              {v}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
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
      {(save, failed) => (
        <>
          <Input
            type="text"
            size={size}
            className="w-auto"
            aria-label={props.label}
            aria-invalid={failed}
            autoCapitalize="off"
            autoComplete="off"
            spellCheck={false}
            value={draft}
            onChange={(e) => setDraft(e.currentTarget.value)}
            onBlur={(e) => leave(e.currentTarget, save)}
            onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && e.currentTarget.blur()}
          />
          {unit && <Hint>{unit}</Hint>}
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
