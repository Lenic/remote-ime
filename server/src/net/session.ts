// 一个连接鉴权之后的会话（docs/architecture.md 第 2、3、6 节）：把 seg.* 等消息转成段状态机的调用，
// 每条请求回一条消息。全是普通的同步函数，不碰网络，方便直接写测试、量延迟；网络和计时在 server.ts。
//
// 会话里放的东西：
//   segs        这个连接上开着的段（segId → Segment），提交或取消就去掉；断开时全部丢掉，客户端重连后 seg.resume
//   app         macOS 的前台应用（app.focus），没有就是 ''
//   lastCommits 每个应用上次提交的那段文字和时间，只在内存里、过 lastCommitTtlMs 就不用（读不到光标前文字时当上下文）
//   lastLearn   最近一次提交的学习回执，给上屏后退格撤回学习用
//   recent      每个应用里最近的 180 个字，只给整句小模型看（rerank/recent.ts）
//
// handle() 先照引擎的结果回；整句小模型能用时，refine() 再等它挑，等到了、或者到了时间上限才发给客户端。
//
// 段用开段时的双拼方案，换了方案从下一段起才用新的。断线时开着的段用哪个方案记在 dropped 里（各连接共用），重连后接着用。
//
// 不记上屏文字：上面几样只在内存里，连接断开就没了，也不写日志。粘贴进段里的内容连内存里也不留，上屏后只剩占位。

import type { Core } from '../core.ts';
import type { Scheme } from '../engine/index.ts';
import type { Learner, LearnReceipt } from '../learn/learner.ts';
import type { Scorer } from '../rerank/index.ts';
import type { Lang, PlainOp, SegmentResult } from '../segment/index.ts';

import type { Config } from './config.ts';
import type {
  ClientMessage,
  LearnGetMsg,
  LearnPutMsg,
  SegStartMsg,
  ServerMessage,
  TypingCaptureMsg,
  TypingKeyMsg,
} from './protocol.ts';

import { RecentText } from '../rerank/index.ts';
import { committedContext, openQuotes, Segment, SegmentClosedError } from '../segment/index.ts';

import { schemeOf, segmentOptions } from './config.ts';
import { MAX_SEGMENTS, ProtocolError, resumeOf } from './protocol.ts';
import { runQuery } from './query.ts';

export interface SessionDeps {
  core: Core;
  /** 现在的配置（设置改了以后新开的段用新配置） */
  config: () => Config;
  /** 断线时还开着的段用的双拼方案：segId → 方案，各连接共用一份 */
  dropped?: Map<string, Scheme>;
  /** 整句小模型；不给就只用引擎 */
  reranker?: Scorer;
  /** 毫秒时间，测试用 */
  now?: () => number;
}

/** dropped 里最多记几段，再多就去掉最早的。 */
const MAX_DROPPED = 100;

/** 取字符串的最后 n 个字（按码点）。 */
export function lastChars(s: string, n: number): string {
  if (n <= 0) return '';
  const chars = Array.from(s);
  return chars.length <= n ? s : chars.slice(-n).join('');
}

/** 一个应用上次提交的那段：只在内存里。 */
interface LastCommit {
  text: string;
  at: number;
  /** 这一段前面还没闭合的左引号 */
  quotes: string;
}

/** 归会话管的消息；远程打字的由 typing.ts 处理，手机的词库由 phone-words.ts 处理。 */
export type SessionMessage = Exclude<ClientMessage, TypingCaptureMsg | TypingKeyMsg | LearnPutMsg | LearnGetMsg>;

export class Session {
  private readonly deps: SessionDeps;
  private readonly now: () => number;
  private readonly segs = new Map<string, Segment>();
  private app = '';
  /** 浏览器里现在的网站；不是浏览器时没有 */
  private site: string | undefined;
  private readonly lastCommits = new Map<string, LastCommit>();
  private readonly recent = new RecentText();
  private lastLearn: { segId: string; receipt: LearnReceipt; learner: Learner } | null = null;

