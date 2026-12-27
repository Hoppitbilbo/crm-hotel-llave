import initSQLite from "sql.js";
import { Db } from "../src/sql.ts";
import { gzipSync, gunzipSync } from "fflate";

// Adaptador de sql.js para la misma capa de consultas del servidor.
// export() cierra las sentencias de SQLite. Solo se reutilizan las funciones.
export async function openDatabase(snapshot) {
  const SQL = await initSQLite({ locateFile: () => "/sqlite.wasm" });
  const sql = new SQL.Database(snapshot ? gunzipSync(Buffer.from(snapshot, "base64")) : undefined);
  const enableKeys = () => sql.run("PRAGMA foreign_keys=ON");
  enableKeys();
  const db = new Db({
    exec: text => sql.exec(text),
    prepare(text) {
      function rows(args, first) {
        const stmt = sql.prepare(text);
        try {
          stmt.bind(args);
          const result = [];
          while (stmt.step()) {
            result.push(stmt.getAsObject());
            if (first) break;
          }
          return result;
        } finally { stmt.free(); }
      }
      return {
        all: (...args) => rows(args, false),
        get: (...args) => rows(args, true)[0],
        run(...args) {
          sql.run(text, args);
          return { changes: sql.getRowsModified() };
        },
      };
    },
  });
  return { db, snapshot() {
    const bytes = sql.export();
    enableKeys();
    return Buffer.from(gzipSync(bytes, { level: 1 })).toString("base64");
  }};
}
