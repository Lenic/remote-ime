// 和 Cloudflare R2 说话的最小 S3 客户端（docs/architecture.md 8.2）：存、取、列、删四个操作，
// 请求用 AWS 签名第 4 版签名，全用 Node 自带的 fetch 和 crypto，不加依赖。
//
// 地址用“端点/存储桶/对象名”的写法。R2 的区域固定写 auto。

import { createHash, createHmac } from 'node:crypto';

export interface S3Target {
  /** https://<账户 ID>.r2.cloudflarestorage.com，不带路径 */
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export interface S3Object {
  key: string;
  size: number;
  etag: string;
  /** 存进去的时间，毫秒 */
  at: number;
}

export interface S3Options {
  fetch?: typeof fetch;
  /** 毫秒时间，签名用；测试里换成固定时间 */
  now?: () => number;
  /** 一个请求最多等多久 */
  timeoutMs?: number;
}

/** 请求没成功；message 能直接给人看。status 是 0 时是没连上。 */
export class S3Error extends Error {
  readonly status: number;
  readonly code: string;
  constructor(message: string, status: number, code: string, options?: ErrorOptions) {
    super(message, options);
    this.status = status;
    this.code = code;
  }
}

const REGION = 'auto';
const DEFAULT_TIMEOUT_MS = 60_000;
/** 一次回复最多读多少：桶里有写坏、写大的对象时，不能把服务端的内存吃光。 */
const MAX_BYTES = 64 * 1024 * 1024;

const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
const hmac = (key: string | Uint8Array, data: string) => createHmac('sha256', key).update(data).digest();
/** 签名要求的转义：除了字母、数字和 - . _ ~ 全转。 */
const escape = (s: string) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** 给一个请求算签名，返回要带的头（包括传进来的）。Host 头由 fetch 自己加，这里只算进签名。 */
export function signRequest(
  target: S3Target,
  method: string,
  url: URL,
  body: Uint8Array | string,
  now: Date,
  extra: Record<string, string> = {},
  region = REGION,
): Record<string, string> {
  const time = now.toISOString().replace(/[-:]|\.\d{3}/g, ''); // 20261223T093000Z
  const date = time.slice(0, 8);
  const headers: Record<string, string> = { ...extra, 'x-amz-content-sha256': sha256(body), 'x-amz-date': time };
  const all = Object.entries({ ...headers, host: url.host })
    .map(([k, v]) => [k.toLowerCase(), v.trim()] as const)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  const signed = all.map(([k]) => k).join(';');
  const query = [...url.searchParams]
    .map(([k, v]) => `${escape(k)}=${escape(v)}`)
    .sort()
    .join('&');
  const canonical = [
    method,
    url.pathname,
    query,
    ...all.map(([k, v]) => `${k}:${v}`),
    '',
    signed,
    headers['x-amz-content-sha256'],
  ].join('\n');
  const scope = `${date}/${region}/s3/aws4_request`;
  const key = [date, region, 's3', 'aws4_request'].reduce<string | Uint8Array>(
    (k, part) => hmac(k, part),
    `AWS4${target.secretAccessKey}`,
  );
  const signature = hmac(key, ['AWS4-HMAC-SHA256', time, scope, sha256(canonical)].join('\n')).toString('hex');
  return {
    ...headers,
    authorization: `AWS4-HMAC-SHA256 Credential=${target.accessKeyId}/${scope}, SignedHeaders=${signed}, Signature=${signature}`,
  };
}

/** 读完回复；超过 max 就不读了。 */
async function readBody(res: Response, max: number): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body ?? []) {
    if ((size += chunk.length) > max) throw new S3Error('R2 上的这个对象太大，不是这里写的样子', 0, 'TooLarge');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** 取 XML 里某个标签的内容。R2 的回复很简单，用不着完整的解析器。 */
function tag(xml: string, name: string): string | undefined {
  return new RegExp(`<${name}>([^<]*)</${name}>`)
    .exec(xml)?.[1]
    ?.replace(
      /&(quot|apos|lt|gt|#34|#39|amp);/g,
      (_, e: string) => ({ quot: '"', '#34': '"', apos: "'", '#39': "'", lt: '<', gt: '>', amp: '&' })[e]!,
    );
}

const unquote = (etag: string) => etag.replace(/^W\//, '').replace(/^"|"$/g, '');

/** 错误码换成说得出该怎么办的话。 */
function explain(status: number, code: string): string {
  switch (code) {
    case 'InvalidAccessKeyId':
    case 'SignatureDoesNotMatch':
    case 'Unauthorized':
      return 'R2 不认这对密钥：Access Key ID 或 Secret Access Key 填错了，或者这个令牌已经删掉、过期了';
    case 'AccessDenied':
      return '这个令牌没有权限：要选“Object Read & Write”，并且包括这个存储桶';
    case 'NoSuchBucket':
      return 'R2 上没有这个存储桶：看看名字，还有地址里的账户 ID 对不对';
    case 'PreconditionFailed':
      return '云上的内容刚被改过，下次再试';
    case 'RequestTimeTooSkewed':
      return '这台电脑的时间不准，R2 拒绝了请求：先把系统时间调准';
    default:
      return status === 401 || status === 403
        ? `R2 拒绝了请求（${code}）：看看密钥和它的权限`
        : `R2 出错（${status} ${code}）`;
  }
}

export class S3 {
  readonly target: S3Target;
  private readonly fetch: typeof fetch;
  private readonly now: () => number;
  private readonly timeoutMs: number;

  constructor(target: S3Target, opts: S3Options = {}) {
    this.target = target;
    this.fetch = opts.fetch ?? fetch;
    this.now = opts.now ?? Date.now;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  /**
   * 存一个对象，返回它的 ETag。给了 expect 就先看云上现在的是不是它（null 是云上应该没有），
   * 不是就不存，抛 status 为 412 的错。
   */
  async put(key: string, body: Uint8Array, expect?: string | null): Promise<string> {
    const when: Record<string, string> =
      expect === undefined ? {} : expect === null ? { 'if-none-match': '*' } : { 'if-match': `"${expect}"` };
    const { headers } = await this.request('PUT', key, {}, body, {
      'content-type': 'application/octet-stream',
      ...when,
    });
    return unquote(headers.get('etag') ?? '');
  }

  /** 取一个对象；没有就是 null，超过 max 字节就报错。 */
  async get(key: string, max?: number): Promise<{ body: Buffer; etag: string } | null> {
    try {
      const { headers, body } = await this.request('GET', key, {}, undefined, {}, max);
      return { body, etag: unquote(headers.get('etag') ?? '') };
    } catch (err) {
      if (err instanceof S3Error && err.status === 404 && err.code !== 'NoSuchBucket') return null;
      throw err;
    }
  }

  /** 列出名字以 prefix 开头的全部对象，按名字排。 */
  async list(prefix: string): Promise<S3Object[]> {
    const out: S3Object[] = [];
    let token: string | undefined;
    do {
      const { body } = await this.request('GET', '', {
        'list-type': '2',
        prefix,
        ...(token ? { 'continuation-token': token } : {}),
      });
      const xml = body.toString('utf8');
      for (const [, item] of xml.matchAll(/<Contents>(.*?)<\/Contents>/gs)) {
        out.push({
          key: tag(item!, 'Key') ?? '',
          size: Number(tag(item!, 'Size')),
          etag: unquote(tag(item!, 'ETag') ?? ''),
          at: Date.parse(tag(item!, 'LastModified') ?? ''),
        });
      }
      token = tag(xml, 'IsTruncated') === 'true' ? tag(xml, 'NextContinuationToken') : undefined;
    } while (token);
    return out;
  }

  async delete(key: string): Promise<void> {
    await this.request('DELETE', key);
  }

  private async request(
    method: string,
    key: string,
    query: Record<string, string> = {},
    body?: Uint8Array,
    extra: Record<string, string> = {},
    max = MAX_BYTES,
  ): Promise<{ headers: Headers; body: Buffer }> {
    const { endpoint, bucket } = this.target;
    const url = new URL(`${endpoint}/${[bucket, ...key.split('/')].filter(Boolean).map(escape).join('/')}`);
    // 签名里的转义和 URLSearchParams 的不一样（空格是 %20 不是 +），自己拼
    url.search = Object.entries(query)
      .map(([k, v]) => `${escape(k)}=${escape(v)}`)
      .join('&');
    const headers = signRequest(this.target, method, url, body ?? '', new Date(this.now()), extra);
    let res: Response;
    let got: Buffer;
    try {
      res = await this.fetch(url, {
        method,
        headers,
        body: (body ?? null) as RequestInit['body'],
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      got = await readBody(res, max);
    } catch (err) {
      if (err instanceof S3Error) throw err;
      const late = err instanceof Error && err.name === 'TimeoutError';
      const cause =
        err instanceof Error ? ((err.cause as { code?: string } | undefined)?.code ?? err.message) : String(err);
      throw new S3Error(
        late ? 'R2 太久没有回应' : `连不上 R2（${cause}）：看看网络，和填的地址`,
        0,
        late ? 'Timeout' : 'Network',
        { cause: err },
      );
    }
    if (!res.ok) {
      const code = tag(got.toString('utf8'), 'Code') ?? (res.statusText || '没有说明');
      throw new S3Error(explain(res.status, code), res.status, code);
    }
    return { headers: res.headers, body: got };
  }
}
