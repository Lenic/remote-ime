// 用户词库：学到了哪些词，删掉学错的，恢复用 M-S-d 删掉的系统词。
// 词可能有几万个，搜索、排序、分页都由服务端做，这里一次只拿一页。

import type { HiddenWord } from '../../src/learn/store.ts';
import type { WordKind, WordSort } from '../../src/learn/words.ts';
import type { CountReply, WordsReply } from '../../src/net/api-types.ts';

import type { Options } from './fields.tsx';
import type { PageProps } from './page.ts';

import { useEffect, useState } from 'react';

import * as api from './api.ts';
import { Buttons, Dropdown } from './fields.tsx';
import { ErrorText, Hint, Section } from './section.tsx';
import { Button } from './ui/button.tsx';
import { Checkbox } from './ui/checkbox.tsx';
import { Input } from './ui/input.tsx';
import { Label } from './ui/label.tsx';

const PAGE_SIZE = 20;

interface Kind {
  label: string;
  about: string;
  /** 对选中的词做什么 */
  act: string;
  remove: (words: readonly HiddenWord[]) => Promise<CountReply>;
}

/** 四类词，按这个顺序排。 */
const KINDS: Record<WordKind, Kind> = {
  made: {
    label: '自造词',
    about: '系统词库里没有、从你逐字选出来的字里记下的词。删掉就没了，以后再这样选出来还会记。',
    act: '删除',
    remove: api.forgetWords,
  },
  sys: {
    label: '系统词',
    about: '系统词库里有的词，记着你用过几次，用得多的排前面。忘掉以后照样打得出来，只是不再优先。',
    act: '忘掉',
    remove: api.forgetWords,
  },
  en: {
    label: '英文',
    about: '你打过的英文词。英文词表里有的，删掉只是忘掉次数，照样出现在候选里。',
    act: '删除',
    remove: api.forgetWords,
  },
  hidden: {
    label: '删掉的',
    about: '你打字时从系统词库里删掉的词，不再出现在候选里。恢复以后和没删过一样，次数从头记。',
    act: '恢复',
    remove: api.restoreWords,
  },
};
const KIND_ORDER = Object.keys(KINDS) as WordKind[];

const SORTS: Options<WordSort> = [
  ['last', '最近用的在前'],
  ['count', '次数多的在前'],
];

/** 正在看哪一类、搜什么、怎么排、第几页（从 0 数）。 */
interface View {
  kind: WordKind;
  q: string;
  sort: WordSort;
  page: number;
}

const keyOf = (w: HiddenWord) => `${w.pinyin}\t${w.text}`;
const pinyinOf = (w: HiddenWord) => (w.pinyin === '@en' ? '' : w.pinyin.replace(/v/g, 'ü'));
const dateOf = (seconds: number) => new Date(seconds * 1000).toLocaleDateString('zh-CN');

/** 一排东西，左右两头对齐，放不下就换行。 */
const BAR = 'flex flex-wrap items-center justify-between gap-x-4 gap-y-2';

