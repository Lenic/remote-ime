// 命令行模拟客户端的日志和查询结果的排版：每个操作一行，只写最关心的（段、光标、锁定、候选、上屏、延迟），
// 查询结果几行。日志在画面里显示，也写进日志文件（logfile.ts）。

import type { CandidateBar, SegmentState, Unit } from '../../../server/src/segment/index.ts';

/** 光标前文字在日志里最多显示几个字（再多就只留最后这么多）。 */
const CONTEXT_SHOWN = 10;

/** 段的一行画法（日志里词间固定写 ·，不看配置 separator）：词间 ·，光标 |，同一次选择锁定的字用方括号括在一起，如 张三·[丰]|。 */
export function segLine(state: SegmentState): string {
  let s = '';
  const units = state.units;
  units.forEach((u, i) => {
    if (u.sep) s += '·';
    if (i === state.cursor) s += '|';
    const prev = units[i - 1];
    const next = units[i + 1];
    const locked = u.lockId !== undefined;
    if (locked && (u.lockStart || prev?.lockId !== u.lockId)) s += '[';
    s += u.text;
    if (locked && (next === undefined || next.lockId !== u.lockId || next.lockStart)) s += ']';
  });
  s += state.leader ?? '';
  if (state.cursor >= units.length) s += '|';
  return s + (state.lang === 'en' ? '  (英)' : '');
}

/** 候选条一行：页码，高亮的前面加 *。 */
export function candLine(bar: CandidateBar | null): string {
  if (!bar) return '';
  const items = bar.items.map((c, i) => `${i === bar.highlight ? '*' : ''}${i + 1}.${c.text}`);
  return `候选 ${bar.page + 1}/${bar.pages}: ${items.join(' ')}`;
}

/** 段状态的日志：段、候选。 */
export function stateLine(state: SegmentState): string {
  const cand = candLine(state.candidates);
  return cand ? `${segLine(state)}   ${cand}` : segLine(state);
}

/** 开段时发的上下文：给了光标前文字就显示最后几个字，读不到时显示 lastCommit。 */
export function contextNote(context: string | undefined, lastCommit: number | undefined): string {
  if (context !== undefined) {
    const chars = Array.from(context);
    if (!chars.length) return '光标前没有字';
    const shown = chars.length > CONTEXT_SHOWN ? `…${chars.slice(-CONTEXT_SHOWN).join('')}` : context;
    return `上下文 ${chars.length} 字「${shown.replace(/\n/g, '⏎')}」`;
  }
  return lastCommit ? `lastCommit=${lastCommit}` : '没有上下文';
}

/** 一个单元的详细写法（查询 seg 用）：文字、键、锁定、改过。 */
export function unitDetail(u: Unit): string {
  const tags = [
    u.kind !== 'hanzi' ? u.kind : '',
    u.keys ?? '',
    u.lockId !== undefined ? `锁${u.lockId}${u.lockStart ? '首' : ''}` : '',
    u.edited ? '改过' : '',
  ].filter(Boolean);
  return `${u.sep ? '·' : ''}${u.text}${tags.length ? `(${tags.join(',')})` : ''}`;
}

/** 同一次选择锁定的词，按锁定先后（C-g 从最后一个撤）。 */
export function lockGroups(state: SegmentState): { id: number; text: string; edited: boolean }[] {
  const groups = new Map<number, { id: number; text: string; edited: boolean }>();
  for (const u of state.units) {
    if (u.lockId === undefined) continue;
    const g = groups.get(u.lockId) ?? { id: u.lockId, text: '', edited: false };
    g.text += u.text;
    g.edited ||= Boolean(u.edited);
    groups.set(u.lockId, g);
  }
  return [...groups.values()].sort((a, b) => a.id - b.id);
}

/** 服务端查询结果的排版：一项一行，JSON 值压成一行。 */
export function formatResult(what: string, result: unknown): string[] {
  if (result === null || result === undefined) return [`${what}：没有`];
  if (Array.isArray(result)) return result.length ? result.map((r) => `  ${compact(r)}`) : [`${what}：没有`];
  if (typeof result !== 'object') return [`${what}：${String(result)}`];
  return Object.entries(result as Record<string, unknown>).map(([k, v]) => {
    if (Array.isArray(v)) return `  ${k}: ${v.length ? v.map(compact).join('  ') : '（无）'}`;
    return `  ${k}: ${compact(v)}`;
  });
}

/** 一个值压成一行：对象写成 k=v，去掉 JSON 的引号。 */
export function compact(v: unknown): string {
  if (v === null || v === undefined) return '无';
  if (Array.isArray(v)) return `[${v.map(compact).join(', ')}]`;
  if (typeof v === 'object') {
    return `{${Object.entries(v as Record<string, unknown>)
      .map(([k, x]) => `${k}=${compact(x)}`)
      .join(' ')}}`;
  }
  return String(v);
}
