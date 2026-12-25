// Listino: costi d'acquisto (unità o confezione, in soles, dollari o euro), prezzi di vendita e volumi previsti.
// Il costo di listino (ref_*) serve per margini e proiezioni; il costo medio pagato (cost_cents) resta quello degli acquisti.
// Il file Excel si legge nel browser (public/static/hoja.js): qui arrivano righe già controllate dall'amministratore.

import { type Ctx, requireRole } from "./ctx";
import { E4, unitCostCents } from "./logic";
import { moveStock } from "./stock";
import { type Db, HttpError, arr, audit, bad, clean, conflict, datePe, int, notFound, obj, optInt, setSetting, settingInt, soles, str, todayPe } from "./util";
import { type Table, toXlsx } from "./xlsx";

const CURRENCIES = ["PEN", "USD", "EUR"];
const MAX_ITEMS = 1000;
export type Ref = { cost_e4: number; units: number; currency: string };
export type Rates = { usd_e4: number | null; eur_e4: number | null };

export const rates = (db: Db): Rates => ({ usd_e4: settingInt(db, "tc_usd_e4", 0) || null, eur_e4: settingInt(db, "tc_eur_e4", 0) || null });
const rateOf = (r: Rates, currency: string) => (currency === "PEN" ? E4 : currency === "USD" ? r.usd_e4 : r.eur_e4);

/** Salva solo i cambi indicati: assente o null = resta quello di prima. */
function saveRates(db: Db, userId: number, v: unknown) {
  const b = obj(v), cur = rates(db), out: string[] = [];
  for (const [k, name] of [["usd_e4", "US$"], ["eur_e4", "€"]] as const) {
    const n = optInt(b[k]);
    if (n == null || n === cur[k]) continue;
    if (n < 0.5 * E4 || n > 20 * E4) throw bad(`Tipo de cambio ${name} no válido`);
    setSetting(db, `tc_${k}`, String(n));
    out.push(`${name} ${n / E4}`);
  }
  if (out.length) audit(db, userId, "tipo_cambio", null, out.join(" · "));
}

export function setRates(c: Ctx) {
  requireRole(c.user, "admin");
  return c.tx(() => { saveRates(c.db, c.user.id, c.body); return rates(c.db); });
}

/** Cambio di mercato del giorno, solo su richiesta e senza salvarlo: lo conferma l'amministratore. Non è quello ufficiale SUNAT.
 *  La fonte (gratuita, si aggiorna una volta al giorno, chiede di essere citata) riceve solo la richiesta, nessun dato dell'hotel. */
