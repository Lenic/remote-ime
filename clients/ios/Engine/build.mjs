// 做手机上要的几样东西，都不进仓库，编译时自动打进去。“手机自己转换”的放进 Keyboard/Local/：
//   engine.js          服务端的引擎和会话打成一个文件
//   sysdict.db         数据目录里的系统词库，原样
//   vime-vocab.json    VimeML 的字表，从它的 tokenizer.model 里读出来
//   vime.bin           VimeML 的权重，矩阵压成 INT8（每 32 个数共用一个比例），按 Kit 的 Local/VimeNet.swift 读的顺序排
// “按一遍”的放进 App/Local/：
//   practice.js        按双拼方案挑照着打的句子
// “关于”里“开源许可”的也放进 App/Local/：
//   license-<id>.txt   App/credits.json 里每一样的许可证全文
// 用法：node clients/ios/Engine/build.mjs          VimeML 从 Hugging Face 固定的版本下载，核对 SHA-256

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

import { LICENSE_FILE, WANXIANG_DIR } from '../../../tools/src/wanxiang.ts';

const here = import.meta.dirname;
// 打包用设置页的 Vite 自带的那个 rolldown，不另外装
const vite = createRequire(join(here, '../../../server/web/package.json')).resolve('vite');
const { rolldown } = await import(pathToFileURL(createRequire(vite).resolve('rolldown')));
const out = join(here, '../Keyboard/Local');
mkdirSync(out, { recursive: true });

const shim = join(here, 'shims/node.ts');
// 双拼方案的键位表平时从文件读，打包时写进去
const layouts = join(here, '../../../server/src/engine/layouts');
const table = Object.fromEntries(
  readdirSync(layouts).map((f) => [f.replace(/\.txt$/, ''), readFileSync(join(layouts, f), 'utf8')]),
);
const READ = "readFileSync(new URL(`./layouts/${id}.txt`, import.meta.url), 'utf8')";
/** JavaScriptCore 里没有的；引擎只拿它拷贝配置这种纯数据 */
const POLYFILL = 'globalThis.structuredClone ??= (v) => JSON.parse(JSON.stringify(v));';
/** 打进去的第三方包：名字 → 在哪个目录 */
const packages = new Map();
/** 打成一个文件，JavaScriptCore 直接跑 */
async function bundle(input, file) {
  const b = await rolldown({
    input: join(here, input),
    platform: 'neutral',
    plugins: [
      {
        name: 'phone',
        resolveId: (id) => (id.startsWith('node:') || id.endsWith('/cloud/index.ts') ? shim : null),
        transform(code, id) {
          if (!id.endsWith('/engine/scheme.ts')) return null;
          if (!code.includes(READ)) throw new Error('scheme.ts 读键位表的写法变了，照着改这里');
          return code.replace(READ, () => `(${JSON.stringify(table)} as Record<string, string>)[id]!`);
        },
      },
    ],
    resolve: { mainFields: ['module', 'main'] },
    onLog: (level, log) => level !== 'debug' && console.log(log.message),
  });
  const { output } = await b.write({ file, format: 'iife', name: 'exported', banner: POLYFILL, minify: false });
  for (const id of output.flatMap((o) => o.moduleIds ?? [])) {
    const [, root, name] = /^(.*\/node_modules\/((?:@[^/]+\/)?[^/]+))\//.exec(id) ?? [];
    if (name) packages.set(name, root);
  }
}
await bundle('main.ts', join(out, 'engine.js'));
await bundle('practice.ts', join(here, '../App/Local/practice.js'));
const credits = JSON.parse(readFileSync(join(here, '../App/credits.json'), 'utf8')).map((c) => c.id);
for (const name of packages.keys())
  if (!credits.includes(name)) throw new Error(`引擎里打进了 ${name}，先把它写进 clients/ios/App/credits.json`);

const REV = '4786b99ab42d2dfdc61d124927107e41c06f3cc0';
const FILES = {
  'inference/weights.pt': '863631c77cb4a2421a79689988cfe490ecc5475678a92c943976820d46a3792a',
  'inference/tokenizer.model': '68bd37c45bcb018b32b2eef5b241561ab5b6dc1b77c1c3aadcc1b41c4bf47e5a',
  LICENSE: null,
  'LICENSE-EXCEPTION': null,
  'NOTICE.md': null,
};
const cache = join(here, '../build/vimeml');
for (const [file, sha] of Object.entries(FILES)) {
  const to = join(cache, REV, file);
  if (!existsSync(to)) {
    const r = await fetch(`https://huggingface.co/Voltline/vimeml-tiny-zh-v1/resolve/${REV}/${file}`);
    if (!r.ok) throw new Error(`下载 ${file} 失败：${r.status}`);
    const data = Buffer.from(await r.arrayBuffer());
    if (sha && createHash('sha256').update(data).digest('hex') !== sha) throw new Error(`${file} 的校验值对不上`);
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, data);
  }
}
const vime = join(cache, REV);
const vimeLicense = ['LICENSE-EXCEPTION', 'NOTICE.md', 'LICENSE'].map((f) => readFileSync(join(vime, f), 'utf8'));
writeFileSync(join(out, 'VimeML-LICENSE.txt'), vimeLicense.join('\n\n'));

