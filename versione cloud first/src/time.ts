// Date e ore. Il Perù è UTC−5 tutto l'anno (senza ora legale).

export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;
const PE_OFFSET = 5 * HOUR;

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
export const datePe = (t: number = Date.now()) => new Date(t - PE_OFFSET).toISOString().slice(0, 10);
export const todayPe = () => datePe();
export const hourPe = (t: number) => new Date(t - PE_OFFSET).getUTCHours();
/** Istante UTC delle hh:00 (ora del Perù) del giorno indicato. */
export const peAt = (day: string, hour: number) => Date.parse(`${day}T00:00:00Z`) + hour * HOUR + PE_OFFSET;
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
/** Limiti UTC [inizio, fine) di un giorno di calendario peruviano. */
export const dayRange = (day: string): [string, string] => {
  const start = peAt(day, 0);
  return [ts(start), ts(start + DAY)];
};
export const isDate = (s: unknown): s is string =>
  typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) &&
  new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);
/** Giorno della settimana di una data di calendario: 0 = domingo … 6 = sábado. */
export const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();
/** "2026-12-08 09:06:19", ora del Perù: come datetime(…, '-5 hours') di SQLite. */
export const localDateTime = (iso: string) => ts(Date.parse(iso) - PE_OFFSET).slice(0, 19).replace("T", " ");
