// 每天把词库加密备份到自己的 Cloudflare R2，几台电脑的词库经过它合并：连接、看成功没有、从上面取回来。
// 密钥和口令只往服务端送，服务端从不发回来，所以这里显示不了已经存着的。

import type { CloudReply, CloudBackupsReply, ImportCheck, ImportResult } from '../../src/net/api-types.ts';

import type { RestoreFrom } from './api.ts';
import type { PageProps } from './page.ts';

import { useEffect, useState } from 'react';

import * as api from './api.ts';
import { Dropdown, Line, NumberField, TextField, Toggle } from './fields.tsx';
import { Actions, ErrorText, Hint, Link, Section } from './section.tsx';
import { Confirm, Replaced } from './transfer.tsx';
import { Button } from './ui/button.tsx';
import { Checkbox } from './ui/checkbox.tsx';
import { Field, FieldDescription, FieldGroup, FieldLabel } from './ui/field.tsx';
import { Input } from './ui/input.tsx';
import { Label } from './ui/label.tsx';

const GUIDE = 'https://github.com/Lenic/remote-ime/blob/main/docs/r2-setup.md';

const timeOf = (ms: number) => new Date(ms).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
const sizeOf = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** 连接时填的几个框。 */
interface ConnectInput {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  passphrase: string;
}

interface ConnectFormProps {
  /** 已经连着时是现在的设置，这时密钥和口令可以空着，沿用原来的 */
  settings: CloudReply['settings'];
  limits: CloudReply['limits'];
  busy: boolean;
  onSubmit: (input: ConnectInput) => void;
  /** 不改了；还没连接过时没有 */
  onCancel?: (() => void) | undefined;
}

function ConnectForm({ settings, limits, busy, onSubmit, onCancel }: ConnectFormProps) {
  const [form, setForm] = useState<ConnectInput>({
    endpoint: settings?.endpoint ?? '',
    bucket: settings?.bucket ?? '',
    accessKeyId: '',
    secretAccessKey: '',
    passphrase: '',
  });
  const [shown, setShown] = useState(false);
  const keep = settings ? '不改就空着' : '';
  const field = (
    name: keyof ConnectInput,
    label: string,
    { hint, secret, placeholder = '' }: { hint?: string; secret?: boolean; placeholder?: string } = {},
  ) => (
    <Field>
      <FieldLabel htmlFor={`r2-${name}`}>{label}</FieldLabel>
      {hint && <FieldDescription>{hint}</FieldDescription>}
      <Input
        id={`r2-${name}`}
        type={secret && !shown ? 'password' : 'text'}
        name={name}
        autoCapitalize="off"
        autoComplete={secret ? 'new-password' : 'off'}
        spellCheck={false}
        placeholder={placeholder}
        value={form[name]}
        onChange={(e) => setForm({ ...form, [name]: e.currentTarget.value })}
      />
    </Field>
  );
  return (
    <form
      className="mt-3 border-t pt-4"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(form);
      }}
    >
      <FieldGroup>
        {field('endpoint', 'S3 地址', {
          hint: '建完令牌那一页最下面的地址，或者只填账户 ID',
          placeholder: 'https://….r2.cloudflarestorage.com',
        })}
        {field('bucket', '存储桶的名字')}
        {field('accessKeyId', 'Access Key ID', { placeholder: settings ? `${settings.key}，${keep}` : '' })}
        {field('secretAccessKey', 'Secret Access Key', { secret: true, placeholder: keep })}
        {field('passphrase', '加密口令', {
          secret: true,
          placeholder: keep,
          hint: `自己定，至少 ${limits.passphrase} 个字符，两台电脑填同一个。另外存一份：忘了口令，R2 上的备份就再也打不开`,
        })}
        <Label className="font-normal">
          <Checkbox checked={shown} onCheckedChange={(on) => setShown(on)} /> 显示密钥和口令
        </Label>
      </FieldGroup>
      <Actions>
        <Button type="submit" disabled={busy}>
          {busy ? '正在试…' : '连接并备份'}
        </Button>
        {onCancel && (
          <Button variant="outline" disabled={busy} onClick={onCancel}>
            不改了
          </Button>
        )}
      </Actions>
    </form>
  );
}

/** 合并的情况，一句话。 */
function mergeState({ at, peers }: CloudReply['merge']): string {
  if (!at) return '服务端启动后还没有合并过';
  const names = peers.map((p) => p || '一台不知道名字的电脑');
  return `${timeOf(at)}合并过，${names.length ? `现在算上了${names.map((n) => `“${n}”`).join('、')}` : '还没有别的电脑'}`;
}

interface BackupListProps extends CloudBackupsReply {
  busy: boolean;
  onPick: (which: { device: string; date: string }, name: string) => void;
}

