// 手机自己转换：把服务端的引擎、会话和词库原样搬进键盘，在 JavaScriptCore 里跑。
// 客户端那边以为连着一台电脑：发来的、回过去的都是协议里的消息，只是不走网络。
// Swift 那边是 Kit 的 Local/LocalEngine.swift。词库怎么和电脑对见 docs/architecture.md 8.4。

import type { Core } from '../../../server/src/core.ts';
import type { Scheme } from '../../../server/src/engine/index.ts';
import type { PeerFile } from '../../../server/src/learn/merge.ts';
import type { Config } from '../../../server/src/net/config.ts';
import type { LearnPartMsg, ServerMessage } from '../../../server/src/net/protocol.ts';
import type { Scorer } from '../../../server/src/rerank/index.ts';

import { openCore } from '../../../server/src/core.ts';
import { parseFile, phoneStamp, toFile } from '../../../server/src/learn/merge.ts';
import { checkConfig, DEFAULT_CONFIG, schemeOf } from '../../../server/src/net/config.ts';
import { parseClientMessage, PROTOCOL_VERSION, ProtocolError } from '../../../server/src/net/protocol.ts';
import { Session } from '../../../server/src/net/session.ts';

declare const nativeScore: (id: number, context: string, texts: readonly string[]) => void;
declare const nativeSend: (text: string) => void;
declare const nativeRecord: (ms: number, late: boolean) => void;
/** 问连着的电脑一句，回答从 answered() 来 */
declare const nativeRequest: (id: number, text: string) => void;
declare const nativeSynced: (problem: string | null) => void;
declare const nativeUnsent: (on: boolean) => void;
declare const nativeProblem: (why: string) => void;

/** 引擎的分数里模型乘 3（segment/judge.ts），那是照电脑上的模型调的；VimeML 在公开句子上乘 2 最好。 */
const SCALE = 2 / 3;
/** 学到的词改了以后多久写进文件 */
const FLUSH_MS = 1000;
/** 交给电脑时一块最多多少字符：服务端一条最多收 64 KB，一个汉字 3 字节 */
const PART_CHARS = 12_000;
/** 电脑合好的那份在手机的词库里叫这个，换了电脑就换成那台的 */
const COMPUTER = 'computer';

/** 一次算一个；正在算时只留最新来问的，和服务端的 Reranker 一样。 */
class VimeScorer implements Scorer {
  ready = false;
  private nextId = 1;
  private running: { id: number; done: (s: number[] | null) => void } | null = null;
  private queued: { context: string; texts: readonly string[]; done: (s: number[] | null) => void } | null = null;

  score(context: string, texts: readonly string[]): Promise<readonly number[] | null> {
    if (!this.ready) return Promise.resolve(null);
    return new Promise((done) => {
      this.queued?.done(null);
      this.queued = { context, texts, done };
      this.next();
    });
  }
  warm(context: string): void {
    if (context && !this.queued) void this.score(context, []);
  }
  record(ms: number, late: boolean): void {
    nativeRecord(ms, late);
  }
  scored(id: number, scores: number[] | null): void {
    if (this.running?.id !== id) return;
    const { done } = this.running;
    this.running = null;
    done(scores && scores.map((s) => s * SCALE));
    this.next();
  }
  private next(): void {
    if (this.running || !this.queued) return;
    const q = this.queued;
    this.queued = null;
    this.running = { id: this.nextId++, done: q.done };
    nativeScore(this.running.id, q.context, q.texts);
  }
}

const reranker = new VimeScorer();
let core: Core | null = null;
let session: Session | null = null;
let last: Promise<void> = Promise.resolve();
const send = (m: ServerMessage) => nativeSend(JSON.stringify(m));

// ---------- 配置 ----------

let config: Config = DEFAULT_CONFIG;
/** 电脑上的方案：在电脑上开的段，断线后到这里接着打，要照它 */
let computerScheme: Scheme = schemeOf(DEFAULT_CONFIG);

