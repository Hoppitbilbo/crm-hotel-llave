// Pedidos: quello che si porta in una stanza (piatti di ristoranti vicini, cene per due, decorazioni…).
// nuevo (da chiedere al fornitore) → pedido (confermato) → por_subir (qualcuno lo deve portare) → entregado.
// Se il fornitore non consegna, da «pedido» si manda qualcuno a ritirarlo, che lo porta direttamente in stanza.
// Il prezzo è già nel conto della stanza dal primo momento: annullare un pedido lo toglie.

import { type Ctx, adminApproval, checkAdminPin, isAdmin, requireRole } from "./ctx.ts";
import { bad, conflict, notFound } from "./errors.ts";
import { clean, int, optInt } from "./input.ts";
import { soles } from "./logic.ts";
import { COST_IS_REAL, ORDER_COST, debts, paymentsToday } from "./provider-payments.ts";
import { type Offer, offersFor } from "./providers.ts";
import { type Db, audit, setting } from "./sql.ts";
import { dayRange, minutesBetween, nowS, parseTs, todayPe } from "./time.ts";

const MAX_NOTE = 200;
/** Dopo questi minuti fermo nello stesso stato, un pedido diventa un avviso sul tablero. */
const LATE_MINUTES = { nuevo: 5, por_subir: 10 };

type Status = "nuevo" | "pedido" | "por_subir" | "entregado" | "cancelado";
type OrderRow = {
  id: number; status: Status; room_id: number; room: string; product_id: number; product: string; details: string | null;
  qty: number; price_cents: number; note: string | null; created_at: string; status_at: string;
  provider_id: number | null; provider: string | null; phone: string | null; whatsapp: string | null; address: string | null;
  order_text: string | null; cost_cents: number; total_cost_cents: number; paid_method: string | null; pickup: number;
  assigned_to: number | null; assignee: string | null; assignee_phone: string | null; sale_id: number | null;
};

const SELECT_ORDERS = `SELECT o.id, o.status, o.room_id, r.number AS room, o.product_id, p.name AS product, p.details, o.qty, o.price_cents, o.note,
    o.created_at, o.status_at, o.provider_id, v.name AS provider, v.phone, v.whatsapp, v.address, o.order_text, o.cost_cents,
    ${ORDER_COST} AS total_cost_cents, pay.method AS paid_method, o.pickup, o.assigned_to, u.name AS assignee, u.phone AS assignee_phone, o.sale_id
  FROM orders o JOIN rooms r ON r.id=o.room_id JOIN products p ON p.id=o.product_id
  LEFT JOIN providers v ON v.id=o.provider_id LEFT JOIN users u ON u.id=o.assigned_to
  LEFT JOIN provider_payments pay ON pay.id=o.payment_id`;
const ACTIVE = "o.status IN ('nuevo','pedido','por_subir')";

export const activeOrders = (db: Db) => db.all<OrderRow>(`${SELECT_ORDERS} WHERE ${ACTIVE} ORDER BY o.id`);

const label = (order: OrderRow) => `${order.room} · ${order.qty} x ${order.product}`;

export function orderNote(value: unknown): string | null {
  const note = clean(value);
  if (note && note.length > MAX_NOTE) throw bad(`Nota demasiado larga (máximo ${MAX_NOTE})`);
  return note;
}

type NewOrder = { userId: number; roomId: number; stayId: number; saleId: number; productId: number; qty: number; priceCents: number; note: string | null };

