// 数据目录里的小 JSON 文件：只给自己读写，先写临时文件再改名，写到一半断电不会留下半份。

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** 读一个 JSON 对象；没有这个文件是 undefined，内容不对就抛错。 */
export function readPrivate(file: string): Record<string, unknown> | undefined {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
  const v: unknown = JSON.parse(text);
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new TypeError(`${file} 里应是一个 JSON 对象`);
  return v as Record<string, unknown>;
}

export function writePrivate(file: string, value: object): void {
  mkdirSync(dirname(file), { recursive: true });
  const part = `${file}.part`;
  rmSync(part, { force: true }); // mode 只在新建时起作用
  writeFileSync(part, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(part, file);
}