/** weights.pt 是一个 zip：data.pkl 里依次写着每个权重的名字和放在哪个文件，文件里就是一个个浮点数 */
function weights(file) {
  const unzip = (name) => execFileSync('unzip', ['-p', file, name], { maxBuffer: 1 << 28 });
  const list = execFileSync('unzip', ['-Z1', file], { encoding: 'utf8' }).split('\n');
  const root = list.find((f) => f.endsWith('/data.pkl')).slice(0, -'data.pkl'.length);
  const index = unzip(`${root}data.pkl`);
  const at = new Map();
  let name;
  // pickle 里的字符串：X，四个字节的长度，内容
  for (let i = 0; i < index.length; i++) {
    if (index[i] !== 0x58 || i + 5 > index.length) continue;
    const n = index.readUInt32LE(i + 1);
    if (n === 0 || n > 64 || i + 5 + n > index.length) continue;
    const text = index.toString('latin1', i + 5, i + 5 + n);
    if (/^[\w.]+\.weight$/.test(text)) name = text;
    else if (name && /^\d+$/.test(text)) {
      at.set(name, text);
      name = undefined;
    } else continue;
    i += 4 + n;
  }
  const parts = [
    'attention_norm',
    'attention.qkv',
    'attention.projection',
    'ffn_norm',
    'ffn.gate',
    'ffn.up',
    'ffn.down',
  ];
  const names = [
    'token_embedding',
    'position_embedding',
    ...Array.from({ length: 9 }, (_, l) => parts.map((p) => `blocks.${l}.${p}`)).flat(),
    'final_norm',
  ];
  return names.map((n) => ({ matrix: !n.includes('norm'), data: unzip(`${root}data/${at.get(`${n}.weight`)}`) }));
}
const numbers = weights(join(vime, 'inference/weights.pt'));
const count = numbers.reduce((n, w) => n + w.data.length / 4, 0);
if (count !== 20036736) throw new Error(`权重有 ${count} 个，应该是 20036736`);

/** 每 32 个数共用一个比例，压成 -127 到 127 的整数。正确率和不压的差不多（见 README 第 6 节），小到四分之一 */
const BLOCK = 32;
function compress(data) {
  const from = new Float32Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.length));
  const scales = new Float32Array(from.length / BLOCK);
  const small = new Int8Array(from.length);
  for (let b = 0; b < scales.length; b++) {
    const some = from.subarray(b * BLOCK, (b + 1) * BLOCK);
    const scale = some.reduce((m, v) => Math.max(m, Math.abs(v)), 0) / 127 || 1;
    scales[b] = scale;
    for (let i = 0; i < BLOCK; i++) small[b * BLOCK + i] = Math.round(some[i] / scale);
  }
  return { scales: Buffer.from(scales.buffer), small: Buffer.from(small.buffer) };
}
// 先是所有的浮点数（归一化的原样，矩阵的是比例），再是所有的整数：前面的对齐了，映射进内存能直接读
const packed = numbers.map((w) => (w.matrix ? compress(w.data) : { scales: w.data, small: Buffer.alloc(0) }));
writeFileSync(join(out, 'vime.bin'), Buffer.concat([...packed.map((w) => w.scales), ...packed.map((w) => w.small)]));

/** tokenizer.model 是 protobuf：第 1 个字段是一条条 { 1: 文字, 2: 分数, 3: 类型（没写是 1） } */
function pieces(buf) {
  let p = 0;
  const varint = () => {
    let n = 0;
    for (let s = 0; ; s += 7) {
      const b = buf[p++];
      n += (b & 127) * 2 ** s;
      if (b < 128) return n;
    }
  };
  const list = [];
  while (p < buf.length) {
    const tag = varint();
    if ((tag & 7) !== 2) throw new Error('tokenizer.model 的格式没见过');
    const end = varint() + p;
    if (tag >> 3 === 1) {
      const piece = { text: '', score: 0, type: 1 };
      while (p < end) {
        const t = varint();
        if (t === 10) {
          const n = varint();
          piece.text = buf.toString('utf8', p, (p += n));
        } else if (t === 21) {
          piece.score = buf.readFloatLE(p);
          p += 4;
        } else if (t === 24) piece.type = varint();
        else throw new Error('tokenizer.model 的格式没见过');
      }
      list.push(piece);
    }
    p = end;
  }
  return list;
}
const vocab = pieces(readFileSync(join(vime, 'inference/tokenizer.model')));
if (vocab.length !== 12288) throw new Error(`字表有 ${vocab.length} 个，应该是 12288`);
writeFileSync(
  join(out, 'vime-vocab.json'),
  JSON.stringify({
    texts: vocab.map((v) => v.text),
    scores: vocab.map((v) => v.score),
    types: vocab.map((v) => v.type),
  }),
);

const data = process.env.REMOTE_IME_DATA ?? join(homedir(), '.config/remote-ime');
const sysdict = join(data, 'sysdict.db');
const db = new DatabaseSync(sysdict, { readOnly: true });
// 没有它，手机上每个字要查几百次词库
if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'prefix'").get())
  throw new Error('系统词库是旧的，先跑一次 pnpm data build');
db.close();
cpSync(sysdict, join(out, 'sysdict.db'));

/** 不是 npm 包的几样，许可证在哪；包的就在它自己的目录里 */
const licenses = {
  wanxiang: () => readFileSync(join(data, WANXIANG_DIR, LICENSE_FILE), 'utf8'),
  vimeml: () => vimeLicense.join('\n\n'),
  // 说明是中文写的，全文在代码块里
  librime: () => /```text\n([^]*?)```/.exec(readFileSync(join(layouts, '../LICENSE.md'), 'utf8'))[1],
};
for (const id of credits) {
  const root = packages.get(id);
  const file = root && readdirSync(root).find((f) => /^licen[cs]e(\.|$)/i.test(f));
  const text = licenses[id]?.() ?? (file && readFileSync(join(root, file), 'utf8'));
  if (!text) throw new Error(`找不到 ${id} 的许可证全文；不再用它的话，从 clients/ios/App/credits.json 里去掉`);
  writeFileSync(join(here, `../App/Local/license-${id}.txt`), text);
}
console.log(`放进了 ${out}`);
