// user.db（架构第 8 节）、每日备份和导出导入（需求第 10 节）、批量写库（架构第 1 节），
// 以及“不记上屏文字”（Lenic 定的规则）。

import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { SentenceDecoder } from '../../src/engine/decoder.ts';
import { splitKeys } from '../../src/engine/shuangpin.ts';
import {
  backupFile,
  dailyBackup,
  exportUserData,
  importUserData,
  localDate,
  parseExport,
  pruneBackups,
} from '../../src/learn/backup.ts';
import { UserLexicon } from '../../src/learn/lexicon.ts';
import { startPersistence } from '../../src/learn/persist.ts';
import { USERDB_SCHEMA_VERSION, UserStore } from '../../src/learn/store.ts';
import { TableGrammar, tempDir } from '../engine/fixtures.ts';
import { type } from '../segment/fixtures.ts';

import { dict, make, pairs, pickText, rows } from './fixtures.ts';

function withDir<T>(fn: (dir: string) => T): T {
  const { dir, cleanup } = tempDir();
  try {
    return fn(dir);
  } finally {
    cleanup();
  }
}

/** 库里每一张表的每一个文字字段。 */
function allText(path: string): string[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const out: string[] = [];
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(
      (t) => t.name,
    );
    for (const t of tables) {
      for (const row of db.prepare(`SELECT * FROM ${t}`).all() as Record<string, unknown>[]) {
        for (const v of Object.values(row)) if (typeof v === 'string') out.push(v);
      }
    }
    return out;
  } finally {
    db.close();
  }
}

