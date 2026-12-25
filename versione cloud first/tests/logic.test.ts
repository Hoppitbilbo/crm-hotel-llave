// Stesse verifiche dei test Rust (tempo extra, età, RUC) più IGV.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ageOn, averageCost, bonusFor, cleaningScore, igvSplit, monthSalary, nextDue, overtime, payDate, payrollMonth, remainingLots, reorderQty, validRuc } from "../src/logic.ts";

const M = 60_000;

test("tempo extra: tolleranza e blocchi iniziati", () => {
  const due = Date.now();
  assert.equal(overtime(due, due + 9 * M, 30, 1000, 10)[2], 0); // entro la tolleranza: gratis
  assert.equal(overtime(due, due + 11 * M, 30, 1000, 10)[2], 1000); // 11 min: un blocco
  assert.equal(overtime(due, due + 31 * M, 30, 1000, 10)[2], 2000); // 31 min: due blocchi
  assert.equal(overtime(due, due - 5 * M, 30, 1000, 10)[2], 0); // prima della scadenza: niente
});

test("età compiuta", () => {
  assert.equal(ageOn("2008-12-08", "2026-12-07"), 17);
  assert.equal(ageOn("2008-12-07", "2026-12-07"), 18);
});

test("cifra di controllo del RUC", () => {
  assert.ok(validRuc("20601234565"));
  assert.ok(!validRuc("20601234566"));
  assert.ok(!validRuc("30601234565"));
});

test("IGV 18% scorporato", () => {
  const { taxable, igv } = igvSplit(11800);
  assert.equal(taxable, 10000);
  assert.equal(igv, 1800);
});

test("sueldo in proporzione ai giorni (mese di 30)", () => {
  assert.equal(monthSalary(150000, "2025-01-10", null, "2026-12"), 150000);
  assert.equal(monthSalary(150000, "2026-12-16", null, "2026-12"), 75000);
  assert.equal(monthSalary(150000, "2026-12-31", null, "2026-12"), 5000);
  assert.equal(monthSalary(150000, "2025-01-10", "2026-12-10", "2026-12"), 50000);
  assert.equal(monthSalary(150000, "2025-01-10", "2026-02-28", "2026-02"), 150000);
  assert.equal(monthSalary(150000, "2026-12-11", "2026-12-20", "2026-12"), 50000);
  assert.equal(monthSalary(150000, "2025-01-10", "2026-11-30", "2026-12"), 0);
  assert.equal(monthSalary(150000, "2027-01-01", null, "2026-12"), 0);
});

test("conto del mese: extra, sconti, pensione e acconti", () => {
  const r = payrollMonth(100000, 1300, [
    { kind: "bono", amount_cents: 10000 }, { kind: "gratificacion", amount_cents: 50000 },
    { kind: "descuento", amount_cents: 5000 }, { kind: "adelanto", amount_cents: 20000 },
  ]);
  assert.equal(r.pension_cents, 14300); // 13 % di sueldo + bono, non della gratificación
  assert.equal(r.due_cents, 100000 + 60000 - 5000 - 14300);
  assert.equal(r.pending_cents, r.due_cents - 20000);
});

test("scadenza successiva: fine mese e cambio d'anno", () => {
  assert.equal(nextDue("2027-01-31", "mensual", 31), "2027-02-28");
  assert.equal(nextDue("2027-02-28", "mensual", 31), "2027-03-31");
  assert.equal(nextDue("2026-12-15", "semestral", 15), "2027-06-15");
  assert.equal(nextDue("2026-12-20", "mensual", 20), "2027-01-20");
  assert.equal(nextDue("2028-02-29", "anual", 29), "2029-02-28");
  assert.equal(nextDue("2026-12-20", "nunca", 20), null);
});

test("giorno di paga: mai oltre la fine del mese", () => {
  assert.equal(payDate("2027-02", 30), "2027-02-28");
  assert.equal(payDate("2026-12", 31), "2026-12-31");
  assert.equal(payDate("2026-12", 5), "2026-12-05");
});

test("punteggio della limpieza e bono", () => {
  const s = { cleanings: 100, slow: 0, incomplete: 0, reports: 0, leve: 0, grave: 0 };
  assert.equal(cleaningScore(s), 100);
  assert.equal(cleaningScore({ ...s, slow: 50, incomplete: 10 }), 88);
  assert.equal(cleaningScore({ ...s, slow: 50, reports: 40 }), 95); // al massimo +5
  assert.equal(cleaningScore({ ...s, leve: 1, grave: 1 }), 65);
  assert.equal(cleaningScore({ ...s, grave: 9 }), 0);
  assert.equal(cleaningScore({ ...s, cleanings: 0 }), 100);
  assert.deepEqual([90, 89, 75, 74].map((x) => bonusFor(x, 10000)), [10000, 5000, 5000, 0]);
});

test("almacén: costo medio, lotti rimasti e quantità da ordinare", () => {
  assert.equal(averageCost(10, 100, 10, 2000), 150);
  assert.equal(averageCost(5, null, 10, 2000), 200);
  assert.equal(averageCost(20, 150, -10, -2000), 100); // annullare riporta al costo di prima
  assert.equal(averageCost(0, 300, 4, 1000), 250);
  const lots = [{ qty: 10, e: "b" }, { qty: 10, e: "a" }];
  assert.deepEqual(remainingLots(12, lots), [{ qty: 10, e: "b" }, { qty: 2, e: "a" }]);
  assert.deepEqual(remainingLots(7, lots), [{ qty: 7, e: "b" }]);
  assert.deepEqual(remainingLots(0, lots), []);
  assert.equal(reorderQty(30, 10, 60), 0);
  assert.equal(reorderQty(12, 10, 60), 16); // meno di 7 giorni: si arriva a 14
  assert.equal(reorderQty(5, 10, 0), 15);
});
