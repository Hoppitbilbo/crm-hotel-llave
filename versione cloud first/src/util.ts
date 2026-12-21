// Utilità comuni: errori HTTP, ora del Perù, accesso SQL, validazione degli input.

import type { DatabaseSync, SQLOutputValue, StatementSync } from "node:sqlite";

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
export const bad = (m: string) => new HttpError(400, m);
export const forbidden = (m: string) => new HttpError(403, m);
export const notFound = (m: string) => new HttpError(404, m);
export const conflict = (m: string) => new HttpError(409, m);

// ---------- tempo: Perù è UTC−5 tutto l'anno (senza ora legale) ----------
const PE_MS = 5 * 3600_000;
export const MIN = 60_000;
export const DAY = 86_400_000;

export const now = () => new Date();
/** RFC 3339 al secondo, in UTC: "2026-12-08T14:06:19Z" (come la versione Rust). */
export const ts = (d: Date | number) => new Date(d).toISOString().replace(/\.\d{3}Z$/, "Z");
export const nowS = () => ts(Date.now());
export const parseTs = (s: string): number => {
  const t = Date.parse(s);
  return Number.isNaN(t) ? Date.now() : t;
};
/** Minuti interi tra due istanti, troncati verso zero (come chrono::num_minutes). */
export const minutesBetween = (from: number, to: number) => Math.trunc((to - from) / MIN);
/** Data di calendario peruviana "YYYY-MM-DD". */
export const datePe = (t: number = Date.now()) => new Date(t - PE_MS).toISOString().slice(0, 10);
export const todayPe = () => datePe();
export const hourPe = (t: number) => new Date(t - PE_MS).getUTCHours();
/** Istante UTC delle hh:00 (ora del Perù) del giorno indicato. */
export const peAt = (day: string, hour: number) => Date.parse(`${day}T00:00:00Z`) + hour * 3600_000 + PE_MS;
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
/** Limiti UTC [inizio, fine) di un giorno di calendario peruviano. */
export const dayRange = (day: string): [string, string] => {
  const start = peAt(day, 0);
  return [ts(start), ts(start + DAY)];
};
export const isDate = (s: unknown): s is string =>
  typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) &&
  new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);

export const soles = (cents: number) => `S/ ${Math.trunc(cents / 100)}.${String(Math.abs(cents % 100)).padStart(2, "0")}`;

// ---------- SQL (node:sqlite, sincrono) ----------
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

// ---------- validazione degli input (confine di fiducia) ----------
export type Json = Record<string, unknown>;
export const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
export const int = (v: unknown, what = "Datos no válidos"): number => {
  if (typeof v !== "number" || !Number.isSafeInteger(v)) throw bad(what);
  return v;
};
export const optInt = (v: unknown): number | null => (v === undefined || v === null ? null : int(v));
export const str = (v: unknown, what = "Datos no válidos"): string => {
  if (typeof v !== "string") throw bad(what);
  return v;
};
export const optStr = (v: unknown): string | null => (v === undefined || v === null ? null : str(v));
export const bool = (v: unknown, def = false): boolean => (v === undefined || v === null ? def : typeof v === "boolean" ? v : (() => { throw bad("Datos no válidos"); })());
export const arr = (v: unknown): unknown[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : (() => { throw bad("Datos no válidos"); })());
/** Testo ripulito o null se vuoto. */
export const clean = (v: unknown): string | null => {
  const s = optStr(v)?.trim();
  return s ? s : null;
};
