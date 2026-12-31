// 连接层（docs/architecture.md 第 3 节）：协议、配置、密码、每个连接的会话和 WebSocket 服务器。

export {
  hashPassword,
  hasLongPassword,
  hasPassword,
  Lockout,
  MIN_PASSWORD_LENGTH,
  MIN_REMOTE_PASSWORD_LENGTH,
  passwordHash,
  PasswordGate,
  setPassword,
  verifyPassword,
} from './auth.ts';
export { SESSION_TTL_MS, WebSessions } from './api.ts';
export { createCertificate, loadCertificate, type Certificate } from './cert.ts';
export {
  BAR_SKINS,
  canonicalKey,
  checkConfig,
  CONFIG_LIMITS,
  ConfigStore,
  DEFAULT_CONFIG,
  DEFAULT_KEYMAP,
  DEFAULT_PANEL_APPS,
  KeyConflictError,
  MACOS_TOGGLE_KEYS,
  schemeOf,
  type Config,
} from './config.ts';
export { checkHost, isLoopback, NOT_LAN } from './origin.ts';
export { connectPinned } from './pinned.ts';
export * from './protocol.ts';
export {
  CLOSE_CODES,
  DEFAULT_HOST,
  DEFAULT_PORT,
  DEFAULT_REMOTE_PORT,
  SERVER_VERSION,
  startServer,
  type ImeServer,
  type ServerOptions,
} from './server.ts';
export { lastChars, Session } from './session.ts';
export { BAR_VERSION, serveWeb, SETTINGS_PATH, settingsPage, TYPING_PATH, WEB_PREFIX } from './web.ts';
