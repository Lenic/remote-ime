// 引擎评测：311 句整句准确率、每键延迟、段中间编辑的延迟（docs/step0-report.md 的通过标准）。
//
//   pnpm eval                          评测（数据目录默认 ~/.config/remote-ime/，先跑过 pnpm data）
//   pnpm eval --data-dir <目录>        换数据目录
//   pnpm eval --gram buffer            语法模型整份读入（默认 fd：按需读、32 MB 页缓存）
//   pnpm eval --beam 3                 改解码参数做对照实验
//   pnpm eval --context                每句用上一句当光标前文字（模拟连续输入）
//   pnpm eval --skip-edit              只量准确率和段尾打字，不量段中间编辑
//   pnpm eval --changes                只量可能转错的词：几个门槛（配置 fixGap）各能改对多少句、多打扰多少
//   pnpm eval --rerank                 只量让小模型再挑一遍：多对几句、每个字花多久、占多少内存（先跑过 pnpm data model）
//   pnpm eval --json <文件>            把完整结果（含转错的句子）写成 JSON
//
// 评测语料第一次跑时下载到数据目录的 eval/ 下并校验 SHA-256。

import type { Candidate, Engine, SentenceDecoder } from '../../server/src/engine/index.ts';

import type { Item } from './eval/annotate.ts';
import type { Stats } from './eval/score.ts';

import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { openEngine, paginate } from '../../server/src/engine/index.ts';
import { UserLexicon, UserStore } from '../../server/src/learn/index.ts';
import { Reranker } from '../../server/src/rerank/index.ts';

import { defaultDataDir } from './data-dir.ts';
import { loadEvalSet } from './eval/annotate.ts';
import { changesAccuracy } from './eval/changes.ts';
import { CORPUS_FILE, EVAL_DIR } from './eval/corpus.ts';
import { rerankAccuracy } from './eval/rerank.ts';
import { levenshtein, normalize, pct, round, stats } from './eval/score.ts';
import { fetchFiles } from './fetch.ts';

const USAGE = `用法：pnpm eval [--data-dir <目录>] [--gram fd|buffer] [--cache-bytes <字节>] [--beam <n>]
                 [--context] [--skip-edit] [--changes] [--rerank] [--json <文件>]`;

const rssMB = () => Math.round(process.memoryUsage().rss / 1048576);

/** 一个键一个键地打进去，量整句准确率和每键延迟。 */
function accuracy(engine: Engine, items: readonly Item[], useContext: boolean) {
  let exact = 0;
  let edits = 0;
  let goldLen = 0;
  const keyMs: number[] = [];
  const pairMs: number[] = [];
  const wrong: { gold: string; got: string }[] = [];
  let prevGold = '';
  for (const item of items) {
    const dec = engine.createDecoder();
    if (useContext) dec.setContext(prevGold);
    for (const pair of item.pairs) {
      // 第一个键：只显示字母，段的解码结果不变（仍要回一份状态）
      let t = performance.now();
      dec.decode();
      keyMs.push(performance.now() - t);
      t = performance.now();
      dec.push(pair);
      dec.decode();
      const ms = performance.now() - t;
      keyMs.push(ms);
      pairMs.push(ms);
    }
    const got = dec.decode().text;
    const g = normalize(item.gold);
    const p = normalize(got);
    if (g === p) exact++;
    else wrong.push({ gold: item.gold, got });
    edits += levenshtein(p, g);
    goldLen += Array.from(g).length;
    prevGold = item.gold;
  }
  return {
    exact,
    sentenceAccuracy: round((100 * exact) / items.length),
    charAccuracy: round(100 * (1 - edits / goldLen)),
    perKeyMs: stats(keyMs),
    perPairKeyMs: stats(pairMs),
    wrong,
  };
}

