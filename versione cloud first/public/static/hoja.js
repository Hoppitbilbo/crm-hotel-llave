// Llave — lee listas de precios (.xlsx y .csv) y calcula costos y proyecciones. Sin librerías ni DOM de la página:
// las funciones de cálculo se prueban también en Node (tests/import.test.ts).

const MAX_FILE = 5 * 1024 * 1024, MAX_XML = 60 * 1024 * 1024, MAX_ROWS = 5000, MAX_COLS = 60;
export const E4 = 10_000;
export const SYMBOL = { PEN: "S/", USD: "US$", EUR: "€" };

/** Igual que norm() del servidor: "Agua  625 ML" = "agua 625 ml". */
export const norm = (s) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Moneda escrita en un texto, o null. «Costo s/IGV» significa «sin IGV», no soles. */
export function currencyOf(text) {
  const s = String(text ?? "").toLowerCase().replace(/s\/\s*igv/g, "").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  if (/€|\beur|\beuro/.test(s)) return "EUR";
  if (/s\/|\bsol(es)?\b|\bpen\b/.test(s)) return "PEN";
  if (/\$|\busd\b|dolar|dollar/.test(s)) return "USD";
  return null;
}

/** Número de una celda. Texto: «1,500» = 1500 · «1.234,50» = 1234.5 · «S/ 3,5» = 3.5. No numérico = NaN; vacío = null. */
export function toNum(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number") return v;
  let s = v.replace(/s\/\.?|us\$|\$|€|usd|pen|eur|soles|\s/gi, "");
  if (!/^-?[\d.,]+$/.test(s) || !/\d/.test(s)) return NaN;
  const c = s.lastIndexOf(","), d = s.lastIndexOf(".");
  if (c >= 0 && d >= 0) s = c > d ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  else if (c >= 0) s = /^-?\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, "") : s.replace(",", ".");
  return Number(s);
}

// ---------- columnas ----------
export const FIELDS = [["", "No usar"], ["name", "Producto"], ["category", "Categoría"], ["unit", "Costo unitario"], ["pack", "Costo de paquete"], ["units", "Unidades por paquete"],
  ["currency", "Moneda del costo"], ["price", "Precio de venta"], ["stock", "Stock inicial"], ["min", "Stock mínimo"], ["plan", "Ventas por mes"]];
const PACK = "(paq|caja|pack|confez|carton|empaq|display|bulto)";
// el orden importa: gana la primera que coincide
const RULES = [
  ["min", /\bmin/], ["plan", /(vent|vend|unid|proyec).*(mes|mensual)/],
  ["", /\btotal|cambio|margen|utilidad|ganancia/],
  ["units", new RegExp(`(^x|unid|und|uds|cant|pezzi|pcs|pz|units|contenido).*${PACK}|^${PACK} (de|x)\\b|^(unidades|und|uds|contenido|pezzi)$`)],
  ["price", /(precio|prezzo|price|^p\b|pvp).*(venta|vendita|sale|publico|sell)|^(pvp|precio|prezzo|price|venta)( s| soles| usd| us)?$/],
  ["pack", new RegExp(`(costo|cost|precio|prezzo|price|compra).*${PACK}`)],
  ["unit", /costo|\bcost|(precio|prezzo|price).*(unit|compra|proveedor|acquisto)/],
  ["stock", /stock|existencia|inventario|giacenza/], ["currency", /moneda|divisa|currency|valuta/],
  ["category", /categ|rubro|familia|linea/], ["name", /producto|nombre|descripcion|articulo|^item$|prodotto|nome|product|^name|detalle/],
];
const fieldOf = (text) => (norm(text) && RULES.find(([, re]) => re.test(norm(text)))?.[0]) || "";

