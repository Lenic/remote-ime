// 评测：311 句整句准确率、每键延迟、段中间编辑的延迟；先只用引擎，再加上小模型，和服务端一样。
//
//   pnpm eval                          评测（数据目录默认 ~/.config/remote-ime/，先跑过 pnpm data）
//   pnpm eval --data-dir <目录>        换数据目录
//   pnpm eval --engine                 只量引擎自己，不开小模型
//   pnpm eval --skip-edit              不量段中间编辑的延迟
//   pnpm eval --beam 3                 改解码参数做对照实验
//   pnpm eval --changes                只量可能转错的词：几个门槛（配置 fixGap）各能改对多少句、多打扰多少
//   pnpm eval --touch                  只量手机上按偏的键纠正得怎么样：几种造出来的落点，各对多少句、改坏多少句
//   pnpm eval --json <文件>            把完整结果（含转错的句子）写成 JSON
//
// 评测语料第一次跑时下载到数据目录的 eval/ 下并校验 SHA-256。

import type { Candidate, Engine, SentenceDecoder } from '../../server/src/engine/index.ts';

import type { Item } from './eval/annotate.ts';
import type { ChangesResult } from './eval/changes.ts';
import type { Stats } from './eval/score.ts';
import type { TouchOptions, TouchResult } from './eval/touch.ts';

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
import { remembering, touchAccuracy } from './eval/touch.ts';
import { fetchFiles } from './fetch.ts';

const USAGE =
  '用法：pnpm eval [--data-dir <目录>] [--engine] [--skip-edit] [--beam <n>] [--changes] [--touch] [--json <文件>]';

const rssMB = () => Math.round(process.memoryUsage().rss / 1048576);

