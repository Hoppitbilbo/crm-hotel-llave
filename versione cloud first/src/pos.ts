// Prodotti, scorte e vendita diretta. Niente frigobar: tutto passa dalla cassa.

import { productPerformance } from "./analytics/metrics.ts";
import { calendarRange } from "./analytics/range.ts";
import { externalRef, recordPayment } from "./billing.ts";
import { requireOpenShift, validMethod } from "./cash.ts";
import { type Ctx, requireRole } from "./ctx.ts";
import { bad, conflict } from "./errors.ts";
import { arr, bool, clean, int, obj, optInt, str } from "./input.ts";
import { soles } from "./logic.ts";
import { parseOffer, saveOffers } from "./providers.ts";
import { type Db, audit } from "./sql.ts";
import { customer, makeLine } from "./sunat.ts";
import { nowS } from "./time.ts";

const MAX_QTY = 100;

type Product = {
  id: number; name: string; category: string; price_cents: number; stock: number | null;
  min_stock: number; igv: string; amenity: number; active: number;
  /** cosa comprende (cene, combo): lo legge chi vende e chi porta */
  details: string | null;
  /** si porta in stanza: venderlo apre un pedido */
  room_service: number;
};

export function list(c: Ctx) {
  requireRole(c.user, "admin", "recepcion", "limpieza");
  const products = c.db.all<Product>(
    "SELECT id,name,category,price_cents,stock,min_stock,igv,amenity,active,details,room_service FROM products ORDER BY category,name",
  ).map((p) => ({ ...p, amenity: p.amenity === 1, active: p.active === 1, room_service: p.room_service === 1 }));
  return { products };
}

export function upsert(c: Ctx) {
  requireRole(c.user, "admin");
  const { body } = c;
  const id = optInt(body.id);
  const name = str(body.name).trim();
  const category = str(body.category);
  const price = int(body.price_cents);
  const stock = optInt(body.stock);
  const minStock = int(body.min_stock);
  const igv = str(body.igv);
  const amenity = bool(body.amenity);
  const active = bool(body.active, true);
  const details = clean(body.details);
  const roomService = bool(body.room_service);
  const offers = body.offers === undefined ? null : arr(body.offers).map(parseOffer);
  if (!name || price < 0 || minStock < 0 || (stock ?? 0) < 0 || !["gravado", "exonerado"].includes(igv)) throw bad("Datos del producto no válidos");
  if (details && details.length > 300) throw bad("Descripción demasiado larga (máximo 300)");
  if (roomService && amenity) throw bad("Un insumo de limpieza no se vende a la habitación");
  return c.tx(() => {
    const { db } = c;
    let productId = id;
    if (productId == null) {
      productId = db.insert("INSERT INTO products(name,category,price_cents,stock,min_stock,igv,amenity,active,details,room_service) VALUES(?,?,?,?,?,?,?,?,?,?)",
        name, category, price, stock, minStock, igv, amenity, active, details, roomService);
    } else {
      // La modifica del catalogo non deve sovrascrivere le scorte.
      db.run("UPDATE products SET name=?,category=?,price_cents=?,min_stock=?,igv=?,amenity=?,active=?,details=?,room_service=? WHERE id=?",
        name, category, price, minStock, igv, amenity, active, details, roomService, productId);
    }
    if (offers) saveOffers(db, productId, offers);
    audit(db, c.user.id, "producto", null, `${name} · ${soles(price)}`);
    return { id: productId };
  });
}

export function inventory(c: Ctx) {
  requireRole(c.user, "admin");
  const range = calendarRange(c.query);
  const products = productPerformance(c.db, range).filter(p => p.stock != null);
  const counts = c.db.all(
    `SELECT s.product_id, s.product, s.created_at, s.expected, s.counted, s.note, u.name AS by
     FROM stock_counts s JOIN users u ON u.id=s.user_id
     WHERE s.created_at>=? AND s.created_at<? ORDER BY s.created_at DESC, s.id DESC`, range.start, range.end);
  return { products, counts };
}