// stamp 变了就重新取：页面从别处切回来、导入了别的数据
export function WordsSection({ stamp, checkExpired }: PageProps) {
  const [view, setView] = useState<View>({ kind: 'made', q: '', sort: 'last', page: 0 });
  const [draft, setDraft] = useState(''); // 搜索框里的字，停一下才真的去搜
  const [data, setData] = useState<(WordsReply & { kind: WordKind }) | null>(null); // kind 是取的哪一类
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [changes, setChanges] = useState(0); // 在这里删过几次
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  /** 换一类、换一页、换个搜索词：选中的都不算了，免得删掉看不见的词。 */
  function go(patch: Partial<View>) {
    setView((v) => ({ ...v, page: 0, ...patch }));
    setPicked(new Set());
    setNote('');
  }

  function fail(err: unknown) {
    if (!checkExpired(err)) setError(api.messageOf(err));
  }

  useEffect(() => {
    if (draft === view.q) return;
    const timer = setTimeout(() => go({ q: draft }), 200);
    return () => clearTimeout(timer);
  }, [draft]);

  useEffect(() => {
    let stale = false; // 又换了一次条件：先发的请求后回来，不能盖掉新的
    const { page, ...query } = view;
    api.loadWords({ ...query, offset: page * PAGE_SIZE, limit: PAGE_SIZE }).then(
      (got) => {
        if (stale) return;
        const last = Math.max(0, Math.ceil(got.counts[view.kind] / PAGE_SIZE) - 1);
        if (page > last) return setView({ ...view, page: last }); // 最后一页删空了
        setData({ ...got, kind: view.kind });
        setError('');
      },
      (err: unknown) => {
        if (!stale) fail(err);
      },
    );
    return () => {
      stale = true;
    };
  }, [view, changes, stamp]);

  const kind = KINDS[view.kind];
  const words = data?.kind === view.kind ? data.words : []; // 刚换了一类、还没取到时先空着
  const chosen = words.filter((w) => picked.has(keyOf(w)));
  const total = data?.counts[view.kind] ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  function flip(w: HiddenWord) {
    const next = new Set(picked);
    if (!next.delete(keyOf(w))) next.add(keyOf(w));
    setPicked(next);
  }

  async function removeChosen() {
    setBusy(true);
    try {
      const { count } = await kind.remove(chosen);
      setPicked(new Set());
      setNote(`${kind.act}了 ${count} 个`);
      setError('');
      setChanges((n) => n + 1);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section title="用户词库">
      <div className={BAR}>
        <Buttons
          options={KIND_ORDER.map((k) => [k, `${KINDS[k].label} ${data?.counts[k] ?? ''}`])}
          value={view.kind}
          onPick={(k) => go({ kind: k })}
        />
        <Input
          type="search"
          className="w-56"
          aria-label="搜索用户词库"
          placeholder="搜汉字、全拼或声母"
          autoCapitalize="off"
          autoComplete="off"
          spellCheck={false}
          value={draft}
          onChange={(e) => setDraft(e.currentTarget.value)}
        />
      </div>
      <p className="my-3 text-muted-foreground">
        {kind.about}
        {view.kind !== 'hidden' && '含这个词的搭配也一起忘掉。'}
      </p>
      <ErrorText text={error} />
      {data && !total && <p>{view.q ? '没有搜到。' : '这里还没有词。'}</p>}
      {total > 0 && (
        <>
          <div className={BAR}>
            <Label>
              <Checkbox
                checked={words.length > 0 && chosen.length === words.length}
                onCheckedChange={(on) => setPicked(new Set(on ? words.map(keyOf) : []))}
              />
              选中这一页
            </Label>
            {view.kind !== 'hidden' && (
              <Dropdown label="排序" options={SORTS} value={view.sort} onPick={(sort) => go({ sort })} />
            )}
          </div>
          <ul className="my-3 divide-y border-y">
            {words.map((w) => (
              <li key={keyOf(w)}>
                <Label className="flex-wrap gap-x-2 gap-y-0.5 py-2.5 leading-normal font-normal">
                  <Checkbox checked={picked.has(keyOf(w))} onCheckedChange={() => flip(w)} />
                  <span data-slot="word" className="wrap-anywhere">
                    {w.text}
                  </span>
                  <Hint>{pinyinOf(w)}</Hint>
                  {w.count !== undefined && w.last !== undefined && (
                    <span className="ml-auto text-muted-foreground tabular-nums">
                      {w.count} 次 · {dateOf(w.last)}
                    </span>
                  )}
                </Label>
              </li>
            ))}
          </ul>
        </>
      )}
      {(total > 0 || note) && (
        <div className={BAR}>
          <div className="flex items-center gap-2">
            <Button
              variant={view.kind === 'hidden' ? 'default' : 'destructive'}
              disabled={!chosen.length || busy}
              onClick={removeChosen}
            >
              {kind.act}选中的 {chosen.length} 个
            </Button>
            <span className="text-success" role="status">
              {note}
            </span>
          </div>
          {pages > 1 && (
            <div data-slot="pages" className="flex items-center gap-2 tabular-nums">
              <Button
                variant="outline"
                size="sm"
                disabled={view.page === 0}
                onClick={() => go({ page: view.page - 1 })}
              >
                上一页
              </Button>
              {view.page + 1} / {pages}
              <Button
                variant="outline"
                size="sm"
                disabled={view.page + 1 >= pages}
                onClick={() => go({ page: view.page + 1 })}
              >
                下一页
              </Button>
            </div>
          )}
        </div>
      )}
    </Section>
  );
}
