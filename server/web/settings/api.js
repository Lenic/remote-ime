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
      body: body && JSON.stringify(body),
    });
  } catch {
    throw new ApiError('连不上服务端，它在运行吗？', 0);
  }
  const reply = await res.json().catch(() => ({}));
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