export function countStock(c: Ctx) {
  requireRole(c.user, "admin");
  const counted = int(c.body.counted);
  const expected = int(c.body.expected);
  const note = clean(c.body.note);
  if (counted < 0 || counted > 1000000000 || (note && note.length > 200)) throw bad("Revisa la cantidad y la nota");
  return c.tx(() => {
    const { db } = c;
    const id = c.params[0];
    const item = db.one<{ name: string; stock: number | null }>(
      "SELECT name,stock FROM products WHERE id=? AND active=1", id);
    if (item?.stock == null) throw bad("Producto sin control de stock o inactivo");
    if (item.stock !== expected) throw conflict("El stock cambió. Cierra y actualiza el inventario antes de contar otra vez.");
    db.run(`INSERT INTO stock_counts(product_id,product,expected,counted,note,created_at,user_id)
            VALUES(?,?,?,?,?,?,?)`, id, item.name, item.stock, counted, note, nowS(), c.user.id);
    db.run("UPDATE products SET stock=? WHERE id=?", counted, id);
    audit(db, c.user.id, "conteo", null, `${item.name} · ${item.stock} → ${counted}`);
    return { stock: counted };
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
    const product = db.one<{ name: string; stock: number | null }>("SELECT name,stock FROM products WHERE id=?", id);
    if (!product) throw bad("Producto no encontrado");
    if (product.stock == null) throw bad("Este producto no controla stock");
    if (product.stock + delta < 0) throw conflict("El stock no puede quedar negativo");
    db.run("UPDATE products SET stock=stock+? WHERE id=?", delta, id);
    audit(db, c.user.id, "stock", null, `${product.name} ${delta > 0 ? "+" : ""}${delta} · ${reason}`);
    return { stock: product.stock + delta };
  });
}

/** Prodotto in vendita, con le scorte già scalate (se le controlla). Va chiamato dentro una transazione. */
export function takeFromStock(db: Db, productId: number, qty: number) {
  const product = db.one<{ name: string; price_cents: number; stock: number | null; igv: string; room_service: number }>(
    "SELECT name,price_cents,stock,igv,room_service FROM products WHERE id=? AND active=1 AND amenity=0", productId);
  if (!product) throw bad("Producto no disponible");
  if (product.stock != null) {
    if (product.stock < qty) throw conflict(`Solo quedan ${product.stock} de ${product.name}`);
    db.run("UPDATE products SET stock=stock-? WHERE id=?", qty, productId);
  }
  return product;
}

export function directSale(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const items = arr(c.body.items).map(obj).map((o) => ({ productId: int(o.product_id), qty: int(o.qty) }));
  const buyer = customer(c.body.receipt);
  const receiptRef = externalRef(c.body.external_ref);
  if (!items.length) throw bad("El carrito está vacío");
  return c.tx(() => {
    const { db } = c;
    const shift = requireOpenShift(db);
    const method = validMethod(c.body.method);
    const sold = items.map(({ productId, qty }) => {
      if (qty < 1 || qty > MAX_QTY) throw bad("Cantidad no válida");
      const product = takeFromStock(db, productId, qty);
      if (product.room_service) throw bad(`${product.name} se vende desde la habitación`);
      return { productId, qty, ...product };
    });
    const payment = recordPayment(db, c.features, {
      userId: c.user.id, shift, method, stayId: null, customer: buyer, externalRef: receiptRef,
      lines: sold.map((s) => makeLine(s.name, s.qty, s.price_cents, s.igv)),
    });
    for (const s of sold) {
      db.run("INSERT INTO sales(product_id,qty,unit_cents,mode,receipt_id,created_at,user_id) VALUES(?,?,?,'directa',?,?,?)",
        s.productId, s.qty, s.price_cents, payment.receiptId, nowS(), c.user.id);
    }
    audit(db, c.user.id, "venta_directa", null, `${sold.length} ítems · ${soles(payment.total)}`);
    return { receipt: payment.receipt };
  });
}