/** 段中间编辑：光标左移出候选条、选候选锁定后重算、删字、插键；顺带看第一页候选能不能改对整句。 */
function editBench(engine: Engine, items: readonly Item[]) {
  const candMs: number[] = [];
  const lockMs: number[] = [];
  const deleteMs: number[] = [];
  const insertMs: number[] = [];
  let worst = { ms: 0, syllables: 0, cursor: 0 };
  let fixable = 0;
  let notFixable = 0;
  const fixLocks: number[] = [];
  const build = (pairs: readonly string[]): SentenceDecoder => {
    const d = engine.createDecoder();
    for (const p of pairs) d.push(p);
    d.decode();
    return d;
  };
  for (const item of items) {
    const n = item.pairs.length;
    if (n < 4) continue;
    const d = build(item.pairs);
    for (let cursor = n - 1; cursor >= 0; cursor--) {
      const t = performance.now();
      paginate(d.candidates(cursor));
      const ms = performance.now() - t;
      candMs.push(ms);
      if (ms > worst.ms) worst = { ms: round(ms), syllables: n, cursor };
    }
    const mid = Math.floor(n / 2);
    const c = d.candidates(mid);
    const pick = c[1] ?? c[0];
    if (pick) {
      let t = performance.now();
      d.lock({ start: pick.start, end: pick.end, text: pick.text });
      d.decode();
      lockMs.push(performance.now() - t);
      // 锁定之后继续在段尾打字也要快
      t = performance.now();
      d.push(item.pairs[n - 1]!);
      d.decode();
      lockMs.push(performance.now() - t);
    }
    const d2 = build(item.pairs);
    let t = performance.now();
    d2.remove(mid);
    d2.decode();
    deleteMs.push(performance.now() - t);
    t = performance.now();
    d2.insert(mid, item.pairs[mid]!);
    d2.decode();
    insertMs.push(performance.now() - t);

    // 改错：从左往右找第一个错字，第一页候选里有和原句吻合的就选它（锁定），重复
    const gold = Array.from(normalize(item.gold));
    const d3 = build(item.pairs);
    let locks = 0;
    let ok = true;
    for (let guard = 0; guard < n; guard++) {
      const got = Array.from(normalize(d3.decode().text));
      const first = got.findIndex((ch, i) => ch !== gold[i]);
      if (first < 0) break;
      const page1: Candidate[] = paginate(d3.candidates(first))[0] ?? [];
      const right = page1.find((x) => normalize(x.text) === gold.slice(x.start, x.end).join(''));
      if (!right) {
        ok = false;
        break;
      }
      d3.lock({ start: right.start, end: right.end, text: right.text });
      locks++;
    }
    if (!ok) notFixable++;
    else if (locks > 0) {
      fixable++;
      fixLocks.push(locks);
    }
  }
  return {
    candidatesOnCursorMoveMs: stats(candMs),
    worstCandidateCase: worst,
    redecodeAfterLockMs: stats(lockMs),
    redecodeAfterDeleteMs: stats(deleteMs),
    redecodeAfterInsertMs: stats(insertMs),
    fixWithFirstPage: { fixable, notFixable, locksMedian: pct(fixLocks, 50), locksMax: Math.max(0, ...fixLocks) },
  };
}

