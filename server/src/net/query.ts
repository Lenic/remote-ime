// 调试查询（query 消息）：只读，给命令行模拟客户端看服务端里的东西，不改任何数据。
//
//   word <双拼编码>  这串编码的读音、最后用的候选（叠了用户词库）、系统词库、学到的词、隐藏的词
//   word <汉字>      学到的这个词（各个读音）、隐藏的、含它的搭配（次数最多的 10 条）
//   learned          这个连接最近一次提交学了什么（撤回过几个字）
//   stats            用户词库的条数、改动版本、是否有没写盘的改动
//   app [bundle id]  应用的中英设置；不给 id 时列出全部
//   segs             服务端这个连接上开着的段（和客户端副本对照）；粘贴的内容只写有几个字，客户端会把结果写进日志
//
// 结果是一个普通的 JSON 对象，客户端自己排版。不在服务端打日志（里面可能有上屏文字）。

import type { Core, Typing } from '../core.ts';
import type { LearnReceipt } from '../learn/learner.ts';
import type { Segment } from '../segment/index.ts';

import type { QueryKind } from './protocol.ts';

import { readingsOf, splitKeys } from '../engine/index.ts';
import { redactState } from '../segment/index.ts';

import { ProtocolError } from './protocol.ts';

/** 查询要用到的会话里的东西。 */
export interface QueryContext {
  core: Core;
  /** 现在的双拼方案 */
  typing: Typing;
  lastLearn: { segId: string; receipt: LearnReceipt } | null;
  segs: ReadonlyMap<string, Segment>;
  app: string;
}

const LIMIT = 10;
const round = (x: number) => Math.round(x * 100) / 100;

export function runQuery(ctx: QueryContext, what: QueryKind, arg: string, seq: number): unknown {
  const { core, typing } = ctx;
  const store = core.store;
  switch (what) {
    case 'word': {
      const a = arg.trim();
      if (!a) throw new ProtocolError('bad_message', 'word 要给双拼编码（如 vhsjfg）或汉字（如 张三丰）', seq);
      if (/^[a-z;]+$/.test(a)) {
        const { pairs, pending } = splitKeys(a);
        const readings = readingsOf(pairs, typing.dict.pairs);
        if (pending || !readings) return { code: a, readings: null, note: '不是完整的双拼音节' };
        return {
          code: a,
          readings,
          lexicon: typing.lexicon
            .lookup(pairs, LIMIT)
            .map((e) => ({ text: e.text, weight: round(e.weight), ...(e.made ? { made: true } : {}) })),
          sys: typing.dict.lookup(pairs, LIMIT).map((e) => ({ text: e.text, weight: round(e.weight) })),
          user: readings.flatMap((r) => [...store.wordsAt(r)]),
          hidden: readings.flatMap((r) => [...(store.hiddenAt(r) ?? [])].map((text) => ({ pinyin: r, text }))),
        };
      }
      const data = store.snapshot();
      return {
        text: a,
        user: data.words.filter((w) => w.text === a),
        hidden: data.hidden.filter((h) => h.text === a),
        pairs: data.pairs
          .filter((p) => p.prev === a || p.next === a)
          .sort((x, y) => y.count - x.count)
          .slice(0, LIMIT),
      };
    }
    case 'learned': {
      const l = ctx.lastLearn;
      if (!l) return null;
      return { segId: l.segId, length: l.receipt.length, deleted: l.receipt.deleted, changes: l.receipt.changes };
    }
    case 'stats': {
      const data = store.snapshot();
      return {
        words: data.words.length,
        made: data.words.filter((w) => w.made).length,
        pairs: data.pairs.length,
        hidden: data.hidden.length,
        apps: store.apps().length,
        version: store.version,
        dirty: store.dirty,
      };
    }
    case 'app': {
      const id = arg.trim();
      if (id) return { current: ctx.app, row: store.app(id) ?? null };
      return { current: ctx.app, rows: store.apps(), sites: store.sites() };
    }
    case 'segs':
      return [...ctx.segs].map(([segId, s]) => ({ segId, state: redactState(s.state()) }));
  }
}
