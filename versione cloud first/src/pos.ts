// Prodotti e vendita diretta (le scorte: stock.ts). Niente frigobar: tutto passa dalla cassa.

import { currentShift, validMethod } from "./cash";
import { type Ctx, requireRole } from "./ctx";
import { externalRef, recordPayment } from "./billing";
import { parseRef, saveRef } from "./catalog";
import { moveStock } from "./stock";
import { Line, customer } from "./sunat";
import { arr, audit, bad, bool, clean, conflict, int, notFound, nowS, obj, optInt, soles, str } from "./util";

type Product = {
  id: number; name: string; category: string; price_cents: number; stock: number | null;
  min_stock: number; igv: string; amenity: number; active: number;
};

export function list(c: Ctx) {
  requireRole(c.user, "admin", "recepcion", "limpieza");
  const products = c.db.all<Product>(
    "SELECT id,name,category,price_cents,stock,min_stock,igv,amenity,active FROM products ORDER BY category,name",
  ).map((p) => ({ ...p, amenity: p.amenity === 1, active: p.active === 1 }));
  return { products };
}

export function upsert(c: Ctx) {
  requireRole(c.user, "admin");
  const b = c.body;
  const id = optInt(b.id);
  const name = str(b.name).trim();
  const category = clean(b.category)?.toLowerCase();
  const price = int(b.price_cents);
  const stock = optInt(b.stock);
  const minStock = int(b.min_stock);
  const igv = str(b.igv);
  const amenity = bool(b.amenity) ? 1 : 0;
  const active = bool(b.active, true) ? 1 : 0;
  const ref = parseRef(b.ref); // costo di listino: assente = non cambia, null = lo toglie
  // assente = non cambia; true = controlla la scorta; false = servizio
  const tracked = b.tracked == null ? null : bool(b.tracked);
  if (!category || category.length > 30 || name.length > 80 || minStock < 0 || (stock != null && stock < 0)) throw bad("Datos del producto no válidos");
  if (!name || price < 0 || !["gravado", "exonerado"].includes(igv)) throw bad("Datos del producto no válidos");
  return c.tx(() => {
    const { db } = c;
    let pid: number;
    if (id != null) {
      const cur = db.one<{ stock: number | null }>("SELECT stock FROM products WHERE id=?", id);
      if (!cur) throw notFound("Producto no encontrado");
      if (tracked === false && (cur.stock ?? 0) > 0) throw conflict(`Quedan ${cur.stock}: regístralas como salida antes de quitar el control de stock`);
      if (tracked != null && tracked !== (cur.stock != null)) db.run("UPDATE products SET stock=? WHERE id=?", tracked ? 0 : null, id);
      db.run("UPDATE products SET name=?,category=?,price_cents=?,min_stock=?,igv=?,amenity=?,active=? WHERE id=?",
        name, category, price, minStock, igv, amenity, active, id);
      pid = id;
    } else {
      pid = db.insert("INSERT INTO products(name,category,price_cents,stock,min_stock,igv,amenity,active) VALUES(?,?,?,?,?,?,?,?)",
        name, category, price, stock == null && !tracked ? null : 0, minStock, igv, amenity, active);
      if (stock) moveStock(db, c.user.id, pid, stock, "inicial");
    }
    if (b.ref !== undefined) saveRef(db, pid, ref);
    audit(db, c.user.id, "producto", null, `${name} · ${soles(price)}`);
    return { id: pid };
  });
}

export function directSale(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const items = arr(c.body.items).map((x) => { const o = obj(x); return { product_id: int(o.product_id), qty: int(o.qty) }; });
  const cust = customer(c.body.receipt);
  const extRef = externalRef(c.body.external_ref);
  if (!items.length) throw bad("El carrito está vacío");
  return c.tx(() => {
    const { db } = c;
    const shift = currentShift(db);
    if (shift == null) throw bad("Abre la caja antes de cobrar");
    const method = validMethod(c.body.method);
    const lines: Line[] = [];
    const rows: [number, number, number][] = [];
    for (const it of items) {
      if (it.qty < 1 || it.qty > 100) throw bad("Cantidad no válida");
      const p = db.one<{ name: string; price_cents: number; igv: string }>(
        "SELECT name,price_cents,igv FROM products WHERE id=? AND active=1 AND amenity=0", it.product_id);
      if (!p) throw bad("Producto no disponible");
      moveStock(db, c.user.id, it.product_id, -it.qty, "venta", { note: "venta directa" });
      lines.push(Line(p.name, it.qty, p.price_cents, p.igv));
      rows.push([it.product_id, it.qty, p.price_cents]);
    }
    const pay = recordPayment(db, c.features, {
      userId: c.user.id, shift, method, lines, stayId: null, customer: cust, externalRef: extRef,
    });
    for (const [pid, qty, price] of rows) {
      db.run("INSERT INTO sales(product_id,qty,unit_cents,mode,receipt_id,created_at,user_id) VALUES(?,?,?,'directa',?,?,?)",
        pid, qty, price, pay.receiptId, nowS(), c.user.id);
    }
    audit(db, c.user.id, "venta_directa", null, `${lines.length} ítems · ${soles(pay.total)}`);
    return { receipt: pay.receipt };
  });
}
