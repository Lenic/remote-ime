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

export function escapeHtml(t: string): string;
export function barHtml(bar: Bar, orientation?: 'horizontal' | 'vertical'): string;

export interface SegmentView {
  units: { text: string; locked?: boolean; sep?: boolean }[];
  cursor: number;
  separator?: string;
}

export function segmentHtml(seg: SegmentView): string;
