// 手机的词库（docs/architecture.md 8.4）：手机没连上电脑时自己转换、自己学，连上以后把学到的交给电脑，
// 再把电脑这边合好的取回去。一份可能有一两 MB，切成小块，和按键走同一个连接：一块的工夫很短，打字插得进来。
//
// 手机交来的存成“另一台电脑”的一份（learn/merge.ts），设置页、备份里都算上；开着合并时由 cloud/sync.ts 传到 R2。

import type { Core } from '../core.ts';

import type { HelloMsg, LearnGetMsg, LearnPutMsg, ServerMessage } from './protocol.ts';

import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';

import { isUuid } from '../cloud/index.ts';
import { parseFile, toFile } from '../learn/merge.ts';

import { ProtocolError } from './protocol.ts';

/** 发给手机的一块最多多少字符：苹果的 WebSocket 一条最多收 1 MB，一个汉字 3 字节。 */
const PART_CHARS = 200_000;
/** 手机交来的一份最多多少字符：平常一万个词不到 1 MB，再大就是写坏了。 */
const MAX_CHARS = 16 * 1024 * 1024;

interface Phone {
  id: string;
  name: string;
}

/** 一个连接一个。 */
export class PhoneWords {
  private readonly core: Core;
  private readonly phone: Phone | null;
  private coming: string[] = [];
  private size = 0;
  private going: { etag: string; text: string } | null = null;

  constructor(core: Core, client: HelloMsg['client']) {
    this.core = core;
    const id = client.id?.toLowerCase(); // 苹果的 UUID 是大写的
    this.phone = isUuid(id) ? { id, name: client.device ?? client.name } : null;
  }

  handle(m: LearnPutMsg | LearnGetMsg): ServerMessage {
    try {
      if (!this.phone) throw new TypeError('hello 里没有这台设备的编号');
      return m.type === 'learn.put' ? this.put(m, this.phone) : this.get(m, this.phone);
    } catch (err) {
      if (!(err instanceof TypeError || err instanceof SyntaxError)) throw err;
      this.coming = [];
      return new ProtocolError('bad_message', err.message, m.seq).toMessage();
    }
  }

  private put({ seq, part, parts, data }: LearnPutMsg, { id, name }: Phone): ServerMessage {
    if (part === 0) {
      this.coming = [];
      this.size = 0;
    }
    if (part !== this.coming.length) throw new TypeError('顺序不对，从头再来');
    this.size += data.length;
    if (this.size > MAX_CHARS) throw new TypeError('太大了');
    this.coming.push(data);
    if (part === parts - 1) {
      const text = this.coming.join('');
      this.coming = [];
      const { record, stamp } = parseFile(JSON.parse(text));
      // 手机从来不整份换掉别人的：它学的都带时间，这边导入以前的自然不算
      const mine = { ...record, epoch: 0 };
      const file = gzipSync(JSON.stringify(toFile(mine, name, stamp)));
      this.core.store.putPhone({ id, name, stamp, record: mine, data: file });
    }
    return { type: 'ack', seq };
  }

  private get({ seq, part, have }: LearnGetMsg, { id }: Phone): ServerMessage {
    if (part === 0) {
      const text = JSON.stringify(toFile(this.core.store.recordWithout(id), '', ''));
      this.going = { text, etag: createHash('sha256').update(text).digest('hex').slice(0, 32) };
    }
    if (!this.going) throw new TypeError('从第 0 块开始取');
    const { etag, text } = this.going;
    const parts = have === etag ? 0 : Math.ceil(text.length / PART_CHARS);
    if (part > 0 && part >= parts) throw new TypeError('没有这一块');
    const data = text.slice(part * PART_CHARS, (part + 1) * PART_CHARS);
    if (part >= parts - 1) this.going = null;
    return { type: 'learn.part', seq, computer: this.core.cloud.device.id, etag, part, parts, data: parts ? data : '' };
  }
}