/** R2 上每台电脑有哪几天的备份，选一份恢复。 */
function BackupList({ devices, busy, onPick }: BackupListProps) {
  const [chosen, setChosen] = useState<Record<string, string>>({}); // 每台电脑选中的日期，没选过就是最新的
  if (!devices.length) return <p className="pt-3">R2 上还没有备份。</p>;
  return devices.map(({ device, backups }) => {
    const newest = backups[0]!; // 没有备份的电脑服务端不列
    const name = device.name ?? '名字打不开的电脑（口令和这台不同）';
    const { date } = backups.find((b) => b.date === chosen[device.id]) ?? newest;
    return (
      <Line
        key={device.id}
        label={name}
        title={`${name}${device.mine ? '（这台）' : ''}`}
        hint={`${backups.length} 份，最近一份是 ${timeOf(newest.at)} 传的`}
      >
        <Dropdown
          label="哪天的备份"
          options={backups.map((b) => [b.date, `${b.date}（${sizeOf(b.size)}）`])}
          value={date}
          onPick={(picked) => setChosen({ ...chosen, [device.id]: picked })}
        />
        <Button variant="outline" size="sm" disabled={busy} onClick={() => onPick({ device: device.id, date }, name)}>
          恢复…
        </Button>
      </Line>
    );
  });
}