describe('架构第 8 节 user.db', () => {
  test('改动先在内存里，flush 后写进文件，重新打开读得回来', () => {
    withDir((dir) => {
      const path = join(dir, 'user.db');
      const h = make(new UserStore(path));
      h.commit('wovhsjfg', (s) => pickText(s, 3, '丰'));
      h.learner.deleteWord({ text: '喜欢', pairs: ['xi', 'hr'] });
      assert.ok(h.store.dirty);
      const snap = h.store.snapshot();
      h.store.flush();
      assert.ok(!h.store.dirty);
      h.store.close();
      const again = new UserStore(path);
      assert.deepEqual(again.snapshot(), snap);
      assert.equal(again.maxMadeSyllables, 3);
      again.close();
    });
  });

  test('删除也写进文件', () => {
    withDir((dir) => {
      const path = join(dir, 'user.db');
      const h = make(new UserStore(path));
      const { receipt } = h.commit('woxihr');
      h.store.flush();
      h.learner.undo(receipt, 3);
      h.store.close(); // close 会写回最后的改动
      const again = new UserStore(path);
      assert.deepEqual(again.snapshot(), { words: [], pairs: [], hidden: [] });
      again.close();
    });
  });

  test('不记上屏文字：库里只有学习规则要的几张表，找不到整段文字和标点；英文只有单个的词，关掉英文候选就没有', () => {
    withDir((dir) => {
      const path = join(dir, 'user.db');
      const h = make(new UserStore(path));
      const { text } = h.commit('wo', (s) => {
        s.op({ op: 'toggleLang' });
        type(s, 'Secret PLAN');
        s.op({ op: 'toggleLang' });
        type(s, 'xihrtmqi,');
      });
      assert.equal(text, '我 Secret PLAN 喜欢天气，');
      const off = h.seg({ lang: 'en' });
      type(off, 'Hidden');
      const r = off.op({ op: 'commit' });
      assert.ok(r.type === 'committed');
      h.learner.learn(r.units, true, false);
      h.store.close();
      const db = new DatabaseSync(path, { readOnly: true });
      const tables = (
        db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]
      ).map((t) => t.name);
      db.close();
      assert.deepEqual(tables, ['app', 'hidden', 'mark', 'meta', 'pair', 'peer', 'setting', 'site', 'word']);
      const texts = allText(path);
      assert.ok(!texts.some((t) => t.includes('，') || t.includes('喜欢天气') || t.includes(text)));
      assert.deepEqual(texts.filter((t) => /Secret|PLAN|Hidden/.test(t)).sort(), ['PLAN', 'Secret']);
    });
  });

  test('表结构版本不对时拒绝打开', () => {
    withDir((dir) => {
      const path = join(dir, 'user.db');
      new UserStore(path).close();
      const db = new DatabaseSync(path);
      db.prepare("UPDATE meta SET value = '99' WHERE key = 'schema_version'").run();
      db.close();
      assert.throws(() => new UserStore(path), /表结构版本是 99/);
      assert.equal(USERDB_SCHEMA_VERSION, 2);
    });
  });

  test('第 5 个 PR 建的版本 1 的库：打开时补上 setting 和 app 两张表，数据不动', () => {
    withDir((dir) => {
      const path = join(dir, 'user.db');
      const db = new DatabaseSync(path);
      db.exec(`
        CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
        CREATE TABLE word (pinyin TEXT NOT NULL, text TEXT NOT NULL, count INTEGER NOT NULL, last INTEGER NOT NULL, made INTEGER NOT NULL, PRIMARY KEY (pinyin, text)) WITHOUT ROWID;
        CREATE TABLE pair (prev TEXT NOT NULL, next TEXT NOT NULL, count INTEGER NOT NULL, last INTEGER NOT NULL, PRIMARY KEY (prev, next)) WITHOUT ROWID;
        CREATE TABLE hidden (pinyin TEXT NOT NULL, text TEXT NOT NULL, PRIMARY KEY (pinyin, text)) WITHOUT ROWID;
        INSERT INTO meta VALUES ('schema_version', '1');
        INSERT INTO word VALUES ('xi huan', '喜欢', 3, 100, 0);
      `);
      db.close();
      const store = new UserStore(path);
      assert.equal(store.word('xi huan', '喜欢')?.count, 3);
      store.setSetting('k', 'v');
      store.putApp({ id: 'com.apple.TextEdit', mode: 'last', last: 'zh' });
      store.close();
      const again = new UserStore(path);
      assert.equal(again.setting('k'), 'v');
      assert.deepEqual(again.app('com.apple.TextEdit'), { id: 'com.apple.TextEdit', mode: 'last', last: 'zh' });
      again.close();
      const check = new DatabaseSync(path);
      assert.equal(
        (check.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string }).value,
        '2',
      );
      check.close();
    });
  });

  test('应用的名字：旧库自动补上这一列，原来的记录还在；能删', () => {
    withDir((dir) => {
      const path = join(dir, 'user.db');
      const db = new DatabaseSync(path);
      db.exec(`
        CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
        CREATE TABLE app (id TEXT PRIMARY KEY, mode TEXT NOT NULL, last TEXT) WITHOUT ROWID;
        INSERT INTO meta VALUES ('schema_version', '2');
        INSERT INTO app VALUES ('com.apple.finder', 'last', 'zh');
      `);
      db.close();
      const store = new UserStore(path);
      assert.deepEqual(store.app('com.apple.finder'), { id: 'com.apple.finder', mode: 'last', last: 'zh' });
      store.putApp({ id: 'com.apple.finder', mode: 'en', last: 'zh', name: '访达' });
      store.putApp({ id: 'x', mode: 'last', last: null });
      store.deleteApp('x');
      store.close();
      const again = new UserStore(path);
      assert.deepEqual(again.apps(), [{ id: 'com.apple.finder', mode: 'en', last: 'zh', name: '访达' }]);
      again.close();
    });
  });

  test('设置和每个应用的记录直接写库；导入替换数据时不动它们', () => {
    withDir((dir) => {
      const path = join(dir, 'user.db');
      const store = new UserStore(path);
      assert.equal(store.setting('password_hash'), undefined);
      store.setSetting('password_hash', 'abc');
      store.setSetting('config', '{}');
      store.setSetting('config', undefined);
      store.putApp({ id: 'b', mode: 'zh', last: null });
      store.putApp({ id: 'a', mode: 'last', last: 'en' });
      store.setSiteLang('zhihu.com', 'zh');
      store.setSiteLang('github.com', 'en');
      store.replaceAll({ words: [], pairs: [], hidden: [] });
      assert.deepEqual(
        store.apps().map((a) => a.id),
        ['a', 'b'],
      );
      assert.equal(store.dirty, false);
      store.close();
      const again = new UserStore(path);
      assert.equal(again.setting('password_hash'), 'abc');
      assert.equal(again.setting('config'), undefined);
      assert.deepEqual(again.app('b'), { id: 'b', mode: 'zh', last: null });
      assert.equal(again.app('c'), undefined);
      assert.deepEqual(again.sites(), [{ id: 'zhihu.com', mode: 'last', last: 'zh' }]);
      again.close();
    });
  });

  test('用户数据为空时，查词结果和系统词库一模一样（评测准确率不变）', () => {
    const store = new UserStore(':memory:');
    const lex = new UserLexicon(dict, store);
    for (const keys of ['xi', 'xihr', 'vhsjfg', 'lo', 'wo', 'tmqi', 'fq']) {
      const p = splitKeys(keys).pairs;
      for (const limit of [1, 8, 16]) assert.deepEqual(lex.lookup(p, limit), dict.lookup(p, limit), keys);
    }
    assert.equal(lex.maxSyllables, dict.maxSyllables);
    assert.equal(lex.pairBonus('我', '喜欢'), 0);
    const a = new SentenceDecoder(lex, new TableGrammar());
    const b = new SentenceDecoder(dict, new TableGrammar());
    for (const p of splitKeys('woxihrvhsjfgtmqi').pairs) {
      a.push(p);
      b.push(p);
    }
    assert.deepEqual(a.decode(), b.decode());
    assert.deepEqual(a.candidates(1), b.candidates(1));
    store.close();
  });
});