/** Columnas según la fila de títulos indicada. Nombre y precio: solo la primera; los costos pueden estar en dos monedas. */
export function columnsAt(rows, head) {
  const used = new Set(), width = Math.max(0, ...rows.slice(head, head + 50).map((r) => r.length));
  return Array.from({ length: width }, (_, i) => {
    const label = String(rows[head]?.[i]?.v ?? "").trim();
    let field = fieldOf(label);
    if (field && !["unit", "pack", "price"].includes(field) && used.has(field)) field = "";
    used.add(field);
    return { label, field, currency: currencyOf(label), sample: rows.slice(head + 1).map((r) => r[i]?.v).find((v) => v != null && v !== "") ?? "" };
  });
}
/** Fila de títulos: la que más columnas reconoce entre las primeras 20. */
export function findHead(rows) {
  const score = (r) => new Set(r.map((c) => (typeof c?.v === "string" ? fieldOf(c.v) : "")).filter(Boolean)).size;
  let best = 0;
  rows.slice(0, 20).forEach((r, i) => { if (score(r) > score(rows[best])) best = i; });
  return best;
}
export const saysNoIgv = (cols) => cols.some((c) => /(^|\s)(sin|s|mas) igv/.test(norm(c.label)) || /\+\s*igv/i.test(c.label));

/** Filas del archivo → productos. cost_e4 en diezmilésimos de la moneda del costo; price en la moneda price_currency. */
export function readProducts(rows, head, cols, defCurrency) {
  const seen = new Set(), out = [];
  let skipped = 0;
  for (const [i, r] of rows.slice(head + 1).entries()) {
    const first = (f) => { for (const [k, c] of cols.entries()) if (c.field === f && r[k]?.v != null && r[k].v !== "") return { ...r[k], col: c }; return null; };
    const name = String(first("name")?.v ?? "").replace(/\s+/g, " ").trim();
    const unit = first("unit"), pack = first("pack"), sale = first("price");
    if (!name || (!unit && !pack && !sale) || /^(sub ?)?total\b/.test(norm(name))) { if (r.some((c) => c?.v != null && c.v !== "")) skipped++; continue; }
    const errors = [], warnings = [];
    const num = (cell, what, whole) => {
      const n = toNum(cell?.v);
      if (n == null) return null;
      if (!Number.isFinite(n) || n < 0 || n > 1e6 || (whole && !Number.isInteger(n))) { errors.push(`${what}: «${String(cell.v).slice(0, 20)}» no es válido`); return null; }
      return n;
    };
    const written = first("currency");
    if (written && !currencyOf(written.v)) errors.push(`moneda «${String(written.v).slice(0, 12)}» no reconocida`);
    // la moneda de la fila manda; luego la escrita en la celda (texto o formato), la del título y la elegida
    const curOf = (cell) => (written && currencyOf(written.v)) || cell.cur || (typeof cell.v === "string" && currencyOf(cell.v)) || cell.col.currency || defCurrency;
    const u = num(unit, "costo unitario"), p = num(pack, "costo de paquete"), n = num(first("units"), "unidades por paquete", true);
    let ref = null;
    if (p && !n && !u) errors.push("faltan las unidades por paquete");
    if (p && n) ref = { cost_e4: Math.round(p * E4), units: n, currency: curOf(pack) };
    else if (u || (u === 0 && norm(first("category")?.v).startsWith("servicio"))) ref = { cost_e4: Math.round(u * E4), units: 1, currency: curOf(unit) };
    if (p && n && u && curOf(unit) === curOf(pack) && Math.abs(p / n - u) > Math.max(0.01, u * 0.02)) warnings.push(`el paquete da ${(p / n).toFixed(2)} por unidad, no ${u}: se usa el paquete`);
    if (name.length > 80) errors.push("nombre de más de 80 letras");
    if (seen.has(norm(name))) errors.push("repetido en el archivo");
    seen.add(norm(name));
    out.push({
      row: head + i + 2, name, category: String(first("category")?.v ?? "").trim(), ref, errors, warnings,
      price: num(sale, "precio de venta"), price_currency: (sale && (sale.cur || (typeof sale.v === "string" && currencyOf(sale.v)) || sale.col.currency)) || "PEN",
      stock: num(first("stock"), "stock", true), min: num(first("min"), "stock mínimo", true), plan: num(first("plan"), "ventas por mes", true),
    });
  }
  return { products: out, skipped };
}