let online: { at: number; data: { usd_e4: number; eur_e4: number; date: string } } | null = null;
export async function onlineRates(c: Ctx) {
  requireRole(c.user, "admin");
  if (online && Date.now() - online.at < 3600_000) return online.data;
  const fail = () => new HttpError(502, "No se pudo consultar el tipo de cambio: escríbelo a mano");
  let d: { result?: string; time_last_update_unix?: number; rates?: Record<string, number> };
  try {
    const r = await fetch("https://open.er-api.com/v6/latest/USD", { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw fail();
    d = await r.json() as typeof d;
  } catch { throw fail(); }
  const pen = Number(d.rates?.PEN), eur = Number(d.rates?.EUR), at = Number(d.time_last_update_unix) * 1000;
  // un valore assurdo non deve finire nei costi
  if (d.result !== "success" || !(pen > 1 && pen < 10) || !(eur > 0.4 && eur < 2) || !(at > 0)) throw fail();
  online = { at: Date.now(), data: { usd_e4: Math.round(pen * E4), eur_e4: Math.round((pen / eur) * E4), date: datePe(at) } };
  return online.data;
}

export function parseRef(v: unknown): Ref | null {
  if (v == null) return null;
  const o = obj(v);
  const r = { cost_e4: int(o.cost_e4, "Costo no válido"), units: int(o.units, "Unidades por paquete no válidas"), currency: str(o.currency, "Moneda no válida") };
  if (r.cost_e4 < 0 || r.cost_e4 > 1_000_000 * E4) throw bad("Costo no válido");
  if (r.units < 1 || r.units > 100_000) throw bad("Unidades por paquete no válidas");
  if (!CURRENCIES.includes(r.currency)) throw bad("Moneda no válida (soles, dólares o euros)");
  return r;
}

export function saveRef(db: Db, productId: number, r: Ref | null) {
  db.run("UPDATE products SET ref_cost_e4=?,ref_units=?,ref_currency=? WHERE id=?", r?.cost_e4, r?.units, r?.currency, productId);
}

const price = (v: unknown) => {
  const n = optInt(v);
  if (n != null && (n < 0 || n > 100_000_000)) throw bad("Precio no válido");
  return n;
};
const quantity = (v: unknown, what: string) => {
  const n = optInt(v);
  if (n != null && (n < 0 || n > 1_000_000)) throw bad(`${what}: cantidad no válida`);
  return n;
};
/** "Agua  625 ML" e "agua 625 ml" sono lo stesso prodotto. Stessa regola in hoja.js. */
const norm = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Tutto o niente. Con id aggiorna solo i campi presenti; senza id crea. La scorta vale solo per i prodotti nuovi. */
export function importProducts(c: Ctx) {
  requireRole(c.user, "admin");
  const items = arr(c.body.items).map((v) => {
    const o = obj(v);
    const it = {
      id: optInt(o.id), name: str(o.name).trim(), category: clean(o.category)?.toLowerCase() ?? null, ref: parseRef(o.ref), price: price(o.price_cents),
      min: quantity(o.min_stock, "Stock mínimo"), stock: quantity(o.stock, "Stock"), plan: quantity(o.plan_units, "Ventas por mes"),
    };
    if (!it.name || it.name.length > 80 || (it.category && it.category.length > 30)) throw bad(`Nombre o categoría no válidos: ${it.name.slice(0, 80)}`);
    return it;
  });
  if (!items.length || items.length > MAX_ITEMS) throw bad(`Importa de 1 a ${MAX_ITEMS} productos por vez`);
  return c.tx(() => {
    const { db } = c;
    saveRates(db, c.user.id, c.body.rates);
    const tc = rates(db);
    const names = new Set(db.all<{ name: string }>("SELECT name FROM products").map((p) => norm(p.name)));
    const seen = new Set<number>();
    const changes: string[] = [];
    let created = 0;
    for (const it of items) {
      const rate = it.ref ? rateOf(tc, it.ref.currency) : null;
      if (it.ref && !rate) throw bad(`Falta el tipo de cambio para ${it.name}`);
      let id = it.id;
      if (id != null) {
        const cur = db.one<{ price_cents: number }>("SELECT price_cents FROM products WHERE id=?", id);
        if (!cur) throw notFound(`Producto no encontrado: ${it.name}`);
        if (seen.has(id)) throw bad(`Producto repetido: ${it.name}`);
        if (it.price != null && it.price !== cur.price_cents) changes.push(`${it.name} ${soles(cur.price_cents)} → ${soles(it.price)}`);
        db.run("UPDATE products SET category=COALESCE(?,category),price_cents=COALESCE(?,price_cents),min_stock=COALESCE(?,min_stock),plan_units=COALESCE(?,plan_units) WHERE id=?",
          it.category, it.price, it.min, it.plan, id);
      } else {
        if (names.has(norm(it.name))) throw conflict(`${it.name} ya existe: vuelve a cargar el archivo`);
        names.add(norm(it.name));
        const amenity = it.category === "insumo";
        if (it.price == null && !amenity) throw bad(`Falta el precio de venta de ${it.name}`);
        id = db.insert("INSERT INTO products(name,category,price_cents,stock,min_stock,igv,amenity,plan_units) VALUES(?,?,?,?,?,'gravado',?,?)",
          it.name, it.category ?? "otros", it.price ?? 0, it.category === "servicio" ? null : 0, it.min ?? 0, amenity, it.plan);
        if (it.stock) moveStock(db, c.user.id, id, it.stock, "inicial", { note: "importado de Excel" });
        created++;
      }
      seen.add(id);
      if (it.ref) {
        saveRef(db, id, it.ref);
        // senza acquisti registrati il listino è la miglior stima per valutare la scorta
        db.run("UPDATE products SET cost_cents=COALESCE(cost_cents,?) WHERE id=?", Math.round(unitCostCents(it.ref.cost_e4, it.ref.units, rate!)), id);
      }
    }
    const updated = items.length - created;
    audit(db, c.user.id, "importacion", null, `${created} nuevos · ${updated} actualizados${changes.length ? ` · precios: ${changes.join(", ")}` : ""}`);
    return { created, updated };
  });
}

/** Prezzi e volumi mensili decisi nelle proiezioni. plan_units null = torna alle vendite reali. */
export function savePlan(c: Ctx) {
  requireRole(c.user, "admin");
  const items = arr(c.body.items).map((v) => {
    const o = obj(v);
    return { id: int(o.id), price: price(o.price_cents), plan: quantity(o.plan_units, "Ventas por mes") };
  });
  if (!items.length || items.length > MAX_ITEMS) throw bad("No hay cambios que guardar");
  return c.tx(() => {
    const { db } = c;
    const changes: string[] = [];
    for (const it of items) {
      const cur = db.one<{ name: string; price_cents: number }>("SELECT name,price_cents FROM products WHERE id=?", it.id);
      if (!cur) throw notFound("Producto no encontrado");
      if (it.price == null) throw bad(`Falta el precio de ${cur.name}`);
      if (it.price !== cur.price_cents) changes.push(`${cur.name} ${soles(cur.price_cents)} → ${soles(it.price)}`);
      db.run("UPDATE products SET price_cents=?,plan_units=? WHERE id=?", it.price, it.plan, it.id);
    }
    audit(db, c.user.id, "precios", null, changes.join(", ") || "ventas previstas");
    return { ok: true };
  });
}

/** I prodotti nello stesso formato che l'importazione riconosce: si scarica, si modifica, si ricarica. */
export function exportProducts(c: Ctx) {
  requireRole(c.user, "admin");
  type P = { name: string; category: string; price_cents: number; cost_cents: number | null; min_stock: number; plan_units: number | null; ref_cost_e4: number | null; ref_units: number; ref_currency: string };
  const t: Table = {
    name: "Productos",
    columns: [
      { key: "name", label: "Producto", width: 32 }, { key: "category", label: "Categoría" }, { key: "currency", label: "Moneda" },
      { key: "unit", label: "Costo unitario", type: "num" }, { key: "pack", label: "Costo de paquete", type: "num" }, { key: "units", label: "Unidades por paquete", type: "int" },
      { key: "price", label: "Precio de venta (S/)", type: "num" }, { key: "stock", label: "Stock inicial (solo nuevos)", type: "int" },
      { key: "min", label: "Stock mínimo", type: "int" }, { key: "plan", label: "Ventas por mes", type: "int" },
    ],
    rows: c.db.all<P>("SELECT name,category,price_cents,cost_cents,min_stock,plan_units,ref_cost_e4,ref_units,ref_currency FROM products WHERE active=1 ORDER BY category,name").map((p) => {
      const cost = p.ref_cost_e4 != null ? p.ref_cost_e4 / E4 : p.cost_cents != null ? p.cost_cents / 100 : null;
      const pack = p.ref_cost_e4 != null && p.ref_units > 1;
      return {
        name: p.name, category: p.category, currency: p.ref_currency ?? "PEN", unit: pack ? null : cost, pack: pack ? cost : null, units: pack ? p.ref_units : null,
        price: p.price_cents / 100, min: p.min_stock, plan: p.plan_units,
      };
    }),
  };
  return new Response(new Uint8Array(toXlsx([t])), { headers: {
    "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "content-disposition": `attachment; filename="llave-productos-${todayPe()}.xlsx"`,
  } });
}