describe('需求第 10 节 每日备份', () => {
  test('一天一份，文件名带日期；同一天再做不重复', () => {
    withDir((dir) => {
      const h = make(new UserStore(join(dir, 'user.db')));
      h.commit('woxihr');
      const day = new Date(2026, 11, 21, 9, 0);
      const bdir = join(dir, 'backups');
      const file = dailyBackup(h.store, bdir, day);
      assert.equal(file, join(bdir, 'user-2026-12-21.db'));
      assert.equal(dailyBackup(h.store, bdir, new Date(2026, 11, 21, 23, 0)), null);
      assert.ok(dailyBackup(h.store, bdir, new Date(2026, 11, 22, 0, 5)));
      assert.deepEqual(readdirSync(bdir).sort(), ['user-2026-12-21.db', 'user-2026-12-22.db']);
      h.store.close();
    });
  });

  test('备份是完整拷贝：打开读得出备份时的数据，之后的改动不影响它', () => {
    withDir((dir) => {
      const h = make(new UserStore(join(dir, 'user.db')));
      h.commit('wovhsjfg', (s) => pickText(s, 3, '丰'));
      const snap = h.store.snapshot();
      const file = dailyBackup(h.store, join(dir, 'backups'), new Date(2026, 11, 21))!;
      h.commit('woxihr');
      const copy = new UserStore(file);
      assert.deepEqual(copy.snapshot(), snap);
      copy.close();
      h.store.close();
    });
  });

  test('写到一半失败不留下半份备份，上次留下的半份也不碍事', () => {
    withDir((dir) => {
      const h = make(new UserStore(join(dir, 'user.db')));
      const bdir = join(dir, 'backups');
      const day = new Date(2026, 11, 21);
      const file = backupFile(bdir, '2026-12-21');
      // 目标位置放一个目录：拷贝写得完，最后改名不行
      mkdirSync(join(file, 'x'), { recursive: true });
      assert.throws(() => h.store.backupTo(file));
      assert.deepEqual(readdirSync(bdir), ['user-2026-12-21.db']);
      writeFileSync(`${backupFile(bdir, '2026-12-22')}.part`, '上次断电留下的');
      assert.ok(dailyBackup(h.store, bdir, new Date(day.getTime() + 86400_000)));
      assert.ok(!existsSync(`${backupFile(bdir, '2026-12-22')}.part`));
      new UserStore(backupFile(bdir, '2026-12-22')).close();
      h.store.close();
    });
  });

  test('user.db 和备份只有自己能读写，以前建的也改过来', () => {
    withDir((dir) => {
      const path = join(dir, 'user.db');
      new UserStore(path).close();
      chmodSync(path, 0o644);
      const h = make(new UserStore(path));
      h.commit('woxihr');
      const file = dailyBackup(h.store, join(dir, 'backups'), new Date(2026, 11, 21))!;
      const mode = (p: string) => (statSync(p).mode & 0o777).toString(8);
      assert.equal(mode(path), '600');
      assert.equal(mode(`${path}-wal`), '600');
      assert.equal(mode(file), '600');
      assert.equal(mode(join(dir, 'backups')), '700');
      h.store.close();
    });
  });

  test('旧版留下的 -wal、-shm 谁都能读，打开时也改过来', () => {
    withDir((dir) => {
      const path = join(dir, 'user.db');
      const files = [path, `${path}-wal`, `${path}-shm`];
      // 不关第一个，-wal、-shm 就还在盘上，和旧版服务端开着、或者被强行结束时一样
      const old = new UserStore(path);
      old.setSetting('k', 'v');
      for (const f of files) chmodSync(f, 0o644);
      const store = new UserStore(path);
      const modes = files.map((f) => (statSync(f).mode & 0o777).toString(8));
      store.close();
      old.close();
      assert.deepEqual(modes, ['600', '600', '600']);
    });
  });

  test('超过 30 天的备份清掉，别的文件不动', () => {
    withDir((dir) => {
      for (const name of [
        'user-2026-11-20.db',
        'user-2026-11-21.db',
        'user-2026-12-20.db',
        'user-2026-11-01-1.db',
        'notes.txt',
      ]) {
        writeFileSync(join(dir, name), '');
      }
      const removed = pruneBackups(dir, new Date(2026, 11, 21));
      assert.deepEqual(removed, ['user-2026-11-01-1.db', 'user-2026-11-20.db']);
      assert.deepEqual(readdirSync(dir).sort(), ['notes.txt', 'user-2026-11-21.db', 'user-2026-12-20.db']);
      assert.equal(localDate(new Date(2026, 0, 5)), '2026-01-05');
    });
  });
});