/** 断线时开着的段用哪个方案；不是在这里开的，就是电脑上开的。 */
class Dropped extends Map<string, Scheme> {
  override get(segId: string): Scheme {
    return super.get(segId) ?? computerScheme;
  }
}
const dropped = new Dropped();

/** 电脑的版本可能和这里的不同：认得的、合法的才用。 */
function configure(raw: string, scheme: string): void {
  const given = raw ? ((JSON.parse(raw) as { config?: Partial<Config> }).config ?? {}) : {};
  const next = { ...DEFAULT_CONFIG };
  for (const [k, v] of Object.entries(given)) {
    if (!(k in DEFAULT_CONFIG)) continue;
    try {
      checkConfig({ [k]: v });
      Object.assign(next, { [k]: v });
    } catch {
      // 不认识的值：用默认的
    }
  }
  const choose = (id: string): Config => {
    const c = { ...next, shuangpin: id } as Config;
    try {
      checkConfig({ shuangpin: c.shuangpin });
      if (id !== 'custom' || c.shuangpinLayout) return c;
    } catch {
      // 以后去掉了的方案
    }
    return { ...next, shuangpin: DEFAULT_CONFIG.shuangpin };
  };
  const computer = choose(next.shuangpin);
  computerScheme = schemeOf(computer);
  config = scheme ? choose(scheme) : computer;
}

// ---------- 打字 ----------

async function receive(raw: string): Promise<void> {
  const started = performance.now();
  try {
    const m = parseClientMessage(raw);
    if (m.type === 'hello') {
      session = new Session({ core: core!, config: () => config, dropped, reranker });
      const scheme = schemeOf(config);
      return send({
        type: 'hello.ok',
        seq: m.seq,
        version: PROTOCOL_VERSION,
        server: { name: 'remote-ime', version: 'local', bar: '', computer: '这台手机' },
        config,
        semicolonKey: scheme.usesSemicolon,
        scheme: scheme.name,
      });
    }
    if (!session) return;
    if (m.type === 'typing.capture' || m.type === 'typing.key' || m.type === 'learn.put' || m.type === 'learn.get')
      return send({ type: 'ack', seq: m.seq });
    const reply = session.handle(m);
    const out = session.needsModel(reply) ? await session.refine(reply, started) : reply;
    send(
      out.type === 'seg.state' || out.type === 'seg.committed' || out.type === 'seg.cancelled'
        ? { ...out, ms: Math.round((performance.now() - started) * 10) / 10 }
        : out,
    );
  } catch (err) {
    if (!(err instanceof ProtocolError)) throw err;
    send(err.toMessage());
  }
}

// ---------- 词库 ----------

/** setting 表里记的几样 */
const UNSENT = 'phone.unsent';
const REVISION = 'phone.revision';
const WHICH = 'phone.computer'; // { id, epoch, etag }：手里电脑那份是哪台的、那台最近一次导入是什么时候

function open(dataDir: string, wordsDir: string): void {
  try {
    core = openCore({ dataDir, userDb: wordsDir ? `${wordsDir}/user.db` : ':memory:', persist: false });
  } catch (err) {
    // 词库坏了也要能打字；文件留着不动
    nativeProblem(`手机上学到的词读不出来，这次先不用：${err instanceof Error ? err.message : String(err)}`);
    core = openCore({ dataDir, userDb: ':memory:', persist: false });
  }
  const { store } = core;
  store.merging = true;
  let seen = store.ownVersion;
  let unsent = store.setting(UNSENT) === '1';
  let timer: ReturnType<typeof setTimeout> | undefined;
  nativeUnsent(unsent);
  store.onChange(() => {
    timer ??= setTimeout(() => {
      timer = undefined;
      store.flush();
    }, FLUSH_MS);
    if (store.ownVersion === seen) return;
    seen = store.ownVersion;
    unsent = store.setting(UNSENT) === '1';
    if (!unsent) {
      store.setSetting(UNSENT, '1');
      nativeUnsent(true);
    }
  });
}

