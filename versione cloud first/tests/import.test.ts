// Listas de precios: números, monedas, columnas, costos por paquete y proyecciones.
import { test } from "node:test";
import assert from "node:assert/strict";
import { columnsAt, currencyOf, findHead, parseCsv, priceFor, project, readProducts, saysNoIgv, toNum, unitCost } from "../public/static/hoja.js";
import { unitCostCents } from "../src/logic.ts";

const cells = (rows: unknown[][]) => rows.map((r) => r.map((v) => ({ v })));
const fields = (labels: string[]) => columnsAt(cells([labels]), 0).map((c: { field: string }) => c.field);

test("números y monedas escritos de muchas formas", () => {
  assert.deepEqual(["1,500", "1.234,50", "1,234.50", "S/ 3,5", "US$ 12.50", "0.5208", ""].map(toNum), [1500, 1234.5, 1234.5, 3.5, 12.5, 0.5208, null]);
  assert.ok(Number.isNaN(toNum("doce")));
  assert.deepEqual(["Costo S/", "Costo US$", "$", "dólares", "Euro", "Costo s/IGV", "GBP", "Soles"].map(currencyOf), ["PEN", "USD", "USD", "USD", "EUR", null, null, "PEN"]);
});

test("columnas reconocidas, también las de nuestro propio Excel", () => {
  assert.deepEqual(fields(["Producto", "Categoría", "Moneda", "Costo unitario", "Costo de paquete", "Unidades por paquete", "Precio de venta (S/)", "Stock inicial (solo nuevos)", "Stock mínimo", "Ventas por mes"]),
    ["name", "category", "currency", "unit", "pack", "units", "price", "stock", "min", "plan"]);
  assert.deepEqual(fields(["Descripción", "Rubro", "P. compra unit.", "Precio por caja", "Und x caja", "Precio Venta", "Costo total", "Margen"]),
    ["name", "category", "", "pack", "units", "price", "", ""]);
  assert.equal(findHead(cells([["Lista diciembre"], [], ["Producto", "Costo", "Precio"], ["Agua", 1, 3]])), 2);
  assert.equal(saysNoIgv(columnsAt(cells([["Costo sin IGV"]]), 0)), true);
  assert.equal(saysNoIgv(columnsAt(cells([["Costo con IGV"]]), 0)), false);
});

test("paquete, moneda por fila y errores visibles", () => {
  const rows = cells([
    ["Producto", "Moneda", "Costo unitario", "Costo de paquete", "Unidades por paquete", "Precio de venta"],
    ["Cerveza", "USD", null, 12.5, 24, 7], ["Agua", "", 1.1, null, null, null], ["Vino", "", null, 90, null, 40], ["AGUA ", "", 2, null, null, 3],
    ["Ron", "GBP", 5, null, null, 9], ["Pisco", "", 9, 60, 12, 20], ["Total", "", 99, null, null, null], ["Bebidas", null, null, null, null, null],
  ]);
  const { products, skipped } = readProducts(rows, 0, columnsAt(rows, 0), "PEN");
  assert.deepEqual(products[0].ref, { cost_e4: 125000, units: 24, currency: "USD" });
  assert.deepEqual(products[1].ref, { cost_e4: 11000, units: 1, currency: "PEN" });
  assert.deepEqual(products.map((p: { errors: string[] }) => p.errors.length), [0, 0, 1, 1, 1, 0]);
  assert.equal(products[5].warnings.length, 1);
  assert.equal(skipped, 2);
  const cost = unitCost(products[0], { usd_e4: 37500, eur_e4: null })!;
  assert.equal(cost, unitCostCents(125000, 24, 37500));
  assert.equal(Math.round(cost), 195);
  assert.equal(unitCost(products[0], { usd_e4: null, eur_e4: null }), null);
});

test("CSV con punto y coma y comillas", () => {
  assert.deepEqual(parseCsv('Producto;Costo\r\n"Ron ""X""; 1L";12,50').map((r: { v: string }[]) => r.map((c) => c.v)), [["Producto", "Costo"], ['Ron "X"; 1L', "12,50"]]);
});

test("precio por margen y proyección que cuadra", () => {
  assert.equal(priceFor(200, 50), 400);
  assert.equal(priceFor(195.3, 50), 400);
  const r = project([{ price: 1180, cost: 590, units: 10, igv: "gravado" }, { price: 500, cost: 200, units: 10, igv: "exonerado" }], 2, 10);
  assert.equal(Math.round(r.byMonth[0].profit), 5000 + 3000);
  assert.equal(Math.round(r.byMonth[1].profit), 8800);
  assert.equal(Math.round(r.total.sales - r.total.buys - r.total.tax), Math.round(r.total.profit));
});