  constructor(deps: SessionDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  /** 开着的段有几个。 */
  get openSegments(): number {
    return this.segs.size;
  }

  /** 处理一条鉴权之后的消息，回一条消息；出错时回 error（连接不断）。 */
  handle(msg: SessionMessage): ServerMessage {
    try {
      return this.dispatch(msg);
    } catch (err) {
      if (err instanceof ProtocolError) return err.toMessage();
      const segId = 'segId' in msg ? msg.segId : undefined;
      if (err instanceof SegmentClosedError) {
        if (segId !== undefined) this.segs.delete(segId);
        return new ProtocolError('no_segment', '这一段已经结束', msg.seq, segId).toMessage();
      }
      if (err instanceof RangeError) return new ProtocolError('bad_message', err.message, msg.seq, segId).toMessage();
      console.error('[remote-ime] 处理消息出错：', err instanceof Error ? err.stack : err);
      return new ProtocolError('internal', '服务端内部出错', msg.seq, segId).toMessage();
    }
  }

  /** 连接断开：丢掉所有段。 */
  close(): void {
    const { dropped } = this.deps;
    if (dropped) {
      for (const [segId, seg] of this.segs) {
        dropped.delete(segId); // 重新放到最后
        dropped.set(segId, seg.scheme);
        if (dropped.size > MAX_DROPPED) dropped.delete(dropped.keys().next().value!);
      }
    }
    this.segs.clear();
    this.lastLearn = null;
    this.lastCommits.clear();
    this.recent.clear();
  }

  /** 要不要接着 refine()：回的是段的内容，而且这一段还有要问模型的。 */
  needsModel(reply: ServerMessage): boolean {
    if (reply.type !== 'seg.state') return false;
    const seg = this.segs.get(reply.segId);
    if (!this.reranker) seg?.dropJudge();
    return !!seg?.ask();
  }

  /**
   * 让模型挑这一段的整句、排候选，回换过的内容。最多等 rerankWaitMs：客户端收到回复以前不发下一个键，等太久打字就卡。
   * 到时间还没算完就先出现在的，算完的结果留给下一个键。started 是收到这条消息的时间（performance.now()）。
   */
  async refine(reply: ServerMessage, started: number): Promise<ServerMessage> {
    const { reranker } = this;
    const seg = reply.type === 'seg.state' ? this.segs.get(reply.segId) : undefined;
    if (reply.type !== 'seg.state' || !seg || !reranker) return reply;
    let timer: NodeJS.Timeout | undefined;
    // 客户端等 keyTimeoutMs 还没收到回复就当断线，所以最多等到它的一半
    const { rerankWaitMs, keyTimeoutMs } = this.deps.config();
    const left = Math.min(rerankWaitMs, keyTimeoutMs / 2) - (performance.now() - started);
    const timeout = new Promise<'late'>((ok) => (timer = setTimeout(ok, Math.max(0, left), 'late')));
    let late = false;
    try {
      for (let q = seg.ask(); q && !late; q = seg.ask()) {
        const asked = q;
        const scores = reranker.score(q.context, q.texts);
        const got = await Promise.race([scores, timeout]);
        if (got === 'late') {
          late = true;
          void scores.then((s) => s && seg.answerLate(asked, s));
        } else if (got) seg.answer(q, got);
        else break;
      }
      seg.giveUp();
      return { ...reply, state: seg.state() };
    } catch (err) {
      console.error('[remote-ime] 让整句小模型挑的时候出错，照没挑过的来：', err instanceof Error ? err.stack : err);
      return reply;
    } finally {
      clearTimeout(timer);
      reranker.record(performance.now() - started, late);
    }
  }

  /** 能用的整句小模型；没装、还没读完、停了是没有。 */
  private get reranker(): Scorer | undefined {
    const { reranker } = this.deps;
    return reranker?.ready ? reranker : undefined;
  }

  private dispatch(msg: SessionMessage): ServerMessage {
    const { core } = this.deps;
    switch (msg.type) {
      case 'hello':
        throw new ProtocolError('bad_message', '已经登录过了', msg.seq);
      case 'ping':
        return { type: 'pong', seq: msg.seq };
      case 'seg.start':
        return this.start(msg);
      case 'seg.resume': {
        this.checkRoom(msg.segId, msg.seq);
        const config = this.deps.config();
        const scheme = this.deps.dropped?.get(msg.segId) ?? schemeOf(config);
        let seg: Segment;
        try {
          const r = resumeOf(msg);
          seg = Segment.resume(
            core.typing(scheme).segmentDeps,
            { ...r, ...this.longContext(r.context === undefined ? {} : { context: r.context }, config) },
            segmentOptions(config),
          );
        } catch (err) {
          if (err instanceof RangeError) throw new ProtocolError('bad_resume', err.message, msg.seq, msg.segId);
          throw err;
        }
        this.deps.dropped?.delete(msg.segId);
        this.segs.set(msg.segId, seg);
        return { type: 'seg.state', seq: msg.seq, segId: msg.segId, state: seg.state() };
      }
      case 'seg.key':
        return this.result(msg.seq, msg.segId, this.seg(msg.seq, msg.segId).key(msg.key, msg));
      case 'seg.op': {
        const seg = this.seg(msg.seq, msg.segId);
        const r =
          msg.op === 'pick' || msg.op === 'toggleChange' || msg.op === 'toWord'
            ? seg.op({ op: msg.op, index: msg.index! })
            : seg.op({ op: msg.op } as PlainOp);
        return this.result(msg.seq, msg.segId, r);
      }
      case 'seg.paste':
        return this.result(msg.seq, msg.segId, this.seg(msg.seq, msg.segId).paste(msg.text));
      case 'commit.undo': {
        // 只管这个连接最近一次提交的那段；segId 对不上（已经又提交了别的段）就不动
        if (this.lastLearn?.segId === msg.segId) this.lastLearn.learner.undo(this.lastLearn.receipt, msg.deleted);
        return { type: 'ack', seq: msg.seq };
      }
      case 'app.focus':
        this.app = msg.app;
        this.site = msg.site;
        if (msg.site !== undefined) {
          // 浏览器自己不存状态；以前按应用记下的那一行用不着了
          core.store.deleteApp(msg.app);
          return { type: 'app.lang', seq: msg.seq, app: msg.app, site: msg.site, lang: this.siteLang(msg.site) };
        }
        this.remember(msg.app, msg.name);
        return { type: 'app.lang', seq: msg.seq, app: msg.app, lang: this.enterLang(msg.app) };
      case 'app.lang': {
        if (msg.site !== undefined) {
          core.store.setSiteLang(msg.site, msg.lang);
          return { type: 'ack', seq: msg.seq };
        }
        core.store.putApp({ id: msg.app, mode: 'last', ...core.store.app(msg.app), last: msg.lang });
        return { type: 'ack', seq: msg.seq };
      }
      case 'query': {
        const typing = core.typing(schemeOf(this.deps.config()));
        const ctx = { core, typing, lastLearn: this.lastLearn, segs: this.segs, app: this.app };
        return {
          type: 'query.result',
          seq: msg.seq,
          what: msg.what,
          result: runQuery(ctx, msg.what, msg.arg ?? '', msg.seq),
        };
      }
    }
  }

  /** 设置页改了一个应用的设置：它正在前台，就回要推给客户端的消息（不带 seq），不用等下次切换应用。 */
  appChanged(app: string): ServerMessage | null {
    return app === this.app && this.site === undefined ? { type: 'app.lang', app, lang: this.enterLang(app) } : null;
  }

  /** 和 appChanged 一样，改的是一个网站。 */
  siteChanged(site: string): ServerMessage | null {
    return site === this.site ? { type: 'app.lang', app: this.app, site, lang: this.siteLang(site) } : null;
  }

  /** 记下用过这个应用（设置页的列表从这里来）；名字变了（换了系统语言）跟着改。 */
  private remember(app: string, name: string | undefined): void {
    const { store } = this.deps.core;
    const row = store.app(app);
    if (!row || (name && name !== row.name))
      store.putApp({ id: app, mode: 'last', last: null, ...row, ...(name ? { name } : {}) });
  }

  /** 进入一个应用时的中英状态：按这个应用的设置；记住上次状态而又没记过时是英文（需求、架构 6.1）。 */
  private enterLang(app: string): Lang {
    const row = this.deps.core.store.app(app);
    if (!row) return 'en';
    if (row.mode === 'zh' || row.mode === 'en') return row.mode;
    return row.last ?? 'en';
  }

  /** 进入一个网站时的中英状态。没记过的是英文，而且不记下来：不然这张表就成了浏览记录。 */
  private siteLang(site: string): Lang {
    const row = this.deps.core.store.site(site);
    if (!row) return 'en';
    return row.mode === 'last' ? (row.last ?? 'en') : row.mode;
  }

  private start(msg: SegStartMsg): ServerMessage {
    this.checkRoom(msg.segId, msg.seq);
    const config = this.deps.config();
    const seg = new Segment(
      this.deps.core.typing(schemeOf(config)).segmentDeps,
      {
        ...(msg.lang ? { lang: msg.lang } : {}),
        context: this.contextFor(msg, config),
        openQuotes: this.quotesFor(msg, config),
        ...this.longContext(msg, config),
        ...(msg.keys ? { keys: msg.keys } : {}),
        ...(msg.near ? { near: msg.near } : {}),
        ...(msg.text ? { text: msg.text } : {}),
      },
      segmentOptions(config),
    );
    this.segs.set(msg.segId, seg);
    return { type: 'seg.state', seq: msg.seq, segId: msg.segId, state: seg.state() };
  }

  /** 光标前的文字，看引号用：客户端读到的；读不到时用这个应用上次提交的那段里还在光标前的部分。 */
  private contextFor(msg: SegStartMsg, config: Config): string {
    if (msg.context !== undefined) return lastChars(msg.context, config.contextChars);
    const last = msg.lastCommit ? this.lastCommit(config) : undefined;
    if (!last) return '';
    return lastChars(Array.from(last.text).slice(0, msg.lastCommit).join(''), config.contextChars);
  }

  /** 给小模型看的上文，开段时就让它先算；模型不能用时不给，段就全照引擎的来。不参考光标前的字时也不用以前的。 */
  private longContext(msg: Pick<SegStartMsg, 'context' | 'lastCommit'>, config: Config): { longContext?: string } {
    const { reranker } = this;
    if (!reranker) return {};
    const kept = msg.lastCommit && this.lastCommit(config) ? msg.lastCommit : undefined;
    const longContext =
      config.contextChars > 0
        ? this.recent.before(this.place, {
            ...(msg.context === undefined ? {} : { context: msg.context }),
            ...(kept ? { kept } : {}),
          })
        : '';
    reranker.warm(longContext);
    return { longContext };
  }

  /** 记最近文字时算哪里的：应用，浏览器里再分网站。 */
  private get place(): string {
    return this.site === undefined ? this.app : `${this.app} ${this.site}`;
  }

  private lastCommit(config: Config): LastCommit | undefined {
    const last = this.lastCommits.get(this.app);
    return last && this.now() - last.at <= config.lastCommitTtlMs ? last : undefined;
  }

  /**
   * 段前面同一行里还没闭合的左引号：段里的下一个引号出左边还是右边看它（需求第 7 节）。
   * 读到的文字里有整行就照它数。只读到半行、左引号可能在更前面时，光标还紧跟在上次提交的后面就用记着的；
   * 读不到时也用记着的。
   */
  private quotesFor(msg: SegStartMsg, config: Config): string {
    const { context } = msg;
    const last = this.lastCommit(config);
    if (context === undefined) {
      if (!last || !msg.lastCommit) return '';
      return openQuotes(last.quotes + Array.from(last.text).slice(0, msg.lastCommit).join(''));
    }
    const whole = context.includes('\n') || Array.from(context).length < config.contextChars;
    if (whole || !last?.text || !(context.endsWith(last.text) || last.text.endsWith(context)))
      return openQuotes(context);
    return openQuotes(last.quotes + last.text);
  }

  private checkRoom(segId: string, seq: number): void {
    if (!this.segs.has(segId) && this.segs.size >= MAX_SEGMENTS) {
      throw new ProtocolError('too_many_segments', `同时开着的段不能超过 ${MAX_SEGMENTS} 个`, seq, segId);
    }
  }

  private seg(seq: number, segId: string): Segment {
    const seg = this.segs.get(segId);
    if (!seg) throw new ProtocolError('no_segment', '没有这一段（服务端重启过，或已经提交、取消）', seq, segId);
    return seg;
  }

  private result(seq: number, segId: string, r: SegmentResult): ServerMessage {
    switch (r.type) {
      case 'state':
        return { type: 'seg.state', seq, segId, state: r.state };
      case 'cancelled':
        this.segs.delete(segId);
        return { type: 'seg.cancelled', seq, segId };
      case 'committed': {
        // 按这一段自己的配置学，和上屏的文字、出没出过英文候选对得上（段开着时可能刚改过设置）
        const seg = this.segs.get(segId)!;
        const { autoSpace, englishCandidates } = seg.options;
        this.segs.delete(segId);
        // 段已经结束了，学习出错也要把文字回给客户端，不然打的整段就没了
        this.lastLearn = null;
        try {
          const { learner } = this.deps.core.typing(seg.scheme);
          this.lastLearn = { segId, receipt: learner.learn(r.units, autoSpace, englishCandidates), learner };
        } catch (err) {
          console.error('[remote-ime] 学习出错，这一段照常上屏：', err instanceof Error ? err.stack : err);
        }
        this.lastCommits.set(this.app, {
          text: committedContext(r.units, autoSpace),
          at: this.now(),
          quotes: seg.openQuotes,
        });
        if (seg.longContext !== undefined) this.recent.add(this.place, seg.longContext, r.units, autoSpace);
        return { type: 'seg.committed', seq, segId, text: r.text };
      }
    }
  }
}
