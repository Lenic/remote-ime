// 各种输入控件。每个控件都是一行：左边名字和说明，右边是能改的东西，改完马上存。
//
// 控件都收这几个属性：
//   label   名字
//   hint    名字下面的小字说明，可以没有
//   value   现在的值
//   initial 默认值；和现在的值不同时，旁边出现“恢复默认”
//   onSave  存新值的函数，返回 Promise；存失败时抛错，这一行把原因显示出来
//   extra   排在最右边的别的按钮（比如“删除”），可以没有

import { html, useEffect, useLayoutEffect, useRef, useState } from '../vendor/preact-htm.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * 一行的外壳，所有控件共用：名字、说明、恢复默认、“已保存”和出错的原因。
 * children 是一个函数：收到 save(新值)，返回右边的控件。
 */
function Row({ label, hint, value, initial, onSave, extra, children }) {
  const [state, setState] = useState({ kind: 'idle' });
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function save(next) {
    clearTimeout(timer.current);
    if (same(next, value)) return setState({ kind: 'idle' });
    try {
      await onSave(next);
      setState({ kind: 'saved' });
      timer.current = setTimeout(() => setState({ kind: 'idle' }), 1500);
    } catch (err) {
      setState({ kind: 'error', message: err.message });
    }
  }

  return html`
    <div class="row" role="group" aria-label=${label}>
      <div class="about">
        <div class="label">${label}</div>
        ${hint && html`<div class="hint">${hint}</div>`}
        ${state.kind === 'error' && html`<div class="error" role="alert">${state.message}</div>`}
      </div>
      <div class="control">
        <span class="saved" role="status">${state.kind === 'saved' && '已保存'}</span>
        ${!same(value, initial) && html`<button class="plain" onClick=${() => save(initial)}>恢复默认</button>`}
        ${children(save)}
        ${extra}
      </div>
    </div>
  `;
}

/** 列表里的一行，或者往列表里加一个：值是整个列表，右边的控件自己给。 */
export const ListRow = Row;

/** 开关。 */
export function Toggle(props) {
  return html`
    <${Row} ...${props}>
      ${(save) => html`
        <input
          type="checkbox"
          role="switch"
          aria-label=${props.label}
          checked=${props.value}
          onChange=${(e) => save(e.currentTarget.checked)}
        />
      `}
    <//>
  `;
}

/** 几选一。options 是 [值, 显示的字] 的列表。 */
export function Choice({ options, ...props }) {
  return html`
    <${Row} ...${props}>
      ${(save) => html`
        <div class="choice">
          ${options.map(
            ([v, text]) => html`
            <button key=${v} aria-pressed=${v === props.value} onClick=${() => save(v)}>${text}</button>
          `,
          )}
        </div>
      `}
    <//>
  `;
}

/** 几选一，选项多、排成一排放不下时用下拉框。options 同上。 */
export function Select({ options, ...props }) {
  return html`
    <${Row} ...${props}>
      ${(save) => html`
        <select aria-label=${props.label} value=${props.value} onChange=${(e) => save(e.currentTarget.value)}>
          ${options.map(([v, text]) => html`<option key=${v} value=${v}>${text}</option>`)}
        </select>
      `}
    <//>
  `;
}

/** 几个里选任意个。options 是值的列表，存的时候按这里的顺序。 */
export function Several({ options, ...props }) {
  const flip = (v) => options.filter((o) => (o === v) !== props.value.includes(o));
  return html`
    <${Row} ...${props}>
      ${(save) => html`
        <div class="choice">
          ${options.map(
            (v) => html`
            <button key=${v} aria-pressed=${props.value.includes(v)} onClick=${() => save(flip(v))}>${v}</button>
          `,
          )}
        </div>
      `}
    <//>
  `;
}

/**
 * 输入框。打字时只改页面上的草稿，按回车或离开输入框才存；存失败时草稿留着，改完再试。
 * show 把值变成框里的文字，parse 反过来；parse 可以抛错，说明哪里不对。
 */
export function TextField({ show = String, parse = (s) => s, size = 6, unit, ...props }) {
  const shown = show(props.value);
  const [draft, setDraft] = useState(shown);
  // 值从别处变了（恢复默认、别的窗口改的），框里跟着变。
  // 用 useLayoutEffect 和新值一起画：useEffect 要等画完才跑，这中间打的字会被旧值盖掉
  useLayoutEffect(() => setDraft(shown), [shown]);

  return html`
    <${Row}
      ...${props}
      value=${shown}
      initial=${show(props.initial)}
      onSave=${async (text) => props.onSave(parse(text))}
    >
      ${(save) => html`
        <input
          type="text"
          size=${size}
          aria-label=${props.label}
          autocapitalize="off"
          autocomplete="off"
          spellcheck=${false}
          value=${draft}
          onInput=${(e) => setDraft(e.currentTarget.value)}
          onChange=${(e) => save(e.currentTarget.value)}
          onKeyDown=${(e) => e.key === 'Enter' && !e.isComposing && e.currentTarget.blur()}
        />
        ${unit && html`<span class="unit">${unit}</span>`}
      `}
    <//>
  `;
}

/** 数字。limits 是 [最小, 最大]；scale 是存的值和显示的值差几倍（存毫秒、显示秒就是 1000）。 */
export function NumberField({ limits: [min, max], scale = 1, hint, ...props }) {
  const range = `${min / scale} 到 ${max / scale}`;
  return html`
    <${TextField}
      ...${props}
      hint=${hint ? `${hint}（${range}）` : range}
      show=${(v) => String(v / scale)}
      parse=${(s) => {
        const n = Math.round(Number(s) * scale);
        if (!s.trim() || !(n >= min && n <= max)) throw new Error(`要填 ${range} 之间的数`);
        return n;
      }}
    />
  `;
}
