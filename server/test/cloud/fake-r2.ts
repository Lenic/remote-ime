// 测试用的假 R2：本机的一个 HTTP 服务器，存、取、列、删，核对签名，回复的样子照 S3 的。
// 没有拿真的 R2 测过；签名的算法另外用 AWS 文档里的例子核对（s3.test.ts）。

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { S3Target } from '../../src/cloud/s3.ts';

import { createHash } from 'node:crypto';
import { createServer } from 'node:http';

import { signRequest } from '../../src/cloud/s3.ts';

export const KEYS = { accessKeyId: 'a1b2c3d4e5f60718293a4b5c6d7e8f90', secretAccessKey: 'f'.repeat(64) };
export const PASSPHRASE = '正确的马 电池 订书钉 abc';
/** 测试里算密钥用很弱的，免得每台电脑等零点几秒；正式的强度在 crypt.test.ts 里跑。 */
export const FAST = { scryptN: 2 ** 10 };

const md5 = (b: Buffer) => createHash('md5').update(b).digest('hex');
const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

export class FakeR2 {
  readonly objects = new Map<string, { body: Buffer; at: Date }>();
  /** 收到过的请求，如 `PUT remote-ime/v1/…` */
  readonly requests: string[] = [];
  /** 接下来的请求怎么出错：给出错误码就回它；返回 'drop' 直接断开；'lost' 照做，回复之前断开 */
  fail: ((method: string, key: string) => [number, string] | 'drop' | 'lost' | null) | null = null;
  pageSize = 1000;
  readonly bucket = 'my-ime';
  private readonly http = createServer((req, res) => void this.handle(req, res));

  static async start(): Promise<FakeR2> {
    const r2 = new FakeR2();
    await new Promise<void>((ok) => r2.http.listen(0, '127.0.0.1', ok));
    return r2;
  }

  get target(): S3Target {
    return { endpoint: `http://127.0.0.1:${(this.http.address() as AddressInfo).port}`, bucket: this.bucket, ...KEYS };
  }

  get keys(): string[] {
    return [...this.objects.keys()].sort();
  }

  stop(): Promise<void> {
    this.http.closeAllConnections();
    return new Promise((ok) => this.http.close(() => ok()));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const c of req as AsyncIterable<Buffer>) chunks.push(c);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url!, this.target.endpoint);
    const method = req.method!;
    const [bucket, ...rest] = decodeURIComponent(url.pathname).slice(1).split('/');
    const key = rest.join('/');
    this.requests.push(`${method} ${key || url.searchParams.get('prefix')}`);
    const error = (status: number, code: string) => {
      res.writeHead(status, { 'content-type': 'application/xml' });
      res.end(`<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>…</Message></Error>`);
    };

    const planned = this.fail?.(method, key);
    if (planned === 'drop') return void req.socket.destroy();
    if (planned && planned !== 'lost') return error(...planned);

    const auth = req.headers.authorization ?? '';
    if (!auth.includes(`Credential=${KEYS.accessKeyId}/`)) return error(403, 'InvalidAccessKeyId');
    const t = String(req.headers['x-amz-date']);
    const now = new Date(t.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, '$1-$2-$3T$4:$5:$6Z'));
    const extra: Record<string, string> = {};
    for (const h of ['content-type', 'if-match', 'if-none-match'])
      if (typeof req.headers[h] === 'string') extra[h] = req.headers[h];
    if (signRequest(this.target, method, url, body, now, extra).authorization !== auth)
      return error(403, 'SignatureDoesNotMatch');
    if (bucket !== this.bucket) return error(404, 'NoSuchBucket');

    if (!key) return this.list(url.searchParams, res);
    const found = this.objects.get(key);
    switch (method) {
      case 'PUT':
        if (extra['if-none-match'] === '*' && found) return error(412, 'PreconditionFailed');
        if (extra['if-match'] && extra['if-match'] !== (found && `"${md5(found.body)}"`))
          return error(412, 'PreconditionFailed');
        this.objects.set(key, { body, at: now });
        if (planned === 'lost') return void req.socket.destroy();
        res.writeHead(200, { etag: `"${md5(body)}"` });
        return void res.end();
      case 'GET':
        if (!found) return error(404, 'NoSuchKey');
        res.writeHead(200, { etag: `"${md5(found.body)}"`, 'content-length': found.body.length });
        return void res.end(found.body);
      case 'DELETE':
        this.objects.delete(key);
        res.writeHead(204);
        return void res.end();
      default:
        return error(501, 'NotImplemented');
    }
  }

  private list(q: URLSearchParams, res: ServerResponse): void {
    const after = q.get('continuation-token') ?? '';
    const all = this.keys.filter((k) => k.startsWith(q.get('prefix') ?? '') && k > after);
    const page = all.slice(0, this.pageSize);
    const more = all.length > page.length;
    res.writeHead(200, { 'content-type': 'application/xml' });
    res.end(
      `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>${this.bucket}</Name>${page
        .map((k) => {
          const o = this.objects.get(k)!;
          return `<Contents><Key>${xml(k)}</Key><Size>${o.body.length}</Size><LastModified>${o.at.toISOString()}</LastModified><ETag>${xml(`"${md5(o.body)}"`)}</ETag><StorageClass>STANDARD</StorageClass></Contents>`;
        })
        .join(
          '',
        )}<IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>${xml(page.at(-1)!)}</NextContinuationToken>` : ''}<KeyCount>${page.length}</KeyCount></ListBucketResult>`,
    );
  }
}