/** 一个键一个键地打进去，量整句准确率和每键延迟。 */
function accuracy(engine: Engine, items: readonly Item[]) {
  let exact = 0;
  let edits = 0;
  let goldLen = 0;
  const keyMs: number[] = [];
  const pairMs: number[] = [];
  const wrong: { gold: string; got: string }[] = [];
  for (const item of items) {
    const dec = engine.createDecoder();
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
  reranker.start();
  for (;;) {
    const { state, reason } = await reranker.status();
    if (state === 'ready') return reranker;
    if (state !== 'starting')
      throw new Error(reason ? `小模型开不起来：${reason}` : '小模型还没装，或者加 --engine 只量引擎');
    await new Promise((ok) => setTimeout(ok, 50));
  }
}

const showMs = (s: Stats) => `中位 ${s.median}，95% 分位 ${s.p95}，最大 ${s.max}`;

/** 只用引擎：准确率、每键延迟、段中间编辑的延迟。 */
function engineReport(engine: Engine, items: readonly Item[], skipEdit: boolean) {
  const acc = accuracy(engine, items);
  const rssAfterTyping = rssMB();
  const edit = skipEdit ? null : editBench(engine, items);
  console.log(`只用引擎：整句全对 ${acc.exact} 句（${acc.sentenceAccuracy}%），逐字 ${acc.charAccuracy}%`);
  console.log(`  段尾打字，每个音节第二个键（毫秒）：${showMs(acc.perPairKeyMs)}`);
  if (edit) {
    console.log(
      `  光标左移出候选条（毫秒）：${showMs(edit.candidatesOnCursorMoveMs)}；最坏 ${edit.worstCandidateCase.syllables} 个音节、光标在第 ${edit.worstCandidateCase.cursor} 个前`,
    );
    console.log(`  段中间锁定后重算（毫秒）：${showMs(edit.redecodeAfterLockMs)}`);
    console.log(`  段中间删字后重算（毫秒）：${showMs(edit.redecodeAfterDeleteMs)}`);
    console.log(`  段中间插键后重算（毫秒）：${showMs(edit.redecodeAfterInsertMs)}`);
    const f = edit.fixWithFirstPage;
    console.log(
      `  转错的句子里，靠第一页候选能改对 ${f.fixable} 句（选 ${f.locksMedian} 次，最多 ${f.locksMax} 次），改不对 ${f.notFixable} 句`,
    );
  }
  return { ...acc, edit, rssMB: { afterTyping: rssAfterTyping, afterEdit: rssMB() } };
}

/** 加上小模型，和服务端一样。 */
async function modelReport(engine: Engine, reranker: Reranker, items: readonly Item[]) {
  const x = await rerankAccuracy(engine, reranker, items);
  const share = (n: number) => `${n} 句（${round((100 * n) / x.sentences)}%）`;
  console.log(`加上小模型：整句全对 ${share(x.after)}；比只用引擎从错变对 ${x.fixed} 句，从对变错 ${x.broken} 句`);
  console.log(
    `  6 到 9 的改法：还错的 ${x.sentences - x.after} 句里提示了 ${x.wrongShown} 句，改一处就全对 ${x.fixedBy1} 句；没错的 ${x.after} 句里也提示了 ${x.rightShown} 句`,
  );
  console.log(`  打完一个字到能显示（毫秒）：${showMs(x.keyMs)}`);
  console.log(`  小模型的进程占内存最多 ${Math.round(x.memory / 1048576)} MB`);
  return x;
}

/** 几个门槛各量一遍改法的提示。 */
async function changesReport(engine: Engine, reranker: Reranker | null, items: readonly Item[]) {
  const rows: ChangesResult[] = [];
  for (const gap of [1, 1.5, 2, 2.5, 3, 4, 6]) rows.push(await changesAccuracy(engine, reranker, items, gap));
  const { wrong, right } = rows[0]!;
  console.log(`打完时转错 ${wrong} 句、没错 ${right} 句`);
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
  return rows;
}

/** 几种造出来的落点各量一遍。 */
async function touchReport(engine: Engine, reranker: Reranker | null, items: readonly Item[]) {
  const model = reranker && remembering(reranker);
  const cases: [string, TouchOptions][] = [
    ['一个键都没按错', { mm: 1.5, clean: true }],
    ['抖 1 毫米', { mm: 1 }],
    ['抖 1.5 毫米', { mm: 1.5 }],
    ['抖 2 毫米（论文里量的）', { mm: 2 }],
    ['抖 1.5 毫米，再加 2% 按在隔壁正中间', { mm: 1.5, centre: 2 }],
    ['抖 1.5 毫米，一直往外偏 1 毫米', { mm: 1.5, drift: 1 }],
    ['抖 1.5 毫米，一直往外偏 1.8 毫米', { mm: 1.5, drift: 1.8 }],
    // 先照着打过一遍，每个键 5 次
    ['按过一遍：抖 1.5 毫米', { mm: 1.5, practice: 5 }],
    ['按过一遍：抖 1.5 毫米，一直往外偏 1 毫米', { mm: 1.5, drift: 1, practice: 5 }],
    ['按过一遍：抖 1.5 毫米，一直往外偏 1.8 毫米', { mm: 1.5, drift: 1.8, practice: 5 }],
  ];
  const rows: ({ name: string } & TouchResult)[] = [];
  // 改坏几句最要紧，没按错的全部跑；别的每三句抽一句，差别大，够看了，全跑要三分多钟
  const some = items.filter((_, i) => i % 3 === 0);
  for (const [name, o] of cases)
    rows.push({ name, ...(await touchAccuracy(engine, model, o.clean ? items : some, o)) });
  console.table(
    rows.map((r) => ({
      落点: r.name,
      句: r.sentences,
      '按错的键（%）': round((100 * r.wrongKeys) / r.keys),
      '不纠正，对（句）': r.before,
      '纠正，对（句）': r.after,
      '改坏（句）': r.broken,
      '改好（句）': r.fixed,
      '改坏的点一下就对（句）': r.back,
      '引擎中位（毫秒）': r.engineMs.median,
      '引擎 95%（毫秒）': r.engineMs.p95,
    })),
  );
  return rows;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      'data-dir': { type: 'string' },
      engine: { type: 'boolean', default: false },
      'skip-edit': { type: 'boolean', default: false },
      beam: { type: 'string' },
      changes: { type: 'boolean', default: false },
      touch: { type: 'boolean', default: false },
      json: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }
  const dataDir = resolve(values['data-dir'] ?? defaultDataDir());
  await fetchFiles([CORPUS_FILE], join(dataDir, EVAL_DIR));
  const { items, sentences, unencodable } = await loadEvalSet(dataDir);

  const rssBefore = rssMB();
  const t = performance.now();
  // 和服务端一样，解码器查叠了用户词库的那一层；用户词库是内存里的空库，所以结果和只用系统词库一样
  const userStore = new UserStore(':memory:');
  const engine = openEngine(dataDir, {
    decoder: values.beam ? { beam: Number(values.beam) } : {},
    lexicon: (dict) => new UserLexicon(dict, userStore),
  });
  const loadMs = performance.now() - t;
  const rssLoaded = rssMB();
  const reranker = values.engine ? null : await openReranker(dataDir);

  try {
    console.log(`评测句 ${sentences} 句，注音失败 ${unencodable} 句，评测 ${items.length} 句`);
    console.log(
      `引擎加载 ${Math.round(loadMs)} 毫秒，常驻内存 ${rssLoaded} MB（加载前 ${rssBefore} MB，评测工具自己也占一些）`,
    );
    const result = values.touch
      ? await touchReport(engine, reranker, items)
      : values.changes
        ? await changesReport(engine, reranker, items)
        : {
            node: process.version,
            evaluated: items.length,
            engine: engineReport(engine, items, values['skip-edit']),
            ...(reranker ? { model: await modelReport(engine, reranker, items) } : {}),
          };
    if (values.json) {
      await writeFile(values.json, JSON.stringify(result, null, 1) + '\n');
      console.log(`完整结果：${values.json}`);
    }
  } finally {
    reranker?.close();
    engine.close();
    userStore.close();
  }
}

await main();
