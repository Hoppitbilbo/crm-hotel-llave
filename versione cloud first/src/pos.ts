// Prodotti, scorte e vendita diretta. Niente frigobar: tutto passa dalla cassa.

import { currentShift, validMethod } from "./cash";
import { type Ctx, requireRole } from "./ctx";
import { externalRef, recordPayment } from "./billing";
import { Line, customer } from "./sunat";
import { arr, audit, bad, bool, conflict, int, nowS, obj, optInt, soles, str } from "./util";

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
  const category = str(b.category);
  const price = int(b.price_cents);
  const stock = optInt(b.stock);
  const minStock = int(b.min_stock);
  const igv = str(b.igv);
  const amenity = bool(b.amenity) ? 1 : 0;
  const active = bool(b.active, true) ? 1 : 0;
  if (!name || price < 0 || !["gravado", "exonerado"].includes(igv)) throw bad("Datos del producto no válidos");
  return c.tx(() => {
    const { db } = c;
    let pid: number;
    if (id != null) {
      db.run("UPDATE products SET name=?,category=?,price_cents=?,min_stock=?,igv=?,amenity=?,active=? WHERE id=?",
        name, category, price, minStock, igv, amenity, active, id);
      pid = id;
    } else {
      pid = db.insert("INSERT INTO products(name,category,price_cents,stock,min_stock,igv,amenity,active) VALUES(?,?,?,?,?,?,?,?)",
        name, category, price, stock, minStock, igv, amenity, active);
    }
    audit(db, c.user.id, "producto", null, `${name} · ${soles(price)}`);
    return { id: pid };
  });
}

/** Carico per acquisto (+) o perdita (−). Sempre con motivo e in audit. */
export function adjustStock(c: Ctx) {
  requireRole(c.user, "admin");
  const delta = int(c.body.delta);
  const reason = str(c.body.reason).trim();
  if (delta === 0 || reason.length < 3) throw bad("Indica cantidad y motivo");
  return c.tx(() => {
    const { db } = c;
    const id = c.params[0];
    const p = db.one<{ name: string; stock: number | null }>("SELECT name,stock FROM products WHERE id=?", id);
    if (!p) throw bad("Producto no encontrado");
    if (p.stock == null) throw bad("Este producto no controla stock");
    if (p.stock + delta < 0) throw conflict("El stock no puede quedar negativo");
    db.run("UPDATE products SET stock=stock+? WHERE id=?", delta, id);
    audit(db, c.user.id, "stock", null, `${p.name} ${delta > 0 ? "+" : ""}${delta} · ${reason}`);
    return { stock: p.stock + delta };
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
      const p = db.one<{ name: string; price_cents: number; stock: number | null; igv: string }>(
        "SELECT name,price_cents,stock,igv FROM products WHERE id=? AND active=1 AND amenity=0", it.product_id);
      if (!p) throw bad("Producto no disponible");
      if (p.stock != null) {
        if (p.stock < it.qty) throw conflict(`Solo quedan ${p.stock} de ${p.name}`);
        db.run("UPDATE products SET stock=stock-? WHERE id=?", it.qty, it.product_id);
      }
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
