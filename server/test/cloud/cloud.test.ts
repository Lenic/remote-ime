// 备份到 R2（server/src/cloud/）：连接、每日备份、留几份、取回，这台电脑的标识，和本机留几份。

import type { CloudOptions } from '../../src/cloud/index.ts';

import assert from 'node:assert/strict';
import { cpSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { gunzipSync } from 'node:zlib';

import { Sealer } from '../../src/cloud/crypt.ts';
import { Cloud, CloudError } from '../../src/cloud/index.ts';
import { mergeSettings, parseEndpoint } from '../../src/cloud/settings.ts';
import { importUserData, LOCAL_KEEP_WITH_CLOUD, pruneBackups } from '../../src/learn/backup.ts';
import { UserStore } from '../../src/learn/store.ts';
import { setPassword } from '../../src/net/index.ts';
import { tempDir } from '../engine/fixtures.ts';
import { until } from '../net/fixtures.ts';

import { FakeR2, FAST, PASSPHRASE } from './fake-r2.ts';

const DAY = 86_400_000;
const T0 = new Date(2026, 11, 23, 9, 30).getTime();

let r2: FakeR2;
before(async () => {
  r2 = await FakeR2.start();
});
after(() => r2.stop());
beforeEach(() => {
  r2.objects.clear();
  r2.requests.length = 0;
  r2.fail = null;
});

/** 一台电脑：自己的数据目录、user.db 和机器编号。 */
function computer(machine: string, opts: Partial<CloudOptions> & { dir?: string } = {}) {
  const t = opts.dir ? { dir: opts.dir, cleanup() {} } : tempDir();
  const clock = { now: T0 };
  const logs: string[] = [];
  const store = new UserStore(join(t.dir, 'user.db'));
  const open = () =>
    new Cloud({
      ...FAST,
      dataDir: t.dir,
      backupDir: join(t.dir, 'backups'),
      store,
      machine: () => machine,
      now: () => clock.now,
      log: (l) => logs.push(l),
      ...opts,
    });
  return {
    dir: t.dir,
    clock,
    logs,
    store,
    open,
    cloud: open(),
    close() {
      store.close();
      t.cleanup();
    },
  };
}

const input = () => ({ ...r2.target, passphrase: PASSPHRASE });
const read = (dir: string, name: string) => JSON.parse(readFileSync(join(dir, name), 'utf8')) as Record<string, string>;

describe('这台电脑的标识', () => {
  test('第一次生成，之后不变；改名不改 UUID；文件只给自己读写', () => {
    const a = computer('m1');
    const { id, name } = a.cloud.device;
    assert.match(id, /^[0-9a-f-]{36}$/);
    assert.ok(name);
    assert.deepEqual(a.open().device, { id, name });
    a.close();
  });

  test('改名：去掉空白，空的、太长的不收', async () => {
    const a = computer('m1');
    const { id } = a.cloud.device;
    await a.cloud.rename(' 公司 Mac ');
    assert.deepEqual(a.open().device, { id, name: '公司 Mac' });
    for (const bad of ['', '  ', 'x'.repeat(41), 'a\nb', 3]) assert.throws(() => a.cloud.rename(bad), RangeError);
    assert.equal(statSync(join(a.dir, 'device.json')).mode & 0o777, 0o600);
    assert.ok(!readFileSync(join(a.dir, 'device.json'), 'utf8').includes('m1'), '不留原来的机器编号');
    a.close();
  });

  test('整个数据目录拷到另一台：换新的 UUID，原来传过的不算它的；同一台换不出编号时照旧', async () => {
    const a = computer('m1');
    await a.cloud.configure(input());
    await a.cloud.backup();
    assert.equal(a.open().view.status.last!.date, '2026-12-23');
    a.store.flush();
    const t = tempDir();
    cpSync(a.dir, t.dir, { recursive: true });
    const b = computer('m2', { dir: t.dir });
    assert.notEqual(b.cloud.device.id, a.cloud.device.id);
    assert.ok(b.logs.some((l) => l.includes('拷来的')));
    assert.equal(b.cloud.view.status.last, null);
    assert.ok(b.cloud.view.settings, '连接照旧，不用重填');
    assert.deepEqual(b.open().device, b.cloud.device, '只换一次');
    assert.equal(computer('m2', { dir: t.dir, machine: () => null }).cloud.device.id, b.cloud.device.id);
    b.store.close();
    t.cleanup();
    a.close();
  });

  test('文件坏了：服务端照样起来，坏的留着', () => {
    const a = computer('m1');
    writeFileSync(join(a.dir, 'device.json'), '{"id":');
    writeFileSync(join(a.dir, 'cloud.json'), 'nope');
    const c = a.open();
    assert.match(c.device.id, /^[0-9a-f-]{36}$/);
    assert.equal(c.view.settings, null);
    assert.match(c.view.status.error!.message, /要重新填/);
    assert.ok(existsSync(join(a.dir, 'device.json.bad')));
    a.close();
  });
});

describe('填连接设置', () => {
  test('地址：账户 ID、R2 页面上的 S3 地址都认；不是 https 的不收', () => {
    const id = '0123456789abcdef0123456789abcdef';
    const host = `https://${id}.r2.cloudflarestorage.com`;
    assert.deepEqual(parseEndpoint(id, 'b-1'), { endpoint: host, bucket: 'b-1' });
    assert.deepEqual(parseEndpoint(`${host}/`, 'b-1'), { endpoint: host, bucket: 'b-1' });
    assert.deepEqual(parseEndpoint(`${host}/b-1`, ''), { endpoint: host, bucket: 'b-1' });
    assert.deepEqual(
      parseEndpoint(`${id}.eu.r2.cloudflarestorage.com`, 'b-1').endpoint,
      `https://${id}.eu.r2.cloudflarestorage.com`,
    );
    assert.throws(() => parseEndpoint(`${host}/b-1`, 'b-2'), /不一样/);
    for (const bad of ['', 'http://example.com', 'ftp://x', `${host}?a=1`, 'https://u:p@x.com'])
      assert.throws(() => parseEndpoint(bad, 'b-1'), RangeError, bad);
  });

  test('缺的、不对的说得出是哪一项；改的时候空着就沿用原来的', () => {
    const full = {
      endpoint: 'https://x.example',
      bucket: 'b-1',
      accessKeyId: 'k',
      secretAccessKey: 's',
      passphrase: PASSPHRASE,
    };
    const s = mergeSettings({ ...full, accessKeyId: ' k\n' }, null);
    assert.equal(s.accessKeyId, 'k');
    assert.equal(s.keep, 30);
    for (const [k, re] of [
      ['endpoint', /地址/],
      ['bucket', /存储桶/],
      ['accessKeyId', /Access Key ID/],
      ['secretAccessKey', /Secret/],
      ['passphrase', /至少 12/],
    ] as const) {
      assert.throws(() => mergeSettings({ ...full, [k]: '' }, null), re);
    }
    assert.throws(() => mergeSettings({ ...full, bucket: 'Has Space' }, null), /存储桶/);
    assert.deepEqual(mergeSettings({ bucket: 'b-2' }, s), { ...s, bucket: 'b-2' });
  });

  test('连不通就不存；存下来的文件只给自己读写，页面上看不到密钥和口令', async () => {
    const a = computer('m1');
    await assert.rejects(a.cloud.configure({ ...input(), secretAccessKey: 'wrong' }), /填错/);
    r2.fail = (method) => (method === 'PUT' ? [403, 'AccessDenied'] : null); // 只读的令牌
    await assert.rejects(a.cloud.configure(input()), /Object Read & Write/);
    r2.fail = null;
    assert.ok(!existsSync(join(a.dir, 'cloud.json')));
    assert.equal(a.cloud.view.settings, null);

    await a.cloud.configure(input());
    assert.equal(statSync(join(a.dir, 'cloud.json')).mode & 0o777, 0o600);
    const { accessKeyId, secretAccessKey, endpoint, bucket } = r2.target;
    assert.deepEqual(a.cloud.view.settings, { endpoint, bucket, key: `…${accessKeyId.slice(-4)}`, keep: 30 });
    const shown = JSON.stringify(a.cloud.view) + a.logs.join();
    for (const secret of [accessKeyId, secretAccessKey, PASSPHRASE]) assert.ok(!shown.includes(secret));

    await a.cloud.disconnect();
    assert.ok(!existsSync(join(a.dir, 'cloud.json')));
    assert.equal(r2.keys.length, 1, '桶里的不动');
    await assert.rejects(a.cloud.backup(), /还没有连接/);
    a.close();
  });

  test('第二台填了不一样的口令：不存，说清楚；确认要用新的才行', async () => {
    const a = computer('m1');
    const b = computer('m2');
    await a.cloud.configure(input());
    const other = { ...input(), passphrase: 'another passphrase' };
    await assert.rejects(b.cloud.configure(other), (e) => e instanceof CloudError && e.code === 'passphrase');
    assert.equal(b.cloud.view.settings, null);
    await b.cloud.configure(input());
    await b.cloud.configure(other, true);
    assert.equal(read(b.dir, 'cloud.json').passphrase, other.passphrase);
    a.close();
    b.close();
  });

  test('换过口令、另一台还留着旧的：新口令打得开一台就行，都打不开才算错', async () => {
    const a = computer('m1');
    const b = computer('m2');
    const c = computer('m3');
    await a.cloud.configure(input());
    await b.cloud.configure(input());
    const fresh = { ...input(), passphrase: 'another passphrase' };
    await a.cloud.configure(fresh, true);
    b.clock.now += DAY;
    await b.cloud.rename('还没换的'); // 旧口令的那份更新
    await a.cloud.configure({}); // 只改连接，不该被别的电脑的旧口令拦住
    await c.cloud.configure(fresh);
    assert.ok(c.cloud.view.settings);
    await assert.rejects(
      c.cloud.configure({ passphrase: 'a third passphrase' }),
      (e) => e instanceof CloudError && e.code === 'passphrase',
    );
    for (const x of [a, b, c]) x.close();
  });

  test('桶里有写坏、写大的名字：不拿它判断口令，列备份时当成打不开', async () => {
    const a = computer('m1');
    const b = computer('m2');
    await a.cloud.configure(input());
    await a.cloud.backup();
    r2.objects.set(`remote-ime/v1/${a.cloud.device.id}/info`, { body: Buffer.alloc(100_000), at: new Date() });
    r2.requests.length = 0;
    await b.cloud.configure(input());
    assert.equal((await b.cloud.list())[0]!.device.name, null);
    assert.ok(!r2.requests.some((r) => r.startsWith('GET') && r.endsWith('/info')), '看大小就知道不用取');
    a.close();
    b.close();
  });

  test('改名时 R2 不通：名字照改，不说成备份没成功；下次备份补上', async () => {
    const a = computer('m1');
    await a.cloud.configure(input());
    r2.fail = () => 'drop';
    await a.cloud.rename('公司 Mac');
    assert.equal(a.cloud.device.name, '公司 Mac');
    assert.equal(a.cloud.view.status.error, null);
    assert.ok(a.logs.some((l) => l.includes('下次备份时再写')));
    a.close();
  });
});

describe('每日备份', () => {
  test('传上去的是加密的导出文件，没有密码、没有网站；桶里看不到词和电脑的名字', async () => {
    const a = computer('m1');
    a.store.putWord({ pinyin: 'zhang san feng', text: '张三丰', count: 2, last: 9, made: true });
    a.store.setSiteLang('zhihu.com', 'zh');
    a.store.putApp({ id: 'com.example.chat', mode: 'zh', last: null });
    a.store.setSetting('config', '{"perPage":7}');
    setPassword(a.store, 'secret-pw');
    await a.cloud.rename('公司 Mac');
    await a.cloud.configure(input());
    await a.cloud.backup();
    const { id } = a.cloud.device;
    const key = `remote-ime/v1/${id}/backup/2026-12-23`;
    assert.deepEqual(r2.keys, [key, `remote-ime/v1/${id}/info`]);
    for (const { body } of r2.objects.values()) {
      for (const plain of ['张三丰', 'zhang', '公司', 'zhihu']) assert.ok(!body.includes(Buffer.from(plain)));
    }
    const { salt } = read(a.dir, 'cloud.json');
    const json = gunzipSync(
      await new Sealer(PASSPHRASE, Buffer.from(salt!, 'base64'), FAST.scryptN).open(key, r2.objects.get(key)!.body),
    ).toString('utf8');
    const data = JSON.parse(json);
    delete data.exportedAt;
    assert.deepEqual(data, {
      format: 'remote-ime-user',
      version: 2,
      pairs: [],
      hidden: [],
      config: { perPage: 7 },
      words: [{ pinyin: 'zhang san feng', text: '张三丰', count: 2, last: 9, made: true }],
      apps: [{ id: 'com.example.chat', mode: 'zh', last: null }],
    });
    assert.ok(!/zhihu|password|scrypt/.test(json));
    assert.ok(!/张三丰|公司|zhihu/.test(a.logs.join()));
    a.close();
  });

  test('定时：今天没传就传，传过不再传，第二天再传；断网时不停下，好了自己补上', async () => {
    const a = computer('m1');
    const sub = a.cloud.start(0, 5);
    try {
      await a.cloud.configure(input());
      await until(() => a.cloud.view.status.last?.date === '2026-12-23');
      r2.requests.length = 0;
      await new Promise((r) => setTimeout(r, 40));
      assert.deepEqual(
        r2.requests.filter((r) => r.startsWith('PUT') && r.includes('/backup/')),
        [],
        '今天备份过了，不再传',
      );
      assert.ok(r2.requests.filter((r) => r.startsWith('PUT')).length <= 1, '学到的没变，也不再传');

      r2.fail = () => 'drop';
      a.clock.now += DAY;
      await until(() => !!a.cloud.view.status.error);
      await until(() => r2.requests.length > 3);
      assert.match(a.cloud.view.status.error!.message, /连不上 R2/);
      assert.equal(a.cloud.view.status.last!.date, '2026-12-23');
      assert.equal(a.logs.filter((l) => l.includes('备份到 R2 没成功')).length, 1, '同一个原因只写一行日志');
      r2.fail = null;
      await until(() => a.cloud.view.status.last?.date === '2026-12-24');
      assert.equal(a.cloud.view.status.error, null);
      assert.equal(a.open().view.status.last?.date, '2026-12-24', '重启后还记得');
    } finally {
      sub.unsubscribe();
      a.close();
    }
  });

  test('留最近几份：传成功了才删旧的，只删自己的', async () => {
    const a = computer('m1');
    const b = computer('m2');
    await a.cloud.configure(input());
    await b.cloud.configure(input());
    await b.cloud.backup();
    await a.cloud.setKeep(3);
    for (let i = 0; i < 5; i++) {
      await a.cloud.backup();
      a.clock.now += DAY;
    }
    const dates = (id: string) =>
      r2.keys.filter((k) => k.startsWith(`remote-ime/v1/${id}/backup/`)).map((k) => k.slice(-10));
    assert.deepEqual(dates(a.cloud.device.id), ['2026-12-25', '2026-12-26', '2026-12-27']);
    assert.deepEqual(dates(b.cloud.device.id), ['2026-12-23']);

    r2.fail = (method, key) => (method === 'PUT' && key.includes('/backup/') ? [500, 'InternalError'] : null);
    await assert.rejects(a.cloud.backup(), /InternalError/);
    assert.equal(dates(a.cloud.device.id).length, 3, '没传成就不删');
    r2.fail = (method) => (method === 'DELETE' ? [500, 'InternalError'] : null);
    await a.cloud.backup();
    assert.equal(a.cloud.view.status.last!.date, '2026-12-28', '旧的没删成，新的照样算传好了');
    assert.match(a.cloud.view.status.error!.message, /InternalError/);
    r2.fail = null;
    await a.cloud.backup();
    assert.deepEqual(dates(a.cloud.device.id), ['2026-12-26', '2026-12-27', '2026-12-28'], '同一天再传是换掉');
    for (const bad of [2, 366, 3.5, '5', null]) await assert.rejects(a.cloud.setKeep(bad), RangeError);
    assert.equal(a.open().view.settings!.keep, 3);
    a.close();
    b.close();
  });

  test('换了口令或存储桶：今天的重新传一份', async () => {
    const a = computer('m1');
    await a.cloud.configure(input());
    await a.cloud.backup();
    await a.cloud.configure({});
    assert.ok(a.cloud.view.status.last, '什么都没改');
    await a.cloud.configure({ passphrase: 'another passphrase' }, true);
    assert.equal(a.cloud.view.status.last, null);
    a.close();
  });
});

describe('从 R2 取回', () => {
  test('另一台电脑看得到、取得回；导入以后和当时一样', async () => {
    const a = computer('m1');
    a.store.putWord({ pinyin: 'zhang san feng', text: '张三丰', count: 2, last: 9, made: true });
    a.store.putPair({ prev: '我', next: '张三丰', count: 1, last: 9 });
    a.store.hide('xi huan', '西环');
    await a.cloud.rename('公司 Mac');
    await a.cloud.configure(input());
    await a.cloud.backup();
    a.clock.now += DAY;
    await a.cloud.backup();

    const b = computer('m2');
    b.store.putWord({ pinyin: 'xi huan', text: '喜欢', count: 1, last: 8, made: false });
    b.store.setSiteLang('zhihu.com', 'zh');
    await b.cloud.configure(input());
    await b.cloud.backup();
    r2.objects.set('remote-ime/v1/README', { body: Buffer.from('别的东西'), at: new Date() });
    const list = await b.cloud.list();
    assert.deepEqual(
      list.map((d) => [d.device.name, d.device.mine, d.backups.map((x) => x.date)]),
      [
        [b.cloud.device.name, true, ['2026-12-23']],
        ['公司 Mac', false, ['2026-12-24', '2026-12-23']],
      ],
    );
    assert.ok(list[1]!.backups[0]!.size > 50 && list[1]!.backups[0]!.at === T0 + DAY);

    const got = await b.cloud.download(a.cloud.device.id, '2026-12-23');
    assert.equal(got.exportedAt, new Date(T0).toISOString());
    importUserData(b.store, got.data, join(b.dir, 'backups'), new Date(T0));
    assert.deepEqual(b.store.snapshot(), a.store.snapshot());
    assert.equal(b.store.site('zhihu.com')?.last, 'zh', '备份里没有网站，现在的留着');

    await assert.rejects(b.cloud.download(a.cloud.device.id, '2026-12-01'), /没有这份/);
    for (const [id, date] of [
      ['../x', '2026-12-23'],
      [a.cloud.device.id, '../info'],
      [1, 2],
    ])
      await assert.rejects(b.cloud.download(id, date), RangeError);
    a.close();
    b.close();
  });

  test('口令不同的那台：名字写不出来，备份打不开，别的照常', async () => {
    const a = computer('m1');
    await a.cloud.configure({ ...input(), passphrase: 'another passphrase' });
    await a.cloud.backup();
    const b = computer('m2');
    await b.cloud.configure(input(), true);
    const [other] = await b.cloud.list();
    assert.deepEqual(other!.device, { id: a.cloud.device.id, name: null, mine: false });
    await assert.rejects(b.cloud.download(a.cloud.device.id, '2026-12-23'), /解不开/);
    a.close();
    b.close();
  });
});

describe('本机留几份', () => {
  test('R2 上有最近几天的备份才只留 3 份；连接断了、几天没传成又按 30 天', async () => {
    const a = computer('m1');
    assert.ok(!a.cloud.healthy);
    await a.cloud.configure(input());
    assert.ok(!a.cloud.healthy, '还没传成过');
    await a.cloud.backup();
    assert.ok(a.cloud.healthy);
    a.clock.now += 3 * DAY;
    assert.ok(!a.cloud.healthy);
    await a.cloud.backup();
    await a.cloud.disconnect();
    assert.ok(!a.cloud.healthy);
    a.close();
  });

  test('按份数清：留最新的 3 份每日备份；导入前做的不占份数，和那天的一起留、一起清', () => {
    const t = tempDir();
    const names = [
      'user-2026-11-01.db',
      'user-2026-12-19-1.db',
      'user-2026-12-20.db',
      'user-2026-12-21.db',
      'user-2026-12-22.db',
      ...[1, 2, 3, 4].map((n) => `user-2026-12-22-${n}.db`),
      'notes.txt',
    ];
    for (const name of names) writeFileSync(join(t.dir, name), '');
    assert.deepEqual(pruneBackups(t.dir, new Date(T0), { count: LOCAL_KEEP_WITH_CLOUD }), [
      'user-2026-11-01.db',
      'user-2026-12-19-1.db',
    ]);
    assert.deepEqual(readdirSync(t.dir).sort(), names.slice(2).sort());
    writeFileSync(join(t.dir, 'user-2026-12-23.db'), '');
    assert.deepEqual(pruneBackups(t.dir, new Date(T0), { count: LOCAL_KEEP_WITH_CLOUD }), ['user-2026-12-20.db']);
    t.cleanup();
  });
});
