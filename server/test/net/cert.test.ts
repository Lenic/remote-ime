// 自己生成的证书（server/src/net/cert.ts）：格式对不对让 Node 和 openssl 各验一遍；存在哪、什么时候重新生成。

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createPrivateKey, X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';

import { createCertificate, loadCertificate } from '../../src/net/index.ts';
import { tempDir } from '../engine/fixtures.ts';

/** 在一个临时的数据目录里做事。 */
function inTemp(work: (dir: string) => void): void {
  const t = tempDir();
  try {
    work(t.dir);
  } finally {
    t.cleanup();
  }
}

describe('自己生成的证书', () => {
  test('Node 认：自己签的，和私钥是一对，名字、用途、期限都对', () => {
    const { cert, key } = createCertificate(new Date('2026-12-30T12:00:00Z'));
    const x = new X509Certificate(cert);
    assert.ok(x.verify(x.publicKey));
    assert.ok(x.checkPrivateKey(createPrivateKey(key)));
    assert.equal(x.subject, 'CN=remote-ime');
    assert.equal(x.issuer, x.subject);
    assert.equal(x.subjectAltName, 'DNS:remote-ime');
    assert.deepEqual(x.keyUsage, ['1.3.6.1.5.5.7.3.1']); // 只给服务端用
    assert.equal(new Date(x.validFrom).toISOString(), '2026-12-29T12:00:00.000Z');
    assert.equal(new Date(x.validTo).toISOString(), '2046-12-30T12:00:00.000Z');
  });

  test('2050 年以后到期的，年份换一种写法，照样读得出来', () => {
    const x = new X509Certificate(createCertificate(new Date('2031-01-02T03:04:05Z')).cert);
    assert.equal(new Date(x.validTo).toISOString(), '2051-01-02T03:04:05.000Z');
  });

  test('生成很多份：每一份都读得出来，序列号都不一样', () => {
    const all = Array.from({ length: 50 }, () => new X509Certificate(createCertificate().cert));
    assert.ok(all.every((x) => x.verify(x.publicKey)));
    assert.equal(new Set(all.map((x) => x.serialNumber)).size, 50);
  });

  test('openssl 也认', { skip: spawnSync('openssl', ['version']).status !== 0 && '没有 openssl' }, () => {
    inTemp((dir) => {
      const file = join(dir, 'cert.pem');
      writeFileSync(file, createCertificate().cert);
      const r = spawnSync('openssl', ['verify', '-CAfile', file, file], { encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
    });
  });
});

describe('数据目录里的证书', () => {
  test('第一次生成，以后一直是同一份；只给自己读写', () => {
    inTemp((dir) => {
      const a = loadCertificate(dir);
      assert.match(a.fingerprint, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
      assert.equal(loadCertificate(dir).fingerprint, a.fingerprint);
      assert.equal(statSync(join(dir, 'tls')).mode & 0o777, 0o700);
      for (const f of ['key.pem', 'cert.pem']) assert.equal(statSync(join(dir, 'tls', f)).mode & 0o777, 0o600);
      // 整个目录删掉才重新生成
      rmSync(join(dir, 'tls'), { recursive: true });
      assert.notEqual(loadCertificate(dir).fingerprint, a.fingerprint);
    });
  });

  test('放进来别的证书就用那一份', () => {
    inTemp((dir) => {
      const mine = createCertificate();
      mkdirSync(join(dir, 'tls'));
      writeFileSync(join(dir, 'tls', 'cert.pem'), mine.cert);
      writeFileSync(join(dir, 'tls', 'key.pem'), mine.key);
      assert.equal(loadCertificate(dir).fingerprint, new X509Certificate(mine.cert).fingerprint256);
    });
  });

  test('少了一个、不是一对、读不了：说明原因，不悄悄重新生成', () => {
    inTemp((dir) => {
      const cert = join(dir, 'tls', 'cert.pem');
      loadCertificate(dir);
      const key = readFileSync(join(dir, 'tls', 'key.pem'));
      writeFileSync(join(dir, 'tls', 'key.pem'), createCertificate().key);
      assert.throws(() => loadCertificate(dir), /不是一对/);
      writeFileSync(join(dir, 'tls', 'key.pem'), key);
      writeFileSync(cert, 'x');
      assert.throws(() => loadCertificate(dir), /读不了/);
      rmSync(cert);
      assert.throws(() => loadCertificate(dir), /只有一个/);
      assert.ok(!existsSync(cert));
    });
  });
});
