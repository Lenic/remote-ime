// 和服务端说话的地方：每个接口一个函数。接口的说明在 server/src/net/api.ts。

/** 请求失败：message 能直接给人看，status 是 HTTP 状态码（连不上时是 0），body 是服务端回的内容。 */
export class ApiError extends Error {
  constructor(message, status, body = {}) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

async function request(method, path, body) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: body ? { 'content-type': 'application/json' } : {},
      body: typeof body === 'object' ? JSON.stringify(body) : body, // 导入的文件本来就是 JSON，原样发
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
export const login = (password) => request('POST', '/api/session', { password });
export const logout = () => request('DELETE', '/api/session');
export const loadConfig = () => request('GET', '/api/config');
export const saveConfig = (patch) => request('PATCH', '/api/config', patch);
export const loadApps = () => request('GET', '/api/apps');
export const saveAppMode = (id, mode) => request('PATCH', '/api/apps', { id, mode });
export const forgetApp = (id) => request('DELETE', '/api/apps', { id });
export const loadSites = () => request('GET', '/api/sites');
export const saveSiteMode = (id, mode) => request('PATCH', '/api/sites', { id, mode });
export const forgetSite = (id) => request('DELETE', '/api/sites', { id });
export const forgetAllSites = () => request('DELETE', '/api/sites', { all: true });
/** view 是 { kind, q, sort, offset, limit }，见 server/src/learn/words.ts。 */
export const loadWords = ({ kind, q, sort, offset, limit }) =>
  request('GET', `/api/words?${new URLSearchParams({ kind, q, sort, offset, limit })}`);
const onlyKeys = (words) => ({ words: words.map(({ pinyin, text }) => ({ pinyin, text })) });
export const forgetWords = (words) => request('DELETE', '/api/words', onlyKeys(words));
export const restoreWords = (words) => request('DELETE', '/api/hidden', onlyKeys(words));
export const exportData = (sites) => request('GET', `/api/export${sites ? '?sites=1' : ''}`);
export const checkImport = (text) => request('POST', '/api/import/check', text);
export const importData = (text) => request('POST', '/api/import', text);
export const loadCloud = () => request('GET', '/api/cloud');
export const connectCloud = (input) => request('PUT', '/api/cloud', input);
export const changeCloud = (patch) => request('PATCH', '/api/cloud', patch);
export const disconnectCloud = () => request('DELETE', '/api/cloud');
export const backupToCloud = () => request('POST', '/api/cloud/backup');
export const syncCloud = () => request('POST', '/api/cloud/sync');
export const listCloudBackups = () => request('GET', '/api/cloud/backups');
/** which 是 { device, date }，或者 { undo }：跟着别的电脑换之前的那份，undo 是那次的时间。 */
export const checkRestore = (which) => request('POST', '/api/cloud/restore/check', which);
export const restore = (which) => request('POST', '/api/cloud/restore', which);
