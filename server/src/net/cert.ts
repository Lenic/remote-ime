// 加密用的证书（docs/architecture.md 第 7 节）：第一次开局域网连接时自己生成一份，存在数据目录的 tls/ 下，以后一直用它。
//
// 客户端认的是这份证书的指纹，不看上面写的名字，也不看是谁签发的。所以证书里不写地址，换了 IP 也不用重新生成；
// 重新生成的话，每个客户端都要重新认一次。
//
// Node 能生成密钥、能签名、能读证书，就是没有“生成证书”的接口。证书只是一个固定的格式（X.509，按 DER 编码），
// 这里自己拼，密钥和签名都用 Node 自带的，不加依赖，也不要求电脑上装了 openssl。测试里再用 Node 和 openssl 各验一遍。

import { createPrivateKey, generateKeyPairSync, randomBytes, sign, X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** 证书上写的名字，只是给人看的。 */
const CERT_NAME = 'remote-ime';

const VALID_YEARS = 20;

export interface Certificate {
  /** PEM；自己放进来的可以带上签发它的那几份 */
  cert: string;
  key: string;
  x509: X509Certificate;
  /** SHA-256 指纹，写成 AB:CD:… */
  fingerprint: string;
}

// ---------- DER ----------

/** 一项：类型、长度、内容。 */
function der(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const size: number[] = [];
  for (let n = body.length; n > 0; n = Math.floor(n / 256)) size.unshift(n % 256);
  return Buffer.concat([
    Buffer.from(body.length < 0x80 ? [tag, body.length] : [tag, 0x80 | size.length, ...size]),
    body,
  ]);
}

const sequence = (...parts: Buffer[]) => der(0x30, ...parts);
const oid = (hex: string) => der(0x06, Buffer.from(hex, 'hex'));
const bits = (body: Buffer) => der(0x03, Buffer.from([0]), body);

/** 2050 年以前要写成两位数的年份，以后写四位（RFC 5280 4.1.2.5）。 */
function time(at: Date): Buffer {
  const digits = at
    .toISOString()
    .replace(/\.\d+Z$/, 'Z')
    .replace(/[-:T]/g, '');
  return at.getUTCFullYear() < 2050 ? der(0x17, Buffer.from(digits.slice(2))) : der(0x18, Buffer.from(digits));
}

const ECDSA_SHA256 = sequence(oid('2a8648ce3d040302'));
const COMMON_NAME = oid('550403');
const SUBJECT_ALT_NAME = oid('551d11');
const EXTENDED_KEY_USAGE = oid('551d25');
const SERVER_AUTH = oid('2b06010505070301');

/** 生成一份自己签的证书（P-256）和它的私钥，都是 PEM。 */
export function createCertificate(now = new Date()): { cert: string; key: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const serial = randomBytes(16);
  serial[0] = (serial[0]! & 0x3f) | 0x40; // 要是正数，开头也不能是 0
  const from = new Date(now.getTime() - 24 * 3600_000); // 往前留一天，客户端的钟慢一点也认
  const until = new Date(now);
  until.setUTCFullYear(until.getUTCFullYear() + VALID_YEARS);
  const name = sequence(der(0x31, sequence(COMMON_NAME, der(0x0c, Buffer.from(CERT_NAME)))));
  const body = sequence(
    der(0xa0, der(0x02, Buffer.from([2]))), // 版本 3
    der(0x02, serial),
    ECDSA_SHA256,
    name, // 签发的
    sequence(time(from), time(until)),
    name, // 签给谁：同一个，自己签的
    publicKey.export({ type: 'spki', format: 'der' }),
    der(
      0xa3,
      sequence(
        sequence(SUBJECT_ALT_NAME, der(0x04, sequence(der(0x82, Buffer.from(CERT_NAME))))),
        sequence(EXTENDED_KEY_USAGE, der(0x04, sequence(SERVER_AUTH))),
      ),
    ),
  );
  const cert = sequence(body, ECDSA_SHA256, bits(sign('sha256', body, privateKey)));
  return {
    cert: new X509Certificate(cert).toString(),
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

/** 数据目录里的证书；还没有就生成一份存起来。放进来别的证书（cert.pem、key.pem）就用那一份。 */
export function loadCertificate(dataDir: string): Certificate {
  const dir = join(dataDir, 'tls');
  const certFile = join(dir, 'cert.pem');
  const keyFile = join(dir, 'key.pem');
  const found = [certFile, keyFile].filter((f) => existsSync(f));
  if (found.length === 1) {
    // 不悄悄重新生成：那样每个客户端都会认不出来
    throw new Error(`${dir} 里要有 cert.pem 和 key.pem 两个文件，现在只有一个。想重新生成就把它也删掉`);
  }
  if (!found.length) {
    const made = createCertificate();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writePrivate(keyFile, made.key);
    writePrivate(certFile, made.cert);
  }
  const cert = readFileSync(certFile, 'utf8');
  const key = readFileSync(keyFile, 'utf8');
  let x509: X509Certificate;
  let matches: boolean;
  try {
    x509 = new X509Certificate(cert);
    matches = x509.checkPrivateKey(createPrivateKey(key));
  } catch (err) {
    throw new Error(`${dir} 里的证书读不了：${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
  if (!matches) throw new Error(`${dir} 里的 cert.pem 和 key.pem 不是一对`);
  return { cert, key, x509, fingerprint: x509.fingerprint256 };
}

/** 只给自己读写；先写临时文件再改名，写到一半断电不会留下半份。 */
function writePrivate(file: string, text: string): void {
  const part = `${file}.part`;
  rmSync(part, { force: true }); // mode 只在新建时起作用
  writeFileSync(part, text, { mode: 0o600 });
  renameSync(part, file);
}
