// Accesso a SQLite (node:sqlite, sincrono), impostazioni e registro di audit.

import type { DatabaseSync, SQLOutputValue, StatementSync } from "node:sqlite";
import { nowS } from "./time.ts";

// Node esegue una richiesta alla volta tra due await: ogni tx() è sincrona, quindi atomica e isolata.
type Row = Record<string, SQLOutputValue>;
type Param = null | number | bigint | string | Uint8Array;

/** node:sqlite non accetta boolean né undefined: li normalizza una volta qui. */
const norm = (b: unknown[]): Param[] =>
  b.map((v) => (v === undefined ? null : typeof v === "boolean" ? (v ? 1 : 0) : (v as Param)));

export class Db {
  private sql: DatabaseSync;
  private cache = new Map<string, StatementSync>();
  private depth = 0;
  constructor(sql: DatabaseSync) {
    this.sql = sql;
  }
  private stmt(q: string): StatementSync {
    let s = this.cache.get(q);
    if (!s) {
      s = this.sql.prepare(q);
      this.cache.set(q, s);
    }
    return s;
  }
  all<T = Row>(q: string, ...b: unknown[]): T[] {
    return this.stmt(q).all(...norm(b)) as T[];
  }
  one<T = Row>(q: string, ...b: unknown[]): T | undefined {
    return this.stmt(q).get(...norm(b)) as T | undefined;
  }
  /** Prima colonna della prima riga. */
  val<T = number>(q: string, ...b: unknown[]): T {
    const r = this.stmt(q).get(...norm(b));
    return (r ? Object.values(r)[0] : null) as T;
  }
  run(q: string, ...b: unknown[]): number {
    return Number(this.stmt(q).run(...norm(b)).changes);
  }
  /** INSERT … RETURNING id */
  insert(q: string, ...b: unknown[]): number {
    return this.val<number>(`${q} RETURNING id`, ...b);
  }
  exec(script: string) {
    this.sql.exec(script);
  }
  /** O tutto o niente. fn deve essere sincrona. Le chiamate annidate usano un SAVEPOINT. */
  tx<T>(fn: () => T): T {
    const sp = `sp${this.depth}`;
    this.sql.exec(this.depth === 0 ? "BEGIN IMMEDIATE" : `SAVEPOINT ${sp}`);
    this.depth++;
    try {
      const out = fn();
      if (out instanceof Promise) throw new Error("tx(): la funzione deve essere sincrona");
      this.depth--;
      this.sql.exec(this.depth === 0 ? "COMMIT" : `RELEASE ${sp}`);
      return out;
    } catch (e) {
      this.depth--;
      this.sql.exec(this.depth === 0 ? "ROLLBACK" : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
      throw e;
    }
  }
}

export const setting = (db: Db, key: string): string | null => db.val<string | null>("SELECT value FROM settings WHERE key=?", key);
export const settingInt = (db: Db, key: string, def: number) => {
  const v = Number.parseInt(setting(db, key) ?? "", 10);
  return Number.isNaN(v) ? def : v;
};
export const setSetting = (db: Db, key: string, value: string) =>
  db.run("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", key, value);

/** Registro immutabile: chi, quando, cosa, in quale stanza. */
export const audit = (db: Db, userId: number, action: string, roomId: number | null, detail: string) =>
  db.run("INSERT INTO audit(at,user_id,action,room_id,detail) VALUES(?,?,?,?,?)", nowS(), userId, action, roomId, detail);