export function CloudSection({ stamp, checkExpired, reload }: PageProps) {
  const [cloud, setCloud] = useState<CloudReply | null>(null);
  const [editing, setEditing] = useState(false);
  const [mismatch, setMismatch] = useState<ConnectInput | null>(null); // 口令对不上时填的那一份，等你点确认
  const [leaving, setLeaving] = useState(false);
  const [devices, setDevices] = useState<CloudBackupsReply['devices'] | null>(null);
  const [asking, setAsking] = useState<(ImportCheck & { which: RestoreFrom; name: string }) | null>(null); // 选好了备份、等你点确认
  const [done, setDone] = useState<ImportResult | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.loadCloud().then(setCloud, (err: unknown) => {
      if (!checkExpired(err)) setError(api.messageOf(err));
    });
  }, [stamp]);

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

  const backup = async () => {
    try {
      setCloud(await api.backupToCloud());
    } catch {
      setCloud(await api.loadCloud()); // 原因在 status 里，和自动备份失败时显示在同一个地方
    }
    setDevices(null);
  };

  const sync = async () => {
    try {
      setCloud(await api.syncCloud());
      await reload(); // 用户词库那一栏跟着变
    } catch {
      setCloud(await api.loadCloud()); // 原因在 merge 里
    }
  };

  const connect = (input: ConnectInput, force = false) =>
    run(async () => {
      setMismatch(null);
      let linked: CloudReply;
      try {
        linked = await api.connectCloud({ ...input, force });
      } catch (err) {
        if (err instanceof api.ApiError && err.body.code === 'passphrase') setMismatch(input);
        throw err;
      }
      setCloud(linked);
      setEditing(false);
      await backup();
      if (linked.merge.on) await sync();
    });

  const disconnect = () =>
    run(async () => {
      setLeaving(false);
      setCloud(await api.disconnectCloud());
      setDevices(null);
      setAsking(null);
    });

  const listBackups = () => run(async () => setDevices((await api.listCloudBackups()).devices));

  const pick = (which: RestoreFrom, name = '') =>
    run(async () => setAsking({ which, name, ...(await api.checkRestore(which)) }));

  const restoreIt = (which: RestoreFrom) =>
    run(async () => {
      const result = await api.restore(which);
      setAsking(null);
      await reload();
      setDone(result);
    });

  const change = async (patch: Parameters<typeof api.changeCloud>[0]) => {
    try {
      setCloud(await api.changeCloud(patch));
    } catch (err) {
      checkExpired(err);
      throw err;
    }
  };

  const title = '每天备份到 Cloudflare R2';
  if (!cloud)
    return (
      <Section title={title} label="备份到 R2">
        <ErrorText text={error} />
      </Section>
    );
  const { device, settings, status, merge, limits, defaults } = cloud;
  return (
    <Section
      title={title}
      label="备份到 R2"
      hint={
        <>
          把学到的词、应用的中英设置和设置页里的配置加密后传到你自己的
          R2，每天一份，换电脑、词库坏了都能取回来。几台电脑连同一个存储桶，学到的词会合在一起。不传密码和网站名单。
          {settings ? (
            '最近 3 天里传成功过，本机就只留最近 3 份备份。'
          ) : (
            <>
              怎么开通、密钥在哪里拿，见<Link href={GUIDE}>步骤</Link>。
            </>
          )}
        </>
      }
    >
      <TextField
        label="这台电脑的名字"
        hint="几台电脑的备份放在一起，靠它分清是哪台的"
        size={16}
        value={device.name}
        initial={device.name}
        onSave={(name) => change({ name })}
      />
      {settings && !editing && (
        <>
          <Line
            label="备份情况"
            title={status.last ? `上次备份成功：${timeOf(status.last.at)}` : '还没有备份成功过'}
            hint={`存储桶 ${settings.bucket}，密钥 ${settings.key}`}
            error={
              status.error && `${timeOf(status.error.at)}没有成功：${status.error.message}。每 10 分钟会再试一次。`
            }
          >
            <Button variant="outline" disabled={busy} onClick={() => run(backup)}>
              {busy || status.running ? '请稍等…' : '现在备份'}
            </Button>
          </Line>
          <NumberField
            label="R2 上留最近几份"
            hint="一天一份，只管这台电脑的"
            unit="份"
            size={3}
            value={settings.keep}
            initial={defaults.keep}
            limits={limits.keep}
            onSave={(keep) => change({ keep })}
          />
          <Toggle
            label="和别的电脑合并词库"
            hint={
              <>
                次数加在一起；在一台上删掉的词，别的也删；导入、恢复备份时，几台一起换。关掉以后，已经合进来的词留着。
                {merge.on && (
                  <>
                    <br />
                    {mergeState(merge)}。
                  </>
                )}
                {merge.error && (
                  <span className="block text-destructive" role="alert">
                    {timeOf(merge.error.at)}没有成功：{merge.error.message}。会自动再试。
                  </span>
                )}
              </>
            }
            value={merge.on}
            initial={merge.on}
            onSave={async (on) => {
              await change({ merge: on });
              if (on) await sync();
            }}
            extra={
              merge.on && (
                <Button variant="outline" size="sm" disabled={busy} onClick={() => run(sync)}>
                  现在合并
                </Button>
              )
            }
          />
          <Actions>
            {leaving ? (
              <>
                <Hint>会删掉这台电脑上存的密钥和口令，R2 上的备份不动。</Hint>
                <Button variant="destructive" disabled={busy} onClick={disconnect}>
                  断开
                </Button>
                <Button variant="outline" onClick={() => setLeaving(false)}>
                  不断开
                </Button>
              </>
            ) : (
              <>
                <Button variant="outline" disabled={busy} onClick={listBackups}>
                  看 R2 上的备份
                </Button>
                <Button variant="outline" disabled={busy} onClick={() => setEditing(true)}>
                  改连接…
                </Button>
                <Button variant="outline" disabled={busy} onClick={() => setLeaving(true)}>
                  断开…
                </Button>
              </>
            )}
          </Actions>
        </>
      )}
      {!asking &&
        merge.replaced.map((r) => (
          <Line
            key={r.at}
            label="跟着换过"
            title={`“${r.name || '另一台电脑'}”导入或恢复过备份，这台的词库在 ${timeOf(r.at)}跟着换了。`}
            hint={
              <>
                换之前的备份在 <code>{r.backup}</code>，过些天和每日备份一起清掉。
              </>
            }
          >
            <Button variant="outline" size="sm" disabled={busy} onClick={() => pick({ undo: r.at })}>
              换回来…
            </Button>
          </Line>
        ))}
      {(!settings || editing) && (
        <>
          {!settings && <ErrorText text={status.error?.message ?? ''} />}
          <ConnectForm
            settings={settings}
            limits={limits}
            busy={busy}
            onSubmit={(form) => connect(form)}
            onCancel={
              settings
                ? () => {
                    setEditing(false);
                    setMismatch(null);
                    setError('');
                  }
                : undefined
            }
          />
        </>
      )}
      <ErrorText text={error} />
      {mismatch && (
        <Actions>
          <Hint>用新口令的话，用旧口令传的那些备份就打不开了。</Hint>
          <Button variant="destructive" disabled={busy} onClick={() => connect(mismatch, true)}>
            还是用这个口令
          </Button>
        </Actions>
      )}
      {settings && devices && (
        <div className="mt-3 border-t">
          <BackupList devices={devices} busy={busy} onPick={pick} />
        </div>
      )}
      {asking && (
        <Confirm
          label="确认恢复"
          tallies={asking}
          act="备份并恢复"
          busy={busy}
          onYes={() => restoreIt(asking.which)}
          onNo={() => setAsking(null)}
        >
          用{'undo' in asking.which ? '跟着换之前自动做' : `“${asking.name}”${asking.which.date} `}
          的备份换掉这台电脑现在的数据？
          {merge.on && '开着合并，别的电脑学到的词也会一起换掉。'}
        </Confirm>
      )}
      {done && <Replaced what="恢复" {...done} />}
    </Section>
  );
}
