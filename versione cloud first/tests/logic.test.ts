// Stesse verifiche dei test Rust (tempo extra, età, RUC) più scadenza del turno, IGV e righe del conto.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ageOn, dueTime, igvSplit, overtime, soles, validRuc } from "../src/logic.ts";
import { lodgingLine, makeLine, sumLines } from "../src/sunat.ts";
import { ts } from "../src/time.ts";

const M = 60_000;

test("tempo extra: tolleranza e blocchi iniziati", () => {
  const due = Date.now();
  assert.equal(overtime(due, due + 9 * M, 30, 1000, 10).cents, 0); // entro la tolleranza: gratis
  assert.equal(overtime(due, due + 11 * M, 30, 1000, 10).cents, 1000); // 11 min: un blocco
  assert.equal(overtime(due, due + 31 * M, 30, 1000, 10).cents, 2000); // 31 min: due blocchi
  assert.equal(overtime(due, due - 5 * M, 30, 1000, 10).cents, 0); // prima della scadenza: niente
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

test("scadenza: a blocchi dopo i minuti, pernottamento alle 08:00 del Perù", () => {
  const at = (iso: string) => Date.parse(iso);
  assert.equal(ts(dueTime("bloque", 180, at("2026-12-08T14:00:00Z"))), "2026-12-08T17:00:00Z");
  // 22:00 in Perù → 08:00 del giorno dopo
  assert.equal(ts(dueTime("pernocte", 600, at("2026-12-09T03:00:00Z"))), "2026-12-09T13:00:00Z");
  // 02:00 in Perù → 08:00 dello stesso giorno
  assert.equal(ts(dueTime("pernocte", 600, at("2026-12-09T07:00:00Z"))), "2026-12-09T13:00:00Z");
  // alle 08:00 in punto si passa al giorno dopo
  assert.equal(ts(dueTime("pernocte", 600, at("2026-12-09T13:00:00Z"))), "2026-12-10T13:00:00Z");
});

test("righe del conto e importi in soles", () => {
  assert.equal(sumLines([]), 0);
  assert.equal(sumLines([lodgingLine("3 horas", 4000), makeLine("Cerveza lata", 2, 700, "gravado")]), 5400);
  assert.equal(soles(5405), "S/ 54.05");
});
