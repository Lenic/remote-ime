// 服务端核心：引擎 + 用户词库 + 学习，接成段状态机要的依赖（docs/architecture.md 第 1、5 节）。
// 连接层（第 6 个 PR）只需要 openCore() 一次，每段用 core.segmentDeps 开 Segment，
// 提交时调用 core.learn()，上屏后按退格时调用 core.undoLearn()。
//
//   const core = openCore({ dataDir });
//   const seg = new Segment(core.segmentDeps, { context });
//   const r = seg.op({ op: 'commit' });
//   if (r.type === 'committed') receipt = core.learn(r.units);
//   core.undoLearn(receipt, 2);   // 上屏后退格删了 2 个字
//   core.close();

import type { Subscription } from 'rxjs';

import type { CloudOptions } from './cloud/index.ts';
import type { Engine, EngineOptions, Scheme, SysDict } from './engine/index.ts';
import type { LearnReceipt } from './learn/learner.ts';
import type { PersistOptions } from './learn/persist.ts';
import type { SegmentDeps, Unit } from './segment/index.ts';

import { join } from 'node:path';

import { Cloud } from './cloud/index.ts';
import { MSPY, openEngine } from './engine/index.ts';
import { LOCAL_KEEP_WITH_CLOUD } from './learn/backup.ts';
import { Learner } from './learn/learner.ts';
import { UserLexicon, unixNow } from './learn/lexicon.ts';
import { startPersistence } from './learn/persist.ts';
import { UserStore } from './learn/store.ts';

/** 数据目录里用户数据的文件名和备份目录（architecture 第 8 节）。 */
export const USERDB_FILE = 'user.db';
export const BACKUP_DIR = 'backups';

export interface CoreOptions {
  dataDir: string;
  /** user.db 的位置，默认数据目录下的 user.db；':memory:' 只在内存里（测试、评测） */
  userDb?: string;
  engine?: Omit<EngineOptions, 'lexicon'>;
  /** 自动写库和每日备份（本机的和 R2 上的）；false 关掉（测试、评测） */
  persist?: false | Partial<PersistOptions>;
  /** 测试里换掉网络、机器编号、日志 */
  cloud?: Partial<Omit<CloudOptions, 'dataDir' | 'store' | 'backupDir'>>;
  /** 当前时间，Unix 秒（测试用） */
  now?: () => number;
}

/** 按一个双拼方案打字要用的几样。词库、语法模型和 user.db 是同一份，学到的词哪个方案都能用。 */
export interface Typing {
  readonly dict: SysDict;
  readonly lexicon: UserLexicon;
  readonly learner: Learner;
  /** 开段用：解码器查叠了用户词库的词库，M-S-d 删进用户词库 */
  readonly segmentDeps: SegmentDeps;
}

export interface Core {
  readonly engine: Engine;
  readonly store: UserStore;
  readonly lexicon: UserLexicon;
  readonly learner: Learner;
  /** 备份放在哪：每日备份和导入前的备份 */
  readonly backupDir: string;
  /** R2 上的备份；第一次用到时才生成这台电脑的标识 */
  readonly cloud: Cloud;
  /** 微软双拼的，测试和工具用 */
  readonly segmentDeps: SegmentDeps;
  /** 换一个双拼方案；上面的 lexicon、learner、segmentDeps 都是微软双拼的 */
  typing(scheme: Scheme): Typing;
  /** 学一段提交；回执只留在内存里，给上屏后退格撤回学习用 */
  learn(units: readonly Unit[], autoSpace?: boolean, english?: boolean): LearnReceipt;
  /** 上屏后退格删掉了这段末尾的 deleted 个字 */
  undoLearn(receipt: LearnReceipt, deleted: number): void;
  close(): void;
}

export function openCore(opts: CoreOptions): Core {
  const now = opts.now ?? unixNow;
  const store = new UserStore(opts.userDb ?? join(opts.dataDir, USERDB_FILE), { now });
  let engine: Engine;
  let lexicon!: UserLexicon;
  try {
    engine = openEngine(opts.dataDir, {
      ...opts.engine,
      lexicon: (dict) => (lexicon = new UserLexicon(dict, store, { now })),
    });
  } catch (err) {
    store.close();
    throw err;
  }
  const learner = new Learner(engine.dict, store, { now });
  const segmentDepsOf = (scheme: Scheme, lex: UserLexicon, l: Learner): SegmentDeps => ({
    scheme,
    createDecoder: () => engine.decoderFor(lex),
    deleteWord: (w) => l.deleteWord(w),
    english: learner.english,
    emoji: (word) => engine.dict.emoji(word),
  });
  const segmentDeps = segmentDepsOf(MSPY, lexicon, learner);
  // 每个方案第一次用到时建一份；自己写的布局改一次就是一个新方案，旧的没有段在用时随它回收
  const typings = new WeakMap<Scheme, Typing>([[MSPY, { dict: engine.dict, lexicon, learner, segmentDeps }]]);
  const typing = (scheme: Scheme): Typing => {
    let t = typings.get(scheme);
    if (!t) {
      const dict = engine.dict.withScheme(scheme);
      const lex = new UserLexicon(dict, store, { now });
      const l = new Learner(dict, store, { now });
      typings.set(scheme, (t = { dict, lexicon: lex, learner: l, segmentDeps: segmentDepsOf(scheme, lex, l) }));
    }
    return t;
  };
  const backupDir = join(opts.dataDir, BACKUP_DIR);
  let cloud: Cloud | null = null;
  const openCloud = () => (cloud ??= new Cloud({ ...opts.cloud, dataDir: opts.dataDir, store, backupDir }));
  let persist: Subscription | null = null;
  let closed = false;
  if (opts.persist !== false && store.path !== ':memory:') {
    // 先看 R2 上有没有靠得住的备份，再决定本机留多少
    const keep = () => (openCloud().healthy ? { count: LOCAL_KEEP_WITH_CLOUD } : undefined);
    persist = startPersistence(store, { backupDir, keep, ...opts.persist });
    persist.add(openCloud().start());
  }
  return {
    engine,
    store,
    lexicon,
    learner,
    backupDir,
    get cloud() {
      return openCloud();
    },
    segmentDeps,
    typing,
    learn: (units, autoSpace = true, english = true) => learner.learn(units, autoSpace, english),
    undoLearn: (receipt, deleted) => learner.undo(receipt, deleted),
    close() {
      if (closed) return;
      closed = true;
      persist?.unsubscribe();
      store.close();
      engine.close();
    },
  };
}
