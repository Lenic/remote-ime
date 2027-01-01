// 手机上按偏的键纠正得怎么样（docs/architecture.md 4.9）：造出手指的落点，照 iOS 键盘算出按下了哪个键、还像哪几个，
// 再和服务端一样打进段里。落点是拿正态分布造的，不是真手按的，真手会差一些。
//
// 键的位置和差多少照抄 iOS 的 KeyLayout.swift（竖屏、390 点宽），两边用同一组数测（tools/test/touch.test.ts、
// Kit 的 PiecesTests.swift），改一边另一边的测试会不过。

import type { AlsoKey, Engine } from '../../../server/src/engine/index.ts';
import type { Scorer } from '../../../server/src/rerank/index.ts';

import type { Item } from './annotate.ts';

import { Segment } from '../../../server/src/segment/index.ts';

import { settle } from './rerank.ts';
import { normalize, stats } from './score.ts';

const WIDTH = 390;
const SIDE = 20 / 3;
const GAP = 6;
const TOP = 6;
const ROW = 54;
const UNIT = (WIDTH - SIDE * 2 - GAP * 9) / 10;
const PITCH = UNIT + GAP;
const HEIGHT = ROW - 11;
/** 竖屏 390 点宽的 iPhone，1 毫米是几点。 */
const PER_MM = WIDTH / 64.6;

/** 手指抖动有多大（点），和 KeyLayout.swift 的一样。 */
const SPREAD = 12;
/** 左右隔壁的键最多差这么多：正正按在隔壁键中间也救得回来。 */
const SIDE_COST = 3.5;
/** 差得比这多就不带了；最多带几个。 */
const MAX_KEY_COST = 6;
const MAX_ALSO = 4;

interface Key {
  key: string;
  x: number;
  y: number;
}
export interface Point {
  x: number;
  y: number;
}

const KEYS: readonly Key[] = ['qwertyuiop', 'asdfghjkl;', 'zxcvbnm'].flatMap((line, row) =>
  Array.from(line, (key, i) => ({
    key,
    x: (WIDTH - line.length * UNIT - (line.length - 1) * GAP) / 2 + i * PITCH + UNIT / 2,
    y: row * ROW + TOP + HEIGHT / 2,
  })),
);
const keyOf = (key: string) => KEYS.find((k) => k.key === key)!;

/** 离落点最近的键：看键的边，不看中心。 */
export function pressedAt(p: Point): string {
  const far = (k: Key) =>
    Math.hypot(Math.max(Math.abs(k.x - p.x) - UNIT / 2, 0), Math.max(Math.abs(k.y - p.y) - HEIGHT / 2, 0));
  return KEYS.reduce((a, b) => (far(b) < far(a) ? b : a)).key;
}

/** 手一直往哪边偏：想按一个键时，平均落在离它中心多远的地方。 */
export type Habit = (key: string) => Point;
const NONE: Point = { x: 0, y: 0 };
const none: Habit = () => NONE;

/** 除了按下的，还可能是哪几个键。 */
export function alsoAt(p: Point, pressed: string, habit: Habit = none): AlsoKey[] {
  const far2 = (k: Key) => (k.x + habit(k.key).x - p.x) ** 2 + (k.y + habit(k.key).y - p.y) ** 2;
  const at = keyOf(pressed);
  return KEYS.filter((k) => k !== at)
    .map((k) => {
      const cost = (far2(k) - far2(at)) / (2 * SPREAD ** 2);
      const beside = k.y === at.y && Math.abs(k.x - at.x) < PITCH * 1.5;
      return { key: k.key, cost: Math.round((beside ? Math.min(cost, SIDE_COST) : cost) * 100) / 100 };
    })
    .filter((k) => k.cost <= MAX_KEY_COST)
    .sort((a, b) => a.cost - b.cost)
    .slice(0, MAX_ALSO);
}

/** 固定种子的随机数，每次跑结果一样。 */
export function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface TouchOptions {
  /** 落点离键中心抖多少，毫米（标准差） */
  mm: number;
  /** 一直偏多少，毫米：左半边往左、右半边往右 */
  drift?: number;
  /** 另外有百分之几的键，正正按在左右隔壁的键中间 */
  centre?: number;
  /** 只要没按错的：按到别的键上就重来 */
  clean?: boolean;
  /** 先照着打过一遍，每个键这么多次，量出手往哪边偏 */
  practice?: number;
  seed?: number;
}

interface Tap {
  key: string;
  also: AlsoKey[];
}

/** 左手按的键，别的归右手。 */
const LEFT = new Set('qwertasdfgzxcv');
/** 一只手、一个键按得少的时候往 0、往这只手的平均靠多少，当作多按了这么多次。 */
const HAND_PRIOR = 10;
const KEY_PRIOR = 3;

/** 照着打一遍以后知道的习惯，和 Kit 的 TouchHabits.swift 一样算。 */
export function habitOf(samples: ReadonlyMap<string, readonly Point[]>): Habit {
  const mean = (ps: readonly Point[], toward: Point, prior: number): Point => {
    const sum = (f: (p: Point) => number) => ps.reduce((a, p) => a + f(p), f(toward) * prior) / (ps.length + prior);
    return { x: sum((p) => p.x), y: sum((p) => p.y) };
  };
  const hand = (left: boolean) =>
    mean(
      [...samples].filter(([k]) => LEFT.has(k) === left).flatMap(([, ps]) => ps),
      NONE,
      HAND_PRIOR,
    );
  const [left, right] = [hand(true), hand(false)];
  const habits = new Map(
    KEYS.map(({ key }) => [key, mean(samples.get(key) ?? [], LEFT.has(key) ? left : right, KEY_PRIOR)]),
  );
  return (key) => habits.get(key)!;
}

