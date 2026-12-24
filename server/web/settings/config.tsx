// 配置页：有哪些配置、怎么分组、怎么说明，都在这里。加一项配置就是加一个控件。

import type { AppRow } from '../../src/learn/store.ts';
import type { ConfigReply } from '../../src/net/api-types.ts';
import type { Config, ConfigPatch, Keymap } from '../../src/net/config.ts';

import type { ListedApp, ModeActions } from './apps.tsx';

import { ApiError } from './api.ts';
import { AppsSection, SitesSection, TerminalsSection } from './apps.tsx';
import { CloudSection } from './cloud.tsx';
import { Choice, NumberField, ParsedField, Select, Several, TextField, Toggle } from './fields.tsx';
import { TransferSection } from './transfer.tsx';
import { WordsSection } from './words.tsx';

/** 段内操作的中文名，按这个顺序列出来（键位表 keymap，默认值在 server/src/net/config.ts）。 */
const OPS: readonly (readonly [op: keyof Keymap, label: string])[] = [
  ['right', '右移一个字'],
  ['left', '左移一个字'],
  ['wordLeft', '左移到词首'],
  ['start', '到段首'],
  ['end', '到段尾'],
  ['candNext', '下一个候选'],
  ['candPrev', '上一个候选'],
  ['pageNext', '下一页候选'],
  ['pagePrev', '上一页候选'],
  ['space', '选中高亮的候选，没有就是空格'],
  ['pickNext', '选高亮的下一个候选，没有高亮就选第一个'],
  ['deleteLeft', '删光标前一个字'],
  ['deleteRight', '删光标后一个字'],
  ['deleteWord', '把光标所在的词从词库删掉；打英文时只删高亮的候选'],
  ['undoLock', '收起候选、撤销锁定，连按两次取消整段'],
  ['commit', '提交整段'],
  ['toggleLang', '段里切换中英文'],
  ['paste', '把剪贴板的内容粘贴进段里'],
];

/** 一对符号写在一个框里：‹› 存成 ['‹', '›']。 */
const symbolPair = {
  show: (pair: [string, string]) => pair.join(''),
  parse: (text: string): [string, string] => {
    const [left, right, ...rest] = Array.from(text.trim());
    if (!left || !right || rest.length) throw new Error('要填两个字符，左边一个、右边一个');
    return [left, right];
  },
};

/** 几个键写在一个框里，中间空一格。 */
const keyList = {
  show: (list: string[]) => list.join(' '),
  parse: (text: string) => text.split(/\s+/).filter(Boolean),
};

interface ConfigPageProps extends ConfigReply {
  apps: ListedApp[];
  terminals: Readonly<Record<string, string>>;
  sites: AppRow[];
  stamp: number;
  save: (patch: ConfigPatch) => Promise<void>;
  forApps: ModeActions;
  forSites: ModeActions & { forgetAll: () => Promise<void> };
  checkExpired: (err: unknown) => boolean;
  reload: () => Promise<void>;
}

