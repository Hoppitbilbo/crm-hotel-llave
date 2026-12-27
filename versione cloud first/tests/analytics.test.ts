// Regole dell'analisi su indicatori scelti a mano: un hotel tranquillo, poi un problema alla volta.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Metrics } from "../src/analytics/metrics.ts";
import { findProblems } from "../src/analytics/problems.ts";
import { makeRange, previousRange } from "../src/analytics/range.ts";
import { suggest } from "../src/analytics/suggestions.ts";

const FEATURES = { sunat: true, reniec: false };
const totals: Metrics["totals"] = {
  income_cents: 100_000, payments: 10, stays: 10, stays_with_extra: 0, room_revenue_cents: 80_000, products_cents: 20_000,
  expenses_cents: 10_000, streaming_cents: 0, providers_cents: 0, outflow_cents: 10_000, result_cents: 90_000, avg_ticket_cents: 10_000, rotation: 1, occupancy_pct: 50,
};
const quiet: Metrics = {
  range: { from: "2026-12-01", to: "2026-12-07", days: 7 }, previous: { from: "2026-11-24", to: "2026-11-30" },
  totals, prev: totals, series: [], heatmap: Array.from({ length: 7 }, () => new Array<number>(24).fill(0)),
  methods: [], rooms: [], tariffs: [], products: [], expense_categories: [], shifts: [],
  cleaning: { count: 0, avg_min: null, over_limit: 0, orphan: 0, limit_min: 20, cleaners: [], skipped_items: [] },
  incidents: { kinds: [], old_open: [], resolve_hours: null },
  issues: { waived_cents: 0, extra_cents: 0, voids: 0, rejected: 0, pending_now: 0, minors_blocked: 0, open_incidents: 0, rejected_list: [], streaming_due: [] },
  taxes: { source: "comprobantes", taxable_cents: 0, igv_cents: 0, exonerated_cents: 0, purchases_invoiced_cents: 0, igv_credit_cents: 0, igv_net_cents: 0 },
};
const shift = (difference_cents: number) => ({ by: "Carla", closed_at: "2026-12-02T04:00:00Z", expected_cents: 0, counted_cents: difference_cents, difference_cents });

test("nessun avviso se va tutto bene", () => {
  assert.deepEqual(findProblems(quiet, FEATURES), []);
  assert.deepEqual(suggest(quiet), []);
});

test("differenze di cassa: critiche da S/ 20 in valore assoluto", () => {
  const levelFor = (...differences: number[]) => findProblems({ ...quiet, shifts: differences.map(shift) }, FEATURES)[0]?.level;
  assert.equal(levelFor(0), undefined);
  assert.equal(levelFor(-500), "warning");
  assert.equal(levelFor(-1000, 1000), "critical");
});

test("comprobantes rifiutati: solo con il modulo SUNAT", () => {
  const metrics = { ...quiet, issues: { ...quiet.issues, rejected: 1, rejected_list: [{ code: "B001-00000001", msg: null }] } };
  assert.equal(findProblems(metrics, FEATURES)[0].detail, "B001-00000001: sin detalle");
  assert.deepEqual(findProblems(metrics, { ...FEATURES, sunat: false }), []);
});

test("ingressi: si segnala solo una variazione di almeno il 10%", () => {
  const levelFor = (previousIncome: number) => suggest({ ...quiet, prev: { ...totals, income_cents: previousIncome } })[0]?.level;
  assert.equal(levelFor(95_000), undefined);
  assert.equal(levelFor(80_000), "good");
  assert.equal(levelFor(200_000), "warning");
});

test("stanze poco usate: confronto solo con lo stesso tipo", () => {
  const room = (number: string, type: string, stays: number) => ({ number, name: null, type, stays, revenue_cents: 0, incidents: 0, occupancy_pct: 0 });
  const rooms = [room("101", "Simple", 10), room("102", "Simple", 10), room("105", "Simple", 2), room("C1", "Cabina", 1)];
  assert.deepEqual(suggest({ ...quiet, rooms }).map((alert) => alert.title), ["Habitaciones poco usadas: 105"]);
});

test("periodo precedente: stessa durata, subito prima", () => {
  const { from, to, days } = previousRange(makeRange("2026-12-01", "2026-12-07"));
  assert.deepEqual({ from, to, days }, { from: "2026-11-24", to: "2026-11-30", days: 7 });
});
