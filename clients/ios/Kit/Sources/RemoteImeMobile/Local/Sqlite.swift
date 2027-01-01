// 给 JavaScript 用的 SQLite：只有引擎要的几个动作（Engine/shims/node.ts 的 nativeSql）。

import Foundation
import JavaScriptCore
import SQLite3

final class SqliteBridge {
    private var databases: [Int32: OpaquePointer] = [:]
    private var statements: [Int32: (db: OpaquePointer, stmt: OpaquePointer, columns: [String])] = [:]
    private var next: Int32 = 1
    private static let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

    deinit { closeAll() }

    func closeAll() {
        for s in statements.values { sqlite3_finalize(s.stmt) }
        for d in databases.values { sqlite3_close_v2(d) }
        (statements, databases) = ([:], [:])
    }

    func install(in context: JSContext) {
        let o = JSValue(newObjectIn: context)!
        let fail = { (db: OpaquePointer?) -> [String: String] in
            ["error": db.map { String(cString: sqlite3_errmsg($0)) } ?? "没有打开"]
        }
        let open: @convention(block) (String, Bool) -> Any = { [unowned self] path, readOnly in
            var db: OpaquePointer?
            // 词库在 App 包里，不会变：告诉 SQLite 不用看锁，直接映射进内存。映射的页系统随时能收回，不算键盘占的
            let name = readOnly ? "file:\(path.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed)!)?immutable=1" : path
            let flags = (readOnly ? SQLITE_OPEN_READONLY | SQLITE_OPEN_URI : SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE) | SQLITE_OPEN_NOMUTEX
            guard sqlite3_open_v2(name, &db, flags, nil) == SQLITE_OK, let db = db else {
                defer { sqlite3_close_v2(db) }
                return fail(db)
            }
            if readOnly { sqlite3_exec(db, "PRAGMA mmap_size=268435456; PRAGMA cache_size=-512", nil, nil, nil) }
            let id = self.next
            self.next += 1
            self.databases[id] = db
            return id
        }
        let exec: @convention(block) (Int32, String) -> Any? = { [unowned self] id, sql in
            let db = self.databases[id]
            return sqlite3_exec(db, sql, nil, nil, nil) == SQLITE_OK ? nil : fail(db)
        }
        let prepare: @convention(block) (Int32, String) -> Any = { [unowned self] id, sql in
            var stmt: OpaquePointer?
            guard let db = self.databases[id], sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK, let stmt = stmt else { return fail(self.databases[id]) }
            let key = self.next
            self.next += 1
            self.statements[key] = (db, stmt, (0..<sqlite3_column_count(stmt)).map { String(cString: sqlite3_column_name(stmt, $0)) })
            return key
        }
        let all: @convention(block) (Int32, JSValue) -> JSValue = { [unowned self] id, args in
            let context = JSContext.current()!
            guard let s = self.statements[id] else { return JSValue(object: fail(nil), in: context) }
            defer { sqlite3_reset(s.stmt); sqlite3_clear_bindings(s.stmt) }
            for i in 0..<sqlite3_bind_parameter_count(s.stmt) {
                let v = args.atIndex(Int(i))!
                if v.isString {
                    sqlite3_bind_text(s.stmt, i + 1, v.toString(), -1, SqliteBridge.transient)
                } else if v.isNumber {
                    let n = v.toDouble()
                    if n == n.rounded(), abs(n) < 9e15 { sqlite3_bind_int64(s.stmt, i + 1, Int64(n)) } else { sqlite3_bind_double(s.stmt, i + 1, n) }
                } else {
                    sqlite3_bind_null(s.stmt, i + 1)
                }
            }
            let rows = JSValue(newArrayIn: context)!
            var n = 0
            while true {
                let r = sqlite3_step(s.stmt)
                if r == SQLITE_DONE { return rows }
                guard r == SQLITE_ROW else { return JSValue(object: fail(s.db), in: context) }
                let row = JSValue(newObjectIn: context)!
                for (i, name) in s.columns.enumerated() {
                    let c = Int32(i)
                    switch sqlite3_column_type(s.stmt, c) {
                    case SQLITE_INTEGER: row.setValue(Double(sqlite3_column_int64(s.stmt, c)), forProperty: name)
                    case SQLITE_FLOAT: row.setValue(sqlite3_column_double(s.stmt, c), forProperty: name)
                    case SQLITE_BLOB:
                        let n = Int(sqlite3_column_bytes(s.stmt, c))
                        let bytes = JSObjectMakeTypedArray(context.jsGlobalContextRef, kJSTypedArrayTypeUint8Array, n, nil)!
                        if n > 0 { memcpy(JSObjectGetTypedArrayBytesPtr(context.jsGlobalContextRef, bytes, nil)!, sqlite3_column_blob(s.stmt, c)!, n) }
                        row.setValue(JSValue(jsValueRef: bytes, in: context), forProperty: name)
                    case SQLITE_NULL: row.setValue(JSValue(nullIn: context), forProperty: name)
                    default: row.setValue(String(cString: sqlite3_column_text(s.stmt, c)), forProperty: name)
                    }
                }
                rows.setValue(row, at: n)
                n += 1
            }
        }
        let close: @convention(block) (Int32) -> Void = { [unowned self] id in
            guard let db = self.databases.removeValue(forKey: id) else { return }
            for (k, s) in self.statements where s.db == db {
                sqlite3_finalize(s.stmt)
                self.statements[k] = nil
            }
            sqlite3_close_v2(db)
        }
        o.setValue(open, forProperty: "open")
        o.setValue(exec, forProperty: "exec")
        o.setValue(prepare, forProperty: "prepare")
        o.setValue(all, forProperty: "all")
        o.setValue(close, forProperty: "close")
        context.setObject(o, forKeyedSubscript: "nativeSql" as NSString)
    }
}