export function tapsOf(keys: string, o: TouchOptions, rand: () => number, habit: Habit = none): Tap[] {
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
  return Array.from(keys, (want) => {
    for (;;) {
      let aim = keyOf(want);
      if (rand() < (o.centre ?? 0) / 100) {
        const beside = KEYS.filter((k) => k.y === aim.y && Math.abs(Math.abs(k.x - aim.x) - PITCH) < 1);
        aim = beside[Math.floor(rand() * beside.length)]!;
      }
      const side = (aim.x < WIDTH / 2 ? -1 : 1) * (o.drift ?? 0);
      const p = { x: aim.x + (gauss() * o.mm + side) * PER_MM, y: aim.y + gauss() * o.mm * PER_MM };
      const key = pressedAt(p);
      if (o.clean && key !== want) continue;
      return { key, also: alsoAt(p, key, habit) };
    }
  });
}

export interface TouchResult {
  sentences: number;
  /** 按错了几个键、占多少 */
  wrongKeys: number;
  keys: number;
  /** 整句全对的：不纠正、纠正以后 */
  before: number;
  after: number;
  /** 不纠正时对、纠正后错，反过来 */
  broken: number;
  fixed: number;
  /** 没有一个键按错的句子里，改坏几句、改好几句 */
  cleanSentences: number;
  cleanBroken: number;
  cleanFixed: number;
  /** 改坏的句子里，点一下“照按的”就对了的 */
  back: number;
  /** 打完一个字，引擎算了多久，不算小模型（毫秒） */
  engineMs: ReturnType<typeof stats>;
  examples: { gold: string; before: string; after: string }[];
}

/** 一样的问题只问模型一次：几种情况用的是同一批句子，大半问的都一样。 */
export function remembering(model: Scorer): Scorer {
  const known = new Map<string, Map<string, number>>();
  return {
    get ready() {
      return model.ready;
    },
    warm: () => {},
    record: () => {},
    async score(context, texts) {
      let m = known.get(context);
      if (!m) known.set(context, (m = new Map()));
      const ask = texts.filter((t) => !m.has(t));
      const scores = ask.length ? await model.score(context, ask) : [];
      if (!scores) return null;
      ask.forEach((t, i) => m.set(t, scores[i]!));
      return texts.map((t) => m.get(t)!);
    },
  };
}

export async function touchAccuracy(
  engine: Engine,
  model: Scorer | null,
  items: readonly Item[],
  o: TouchOptions,
): Promise<TouchResult> {
  const rand = random(o.seed ?? 1);
  const deps = { createDecoder: () => engine.createDecoder() };
  const r = { wrongKeys: 0, keys: 0, before: 0, after: 0, broken: 0, fixed: 0 };
  const clean = { cleanSentences: 0, cleanBroken: 0, cleanFixed: 0 };
  const ms: number[] = [];
  const examples: TouchResult['examples'] = [];
  let back = 0;
  // 先照着打一遍：落点和后面打字时一样造，每个键偏多少也一样
  let habit = none;
  if (o.practice) {
    const gauss = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand()) * o.mm;
    const samples = KEYS.map(({ key, x }): [string, Point[]] => [
      key,
      Array.from({ length: o.practice! }, () => ({
        x: (gauss() + (x < WIDTH / 2 ? -1 : 1) * (o.drift ?? 0)) * PER_MM,
        y: gauss() * PER_MM,
      })),
    ]);
    habit = habitOf(new Map(samples));
  }
  let previous = '';
  for (const item of items) {
    const gold = normalize(item.gold);
    const want = item.pairs.join('');
    const taps = tapsOf(want, o, rand, habit);
    const wrong = taps.filter((t, i) => t.key !== want[i]).length;
    const right = (s: Segment | null) => !!s && normalize(s.state().text) === gold;
    const type = async (touch: boolean) => {
      const seg = new Segment(deps, model ? { longContext: previous && `${previous}\n` } : {});
      for (const [i, t] of taps.entries()) {
        const at = performance.now();
        const reply = seg.key(t.key, touch ? { also: t.also } : {});
        if (reply.type !== 'state') return null; // 一开头的 l 偏到 ; 上，打出来的是分号，直接上屏了
        if (touch && i % 2) ms.push(performance.now() - at);
        if (i % 2) await settle(seg, model);
      }
      return seg;
    };
    const [a, b] = [await type(false), await type(true)];
    const [was, now] = [right(a), right(b)];
    previous = item.gold;
    r.wrongKeys += wrong;
    r.keys += taps.length;
    if (was) r.before++;
    if (now) r.after++;
    if (!was && now) r.fixed++;
    if (!wrong) {
      clean.cleanSentences++;
      if (was && !now) clean.cleanBroken++;
      if (!was && now) clean.cleanFixed++;
    }
    if (was && !now) r.broken++;
    if (a && b && was && !now) {
      examples.push({ gold: item.gold, before: a.state().text, after: b.state().text });
      b.op({ op: 'toggleChange', index: 1 });
      if (right(b)) back++;
    }
  }
  return { sentences: items.length, ...r, ...clean, back, engineMs: stats(ms), examples };
}
