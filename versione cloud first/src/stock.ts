// Almacén: ogni cambio di scorta passa da moveStock() e lascia una riga in stock_moves (vendita, uso interno,
// acquisto, perdita, conteggio). La somma dei movimenti di un prodotto è sempre la sua scorta.
// Un acquisto crea il suo gasto "insumos" nella stessa transazione. Costi e margini: solo amministrazione.

import { rates } from "./catalog";
import { type Ctx, requireRole } from "./ctx";
import { averageCost, remainingLots, reorderQty } from "./logic";
import { type Db, DAY, addDays, arr, audit, bad, bool, clean, conflict, int, isDate, notFound, nowS, obj, optInt, soles, str, todayPe, ts } from "./util";

export type MoveKind = "inicial" | "venta" | "interno" | "compra" | "compra_anulada" | "merma" | "ajuste" | "conteo";
type MoveExtra = { note?: string | null; purchaseId?: number; costCents?: number; expiresOn?: string | null };
const EXPIRY_WARN_DAYS = 30;

/** Unico punto che cambia products.stock. Dentro una transazione. I servizi (stock null) non hanno scorta: non fa nulla. */
export function moveStock(db: Db, userId: number, productId: number, delta: number, kind: MoveKind, x: MoveExtra = {}, at = nowS()) {
  const p = db.one<{ name: string; stock: number | null }>("SELECT name,stock FROM products WHERE id=?", productId);
  if (!p) throw notFound("Producto no encontrado");
  if (p.stock == null || delta === 0) return;
  if (p.stock + delta < 0) throw conflict(`Solo quedan ${p.stock} de ${p.name}`);
  db.run("UPDATE products SET stock=stock+? WHERE id=?", delta, productId);
  db.run("INSERT INTO stock_moves(product_id,delta,kind,note,purchase_id,cost_cents,expires_on,at,user_id) VALUES(?,?,?,?,?,?,?,?,?)",
    productId, delta, kind, x.note, x.purchaseId, x.costCents, x.expiresOn, at, userId);
}

type Row = {
  id: number; name: string; category: string; price_cents: number; stock: number | null; min_stock: number; igv: string;
  amenity: number; active: number; cost_cents: number | null; plan_units: number | null;
  ref_cost_e4: number | null; ref_units: number; ref_currency: string; sold_30: number; internal_30: number;
};

/** Lotti con scadenza ancora in magazzino, supponendo che esca prima il più vecchio. */
function lotsLeft(db: Db) {
  const byProduct = new Map<number, { qty: number; expires_on: string | null }[]>();
  for (const m of db.all<{ product_id: number; qty: number; expires_on: string | null }>(
    `SELECT m.product_id, m.delta AS qty, m.expires_on FROM stock_moves m JOIN purchases p ON p.id=m.purchase_id
     WHERE m.kind='compra' AND p.cancelled=0 ORDER BY p.day DESC, m.id DESC`)) {
    byProduct.set(m.product_id, [...(byProduct.get(m.product_id) ?? []), m]);
  }
  return (id: number, stock: number | null) => remainingLots(stock ?? 0, byProduct.get(id) ?? [])
    .filter((l): l is { qty: number; expires_on: string } => l.expires_on != null)
    .sort((a, b) => a.expires_on.localeCompare(b.expires_on));
}

export function warehouse(c: Ctx) {
  requireRole(c.user, "admin");
  const { db } = c;
  const since = ts(Date.now() - 30 * DAY);
  const soon = addDays(todayPe(), EXPIRY_WARN_DAYS);
  const lots = lotsLeft(db);
  const products = db.all<Row>(
    `SELECT p.id,p.name,p.category,p.price_cents,p.stock,p.min_stock,p.igv,p.amenity,p.active,p.cost_cents,p.plan_units,p.ref_cost_e4,p.ref_units,p.ref_currency,
       COALESCE(SUM(CASE WHEN s.mode<>'interno' THEN s.qty END),0) AS sold_30, COALESCE(SUM(CASE WHEN s.mode='interno' THEN s.qty END),0) AS internal_30
     FROM products p LEFT JOIN sales s ON s.product_id=p.id AND s.created_at>=? GROUP BY p.id ORDER BY p.active DESC, p.category, p.name`, since,
  ).map(({ ref_cost_e4, ref_units, ref_currency, ...p }) => ({
    ...p, ref: ref_cost_e4 == null ? null : { cost_e4: ref_cost_e4, units: ref_units, currency: ref_currency }, amenity: p.amenity === 1, active: p.active === 1,
    reorder: p.active === 1 && p.stock != null ? reorderQty(p.stock, p.min_stock, p.sold_30 + p.internal_30) : 0,
    lots: lots(p.id, p.stock).map((l) => ({ ...l, soon: l.expires_on <= soon })),
  }));
  return {
    products, today: todayPe(), rates: rates(db),
    value_cents: products.reduce((s, p) => s + (p.stock ?? 0) * (p.cost_cents ?? 0), 0),
    // costo di allora non registrato: si valuta al costo medio attuale
    loss_30_cents: db.val<number>(
      `SELECT COALESCE(SUM(-m.delta*COALESCE(p.cost_cents,0)),0) FROM stock_moves m JOIN products p ON p.id=m.product_id
       WHERE m.kind IN ('merma','conteo') AND m.at>=?`, since),
    purchases: db.all(
      `SELECT p.id,p.day,p.supplier,p.total_cents,p.invoice,p.cancelled,u.name AS by,
         (SELECT GROUP_CONCAT(m.delta || ' × ' || pr.name, ', ') FROM stock_moves m JOIN products pr ON pr.id=m.product_id WHERE m.purchase_id=p.id AND m.kind='compra') AS detail
       FROM purchases p JOIN users u ON u.id=p.user_id ORDER BY p.day DESC, p.id DESC LIMIT 30`),
  };
}

