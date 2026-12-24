// 上传前加密（docs/architecture.md 8.2）：口令经 scrypt 变成密钥，内容用 AES-256-GCM 加密。
//
// 文件格式，版本 1：
//
//   8 字节   "REMOTIME"
//   1 字节   版本，1
//   16 字节  盐，scrypt 用；每台电脑一份，它写的文件都用同一份
//   12 字节  随机数，每个文件都不同
//   其余     密文，最后 16 字节是校验码
//
// 前面 37 字节和对象的名字一起算进校验：改了一个字节、把一个文件换到另一个名字下，都解不开。
// scrypt 的强度跟着版本走，不写在文件里，免得别人改了它让我们用很弱的、或者算到内存用光。

import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto';

const MAGIC = Buffer.from('REMOTIME', 'latin1');
const VERSION = 1;
export const SALT_BYTES = 16;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = MAGIC.length + 1 + SALT_BYTES + NONCE_BYTES;

/** 猜一次口令要 128 MB 内存、零点几秒。 */
const SCRYPT_N = 2 ** 17;
const SCRYPT = { r: 8, p: 1, maxmem: 256 * 1024 * 1024 };

/** 解不开：口令不对，或者文件坏了、被改过（分不出是哪一种）。 */
export class SealError extends Error {}

export class Sealer {
  private readonly passphrase: string;
  private readonly salt: Buffer;
  private readonly N: number;
  /** 盐 → 密钥：算一次要零点几秒，记在内存里。 */
  private readonly keys = new Map<string, Promise<Buffer>>();

  /** N 只有测试会改小，免得每次等零点几秒；改了就和正式的互相打不开。 */
  constructor(passphrase: string, salt: Buffer, N = SCRYPT_N) {
    this.passphrase = passphrase;
    this.salt = salt;
    this.N = N;
  }

  /** scrypt 在 Node 的线程池里算，不挡着打字。 */
  private key(salt: Buffer): Promise<Buffer> {
    const id = salt.toString('hex');
    let key = this.keys.get(id);
    if (!key) {
      key = new Promise((ok, fail) =>
        scrypt(this.passphrase, salt, 32, { ...SCRYPT, N: this.N }, (err, k) => (err ? fail(err) : ok(k))),
      );
      this.keys.set(id, key);
    }
    return key;
  }

  /** 加密一份内容；name 是对象的名字，解密时要一样。 */
  async seal(name: string, data: Uint8Array): Promise<Buffer> {
    const header = Buffer.concat([MAGIC, Buffer.from([VERSION]), this.salt, randomBytes(NONCE_BYTES)]);
    const cipher = createCipheriv('aes-256-gcm', await this.key(this.salt), header.subarray(-NONCE_BYTES), {
      authTagLength: TAG_BYTES,
    });
    cipher.setAAD(Buffer.concat([header, Buffer.from(name)]));
    return Buffer.concat([header, cipher.update(data), cipher.final(), cipher.getAuthTag()]);
  }

  async open(name: string, file: Buffer): Promise<Buffer> {
    if (file.length < HEADER_BYTES + TAG_BYTES || !file.subarray(0, MAGIC.length).equals(MAGIC))
      throw new SealError('不是 remote-ime 加密的文件');
    if (file[MAGIC.length] !== VERSION)
      throw new SealError(`加密格式的版本是 ${file[MAGIC.length]}，这个服务端只认 ${VERSION}：先更新服务端`);
    const header = file.subarray(0, HEADER_BYTES);
    const key = await this.key(header.subarray(MAGIC.length + 1, MAGIC.length + 1 + SALT_BYTES));
    const plain = createDecipheriv('aes-256-gcm', key, header.subarray(-NONCE_BYTES), { authTagLength: TAG_BYTES });
    plain.setAAD(Buffer.concat([header, Buffer.from(name)]));
    plain.setAuthTag(file.subarray(-TAG_BYTES));
    try {
      return Buffer.concat([plain.update(file.subarray(HEADER_BYTES, -TAG_BYTES)), plain.final()]);
    } catch (err) {
      throw new SealError('解不开：加密口令不对，或者文件坏了', { cause: err });
    }
  }
}