describe('需求第 10 节 导出和导入', () => {
  test('导出再导入得到同样的数据；导入前自动备份当前数据', () => {
    withDir((dir) => {
      const a = make(new UserStore(join(dir, 'a.db')));
      a.commit('wovhsjfg', (s) => pickText(s, 3, '丰'));
      a.learner.deleteWord({ text: '喜欢', pairs: ['xi', 'hr'] });
      const exported = JSON.parse(JSON.stringify(exportUserData(a.store, new Date(2026, 11, 21))));
      assert.equal(exported.format, 'remote-ime-user');

      const b = make(new UserStore(join(dir, 'b.db')));
      b.commit('woxihr');
      const before = b.store.snapshot();
      const now = new Date(2026, 11, 21);
      const backup = importUserData(b.store, parseExport(exported), join(dir, 'backups'), now);
      assert.equal(backup, backupFile(join(dir, 'backups'), '2026-12-21', 1));
      assert.deepEqual(b.store.snapshot(), a.store.snapshot());
      assert.equal(b.decode('wovhsjfg'), '我张三丰');
      const old = new UserStore(backup);
      assert.deepEqual(old.snapshot(), before);
      old.close();
      // 导入后马上写进了文件
      b.store.close();
      const reopened = new UserStore(join(dir, 'b.db'));
      assert.deepEqual(reopened.snapshot(), a.store.snapshot());
      reopened.close();
      a.store.close();
    });
  });

  test('应用的设置和配置也带着；网站要另外说才带；密码不带、导入也不动', () => {
    withDir((dir) => {
      const a = new UserStore(join(dir, 'a.db'));
      a.putApp({ id: 'com.example.chat', mode: 'zh', last: 'en', name: '聊天' });
      a.setSiteLang('zhihu.com', 'zh');
      a.setSetting('password_hash', 'secret-a');
      const day = new Date(2026, 11, 23);
      const plain = JSON.parse(JSON.stringify(exportUserData(a, day, { config: { perPage: 7 } })));
      const full = JSON.parse(JSON.stringify(exportUserData(a, day, { config: { perPage: 7 }, sites: true })));
      assert.ok(!('sites' in plain) && !JSON.stringify(plain).includes('zhihu'));
      assert.ok(!JSON.stringify(full).includes('secret-a'));

      const b = new UserStore(join(dir, 'b.db'));
      b.putApp({ id: 'com.example.old', mode: 'last', last: 'zh' });
      b.setSiteLang('b.example', 'zh');
      b.setSetting('password_hash', 'secret-b');
      b.setSetting('config', '{"perPage":9}');
      const backups = join(dir, 'backups');
      importUserData(b, parseExport(plain), backups, day);
      assert.deepEqual(b.apps(), a.apps());
      assert.equal(b.setting('config'), '{"perPage":7}');
      assert.deepEqual(
        b.sites().map((s) => s.id),
        ['b.example'],
        '文件里没带网站，现在的不动',
      );
      assert.equal(b.setting('password_hash'), 'secret-b');
      importUserData(b, parseExport(full), backups, day);
      assert.deepEqual(b.sites(), a.sites());

      // 版本 1 的文件只有词：应用、配置都不动
      const { words, pairs, hidden } = plain;
      importUserData(b, parseExport({ format: 'remote-ime-user', version: 1, words, pairs, hidden }), backups, day);
      assert.deepEqual(b.apps(), a.apps());
      assert.equal(b.setting('config'), '{"perPage":7}');
      // 空配置就是全用默认的
      importUserData(b, parseExport({ ...plain, config: {} }), backups, day);
      assert.equal(b.setting('config'), undefined);
      assert.equal(readdirSync(backups).length, 4, '每次导入各留一份备份');
      a.close();
      b.close();
    });
  });

  test('备份没做成就不导入', () => {
    withDir((dir) => {
      const h = make(new UserStore(join(dir, 'user.db')));
      h.commit('woxihr');
      const before = h.store.snapshot();
      writeFileSync(join(dir, 'backups'), '这里是个文件，建不了目录');
      const empty = parseExport({ format: 'remote-ime-user', version: 2, words: [], pairs: [], hidden: [] });
      assert.throws(() => importUserData(h.store, empty, join(dir, 'backups'), new Date()));
      assert.deepEqual(h.store.snapshot(), before);
      h.store.close();
    });
  });

  test('刚上屏就导入，再按退格：不去改导入的数据', () => {
    withDir((dir) => {
      const h = make(new UserStore(join(dir, 'user.db')));
      const { receipt } = h.commit('woxihr');
      const data = parseExport(JSON.parse(JSON.stringify(exportUserData(h.store, new Date()))));
      importUserData(h.store, data, join(dir, 'backups'), new Date());
      const before = h.store.snapshot();
      h.learner.undo(receipt, 1);
      assert.deepEqual(h.store.snapshot(), before);
      h.store.close();
    });
  });

  test('格式不对时报错，不动现有数据，也不做备份', () => {
    withDir((dir) => {
      const h = make(new UserStore(join(dir, 'user.db')));
      h.commit('woxihr');
      const before = h.store.snapshot();
      assert.throws(() => parseExport({ format: 'other' }), /不是 remote-ime/);
      const file = (extra: object) => ({
        format: 'remote-ime-user',
        version: 2,
        words: [],
        pairs: [],
        hidden: [],
        ...extra,
      });
      const word = (extra: object) =>
        file({ words: [{ pinyin: 'zhang san', text: '张三', count: 1, last: 0, made: true, ...extra }] });
      parseExport(word({}));
      parseExport(word({ pinyin: '@en', text: 'Yes, I am.' }));
      for (const [bad, why] of [
        [file({ words: undefined }), /words/],
        [file({ pairs: [null] }), /pairs/],
        [file({ hidden: {} }), /hidden/],
        [word({ pinyin: 'zhang' }), /一个字一个音节/],
        [word({ pinyin: 'Zhang san' }), /全拼/],
        [word({ text: '张\t' }), /制表符/],
        [word({ count: -1 }), /非负整数/],
        [word({ last: 1.5 }), /非负整数/],
        [word({ text: 'x'.repeat(257) }), /256/],
        [file({ apps: [{ id: 'a', mode: 'maybe', last: null }] }), /mode/],
        [file({ sites: [{ id: 'a.com', mode: 'zh' }] }), /last/],
        [file({ config: [] }), /config/],
      ] as const)
        assert.throws(() => parseExport(bad), why);
      assert.throws(
        () =>
          parseExport({
            format: 'remote-ime-user',
            version: 1,
            words: [{ pinyin: 'xi', text: '', count: 1, last: 0 }],
            pairs: [],
            hidden: [],
          }),
        /非空/,
      );
      assert.throws(
        () => parseExport({ format: 'remote-ime-user', version: 3, words: [], pairs: [], hidden: [] }),
        /版本/,
      );
      assert.deepEqual(h.store.snapshot(), before);
      assert.ok(!existsSync(join(dir, 'backups')));
      h.store.close();
    });
  });
});

