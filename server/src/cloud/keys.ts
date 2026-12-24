// 桶里的对象名（docs/architecture.md 8.2、8.3），<id> 是每台电脑的 UUID：
//
//   remote-ime/v1/<id>/info               这台电脑的名字
//   remote-ime/v1/<id>/backup/2026-12-23  那天的备份
//   remote-ime/v1/<id>/learn              这台电脑学到的，给别的电脑合并用

import { isUuid } from './device.ts';

export const PREFIX = 'remote-ime/v1/';

export const infoKey = (id: string): string => `${PREFIX}${id}/info`;
export const learnKey = (id: string): string => `${PREFIX}${id}/learn`;
export const backupPrefix = (id: string): string => `${PREFIX}${id}/backup/`;
export const backupKey = (id: string, date: string): string => backupPrefix(id) + date;

/** 对象名 → 哪台电脑、什么；不是我们写的返回 null。 */
export function parseKey(key: string): { id: string; kind: 'info' | 'learn' | 'backup'; date: string } | null {
  const m = /^([^/]+)\/(info|learn|backup)(?:\/(\d{4}-\d{2}-\d{2}))?$/.exec(
    key.startsWith(PREFIX) ? key.slice(PREFIX.length) : '',
  );
  if (!m || !isUuid(m[1]) || (m[2] === 'backup') !== (m[3] !== undefined)) return null;
  return { id: m[1], kind: m[2] as 'info' | 'learn' | 'backup', date: m[3] ?? '' };
}
