// Periodo dell'analisi, in giorni di calendario peruviani.

import { bad } from "../errors.ts";
import { DAY, addDays, dayRange, isDate, todayPe } from "../time.ts";

/** Massimo un anno: limita quanto una richiesta può occupare il server. */
const MAX_DAYS = 366;
const DEFAULT_DAYS = 30;

/** from/to: giorni inclusi, per le colonne "day". start/end: gli stessi limiti come istanti UTC [start, end). */
export type Range = { from: string; to: string; days: number; start: string; end: string };

export const makeRange = (from: string, to: string): Range => ({
  from, to, days: Math.round((Date.parse(to) - Date.parse(from)) / DAY) + 1, start: dayRange(from)[0], end: dayRange(to)[1],
});

export function calendarRange(query: URLSearchParams): Range {
  const to = query.get("to") ?? todayPe();
  const from = query.get("from") ?? addDays(to, 1 - DEFAULT_DAYS);
  if (!isDate(from) || !isDate(to) || from > to) throw bad("Rango de fechas no válido");
  return makeRange(from, to);
}

export function parseRange(query: URLSearchParams): Range {
  const range = calendarRange(query);
  if (range.days > MAX_DAYS) throw bad(`Máximo ${MAX_DAYS} días por consulta`);
  return range;
}

/** Il periodo della stessa durata subito prima, per il confronto. */
export const previousRange = (range: Range) => makeRange(addDays(range.from, -range.days), addDays(range.from, -1));
