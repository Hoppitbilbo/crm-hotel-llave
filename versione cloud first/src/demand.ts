// Domanda prevista: legge i turni, applica forecast.ts e risponde con settimana, anno e avviso in corso.

import { type Ctx, requireRole } from "./ctx";
import { type Level, accuracy, forecaster, history, windows } from "./forecast";
import { DAY, type Db, addDays, nowS, parseTs, peAt, todayPe, ts } from "./util";

const NOTICE_HOURS = 12;
const HOUR = 3600_000;

function compute(db: Db) {
  const today = todayPe();
  // turni in corso: contano fino ad adesso. 460 giorni: un anno più le settimane di confronto
  const stays = db.all<{ s: string; e: string }>("SELECT started_at AS s, COALESCE(ended_at,?) AS e FROM stays WHERE started_at>=?", nowS(), ts(Date.now() - 460 * DAY))
    .map((x) => ({ start: parseTs(x.s), end: parseTs(x.e) }));
  const h = history(stays, db.val<number>("SELECT COUNT(*) FROM rooms"), today);
  const f = forecaster(h);
  const days = Array.from({ length: 365 }, (_, i) => ({ day: addDays(today, i), ...f.day(addDays(today, i)) }));
  // da ieri: una fascia che passa la mezzanotte resta la stessa anche dopo le 00:00
  const flat = [f.day(addDays(today, -1)), ...days.slice(0, 8)].flatMap((d) => d.hours);
  return {
    today, history_days: h.days.size, accuracy: accuracy(h),
    week: days.slice(0, 7).map((d) => ({ day: d.day, special: d.special, hours: d.hours })),
    year: days.map((d) => {
      const ws = windows(d.hours);
      const level: Level = d.hours[0].level === "sin_datos" ? "sin_datos" : ws.some((w) => w.level === "critica") ? "critica" : ws.length ? "alta" : "normal";
      const peak = d.hours.reduce((a, b) => ((b.occupancy ?? 0) > (a.occupancy ?? 0) ? b : a));
      return { day: d.day, special: d.special?.name ?? null, level, windows: ws.map((w) => [w.from, w.to]), occupancy: peak.occupancy, why: peak.why };
    }),
    windows: windows(flat).map((w) => ({ level: w.level, occupancy: w.occupancy, start: peAt(today, w.from - 24), end: peAt(today, w.to - 24), why: flat[w.from].why.slice(1) })),
  };
}

// il tablero chiede spesso: si ricalcola una volta all'ora
const cache = new WeakMap<Db, { hour: number; data: ReturnType<typeof compute> }>();
export function forecast(db: Db) {
  const hour = Math.floor(Date.now() / HOUR);
  let c = cache.get(db);
  if (c?.hour !== hour) cache.set(db, (c = { hour, data: compute(db) }));
  return c.data;
}

export function detail(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const { windows: _, ...d } = forecast(c.db);
  return d;
}

/** Avviso per tutti i telefoni: la prossima fascia che comincia entro 12 ore, o quella in corso. */
export function alert(c: Ctx) {
  requireRole(c.user, "admin", "recepcion", "limpieza");
  const t = Date.now();
  const w = forecast(c.db).windows.find((x) => x.end > t && x.start <= t + NOTICE_HOURS * HOUR);
  return { alert: w ? { ...w, start: ts(w.start), end: ts(w.end), now: w.start <= t } : null };
}