export function moves(c: Ctx) {
  requireRole(c.user, "admin");
  const p = c.db.one<{ name: string }>("SELECT name FROM products WHERE id=?", c.params[0]);
  if (!p) throw notFound("Producto no encontrado");
  return {
    name: p.name,
    // il saldo si calcola su tutta la storia, poi si mostrano gli ultimi 100
    moves: c.db.all(
      `SELECT * FROM (SELECT m.id,m.at,m.delta,m.kind,m.note,u.name AS by, SUM(m.delta) OVER (ORDER BY m.id) AS balance
         FROM stock_moves m JOIN users u ON u.id=m.user_id WHERE m.product_id=?) ORDER BY id DESC LIMIT 100`, c.params[0]),
  };
}

/** Acquisto: una o più righe con quantità in unità e costo totale della riga. */
export function buy(c: Ctx) {
  requireRole(c.user, "admin");
  const day = c.body.day ?? todayPe();
  const supplier = clean(c.body.supplier);
  const invoice = bool(c.body.invoice);
  if (!isDate(day) || day > todayPe()) throw bad("Fecha no válida");
  if (supplier && supplier.length > 80) throw bad("Proveedor: máximo 80 caracteres");
  const items = arr(c.body.items).map((v) => {
    const o = obj(v);
    const it = { id: int(o.product_id, "Elige el producto"), qty: int(o.qty, "Cantidad no válida"), cost: int(o.cost_cents, "Costo no válido"), expires: clean(o.expires_on) };
    if (it.qty < 1 || it.qty > 100_000) throw bad("Cantidad no válida");
    if (it.cost < 0 || it.cost > 100_000_000) throw bad("Costo no válido");
    if (it.expires && (!isDate(it.expires) || it.expires <= day)) throw bad("El vencimiento debe ser posterior a la compra");
    return it;
  });
  if (!items.length || items.length > 50) throw bad("Agrega de 1 a 50 productos");
  const total = items.reduce((s, i) => s + i.cost, 0);
  if (total > 100_000_000) throw bad("Monto no válido");
  return c.tx(() => {
    const { db } = c;
    const expense = total > 0 ? db.insert(
      "INSERT INTO expenses(day,category,description,amount_cents,invoice,created_at,user_id) VALUES(?,'insumos',?,?,?,?,?)",
      day, `Compra de almacén${supplier ? ` · ${supplier}` : ""}`, total, invoice, nowS(), c.user.id) : null;
    const pid = db.insert("INSERT INTO purchases(day,supplier,invoice,total_cents,expense_id,created_at,user_id) VALUES(?,?,?,?,?,?,?)",
      day, supplier, invoice, total, expense, nowS(), c.user.id);
    for (const it of items) {
      const p = db.one<{ name: string; stock: number | null; cost_cents: number | null }>("SELECT name,stock,cost_cents FROM products WHERE id=? AND active=1", it.id);
      if (!p) throw notFound("Producto no encontrado o inactivo");
      if (p.stock == null) throw bad(`${p.name} es un servicio: no lleva stock`);
      db.run("UPDATE products SET cost_cents=? WHERE id=?", averageCost(p.stock, p.cost_cents, it.qty, it.cost), it.id);
      moveStock(db, c.user.id, it.id, it.qty, "compra", { note: supplier, purchaseId: pid, costCents: it.cost, expiresOn: it.expires });
    }
    audit(db, c.user.id, "compra", null, `${supplier ?? "sin proveedor"} · ${items.length} productos · ${soles(total)}`);
    return { id: pid };
  });
}

