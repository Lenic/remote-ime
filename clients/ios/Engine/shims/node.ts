// 键盘里没有 Node：引擎用到的几个模块，打包时换成这个文件。SQLite 交给 Swift（Kit 的 Local/Sqlite.swift），
// 别的本机转换时用不到，碰了就报错。

type Value = string | number | null;
/** Swift 放进来的。出错时返回 { error } */
declare const nativeSql: {
  open(path: string, readOnly: boolean): number | { error: string };
  exec(db: number, sql: string): { error: string } | undefined;
  prepare(db: number, sql: string): number | { error: string };
  all(stmt: number, args: readonly Value[]): Record<string, Value>[] | { error: string };
  close(db: number): void;
};

function ok<T>(r: T | { error: string } | undefined): T {
  if (r && typeof r === 'object' && 'error' in r) throw new Error(`SQLite：${(r as { error: string }).error}`);
  return r as T;
}

class Statement {
  private readonly id: number;
  constructor(id: number) {
    this.id = id;
  }
  all(...args: Value[]) {
    return ok(nativeSql.all(this.id, args)) as Record<string, Value>[];
  }
  get(...args: Value[]) {
    return this.all(...args)[0];
  }
  run(...args: Value[]) {
    this.all(...args);
  }
}

export class DatabaseSync {
  private readonly id: number;
  /** 同一句只准备一次：手机上没有人替我们收回用过的 */
  private readonly statements = new Map<string, Statement>();
  constructor(path: string, opts: { readOnly?: boolean } = {}) {
    this.id = ok(nativeSql.open(path, opts.readOnly ?? false)) as number;
  }
  exec(sql: string) {
    ok(nativeSql.exec(this.id, sql));
  }
  prepare(sql: string) {
    let s = this.statements.get(sql);
    if (!s) this.statements.set(sql, (s = new Statement(ok(nativeSql.prepare(this.id, sql)) as number)));
    return s;
  }
  close() {
    nativeSql.close(this.id);
  }
}

const no = (name: string) => () => {
  throw new Error(`手机上没有 ${name}`);
};
export const join = (...parts: string[]) => parts.join('/');
export const dirname = (path: string) => path.slice(0, path.lastIndexOf('/'));
export const readFileSync = no('readFileSync');
export const writeFileSync = no('writeFileSync');
export const existsSync = () => false;
export const readdirSync = () => [];
export const chmodSync = no('chmodSync');
/** 词库的文件夹 Swift 建好了 */
export const mkdirSync = () => {};
export const renameSync = no('renameSync');
export const rmSync = no('rmSync');
/** 电脑交来的那份词库存成原文，不压缩：只有几百 KB，省得带一套解压 */
export const gunzipSync = (text: string) => text;
export const gzipSync = (text: string) => text;
export const fork = no('fork');
/** R2 备份（server/src/cloud/）也换成这个文件：本机转换不备份 */
export class Cloud {}
