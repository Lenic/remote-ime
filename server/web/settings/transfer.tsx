// 导出和导入：把词库、应用的设置和配置存成一个 JSON 文件，或者用这样一个文件整个换掉现在的。
// 导入前的对照表和导入后的说明，从 R2 恢复时（cloud.tsx）也用。

import type { ReactNode } from 'react';

import type { ImportCheck, ImportResult, Tally } from '../../src/net/api-types.ts';

import type { PageProps } from './page.ts';

import { useRef, useState } from 'react';

import * as api from './api.ts';
import { Actions, ErrorText, Hint, Section } from './section.tsx';
import { Button } from './ui/button.tsx';
import { Checkbox } from './ui/checkbox.tsx';
import { Label } from './ui/label.tsx';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table.tsx';

/** 导入前的对照表：[服务端回的名字, 显示的名字]。 */
const PARTS: readonly (readonly [part: Exclude<keyof Tally, 'made'>, name: string])[] = [
  ['words', '学到的词'],
  ['pairs', '词的搭配'],
  ['hidden', '删掉的系统词'],
  ['apps', '应用的中英设置'],
  ['sites', '网站的中英设置'],
  ['config', '改过的配置'],
];

/** 让浏览器把一段文字存成文件。 */
function saveFile(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000); // 马上收回的话，有的浏览器还没来得及存
}

/** 本地的日期 2026-12-23。 */
function today(): string {
  const d = new Date();
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
}

const cell = (tally: Tally, part: keyof Tally) =>
  part === 'words' ? `${tally.words}（自造 ${tally.made}）` : tally[part];

interface ConfirmProps {
  label: string;
  /** 服务端检查的结果：换掉以前先看各有多少 */
  tallies: Pick<ImportCheck, 'file' | 'now'>;
  /** “好”的按钮上写什么，最后两个字是动作，比如“备份并导入” */
  act: string;
  busy: boolean;
  onYes: () => void;
  onNo: () => void;
  /** 问的那句话 */
  children: ReactNode;
}

export function Confirm({ label, tallies: { file, now }, act, busy, onYes, onNo, children }: ConfirmProps) {
  return (
    <div role="group" aria-label={label} className="mt-3 space-y-2 border-t pt-3">
      <p className="wrap-anywhere">{children}</p>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead />
            <TableHead>现在</TableHead>
            <TableHead>换成</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {PARTS.map(([part, name]) => (
            <TableRow key={part}>
              <TableHead scope="row" className="font-normal">
                {name}
              </TableHead>
              <TableCell>{cell(now, part)}</TableCell>
              <TableCell>{file[part] === null ? '文件里没有，不变' : cell(file, part)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <Actions>
        <Button disabled={busy} onClick={onYes}>
          {act}
        </Button>
        <Button variant="outline" disabled={busy} onClick={onNo}>
          不{act.slice(-2)}了
        </Button>
      </Actions>
    </div>
  );
}

/** 换掉以后：原来的数据在哪，哪些配置没用上。 */
export function Replaced({ what, backup, ignored }: { what: string } & ImportResult) {
  return (
    <p role="status" className="mt-3 wrap-anywhere">
      {what}好了。原来的数据备份在 <code>{backup}</code>，过些天和每日备份一起清掉。
      {ignored.length > 0 && `有 ${ignored.length} 项配置这个版本用不上，跳过了：${ignored.join('、')}。`}
    </p>
  );
}

export function TransferSection({ checkExpired, reload }: PageProps) {
  const [sites, setSites] = useState(false);
  const [asking, setAsking] = useState<(ImportCheck & { name: string; text: string }) | null>(null); // 选好了文件、等你点确认
  const [done, setDone] = useState<ImportResult | null>(null); // 导入完了
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  /** 一次只做一件事；出错时写在下面。 */
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    setDone(null);
    try {
      await work();
    } catch (err) {
      if (!checkExpired(err)) setError(api.messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  const exportAll = () =>
    run(async () => saveFile(`remote-ime-${today()}.json`, JSON.stringify(await api.exportData(sites))));

  const choose = (input: HTMLInputElement) =>
    run(async () => {
      const chosen = input.files?.[0];
      if (!chosen) return;
      setAsking(null);
      const text = await chosen.text();
      input.value = ''; // 再选同一个文件也要有反应
      setAsking({ name: chosen.name, text, ...(await api.checkImport(text)) });
    });

  const importAll = (text: string) =>
    run(async () => {
      const result = await api.importData(text);
      setAsking(null);
      await reload();
      setDone(result);
    });

  return (
    <Section
      title="导出和导入"
      hint="导出的文件里有用户词库、应用的中英设置和设置页里的配置，没有密码。里面看得出你常打哪些词，别随便发给别人。导入是整个换掉，不是合并；换之前会自动备份一份。开着“和别的电脑合并词库”时，那些电脑学到的词也一起换掉。"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <Label className="leading-normal font-normal">
          <Checkbox checked={sites} onCheckedChange={(on) => setSites(on)} />
          <span>
            连网站的中英设置一起导出 <Hint>看得出你去过哪些网站</Hint>
          </span>
        </Label>
        <div className="ml-auto flex gap-2">
          <Button disabled={busy} onClick={exportAll}>
            导出
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => picker.current?.click()}>
            导入…
          </Button>
          <input
            ref={picker}
            type="file"
            accept=".json,application/json"
            aria-label="要导入的文件"
            hidden
            onChange={(e) => choose(e.currentTarget)}
          />
        </div>
      </div>
      <ErrorText text={error} />
      {asking && (
        <Confirm
          label="确认导入"
          tallies={asking}
          act="备份并导入"
          busy={busy}
          onYes={() => importAll(asking.text)}
          onNo={() => setAsking(null)}
        >
          用“{asking.name}”换掉现在的数据？
          {asking.exportedAt && `它是 ${new Date(asking.exportedAt).toLocaleString('zh-CN')} 导出的。`}
        </Confirm>
      )}
      {done && <Replaced what="导入" {...done} />}
    </Section>
  );
}