// ---------- costos y proyecciones ----------
export const rateOf = (rates, currency) => (currency === "PEN" ? E4 : currency === "USD" ? rates.usd_e4 : rates.eur_e4) || null;
/** Costo de una unidad en céntimos (con decimales), o null si falta el costo o el tipo de cambio. */
export function unitCost(p, rates) {
  if (!p.ref) return p.cost_cents ?? null;
  const rate = rateOf(rates, p.ref.currency);
  return rate ? (p.ref.cost_e4 * rate) / p.ref.units / 1e6 : null;
}
/** Precio para un margen sobre la venta, redondeado hacia arriba a S/ 0.10. */
export const priceFor = (cost, marginPct) => Math.ceil(Math.round((cost / (1 - marginPct / 100)) * 1000) / 1000 / 10) * 10;

/** Un mes de un producto. IGV por pagar = el de la venta menos el de la compra (con factura). */
export function month({ price, cost, units, igv }) {
  const sales = price * units, buys = cost * units, tax = igv === "gravado" ? ((sales - buys) * 18) / 118 : 0;
  return { units, sales, buys, tax, profit: sales - buys - tax };
}
export function project(items, months, growthPct) {
  const add = (a, b) => ({ units: a.units + b.units, sales: a.sales + b.sales, buys: a.buys + b.buys, tax: a.tax + b.tax, profit: a.profit + b.profit });
  const zero = { units: 0, sales: 0, buys: 0, tax: 0, profit: 0 };
  const byMonth = Array.from({ length: months }, (_, m) => items.map((i) => month({ ...i, units: i.units * (1 + growthPct / 100) ** m })).reduce(add, zero));
  return { byMonth, total: byMonth.reduce(add, zero) };
}

// ---------- archivos ----------
async function unzip(buf) {
  const v = new DataView(buf), bytes = new Uint8Array(buf);
  let e = buf.byteLength - 22;
  while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error("El archivo está dañado o no es un Excel .xlsx");
  const files = new Map();
  let p = v.getUint32(e + 16, true);
  for (let n = v.getUint16(e + 10, true); n > 0; n--) {
    const len = v.getUint16(p + 28, true);
    files.set(new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + len)), { method: v.getUint16(p + 10, true), size: v.getUint32(p + 20, true), at: v.getUint32(p + 42, true) });
    p += 46 + len + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  let total = 0;
  return async (name) => {
    const f = files.get(name);
    if (!f) return null;
    const start = f.at + 30 + v.getUint16(f.at + 26, true) + v.getUint16(f.at + 28, true);
    const data = new Blob([bytes.subarray(start, start + f.size)]).stream();
    const reader = (f.method === 8 ? data.pipeThrough(new DecompressionStream("deflate-raw")) : data).getReader();
    const dec = new TextDecoder();
    let text = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if ((total += value.length) > MAX_XML) { reader.cancel(); throw new Error("El Excel es demasiado grande: deja solo la hoja de productos"); }
      text += dec.decode(value, { stream: true });
    }
    const doc = new DOMParser().parseFromString(text + dec.decode(), "application/xml");
    if (doc.getElementsByTagName("parsererror").length) throw new Error("El Excel está dañado: ábrelo y guárdalo de nuevo");
    return doc;
  };
}
const tags = (node, name) => (node ? [...node.getElementsByTagNameNS("*", name)] : []);
const textOf = (node) => tags(node, "t").filter((t) => t.parentNode.localName !== "rPh").map((t) => t.textContent).join("");
/** Moneda de un formato de Excel: [$S/-280A] soles, [$$-409] o "$" dólares. Los formatos 5-8 y 42-44 dependen del equipo: no dicen nada. */
const formatCurrency = (code) => currencyOf([...code.matchAll(/\[\$([^\]-]*)/g)].map((m) => m[1]).join(" ") || code.replace(/\[[^\]]*\]/g, ""));