/** Va chiamato nella stessa transazione del consumo. Senza fornitore è una cosa dell'hotel: si può portare subito. */
export function openOrder(db: Db, order: NewOrder): number {
  const offer = offersFor(db, order.productId)[0] as Offer | undefined;
  const now = nowS();
  return db.insert(
    `INSERT INTO orders(room_id,stay_id,sale_id,product_id,qty,price_cents,note,provider_id,cost_cents,order_text,status,created_at,status_at,user_id)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    order.roomId, order.stayId, order.saleId, order.productId, order.qty, order.priceCents, order.note,
    offer?.provider_id, offer?.cost_cents ?? 0, offer?.order_text, offer ? "nuevo" : "por_subir", now, now, order.userId);
}

/** Non si incassa quello che non è arrivato: prima si consegna o si annulla. */
export function requireNoActiveOrders(db: Db, roomId: number) {
  const pending = activeOrders(db).filter((order) => order.room_id === roomId);
  if (pending.length) throw conflict(`Hay pedidos sin entregar (${pending.map((o) => `${o.qty} x ${o.product}`).join(", ")}): entrégalos o cancélalos en Pedidos`);
}

export function orderAlerts(db: Db, now: number) {
  return activeOrders(db).flatMap((order) => {
    const minutes = minutesBetween(parseTs(order.status_at), now);
    if (order.status === "nuevo" && minutes >= LATE_MINUTES.nuevo) return [{ level: "alta" as const, kind: "pedido", text: `${label(order)}: sin pedir al proveedor hace ${minutes} min` }];
    if (order.status === "por_subir" && minutes >= LATE_MINUTES.por_subir) return [{ level: "alta" as const, kind: "pedido", text: `${label(order)}: falta subirlo hace ${minutes} min` }];
    return [];
  });
}

// ---------------- API ----------------

export function list(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const { db } = c;
  const [from, to] = dayRange(todayPe());
  const offers = offersFor(db);
  return {
    hotel: setting(db, "nombre_comercial"),
    orders: activeOrders(db).map(({ sale_id, ...order }) => ({ ...order, pickup: order.pickup === 1, offers: offers.filter((offer) => offer.product_id === order.product_id) })),
    staff: db.all("SELECT id,name,role,phone FROM users WHERE active=1 ORDER BY role='admin', name"),
    providers: db.all("SELECT id,name,phone,whatsapp,address,note FROM providers WHERE active=1 ORDER BY name"),
    debts: debts(db),
    payments: paymentsToday(db),
    // venduto, costo e guadagno di oggi
    today: db.all(
      `SELECT v.name AS provider, COUNT(*) AS orders, SUM(${ORDER_COST}) AS cost_cents,
              SUM(CASE WHEN o.status='cancelado' THEN 0 ELSE o.qty*o.price_cents END) AS sold_cents
       FROM orders o JOIN providers v ON v.id=o.provider_id
       WHERE ${COST_IS_REAL} AND o.created_at>=? AND o.created_at<? GROUP BY v.id ORDER BY v.name`, from, to),
  };
}

/** Chi va a ritirare deve sapere dove, cosa chiedere e se ci sono soldi da portare. */
const pickupInfo = (order: OrderRow) => ({
  provider: order.provider, address: order.address, phone: order.phone, whatsapp: order.whatsapp, order_text: order.order_text,
  paid_method: order.paid_method, cost_cents: order.total_cost_cents,
});

/** Gli incarichi di chi guarda: i suoi e quelli senza nome. Prezzi e fornitore solo a chi va a ritirare. */
export function errands(c: Ctx) {
  requireRole(c.user, "admin", "recepcion", "limpieza");
  return {
    errands: activeOrders(c.db)
      .filter((order) => (order.status === "por_subir" || order.pickup === 1) && (order.assigned_to == null || order.assigned_to === c.user.id))
      .map((order) => {
        const { id, room, product, details, qty, note, status_at, assigned_to } = order;
        return { id, room, product, details, qty, note, since: status_at, mine: assigned_to != null, pickup: order.pickup === 1 ? pickupInfo(order) : null };
      }),
  };
}

/** Legge il pedido, controlla lo stato e applica il cambio in una transazione. */
function change(c: Ctx, from: Status[], apply: (db: Db, order: OrderRow) => string) {
  return c.tx(() => {
    const { db } = c;
    const order = db.one<OrderRow>(`${SELECT_ORDERS} WHERE o.id=?`, c.params[0]);
    if (!order) throw notFound("Pedido no encontrado");
    if (!from.includes(order.status)) throw conflict(`Este pedido ya está ${order.status.replace("_", " ")}`);
    audit(db, c.user.id, "pedido", order.room_id, `${label(order)} · ${apply(db, order)}`);
    return { ok: true };
  });
}
const setStatus = (db: Db, id: number, status: Status) => db.run("UPDATE orders SET status=?, status_at=? WHERE id=?", status, nowS(), id);

/** Il fornitore non può: si passa a un altro e il pedido torna da chiedere. */
export function changeProvider(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const providerId = int(c.body.provider_id, "Elige el proveedor");
  return change(c, ["nuevo", "pedido"], (db, order) => {
    if (order.paid_method) throw conflict("Ya se le pagó a este proveedor: anula primero el pago");
    const offer = offersFor(db, order.product_id).find((o) => o.provider_id === providerId);
    if (!offer) throw bad("Ese proveedor no vende este plato");
    db.run("UPDATE orders SET provider_id=?, cost_cents=?, order_text=?, pickup=0, assigned_to=NULL WHERE id=?", providerId, offer.cost_cents, offer.order_text, order.id);
    setStatus(db, order.id, "nuevo");
    return `cambia a ${offer.provider}`;
  });
}

export function confirm(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  return change(c, ["nuevo"], (db, order) => {
    setStatus(db, order.id, "pedido");
    return `confirmado por ${order.provider} · costo ${soles(order.qty * order.cost_cents)}`;
  });
}

/** Assegna l'incarico e restituisce il nome. Senza nome lo vedono tutti; si può ripetere per cambiare persona. */
function assign(db: Db, order: OrderRow, userId: number | null, pickup: boolean): string {
  const name = userId == null ? "todos" : db.val<string | null>("SELECT name FROM users WHERE id=? AND active=1", userId);
  if (!name) throw bad("Elige una persona activa");
  db.run("UPDATE orders SET assigned_to=?, pickup=? WHERE id=?", userId, pickup, order.id);
  return name;
}

/** Il fornitore non consegna: qualcuno va a prendere il cibo. */
export function pickup(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const userId = optInt(c.body.user_id);
  return change(c, ["pedido"], (db, order) => {
    if (order.provider_id == null) throw bad("Este pedido no tiene proveedor");
    return `recoger en ${order.provider} · avisa a ${assign(db, order, userId, true)}`;
  });
}

/** Il cibo è in reception: avvisa chi lo porta in stanza. */
export function ready(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const userId = optInt(c.body.user_id);
  return change(c, ["pedido", "por_subir"], (db, order) => {
    const name = assign(db, order, userId, false);
    if (order.status !== "por_subir") setStatus(db, order.id, "por_subir");
    return `por subir · avisa a ${name}`;
  });
}

export function deliver(c: Ctx) {
  requireRole(c.user, "admin", "recepcion", "limpieza");
  return change(c, ["pedido", "por_subir"], (db, order) => {
    if (order.status === "pedido" && !order.pickup) throw conflict("Este pedido todavía no llegó");
    setStatus(db, order.id, "entregado");
    db.run("UPDATE orders SET delivered_by=? WHERE id=?", c.user.id, order.id);
    return "entregado";
  });
}

/** Toglie il pedido dal conto. Se il fornitore ha già accettato c'è merce da pagare: serve un amministratore. */
export async function cancel(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const reason = clean(c.body.reason);
  if (!reason || reason.length < 3) throw bad("Escribe el motivo");
  if (reason.length > MAX_NOTE) throw bad("Motivo demasiado largo");
  const approval = isAdmin(c.user) ? c.user.id : await adminApproval(c.db, c.body.pin);
  return change(c, ["nuevo", "pedido", "por_subir"], (db, order) => {
    const approver = order.status === "nuevo" || order.provider_id == null ? null : checkAdminPin(db, approval);
    setStatus(db, order.id, "cancelado");
    db.run("UPDATE orders SET sale_id=NULL, pickup=0 WHERE id=?", order.id);
    db.run("DELETE FROM sales WHERE id=?", order.sale_id);
    db.run("UPDATE products SET stock=stock+? WHERE id=? AND stock IS NOT NULL", order.qty, order.product_id);
    return `cancelado: ${reason}${approver ? ` · autoriza admin ${approver}` : ""}`;
  });
}
