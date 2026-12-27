// Esportazione: CSV sicuro da aprire in Excel e .xlsx ben formato.
import { test } from "node:test";
import assert from "node:assert/strict";
import { inflateRawSync } from "node:zlib";
import { toCsv } from "../src/export/csv.ts";
import type { Table } from "../src/export/table.ts";
import { toXlsx } from "../src/export/xlsx.ts";

const t: Table = {
  name: "Prueba: [1]",
  columns: [{ key: "n", label: "Nombre" }, { key: "m", label: "Monto", type: "money" }, { key: "q", label: "Cant.", type: "int" }],
  rows: [
    { n: "Cerveza, lata", m: 700, q: 2 },
    { n: "=HYPERLINK(\"http://x\")", m: -1050, q: null },
    { n: "Dijo \"hola\"\nadiós", m: 5, q: 1 },
  ],
};

test("CSV: BOM, comillas, decimales y fórmulas neutralizadas", () => {
  const csv = toCsv(t);
  assert.ok(csv.startsWith("\uFEFFNombre,Monto,Cant.\r\n"));
  assert.ok(csv.includes('"Cerveza, lata",7.00,2'));
  assert.ok(csv.includes(`"'=HYPERLINK(""http://x"")",-10.50,`));
  assert.ok(csv.includes('"Dijo ""hola""\nadiós",0.05,1'));
});

/** Legge i file di uno zip dal central directory (solo deflate, come li scrive toXlsx). */
function unzip(buf: Buffer): Map<string, string> {
  const out = new Map<string, string>();
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let p = buf.readUInt32LE(end + 16);
  for (let i = buf.readUInt16LE(end + 10); i > 0; i--) {
    const size = buf.readUInt32LE(p + 20), nlen = buf.readUInt16LE(p + 28), off = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nlen);
    const start = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
    out.set(name, inflateRawSync(buf.subarray(start, start + size)).toString("utf8"));
    p += 46 + nlen;
  }
  return out;
}

test("XLSX: zip leggibile, nomi di foglio validi, numeri come numeri, grafico collegato", () => {
  const files = unzip(toXlsx([{ ...t, charts: [{ kind: "bar", title: "Montos", cat: "n", series: ["m"] }] }]));
  for (const f of ["[Content_Types].xml", "xl/workbook.xml", "xl/worksheets/sheet1.xml", "xl/styles.xml", "xl/charts/chart1.xml", "xl/drawings/drawing1.xml"]) {
    assert.ok(files.has(f), f);
  }
  assert.ok(files.get("xl/workbook.xml")!.includes('name="Prueba   1 "'), "caratteri non ammessi sostituiti");
  const sheet = files.get("xl/worksheets/sheet1.xml")!;
  assert.ok(sheet.includes('<c r="B2" s="2"><v>7</v></c>'), "soles come numero");
  assert.ok(sheet.includes("=HYPERLINK(&quot;http://x&quot;)"), "testo escapato, mai formula");
  assert.ok(!sheet.includes("<f>"), "nessuna formula nelle celle");
  assert.ok(files.get("xl/charts/chart1.xml")!.includes("'Prueba   1 '!$B$2:$B$4"));
});
