// Previsione della domanda con un albero di decisioni semplice, senza machine learning: ogni ora futura
// attraversa sempre le stesse domande e la risposta dice il perché. Funzioni pure (test: tests/forecast.test.ts).
//
//   1. Ci sono almeno 3 giorni uguali (stesso giorno della settimana) nello storico?   no → "sin_datos"
//      sì → base = occupazione media di quell'ora negli ultimi 8
//   2. È un giorno speciale (feriado, vigilia, San Valentín, quincena)?
//      quelli passati sono stati diversi dal normale? sì → si applica quella differenza
//      mai visti → feriados e vigilie +25 %, giorni di paga invariati
//   3. C'è lo storico di un anno fa e quel periodo era diverso dal normale (≥ 20 %)? sì → si applica
//   4. Occupazione prevista: ≥ 85 % crítica · ≥ 70 % alta · tra il 10 % di ore più piene di questo hotel e ≥ 45 % alta · altrimenti normal

import { DAY, addDays } from "./util.ts";

export type Level = "sin_datos" | "normal" | "alta" | "critica";
export type Special = { kind: "feriado" | "vispera" | "especial" | "pago"; name: string };
export type History = { days: Map<string, number[]>; first: string; today: string };
export type Hour = { level: Level; occupancy: number | null; why: string[] };

/** Quota delle ore passate considerate "le più piene": così anche un hotel che non arriva al 70 % riceve pochi avvisi, ma utili. */
const TOP = 0.1;
const HOUR = 3600_000, PE = 5 * HOUR;
const DAYS_ES = ["domingos", "lunes", "martes", "miércoles", "jueves", "viernes", "sábados"];
const weekday = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay();
const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const pct = (x: number) => Math.round(x * 100);

// ---------- calendario del Perù ----------
const FIXED: Record<string, string> = {
  "01-01": "Año Nuevo", "05-01": "Día del Trabajo", "06-07": "Batalla de Arica", "06-29": "San Pedro y San Pablo", "07-23": "Día de la Fuerza Aérea",
  "07-28": "Fiestas Patrias", "07-29": "Fiestas Patrias", "08-06": "Batalla de Junín", "08-30": "Santa Rosa de Lima", "10-08": "Combate de Angamos",
  "11-01": "Todos los Santos", "12-08": "Inmaculada Concepción", "12-09": "Batalla de Ayacucho", "12-25": "Navidad",
};
/** Domenica di Pasqua (algoritmo gregoriano anonimo). */
export function easter(y: number): string {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, g = Math.floor((8 * b + 13) / 25);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return `${y}-${String(Math.floor(n / 31)).padStart(2, "0")}-${String((n % 31) + 1).padStart(2, "0")}`;
}
export function holiday(day: string): string | null {
  const e = easter(+day.slice(0, 4));
  return FIXED[day.slice(5)] ?? (day === addDays(e, -3) ? "Jueves Santo" : day === addDays(e, -2) ? "Viernes Santo" : null);
}
export function special(day: string): Special | null {
  const h = holiday(day), next = holiday(addDays(day, 1)), dom = day.slice(8);
  if (day.endsWith("-02-14")) return { kind: "especial", name: "San Valentín" };
  if (h) return { kind: "feriado", name: h };
  if (next) return { kind: "vispera", name: `Víspera de ${next}` };
  if (dom === "15") return { kind: "pago", name: "Quincena" };
  if (dom === "30" || addDays(day, 1).endsWith("-03-01")) return { kind: "pago", name: "Pago de fin de mes" };
  return null;
}

// ---------- storico ----------
/** Turni → quota di stanze occupate per ogni ora di ogni giorno finito (oggi escluso: è incompleto). */
export function history(stays: { start: number; end: number }[], rooms: number, today: string): History {
  const minutes = new Map<number, number>();
  for (const s of stays) {
    // un turno dimenticato aperto non deve riempire settimane
    const a = s.start - PE, b = Math.min(s.end - PE, a + 3 * DAY);
    for (let h = Math.floor(a / HOUR); h * HOUR < b; h++) minutes.set(h, (minutes.get(h) ?? 0) + (Math.min(b, (h + 1) * HOUR) - Math.max(a, h * HOUR)) / 60_000);
  }
  const days = new Map<string, number[]>();
  const first = stays.length ? new Date(Math.min(...stays.map((s) => s.start)) - PE).toISOString().slice(0, 10) : today;
  for (let d = first; d < today; d = addDays(d, 1)) {
    const h0 = Date.parse(`${d}T00:00:00Z`) / HOUR;
    days.set(d, Array.from({ length: 24 }, (_, h) => Math.min(1, (minutes.get(h0 + h) ?? 0) / (60 * Math.max(1, rooms)))));
  }
  return { days, first, today };
}