/** Annulla un acquisto sbagliato: toglie la merce e il gasto. Resta visibile come annullato. */
export function cancelPurchase(c: Ctx) {
  requireRole(c.user, "admin");
  return c.tx(() => {
    const { db } = c;
    const p = db.one<{ id: number; cancelled: number; expense_id: number | null; total_cents: number; supplier: string | null }>("SELECT * FROM purchases WHERE id=?", c.params[0]);
    if (!p) throw notFound("Compra no encontrada");
    if (p.cancelled) throw conflict("Esta compra ya está anulada");
    for (const m of db.all<{ product_id: number; delta: number; cost_cents: number }>(
      "SELECT product_id,delta,cost_cents FROM stock_moves WHERE purchase_id=? AND kind='compra'", p.id)) {
      const cur = db.one<{ stock: number | null; cost_cents: number | null }>("SELECT stock,cost_cents FROM products WHERE id=?", m.product_id)!;
      moveStock(db, c.user.id, m.product_id, -m.delta, "compra_anulada", { purchaseId: p.id });
      if (cur.stock != null && cur.stock > m.delta) {
        db.run("UPDATE products SET cost_cents=? WHERE id=?", averageCost(cur.stock, cur.cost_cents, -m.delta, -m.cost_cents), m.product_id);
      }
    }
    db.run("UPDATE purchases SET cancelled=1, expense_id=NULL WHERE id=?", p.id);
    if (p.expense_id != null) db.run("DELETE FROM expenses WHERE id=?", p.expense_id);
    audit(db, c.user.id, "compra_anulada", null, `${p.supplier ?? "sin proveedor"} · ${soles(p.total_cents)}`);
    return { ok: true };
  });
}

/** Inventario fisico. seen = scorta mostrata quando si è contato: si applica la differenza, così una vendita
 *  fatta mentre si contava non si perde. */
export function count(c: Ctx) {
  requireRole(c.user, "admin");
  const items = arr(c.body.items).map((v) => {
    const o = obj(v);
    return { id: int(o.product_id), seen: int(o.seen), counted: int(o.counted, "Cantidad contada no válida") };
  });
  if (!items.length) throw bad("Escribe al menos una cantidad contada");
  if (items.some((i) => i.counted < 0 || i.counted > 1_000_000)) throw bad("Cantidad contada no válida");
  return c.tx(() => {
    const { db } = c;
    const diffs: string[] = [];
    for (const it of items) {
      const p = db.one<{ name: string; stock: number | null }>("SELECT name,stock FROM products WHERE id=?", it.id);
      if (!p || p.stock == null) throw bad("Producto sin control de stock");
      const delta = it.counted - it.seen;
      if (delta === 0) continue;
      moveStock(db, c.user.id, it.id, delta, "conteo", { note: `contado ${it.counted}, esperado ${it.seen}` });
      diffs.push(`${p.name} ${delta > 0 ? "+" : ""}${delta}`);
    }
    audit(db, c.user.id, "inventario", null, `${items.length} productos · ${diffs.join(", ") || "sin diferencias"}`);
    return { counted: items.length, differences: diffs.length };
  });
}

/** Rettifica (+) o perdita (−) di un prodotto, sempre con motivo. Gli acquisti passano da buy(). */
export function adjust(c: Ctx) {
  requireRole(c.user, "admin");
  const delta = int(c.body.delta, "Cantidad no válida");
  const reason = str(c.body.reason).trim();
  if (delta === 0 || reason.length < 3 || reason.length > 160) throw bad("Indica cantidad y motivo");
  return c.tx(() => {
    const { db } = c;
    const id = c.params[0];
    const p = db.one<{ name: string; stock: number | null }>("SELECT name,stock FROM products WHERE id=?", id);
    if (!p) throw notFound("Producto no encontrado");
    if (p.stock == null) throw bad("Este producto no controla stock");
    moveStock(db, c.user.id, id, delta, delta > 0 ? "ajuste" : "merma", { note: reason });
    audit(db, c.user.id, "stock", null, `${p.name} ${delta > 0 ? "+" : ""}${delta} · ${reason}`);
    return { stock: p.stock + delta };
  });
}

export function expiryAlerts(db: Db): { level: string; text: string }[] {
  const today = todayPe(), soon = addDays(today, EXPIRY_WARN_DAYS), lots = lotsLeft(db);
  return db.all<{ id: number; name: string; stock: number }>("SELECT id,name,stock FROM products WHERE active=1 AND stock>0 ORDER BY name").flatMap((p) => {
    const l = lots(p.id, p.stock)[0];
    if (!l || l.expires_on > soon) return [];
    const over = l.expires_on < today;
    return [{ level: over ? "alta" : "media", text: `${p.name}: ${l.qty} ${over ? "vencieron" : "vencen"} el ${l.expires_on}` }];
  });
}
