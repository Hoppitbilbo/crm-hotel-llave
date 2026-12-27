// Fechas del análisis: calendario de Lima como texto YYYY-MM-DD.
import { todayISO } from "/static/common.js";

const DAY_MS = 86_400_000;
/** Más días que estos se dibujan por semana. */
const MAX_DAILY_POINTS = 62;

const atNoon = (day) => new Date(`${day}T12:00:00Z`);
const addDays = (day, n) => new Date(atNoon(day).getTime() + n * DAY_MS).toISOString().slice(0, 10);
const firstOfMonth = (day) => day.slice(0, 8) + "01";
export const dayLabel = (day) => atNoon(day).toLocaleDateString("es-PE", { day: "numeric", month: "short", timeZone: "UTC" });

const lastDays = (days) => () => ({ from: addDays(todayISO(), 1 - days), to: todayISO() });
function previousMonth() {
  const to = addDays(firstOfMonth(todayISO()), -1);
  return { from: firstOfMonth(to), to };
}

export const PRESETS = {
  7: { label: "7 días", range: lastDays(7) },
  30: { label: "30 días", range: lastDays(30) },
  90: { label: "90 días", range: lastDays(90) },
  mes: { label: "Este mes", range: () => ({ from: firstOfMonth(todayISO()), to: todayISO() }) },
  ant: { label: "Mes anterior", range: previousMonth },
  año: { label: "12 meses", range: lastDays(365) },
};

const mondayOf = (day) => addDays(day, -((atNoon(day).getUTCDay() + 6) % 7));

export const isWeekly = (series) => series.length > MAX_DAILY_POINTS;

/** Puntos para los gráficos de tiempo: por semana (empieza el lunes) en periodos largos, si no por día. */
export function buckets(series) {
  if (!isWeekly(series)) return series.map((day) => ({ ...day, label: dayLabel(day.date) }));
  const weeks = new Map();
  for (const { date, income_cents, expenses_cents, stays } of series) {
    const monday = mondayOf(date);
    const week = weeks.get(monday) ?? { label: `sem ${dayLabel(monday)}`, income_cents: 0, expenses_cents: 0, stays: 0 };
    week.income_cents += income_cents;
    week.expenses_cents += expenses_cents;
    week.stays += stays;
    weeks.set(monday, week);
  }
  return [...weeks.values()];
}