/** Prepara le medie una volta e restituisce l'albero: (giorno, ora) → livello e motivi. */
export function forecaster(h: History) {
  // il primo giorno può essere iniziato a metà: non conta
  const past = [...h.days].filter(([d]) => d > h.first && d < h.today);
  const plain = past.filter(([d]) => { const s = special(d); return !s || s.kind === "pago"; });
  const total = (o: number[]) => mean(o);
  const sorted = past.flatMap(([, o]) => o).sort((a, b) => b - a), full = sorted[Math.floor(sorted.length * TOP)] ?? 1;
  const recent = Array.from({ length: 7 }, (_, w) => plain.filter(([d]) => weekday(d) === w).slice(-8).map(([, o]) => o));
  const usual = Array.from({ length: 7 }, (_, w) => mean(plain.filter(([d]) => weekday(d) === w).map(([, o]) => total(o))));
  const ratio = (days: [string, number[]][]) => {
    const rs = days.filter(([d]) => usual[weekday(d)] > 0).map(([d, o]) => total(o) / usual[weekday(d)]);
    return { n: rs.length, r: mean(rs) };
  };
  const byKind = new Map((["feriado", "vispera", "especial", "pago"] as const).map((k) => [k, ratio(past.filter(([d]) => special(d)?.kind === k))]));
  const index = new Map(past);

  const level = (x: number): Level => (x >= 0.85 ? "critica" : x >= 0.7 || (x >= 0.45 && x >= full) ? "alta" : "normal");

  function day(d: string): { special: Special | null; hours: Hour[] } {
    const w = weekday(d), sp = special(d), same = recent[w];
    if (same.length < 3) return { special: sp, hours: Array.from({ length: 24 }, () => ({ level: "sin_datos", occupancy: null, why: [] })) };
    let factor = 1;
    const why: string[] = [];
    if (sp) {
      const seen = byKind.get(sp.kind)!;
      if (seen.n >= 2) {
        if (Math.abs(seen.r - 1) >= 0.15) {
          factor = clamp(seen.r, 0.5, 2);
          why.push(`${sp.name}: en días parecidos hubo ${pct(Math.abs(seen.r - 1))} % ${seen.r > 1 ? "más" : "menos"} de lo normal`);
        }
      } else if (sp.kind !== "pago") {
        factor = 1.25;
        why.push(`${sp.name}: aún sin historial propio, se suma 25 %`);
      }
    }
    // tre stesse giornate di un anno fa: 52 settimane indietro, una prima e una dopo
    const lastYear = ratio([-371, -364, -357].map((n) => addDays(d, n)).flatMap((x) => (index.has(x) ? [[x, index.get(x)!] as [string, number[]]] : [])));
    if (lastYear.n === 3 && Math.abs(lastYear.r - 1) >= 0.2) {
      factor *= clamp(lastYear.r, 0.6, 1.6);
      why.push(`hace un año, en estas fechas, hubo ${pct(Math.abs(lastYear.r - 1))} % ${lastYear.r > 1 ? "más" : "menos"}`);
    }
    return { special: sp, hours: Array.from({ length: 24 }, (_, i) => {
      const base = mean(same.map((o) => o[i])), x = Math.min(1, base * factor);
      const lv = level(x), busier = lv === "alta" && x < 0.7 ? ["es de las horas más llenas de este hotel"] : [];
      return { level: lv, occupancy: x, why: [`los ${DAYS_ES[w]} a esta hora suele estar ocupado el ${pct(base)} %`, ...why, ...busier] };
    }) };
  }
  return { day, level };
}

const busy = (l: Level) => l === "alta" || l === "critica";
export type Window = { from: number; to: number; level: "alta" | "critica"; occupancy: number };
/** Ore consecutive di domanda alta → finestre [from, to). Gli indici possono attraversare più giorni. */
export function windows(hours: Hour[]): Window[] {
  const out: Window[] = [];
  hours.forEach((x, i) => {
    if (!busy(x.level)) return;
    let w = out.at(-1);
    if (!w || w.to !== i) out.push((w = { from: i, to: i, level: "alta", occupancy: 0 }));
    w.to = i + 1;
    w.occupancy = Math.max(w.occupancy, x.occupancy!);
    if (x.level === "critica") w.level = "critica";
  });
  return out;
}

/** Prova onesta: le ultime 4 settimane previste con i soli dati di prima. Avvisate, avvisate e vere, vere in tutto. */
export function accuracy(h: History) {
  let warned = 0, right = 0, real = 0, days = 0;
  for (let n = 28; n >= 1; n--) {
    const d = addDays(h.today, -n), actual = h.days.get(d);
    if (!actual) continue;
    const f = forecaster({ ...h, today: d }), p = f.day(d);
    if (p.hours[0].level === "sin_datos") continue;
    days++;
    p.hours.forEach((x, i) => { const was = busy(f.level(actual[i])); if (busy(x.level)) { warned++; if (was) right++; } if (was) real++; });
  }
  return { days, warned, right, real };
}
