// bar-render.js 的类型（服务端的测试用；页面里直接用 JS）。

export interface BarItem {
  text: string;
  kind?: string;
}

export interface Bar {
  items: BarItem[];
  page: number;
  pages: number;
  highlight: number;
}

/** 一处可能转错的词的改法；digit 是按哪个数字，applied 是已经改上去了 */
export interface Change {
  digit: number;
  text: string;
  applied?: boolean;
}

export function escapeHtml(t: string): string;
export function barHtml(bar: Bar, orientation?: 'horizontal' | 'vertical'): string;
export function changesHtml(changes: Change[], orientation?: 'horizontal' | 'vertical'): string;

export interface SegmentView {
  units: { text: string; locked?: boolean; sep?: boolean }[];
  cursor: number;
  separator?: string;
}

/** 露出第几个到第几个单元（不含 end） */
export interface Range {
  start: number;
  end: number;
}

export function segmentHtml(seg: SegmentView, range?: Range): string;
export function segmentWindow(
  widths: number[],
  cursor: number,
  o: { max: number; more: number; margin: number; from?: number },
): Range;
export function splitUnits(seg: SegmentView): SegmentView;
export function graphemes(text: string): string[];
export function shorten(chars: string[], keep: number): string;
export function capFor(widths: number[], excess: number): number;
