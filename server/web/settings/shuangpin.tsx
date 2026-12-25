// 双拼方案：选一种内置的，或者自己写一份布局文件（格式见 docs/shuangpin.md）。

import type { ShuangpinReply } from '../../src/net/api-types.ts';
import type { Config } from '../../src/net/config.ts';

import type { Options } from './fields.tsx';
import type { PageProps } from './page.ts';

import { useEffect, useRef, useState } from 'react';

import * as api from './api.ts';
import { Dropdown, Row } from './fields.tsx';
import { Actions, ErrorText, Hint, Link, Section } from './section.tsx';
import { Button } from './ui/button.tsx';
import { Textarea } from './ui/textarea.tsx';

const GUIDE = 'https://github.com/Lenic/remote-ime/blob/main/docs/shuangpin.md';

const SCHEMES: Options<Config['shuangpin']> = [
  ['mspy', '微软'],
  ['flypy', '小鹤'],
  ['ziranma', '自然码'],
  ['sogou', '搜狗'],
  ['abc', '智能 ABC'],
  ['ziguang', '紫光'],
  ['jiajia', '拼音加加'],
  ['custom', '自己的布局'],
];

/** 自己那份里打不出来的、两个音节共用一个编码的，各说一句；lo 哪个方案都是两个音节，不提。 */
function remarks({ missing, shared }: NonNullable<ShuangpinReply['custom']>): string[] {
  const clash = shared.filter(([code]) => code !== 'lo').map(([code, sylls]) => `${code}（${sylls.join('、')}）`);
  return [
    ...(missing.length ? [`有 ${missing.length} 个音节打不出来：${missing.join(' ')}`] : []),
    ...(clash.length ? [`有 ${clash.length} 个编码对应不止一个音节，候选会混在一起：${clash.join(' ')}`] : []),
  ];
}

interface EditorProps {
  /** 框里一开始的内容 */
  initial: string;
  using: boolean;
  onSave: (layout: string) => Promise<void>;
  /** 不写了；正用着自己的布局时没有 */
  onCancel?: (() => void) | undefined;
}

function LayoutEditor({ initial, using, onSave, onCancel }: EditorProps) {
  const [text, setText] = useState(initial);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const changed = text !== initial;

  async function save() {
    setBusy(true);
    setError('');
    try {
      await onSave(text);
    } catch (err) {
      setError(api.messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  async function readFile(input: HTMLInputElement) {
    const chosen = input.files?.[0];
    if (chosen) setText(await chosen.text());
    input.value = ''; // 再选同一个文件也要有反应
  }

  return (
    <div role="group" aria-label="自己的布局" className="mt-3 border-t pt-3">
      <p className="mb-2">
        <Hint>
          一行写一个，比如 <code>ang=H</code>、<code>zh=V</code>，和 fcitx5 的双拼方案文件是同一种格式。
          <Link href={GUIDE}>怎么写</Link>
        </Hint>
      </p>
      <Textarea
        aria-label="布局"
        aria-invalid={!!error}
        rows={16}
        className="font-mono"
        autoCapitalize="off"
        autoComplete="off"
        spellCheck={false}
        value={text}
        onChange={(e) => setText(e.currentTarget.value)}
      />
      <ErrorText text={error} />
      <Actions>
        <Button disabled={busy || (using && !changed)} onClick={save}>
          {using ? '保存' : '保存并使用'}
        </Button>
        <Button variant="outline" disabled={busy} onClick={() => picker.current?.click()}>
          从文件读入…
        </Button>
        <input
          ref={picker}
          type="file"
          accept=".txt,.dat,.ini,text/plain"
          aria-label="布局文件"
          hidden
          onChange={(e) => readFile(e.currentTarget)}
        />
        {onCancel && (
          <Button variant="outline" disabled={busy} onClick={onCancel}>
            不写了
          </Button>
        )}
      </Actions>
    </div>
  );
}

export function ShuangpinSection({ config, defaults, save, checkExpired }: PageProps) {
  const { shuangpin: scheme, shuangpinLayout: layout } = config;
  const [info, setInfo] = useState<ShuangpinReply | null>(null);
  const [writing, setWriting] = useState(false); // 选了“自己的布局”，还没存过一份
  const [saved, setSaved] = useState(false); // 刚存过自己的布局
  const [error, setError] = useState('');

  // 自己那份变了就重新取：打不出来的音节是服务端算的
  useEffect(() => {
    api.loadShuangpin().then(
      (reply) => {
        setInfo(reply);
        setError('');
      },
      (err: unknown) => checkExpired(err) || setError(api.messageOf(err)),
    );
  }, [layout]);

  const using = scheme === 'custom';
  // 底稿是现在用着的方案，改个名字，免得存下来还叫“微软”
  const draft = info?.builtin.find((b) => b.id === scheme)?.layout.replace(/^方案名称=.*$/m, '方案名称=我的布局');

  return (
    <Section title="双拼方案" hint="学到的词是按拼音记的，换了方案照样用。">
      <Row
        label="方案"
        value={scheme}
        initial={defaults.shuangpin}
        onSave={async (shuangpin) => {
          await save({ shuangpin });
          setWriting(false);
          setSaved(false);
        }}
      >
        {(change) => (
          <Dropdown
            label="方案"
            options={SCHEMES}
            value={writing ? 'custom' : scheme}
            onPick={(next) => {
              if (next === 'custom' && !layout) return setWriting(true);
              setWriting(false);
              change(next);
            }}
          />
        )}
      </Row>
      <ErrorText text={error} />
      {(using || writing) && info && (
        <LayoutEditor
          key={layout}
          initial={layout || (draft ?? '')}
          using={using}
          onSave={async (text) => {
            await save({ shuangpin: 'custom', shuangpinLayout: text });
            setWriting(false);
            setSaved(true);
          }}
          onCancel={using ? undefined : () => setWriting(false)}
        />
      )}
      {using && saved && (
        <p role="status" className="mt-2">
          存好了，从下一段起用它。
        </p>
      )}
      {using &&
        info?.custom &&
        remarks(info.custom).map((line) => (
          <p key={line} className="mt-2 wrap-anywhere">
            {line}
          </p>
        ))}
    </Section>
  );
}
