// 和服务端说话的地方：每个接口一个函数。接口的说明在 server/src/net/api.ts，回的内容的类型在 api-types.ts。

import type { CloudInput } from '../../src/cloud/index.ts';
import type { AppMode, HiddenWord } from '../../src/learn/store.ts';
import type { WordKind, WordSort } from '../../src/learn/words.ts';
import type {
  AppsReply,
  CloudBackupsReply,
  CloudReply,
  ConfigReply,
  ConfigSaved,
  CountReply,
  ErrorReply,
  ImportCheck,
  ImportResult,
  RerankReply,
  ShuangpinReply,
  SitesReply,
  WordsReply,
} from '../../src/net/api-types.ts';
import type { ConfigPatch } from '../../src/net/config.ts';

/** 请求失败：message 能直接给人看，status 是 HTTP 状态码（连不上时是 0），body 是服务端回的内容。 */
export class ApiError extends Error {
  readonly status: number;
  readonly body: Partial<ErrorReply>;
  constructor(message: string, status: number, body: Partial<ErrorReply> = {}) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

/** 接住的错误里给人看的那句话。 */
export const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** 回的内容是什么类型由调用的地方说：和服务端用的是同一份类型，这里不再检查一遍。 */
async function request<T = unknown>(
  method: string,
  path: string,
  body?: object | string,
  signal?: AbortSignal,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: body ? { 'content-type': 'application/json' } : {},
      body: typeof body === 'object' ? JSON.stringify(body) : body, // 导入的文件本来就是 JSON，原样发
      signal: signal ?? null,
    });
  } catch {
    throw new ApiError('连不上服务端，它在运行吗？', 0);
  }
  const reply = await res.json().catch(() => ({}));
  // 页面要的接口服务端没有：页面是新的，服务端还是更新前启动的
  if (reply.error === '没有这个接口') throw new ApiError('服务端还是旧的，重启 pnpm server 再试', res.status);
  if (!res.ok) throw new ApiError(reply.error ?? `服务端出错（${res.status}）`, res.status, reply);
  return reply;
}

// 登录后的凭证是一个 cookie，浏览器自己存、自己带，页面里的代码碰不到它
export const login = (password: string) => request('POST', '/api/session', { password });
export const logout = () => request('DELETE', '/api/session');

export const loadConfig = () => request<ConfigReply>('GET', '/api/config');
export const saveConfig = (patch: ConfigPatch) => request<ConfigSaved>('PATCH', '/api/config', patch);

/** 什么都不做的一问一答，量网络来回用。 */
export const ping = (signal: AbortSignal) => request('GET', '/api/ping', undefined, signal);

export const loadShuangpin = () => request<ShuangpinReply>('GET', '/api/shuangpin');

export const loadRerank = () => request<RerankReply>('GET', '/api/rerank');
/** 每个键花多久从头数。 */
export const resetRerank = () => request<RerankReply>('DELETE', '/api/rerank');

export const loadApps = () => request<AppsReply>('GET', '/api/apps');
export const saveAppMode = (id: string, mode: AppMode) => request('PATCH', '/api/apps', { id, mode });
export const forgetApp = (id: string) => request('DELETE', '/api/apps', { id });

export const loadSites = () => request<SitesReply>('GET', '/api/sites');
export const saveSiteMode = (id: string, mode: AppMode) => request('PATCH', '/api/sites', { id, mode });
export const forgetSite = (id: string) => request('DELETE', '/api/sites', { id });
export const forgetAllSites = () => request('DELETE', '/api/sites', { all: true });

/** 用户词库的一页，见 server/src/learn/words.ts。 */
export interface WordsView {
  kind: WordKind;
  q: string;
  sort: WordSort;
  offset: number;
  limit: number;
}
export const loadWords = ({ kind, q, sort, offset, limit }: WordsView) =>
  request<WordsReply>(
    'GET',
    `/api/words?${new URLSearchParams({ kind, q, sort, offset: String(offset), limit: String(limit) })}`,
  );
const onlyKeys = (words: readonly HiddenWord[]) => ({ words: words.map(({ pinyin, text }) => ({ pinyin, text })) });
export const forgetWords = (words: readonly HiddenWord[]) =>
  request<CountReply>('DELETE', '/api/words', onlyKeys(words));
export const restoreWords = (words: readonly HiddenWord[]) =>
  request<CountReply>('DELETE', '/api/hidden', onlyKeys(words));

/** 导出的文件页面不看内容，原样存下来。 */
export const exportData = (sites: boolean) => request('GET', `/api/export${sites ? '?sites=1' : ''}`);
export const checkImport = (text: string) => request<ImportCheck>('POST', '/api/import/check', text);
export const importData = (text: string) => request<ImportResult>('POST', '/api/import', text);

export const loadCloud = () => request<CloudReply>('GET', '/api/cloud');
export const connectCloud = (input: CloudInput & { force: boolean }) => request<CloudReply>('PUT', '/api/cloud', input);
export const changeCloud = (patch: { name?: string; keep?: number; merge?: boolean }) =>
  request<CloudReply>('PATCH', '/api/cloud', patch);
export const disconnectCloud = () => request<CloudReply>('DELETE', '/api/cloud');
export const backupToCloud = () => request<CloudReply>('POST', '/api/cloud/backup');
export const syncCloud = () => request<CloudReply>('POST', '/api/cloud/sync');
export const listCloudBackups = () => request<CloudBackupsReply>('GET', '/api/cloud/backups');

/** 恢复哪一份：哪台电脑、哪一天的；undo 是跟着别的电脑换之前的那份，值是那次的时间。 */
export type RestoreFrom = { device: string; date: string } | { undo: number };
export const checkRestore = (which: RestoreFrom) => request<ImportCheck>('POST', '/api/cloud/restore/check', which);
export const restore = (which: RestoreFrom) => request<ImportResult>('POST', '/api/cloud/restore', which);
