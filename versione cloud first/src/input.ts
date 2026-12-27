// Validazione degli input (confine di fiducia): un valore del tipo sbagliato è un errore 400.

import { bad } from "./errors.ts";

const INVALID = "Datos no válidos";

export type Json = Record<string, unknown>;
export const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
export const int = (v: unknown, what = INVALID): number => {
  if (typeof v !== "number" || !Number.isSafeInteger(v)) throw bad(what);
  return v;
};
export const optInt = (v: unknown): number | null => (v === undefined || v === null ? null : int(v));
export const str = (v: unknown, what = INVALID): string => {
  if (typeof v !== "string") throw bad(what);
  return v;
};
export const optStr = (v: unknown): string | null => (v === undefined || v === null ? null : str(v));
export const bool = (v: unknown, def = false): boolean => {
  if (v === undefined || v === null) return def;
  if (typeof v !== "boolean") throw bad(INVALID);
  return v;
};
export const arr = (v: unknown): unknown[] => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw bad(INVALID);
  return v;
};
/** Testo ripulito o null se vuoto. */
export const clean = (v: unknown): string | null => optStr(v)?.trim() || null;

/** Parametro ?limit= tra 1 e max; assente o illeggibile vale def. */
export const queryLimit = (query: URLSearchParams, def: number, max: number): number => {
  const n = Number.parseInt(query.get("limit") ?? "", 10) || def;
  return Math.min(Math.max(n, 1), max);
};
