// 学习和用户数据（docs/architecture.md 第 5、8 节）：
//
//   store.ts    user.db：用户词、搭配、隐藏的系统词；整份读进内存，改动批量写回
//   lexicon.ts  叠在系统词库上的用户词库：隐藏、加分、自造词、搭配加分
//   merge.ts    几台电脑学到的合在一起的规则，和传给别的电脑的格式
//   learner.ts  提交时学习、上屏后退格撤回学习、M-S-d 删词
//   english.ts  英文候选的词：系统英文词表加打过的英文词
//   words.ts    设置页的用户词库：查、删、恢复
//   backup.ts   每日备份、导出、导入
//   persist.ts  用 RxJS 安排批量写库和每日备份
//
// 除了 persist.ts，全部是普通的同步函数。

export {
  backupFile,
  backupNow,
  dailyBackup,
  DEFAULT_BACKUP_KEEP_DAYS,
  EXPORT_FORMAT,
  EXPORT_VERSION,
  exportUserData,
  hasBackup,
  importUserData,
  LOCAL_KEEP_WITH_CLOUD,
  localDate,
  parseExport,
  pruneBackups,
  type ExportFile,
  type ImportData,
  type Retention,
} from './backup.ts';
export {
  analyze,
  Learner,
  MAX_NEW_WORD_CHARS,
  MIN_NEW_WORD_CHARS,
  type Analysis,
  type LearnerOptions,
  type LearnChange,
  type LearnReceipt,
  type LearnWord,
} from './learner.ts';
export {
  BONUS_HALF_LIFE_DAYS,
  learnedBonus,
  MADE_WORD_FREQ,
  unixNow,
  USER_PAIR_BONUS,
  USER_WORD_BONUS,
  UserLexicon,
  type UserLexiconOptions,
} from './lexicon.ts';
export { EN_PINYIN, EnglishLexicon } from './english.ts';
export {
  DEFAULT_BACKUP_CHECK_MS,
  DEFAULT_FLUSH_DELAY_MS,
  startPersistence,
  storeChanges,
  type PersistOptions,
} from './persist.ts';
export {
  CONFIG_SETTING,
  USERDB_SCHEMA_VERSION,
  UserStore,
  type AppMode,
  type AppRow,
  type HiddenWord,
  type UserData,
  type UserPair,
  type UserSettings,
  type UserWord,
} from './store.ts';
export {
  forgetWords,
  listWords,
  restoreWords,
  WORD_KINDS,
  WORD_SORTS,
  type WordKind,
  type WordPage,
  type WordQuery,
  type WordSort,
} from './words.ts';
