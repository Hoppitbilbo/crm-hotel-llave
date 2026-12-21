// Stesse verifiche dei test Rust (tempo extra, età, RUC) più IGV.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ageOn, igvSplit, overtime, validRuc } from "../src/logic.ts";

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