describe('架构第 1 节 批量写库和每日备份的安排（RxJS）', () => {
  test('改动后等一小会儿一次写一批；启动时做当天的备份', async () => {
    const { dir, cleanup } = tempDir();
    try {
      const path = join(dir, 'user.db');
      const h = make(new UserStore(path));
      const errors: unknown[] = [];
      const sub = startPersistence(h.store, {
        backupDir: join(dir, 'backups'),
        flushDelayMs: 30,
        checkEveryMs: 60_000,
        now: () => new Date(2026, 11, 21),
        onError: (e) => errors.push(e),
      });
      assert.ok(existsSync(join(dir, 'backups', 'user-2026-12-21.db')));
      h.commit('woxihr');
      h.commit('wovhsjfg', (s) => pickText(s, 3, '丰'));
      assert.ok(h.store.dirty);
      await sleep(120);
      assert.ok(!h.store.dirty);
      // 另开一个连接读文件：已经写进去了
      const db = new DatabaseSync(path, { readOnly: true });
      const n = (db.prepare('SELECT count(*) AS n FROM word').get() as { n: number }).n;
      db.close();
      assert.equal(n, rows(h.store).length);
      assert.equal(pairs(h.store).length > 0, true);
      sub.unsubscribe();
      h.store.close();
      assert.deepEqual(errors, []);
    } finally {
      cleanup();
    }
  });
});