async function readXlsx(buf) {
  const open = await unzip(buf);
  const book = await open("xl/workbook.xml");
  if (!book) throw new Error("El archivo no es un Excel .xlsx");
  const target = new Map(tags(await open("xl/_rels/workbook.xml.rels"), "Relationship").map((r) => [r.getAttribute("Id"), r.getAttribute("Target")]));
  const shared = tags(await open("xl/sharedStrings.xml"), "si").map(textOf);
  const styles = await open("xl/styles.xml");
  const formats = new Map(tags(styles, "numFmt").map((f) => [f.getAttribute("numFmtId"), formatCurrency(f.getAttribute("formatCode") || "")]));
  const styleCur = tags(tags(styles, "cellXfs")[0], "xf").map((x) => formats.get(x.getAttribute("numFmtId")) || null);
  const sheets = [];
  for (const s of tags(book, "sheet")) {
    if ((s.getAttribute("state") || "visible") !== "visible") continue;
    const t = target.get(s.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id") || s.getAttribute("r:id"));
    const doc = t && await open(t.startsWith("/") ? t.slice(1) : `xl/${t}`);
    if (!doc) continue;
    const rows = [];
    for (const row of tags(doc, "row")) {
      const at = (+row.getAttribute("r") || rows.length + 1) - 1;
      if (at >= MAX_ROWS) break;
      while (rows.length <= at) rows.push([]);
      let col = -1;
      for (const c of tags(row, "c")) {
        const ref = /^[A-Z]+/.exec(c.getAttribute("r") || "")?.[0];
        col = ref ? [...ref].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1 : col + 1;
        if (col >= MAX_COLS) break;
        const type = c.getAttribute("t") || "n", raw = tags(c, "v")[0]?.textContent;
        const v = type === "inlineStr" ? textOf(c) : raw == null || type === "e" ? null : type === "s" ? shared[+raw] ?? "" : type === "n" ? Number(raw) : raw;
        rows[at][col] = { v: typeof v === "string" ? v.trim() : v, cur: type === "n" ? styleCur[+(c.getAttribute("s") || 0)] : null };
      }
    }
    if (rows.some((r) => r.length)) sheets.push({ name: s.getAttribute("name"), rows: rows.map((r) => Array.from(r)) });
  }
  return sheets;
}

export function parseCsv(text) {
  const line = text.slice(0, text.search(/\r?\n|$/)), sep = [";", "\t", ","].sort((a, b) => line.split(b).length - line.split(a).length)[0];
  const rows = [[]];
  let cur = "", quoted = false;
  const cell = () => { rows.at(-1).push({ v: cur.trim() }); cur = ""; };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) { if (ch !== '"') cur += ch; else if (text[i + 1] === '"') { cur += '"'; i++; } else quoted = false; }
    else if (ch === '"' && !cur) quoted = true;
    else if (ch === sep) cell();
    else if (ch === "\n") { cell(); rows.push([]); }
    else if (ch !== "\r") cur += ch;
  }
  cell();
  return rows.slice(0, MAX_ROWS);
}

/** Archivo → [{name, rows}]. No sale del navegador. */
export async function readFile(file) {
  if (file.size > MAX_FILE) throw new Error("El archivo pasa de 5 MB: deja solo la hoja de productos");
  const buf = await file.arrayBuffer(), sig = new Uint8Array(buf.slice(0, 4));
  if (sig[0] === 0xd0 && sig[1] === 0xcf) throw new Error("Es un Excel antiguo (.xls) o con contraseña: guárdalo como .xlsx sin contraseña");
  let sheets;
  if (sig[0] === 0x50 && sig[1] === 0x4b) sheets = await readXlsx(buf);
  else {
    let text;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(buf); } catch { text = new TextDecoder("windows-1252").decode(buf); }
    if (text.includes("\0")) throw new Error("Usa un archivo .xlsx o .csv");
    sheets = [{ name: file.name, rows: parseCsv(text) }];
  }
  if (!sheets.some((s) => s.rows.some((r) => r.some((c) => c?.v)))) throw new Error("El archivo está vacío");
  return sheets;
}
