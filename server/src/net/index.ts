// 连接层（docs/architecture.md 第 3 节）：协议、配置、密码、每个连接的会话和 WebSocket 服务器。

export {
  checkPassword,
  hashPassword,
  hasPassword,
  Lockout,
  MIN_PASSWORD_LENGTH,
  setPassword,
  verifyPassword,
  type LockoutOptions,
} from './auth.ts';
export { handleApi, SESSION_TTL_MS, WebSessions, type ApiDeps } from './api.ts';
export {
  BAR_SKINS,
  BUILTIN_TERMINALS,
  canonicalKey,
  checkConfig,
  CONFIG_LIMITS,
  ConfigStore,
  DEFAULT_CONFIG,
  DEFAULT_KEYMAP,
  DEFAULT_PANEL_APPS,
  KeyConflictError,
  MACOS_TOGGLE_KEYS,
  mergeConfig,
  schemeOf,
  segmentOptions,
  type Config,
  type ConfigPatch,
  type Keymap,
} from './config.ts';
export { checkHost, checkSameOrigin, isLoopback } from './origin.ts';
export * from './protocol.ts';
export {
  CLOSE_CODES,
  DEFAULT_HOST,
  DEFAULT_PORT,
  HELLO_TIMEOUT_MS,
  SERVER_NAME,
  SERVER_VERSION,
  startServer,
  type ImeServer,
  type ServerOptions,
} from './server.ts';
export { runQuery, type QueryContext } from './query.ts';
export { lastChars, Session, type SessionDeps } from './session.ts';
export { BAR_VERSION, serveWeb, SETTINGS_PATH, settingsPage, WEB_PREFIX } from './web.ts';