/** 开小模型，等它读完；开不起来就说原因。 */
async function openReranker(dataDir: string): Promise<Reranker> {
  const reranker = new Reranker({ dataDir, log: (line) => console.log(line) });
  reranker.setEnabled(true);
  for (;;) {
    const { state, reason } = await reranker.status();
    if (state === 'ready') return reranker;
    if (state !== 'starting') throw new Error(`小模型开不起来${reason ? `：${reason}` : ''}`);
    await new Promise((ok) => setTimeout(ok, 50));
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      'data-dir': { type: 'string' },
      gram: { type: 'string', default: 'fd' },
      'cache-bytes': { type: 'string' },
      beam: { type: 'string' },
      context: { type: 'boolean', default: false },
      'skip-edit': { type: 'boolean', default: false },
      changes: { type: 'boolean', default: false },
      rerank: { type: 'boolean', default: false },
      json: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }
  if (values.gram !== 'fd' && values.gram !== 'buffer') {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  const dataDir = resolve(values['data-dir'] ?? defaultDataDir());
  await fetchFiles([CORPUS_FILE], join(dataDir, EVAL_DIR));
  const { items, sentences, unencodable } = await loadEvalSet(dataDir);

  const rssBefore = rssMB();
  let t = performance.now();
  // 和服务端一样，解码器查叠了用户词库的那一层；用户词库是内存里的空库，所以结果和只用系统词库一样
  const userStore = new UserStore(':memory:');
  const engine = openEngine(dataDir, {
    gram: { load: values.gram, ...(values['cache-bytes'] ? { cacheBytes: Number(values['cache-bytes']) } : {}) },
    decoder: values.beam ? { beam: Number(values.beam) } : {},
    lexicon: (dict) => new UserLexicon(dict, userStore),
  });
  const loadMs = performance.now() - t;
  const rssLoaded = rssMB();

  if (values.changes) {
    const rows = [1, 1.5, 2, 2.5, 3, 4, 6, 10].map((gap) => changesAccuracy(engine, items, gap));
    engine.close();
    userStore.close();
    const { wrong, right } = rows[0]!;
    console.log(`评测 ${items.length} 句，打完时转错 ${wrong} 句、没错 ${right} 句`);
    console.table(
      rows.map((r) => ({
        门槛: r.gap,
        '改一处就对（句）': r.fixedBy1,
        '最多改两处（句）': r.fixedBy2,
        '改几处都行（句）': r.fixed,
        '接着改也对（句）': r.fixedLater,
        '转错时提示（句）': r.wrongShown,
        '没错也提示（句）': r.rightShown,
        '每键有提示（%）': r.shownPct,
        '每键提示变了（%）': r.changedPct,
        '多宽（字）': r.width,
        '宽 95%（字）': r.widthP95,
        '最宽（字）': r.widthMax,
      })),
    );
    if (values.json) await writeFile(values.json, JSON.stringify(rows, null, 1) + '\n');
    return;
  }

  if (values.rerank) {
    const reranker = await openReranker(dataDir);
    try {
      const x = await rerankAccuracy(engine, reranker, items);
      const share = (n: number) => `${n} 句（${round((100 * n) / x.sentences)}%）`;
      const ms = x.keyMs;
      console.log(`评测 ${x.sentences} 句，整句全对：不用小模型 ${share(x.before)}，用了 ${share(x.after)}`);
      console.log(`从错变对 ${x.fixed} 句，从对变错 ${x.broken} 句`);
      console.log(
        `6 到 9 的改法：还错的 ${x.sentences - x.after} 句里提示了 ${x.wrongShown} 句，改一处就全对 ${x.fixedBy1} 句；没错的 ${x.after} 句里也提示了 ${x.rightShown} 句`,
      );
      console.log(`打完一个字到能显示（毫秒）：中位 ${ms.median}，95% 分位 ${ms.p95}，最大 ${ms.max}`);
      console.log(`小模型的进程占内存最多 ${Math.round(x.memory / 1048576)} MB`);
      if (values.json) await writeFile(values.json, JSON.stringify(x, null, 1) + '\n');
    } finally {
      reranker.close();
      engine.close();
      userStore.close();
    }
    return;
  }

  t = performance.now();
  const acc = accuracy(engine, items, values.context);
  const accMs = performance.now() - t;
  const rssAfterTyping = rssMB();
  const edit = values['skip-edit'] ? null : editBench(engine, items);
  const rssAfterEdit = rssMB();
  engine.close();
  userStore.close();

  const config = {
    gram: values.gram,
    cacheBytes: values['cache-bytes'] ?? null,
    beam: values.beam ?? null,
    context: values.context,
  };
  const result = {
    node: process.version,
    config,
    sentences,
    unencodable,
    evaluated: items.length,
    ...acc,
    edit,
    loadMs: Math.round(loadMs),
    typingTotalMs: Math.round(accMs),
    rssMB: { beforeLoad: rssBefore, afterLoad: rssLoaded, afterTyping: rssAfterTyping, afterEdit: rssAfterEdit },
  };

  console.log(
    `评测句 ${sentences} 句，注音失败 ${unencodable} 句，评测 ${items.length} 句（${JSON.stringify(config)}）`,
  );
  console.log(`整句准确率 ${acc.sentenceAccuracy}%（${acc.exact} 句全对），逐字 ${acc.charAccuracy}%`);
  const ms = (s: Stats) => `中位 ${s.median}，95% 分位 ${s.p95}，最大 ${s.max}`;
  console.log(`段尾打字，每个音节第二个键（毫秒）：${ms(acc.perPairKeyMs)}`);
  if (edit) {
    console.log(
      `光标左移出候选条（毫秒）：${ms(edit.candidatesOnCursorMoveMs)}；最坏 ${edit.worstCandidateCase.syllables} 个音节、光标在第 ${edit.worstCandidateCase.cursor} 个前`,
    );
    console.log(`段中间锁定后重算（毫秒）：${ms(edit.redecodeAfterLockMs)}`);
    console.log(`段中间删字后重算（毫秒）：${ms(edit.redecodeAfterDeleteMs)}`);
    console.log(`段中间插键后重算（毫秒）：${ms(edit.redecodeAfterInsertMs)}`);
    const f = edit.fixWithFirstPage;
    console.log(
      `转错的句子里，靠第一页候选能改对 ${f.fixable} 句（选 ${f.locksMedian} 次，最多 ${f.locksMax} 次），改不对 ${f.notFixable} 句`,
    );
  }
  console.log(
    `加载 ${result.loadMs} 毫秒；常驻内存 ${rssLoaded} MB（打完 ${rssAfterTyping} MB，量完编辑 ${rssAfterEdit} MB）`,
  );
  if (values.json) {
    await writeFile(values.json, JSON.stringify(result, null, 1) + '\n');
    console.log(`完整结果：${values.json}`);
  }
}

await main();