const waiting = new Map<number, (text: string | null) => void>();
let asked = 0;
async function request<T>(m: object): Promise<T> {
  const text = await new Promise<string | null>((done) => {
    waiting.set(++asked, done);
    nativeRequest(asked, JSON.stringify(m));
  });
  if (text === null) throw new Error('和电脑断开了');
  const r = JSON.parse(text) as { type: string; code?: string; message?: string };
  if (r.code === 'unknown_type') throw new Error('电脑上的服务端太旧，要更新了才能同步词库');
  if (r.type === 'error') throw new Error(r.message);
  return r as T;
}

/** 把自己学的整份交给电脑：不是只交新的，电脑那边整份换掉，所以交几次都不会多算。 */
async function put(): Promise<void> {
  const { store } = core!;
  let revision = Number(store.setting(REVISION) ?? 0);
  const unsent = store.setting(UNSENT) === '1';
  if (unsent) {
    revision = Math.max(revision + 1, Math.floor(Date.now() / 1000));
    store.setSetting(REVISION, String(revision));
  }
  if (!revision) return; // 从来没学过
  const version = store.ownVersion;
  const text = JSON.stringify(toFile(store.record(), '', phoneStamp(revision)));
  const parts = Math.ceil(text.length / PART_CHARS);
  for (let part = 0; part < parts; part++)
    await request({ type: 'learn.put', part, parts, data: text.slice(part * PART_CHARS, (part + 1) * PART_CHARS) });
  if (!unsent || store.ownVersion !== version) return; // 交的工夫里又学了，下次再交
  store.setSetting(UNSENT, undefined);
  nativeUnsent(false);
}

/** 取电脑合好的那份，换掉手里原来的。 */
async function get(): Promise<void> {
  const { store } = core!;
  const had = JSON.parse(store.setting(WHICH) ?? '{}') as { id?: string; epoch?: number; etag?: string };
  let text = '';
  let r: LearnPartMsg;
  let part = 0;
  do {
    r = await request<LearnPartMsg>({ type: 'learn.get', part, ...(had.etag ? { have: had.etag } : {}) });
    text += r.data;
  } while (++part < r.parts);
  if (!r.parts) return;
  const { record } = parseFile(JSON.parse(text));
  const which = { id: r.computer, epoch: record.epoch, etag: r.etag };
  if (store.joined) {
    // 那台电脑导入过，手机在那以前学的跟着不算；刚换到另一台电脑时不跟，它以前的导入和这里无关
    const now = store.record().epoch;
    record.epoch = had.id === r.computer && record.epoch > (had.epoch ?? 0) ? Math.max(record.epoch, now) : now;
  }
  // 手机上存的是原文，不压缩（shims/node.ts）
  const data = JSON.stringify(toFile(record, '', '')) as unknown as PeerFile['data'];
  store.putPeers([{ id: COMPUTER, etag: r.etag, name: '', data, record }]);
  store.setSetting(WHICH, JSON.stringify(which));
}

async function sync(full: boolean): Promise<void> {
  try {
    await put();
    if (full) await get();
    nativeSynced(null);
  } catch (err) {
    nativeSynced(err instanceof Error ? err.message : String(err));
  }
}

Object.assign(globalThis, {
  remoteIme: {
    /** 打开词库。wordsDir 是放手机学到的词的文件夹，空的就只放在内存里。 */
    open,
    configure,
    receive(raw: string) {
      last = last.then(() => receive(raw));
    },
    /** 键盘收起来、换到电脑那条线路 */
    close() {
      session?.close();
      session = null;
      core?.store.flush();
    },
    /** 整个要放掉了 */
    shut() {
      session?.close();
      core?.close();
    },
    modelReady(ready: boolean) {
      reranker.ready = ready;
    },
    scored: (id: number, scores: number[] | null) => reranker.scored(id, scores),
    sync: (full: boolean) => void sync(full),
    answered(id: number, text: string | null) {
      const done = waiting.get(id);
      waiting.delete(id);
      done?.(text);
    },
  },
});