export function ConfigPage({
  config,
  defaults,
  limits,
  server,
  apps,
  terminals,
  sites,
  stamp,
  save,
  forApps,
  forSites,
  checkExpired,
  reload,
}: ConfigPageProps) {
  /** 一项配置共同的属性：现在的值、默认值、怎么存。用法：<Toggle label="…" {...item('autoSpace')} /> */
  const item = <K extends Exclude<keyof Config, 'keymap'>>(name: K) => ({
    value: config[name],
    initial: defaults[name],
    onSave: (value: Config[K]) => save({ [name]: value }),
  });
  const number = (name: keyof typeof limits) => ({ ...item(name), limits: limits[name] });

  /** 存键位。和段里别的操作撞了键时，说清楚是哪个操作。 */
  const saveKey = (patch: ConfigPatch) =>
    save(patch).catch((err: unknown) => {
      const other = err instanceof ApiError && OPS.find(([name]) => name === err.body.conflict);
      throw other ? new Error(`这个键已经用在“${other[1]}”上了`) : err;
    });

  /** 键位表里的一个操作。 */
  const keys = (op: keyof Keymap) => ({
    value: config.keymap[op],
    initial: defaults.keymap[op],
    onSave: (value: string[]) => saveKey({ keymap: { [op]: value } }),
  });

  // 更新了代码、服务端还没重启时，它还不认识新加的操作：先不列出来，免得整页出不来
  const ops = OPS.filter(([op]) => defaults.keymap[op]);

  const [left, right] = config.lockMarks;

  return (
    <main>
      <p className="lead">改完马上保存，所有客户端跟着生效。正在打的那一段不变，从下一段开始用新的。</p>

      <section>
        <h2>显示</h2>
        <TextField label="词与词之间的分隔符" size={3} {...item('separator')} />
        <ParsedField
          label="锁定的词两边的符号"
          hint={`macOS 普通应用里用。效果：今天${config.separator}天气${left}很好${right}`}
          size={3}
          {...symbolPair}
          {...item('lockMarks')}
        />
        <Choice
          label="候选条方向"
          options={[
            ['horizontal', '横排'],
            ['vertical', '竖排'],
          ]}
          {...item('barOrientation')}
        />
        <Choice
          label="候选条的皮肤"
          hint="只管 macOS，浅色、深色跟着系统走。液态玻璃要 macOS 26 以上，用不了时和 macOS 那套一样"
          options={[
            ['macos', 'macOS'],
            ['glass', '液态玻璃'],
            ['plain', '简洁'],
          ]}
          {...item('barSkin')}
        />
        <NumberField label="每页候选数" hint="大约三个词配两个单字" size={3} {...number('perPage')} />
      </section>

      <section>
        <h2>输入</h2>
        <Toggle label="中英文之间自动加空格" {...item('autoSpace')} />
        <Toggle
          label="打中文时出候选"
          hint="候选显示着时数字键直接选，选中的词就固定下来。关掉以后，光标移到前面时照样出"
          {...item('chineseCandidates')}
        />
        <Toggle
          label="候选里带 emoji"
          hint="打“咖啡”时这一页最后一个是 ☕，按它的数字就换成 ☕"
          {...item('emojiCandidates')}
        />
        <Toggle
          label="打英文时出候选"
          hint="候选显示着时数字键直接选；停了一下、候选已经出来，还要打 mp3 这样带数字的词，先按 C-g 收起。关掉以后也不记你打过的英文词"
          {...item('englishCandidates')}
        />
        <NumberField
          label="停下打字多久出候选"
          hint="连着打字时候选不出来，这时数字就是数字。等不及就按 C-f。填 0 就一直显示。光标移到前面时不用等"
          unit="秒"
          scale={1000}
          {...number('candidateDelayMs')}
        />
        <Several label="打了就提交整段的标点" options={['。', '？', '！', '……', '；']} {...item('endPunct')} />
        <TextField label="开始英文段的键" hint="还没有段时按它，直接以英文开头" size={3} {...item('englishKey')} />
        <NumberField label="参考光标前多少个字" hint="开始一段时用来猜得更准" unit="字" {...number('contextChars')} />
        <NumberField label="连按两次取消整段的间隔" unit="秒" scale={1000} {...number('doubleCancelMs')} />
        <NumberField
          label="上屏后多久内退格算打错"
          hint="这段时间里删掉的字不会被学进词库"
          unit="秒"
          scale={1000}
          {...number('undoWindowMs')}
        />
      </section>

      <WordsSection stamp={stamp} checkExpired={checkExpired} />

      <AppsSection apps={apps} {...forApps} />
      <SitesSection sites={sites} {...forSites} />
      <TerminalsSection apps={apps} names={terminals} {...item('panelApps')} />

      <section>
        <h2>切换中英文的键</h2>
        <p className="hint">正在打一段和没在打的时候都是它，两个客户端各用各的。</p>
        <Select
          label="macOS"
          hint="单按一下：按下就松开，中间不按别的键。右 ⌘、右 ⌥ 要键盘拦截权限，没有时仍用单按 Shift"
          options={[
            ['shift', 'Shift（左右都行）'],
            ['left-shift', '左 Shift'],
            ['right-shift', '右 Shift'],
            ['right-command', '右 ⌘'],
            ['right-option', '右 ⌥'],
          ]}
          {...item('macosToggleKey')}
        />
        <ParsedField
          label="Emacs"
          hint={
            <>
              <code>C-</code> 或 <code>M-</code> 加一个键，比如 <code>C-t</code>。终端里的 Emacs 收不到 <code>C-;</code>{' '}
              这类键。你的 Emacs 配置里绑了全局的 <code>ime-switch</code> 时，那一行也要改
            </>
          }
          size={8}
          show={(key) => key}
          parse={(text) => text.trim()}
          {...item('emacsToggleKey')}
          onSave={(value) => saveKey({ emacsToggleKey: value })}
        />
      </section>

      <section>
        <h2>段里的按键</h2>
        <p className="hint">
          用 Emacs 的写法，几个键之间空一格。<code>C-</code> 是 Control，<code>M-</code> 是 Meta，<code>S-</code> 是
          Shift；<code>SPC</code> 空格，<code>RET</code> 回车，<code>DEL</code> 退格，<code>TAB</code> 是 Tab，还有{' '}
          <code>{'<left>'}</code> <code>{'<right>'}</code> <code>{'<up>'}</code> <code>{'<down>'}</code>{' '}
          <code>{'<prior>'}</code>（上翻页）<code>{'<next>'}</code>（下翻页）<code>{'<escape>'}</code>
          。数字键固定用来选候选。
        </p>
        <Choice
          label="macOS 里 M- 是哪个键"
          hint="没有键盘拦截权限时一律用 ⌥。Emacs 里跟着 Emacs 自己的设置"
          options={[
            ['command', '⌘ Command'],
            ['option', '⌥ Option'],
          ]}
          {...item('macosMeta')}
        />
        {ops.map(([op, label]) => (
          <ParsedField
            key={op}
            label={label}
            hint={op === 'toggleLang' && '上面“切换中英文的键”在段里也管用，这里是另外加的'}
            size={16}
            {...keyList}
            {...keys(op)}
          />
        ))}
      </section>

      <CloudSection stamp={stamp} checkExpired={checkExpired} reload={reload} />
      <TransferSection checkExpired={checkExpired} reload={reload} />

      <details>
        <summary>连接和断线（一般不用改）</summary>
        <NumberField label="多久检查一次连接" unit="秒" scale={1000} {...number('heartbeatMs')} />
        <NumberField label="几次没回应算断开" unit="次" {...number('heartbeatMisses')} />
        <NumberField label="按键多久没回应算断开" unit="秒" scale={1000} {...number('keyTimeoutMs')} />
        <NumberField
          label="上一段文字记多久"
          hint="读不到光标前的文字时，用上一段来猜。只在内存里"
          unit="秒"
          scale={1000}
          {...number('lastCommitTtlMs')}
        />
      </details>

      <footer>
        <p>
          服务端 {server.name} {server.version}
        </p>
        <p>
          词库、语法模型和英文词表来自{' '}
          <a href="https://github.com/amzxyz/rime_wanxiang" target="_blank" rel="noreferrer">
            万象拼音
          </a>
          （作者 amzxyz），授权{' '}
          <a href="https://creativecommons.org/licenses/by/4.0/deed.zh-hans" target="_blank" rel="noreferrer">
            CC BY 4.0
          </a>
          。
        </p>
      </footer>
    </main>
  );
}
