// Previsione: calendario peruviano, storico e ogni domanda dell'albero.
import { test } from "node:test";
import assert from "node:assert/strict";
import { accuracy, easter, forecaster, history, special, windows, type History } from "../src/forecast.ts";
import { addDays } from "../src/util.ts";

/** Storico finto: occ(giorno, ora) → quota occupata. */
function fake(today: string, n: number, occ: (d: string, h: number) => number): History {
  const days = new Map<string, number[]>();
  for (let i = n; i >= 1; i--) { const d = addDays(today, -i); days.set(d, Array.from({ length: 24 }, (_, h) => occ(d, h))); }
  return { days, first: addDays(today, -n), today };
}
const wd = (d: string) => new Date(`${d}T12:00:00Z`).getUTCDay();
const saturdayNight = (d: string, h: number) => (wd(d) === 6 && h >= 20 ? 0.9 : 0.3);

test("calendario: Pascua, feriados, vísperas y días de pago", () => {
  assert.deepEqual([2024, 2025, 2026, 2027].map(easter), ["2024-03-31", "2025-04-20", "2026-04-05", "2027-03-28"]);
  assert.equal(special("2026-04-03")?.name, "Viernes Santo");
  assert.equal(special("2026-07-27")?.name, "Víspera de Fiestas Patrias");
  assert.equal(special("2026-12-31")?.kind, "vispera");
  assert.equal(special("2027-02-14")?.name, "San Valentín");
  assert.equal(special("2027-02-28")?.kind, "pago");
  assert.equal(special("2028-02-28"), null);
  assert.equal(special("2026-09-10"), null);
});

test("histórico: horas de Lima, turnos que cruzan la medianoche, hoy no cuenta", () => {
  // 22:30 → 01:00 de Lima en un hotel de 2 habitaciones
  const h = history([{ start: Date.parse("2026-09-05T03:30:00Z"), end: Date.parse("2026-09-05T06:00:00Z") }], 2, "2026-09-06");
  assert.equal(h.first, "2026-09-04");
  assert.deepEqual(h.days.get("2026-09-04")!.slice(21), [0, 0.25, 0.5]);
  assert.deepEqual(h.days.get("2026-09-05")!.slice(0, 2), [0.5, 0]);
  assert.equal(h.days.has("2026-09-06"), false);
});

test("árbol: sin datos, normal, crítica en la hora justa", () => {
  const today = "2026-09-07"; // lunes
  assert.equal(forecaster(fake(today, 15, saturdayNight)).day("2026-09-12").hours[21].level, "sin_datos");
  const f = forecaster(fake(today, 60, saturdayNight));
  const sat = f.day("2026-09-12").hours;
  assert.equal(sat[21].level, "critica");
  assert.equal(sat[12].level, "normal");
  assert.equal(f.day("2026-09-10").hours[21].level, "normal");
  assert.deepEqual(windows(sat).map((w) => [w.from, w.to, w.level]), [[20, 24, "critica"]]);
});

test("árbol: feriado sin historial suma 25 %; con historial manda lo que pasó", () => {
  const base = (d: string, h: number) => (h >= 20 ? 0.6 : 0.4);
  const f = forecaster(fake("2026-12-01", 28, base)).day("2026-12-25").hours[21];
  assert.equal(f.occupancy, 0.75);
  assert.equal(f.level, "alta");
  // feriados vacíos en este hotel: la previsión baja
  const quiet = forecaster(fake("2026-12-01", 200, (d, h) => (special(d)?.kind === "feriado" ? 0.5 : 1) * base(d, h))).day("2026-12-25").hours[21];
  assert.ok(Math.abs(quiet.occupancy! - 0.3) < 0.02 && quiet.level === "normal", String(quiet.occupancy));
  // quincena: sin diferencia real no cambia nada
  assert.equal(forecaster(fake("2026-12-01", 200, base)).day("2026-12-15").hours[21].occupancy!.toFixed(2), "0.60");
});

test("árbol: la temporada del año pasado sube la previsión", () => {
  const f = forecaster(fake("2026-09-07", 400, (d, h) => (h >= 20 ? 0.6 : 0.3) * (d >= "2025-10-01" && d < "2025-11-01" ? 1.5 : 1)));
  assert.ok(f.day("2026-10-14").hours[21].occupancy! > 0.8);
  assert.ok(f.day("2027-03-10").hours[21].occupancy! < 0.65);
});

test("prueba con el pasado: patrón estable, aciertos completos", () => {
  const a = accuracy(fake("2026-09-07", 90, saturdayNight));
  assert.equal(a.days, 28);
  assert.deepEqual([a.warned, a.right, a.real], [16, 16, 16]);
});

test("hotel que nunca llega al 70 %: pocos avisos, solo en sus horas más llenas", () => {
  // 30 % de día; de noche sube según el día: domingo 40 % … sábado 64 %
  const f = forecaster(fake("2026-09-07", 90, (d, h) => (h >= 20 ? 0.4 + wd(d) * 0.04 : 0.3)));
  const days = Array.from({ length: 7 }, (_, i) => addDays("2026-09-07", i));
  const high = days.filter((d) => windows(f.day(d).hours).length).map(wd), hours = days.flatMap((d) => f.day(d).hours).filter((x) => x.level === "alta").length;
  assert.ok(high.includes(6) && !high.includes(0) && !high.includes(1), high.join());
  assert.ok(hours <= 168 * 0.13, `${hours} horas de 168`); // el 10 % más los empates
  assert.equal(f.day("2026-09-12").hours[12].level, "normal");
});
