// Pagamenti ai fornitori: contanti presi dalla cassa (escono dall'atteso del turno), Yape o Plin.
// Un pagamento salda uno o più pedidos dello stesso fornitore.

import { requireOpenShift } from "./cash.ts";
import { type Ctx, adminApproval, checkAdminPin, isAdmin, requireRole } from "./ctx.ts";
import { bad, conflict, notFound } from "./errors.ts";
import { arr, clean, int } from "./input.ts";
import { soles } from "./logic.ts";
import { type Db, audit } from "./sql.ts";
import { dayRange, nowS, todayPe } from "./time.ts";

const METHODS = ["efectivo", "yape", "plin"];
const MAX_NOTE = 200;
const MAX_AMOUNT_CENTS = 10_000_000;

/** Costo reale di un pedido (alias o): quello concordato più la differenza scritta al momento di pagare. */
export const ORDER_COST = "(o.qty*o.cost_cents+o.cost_adjust_cents)";
/** Il costo conta se il fornitore ha accettato, o se è stato pagato comunque (pedido annullato dopo). */
export const COST_IS_REAL = "(o.status IN ('pedido','por_subir','entregado') OR o.payment_id IS NOT NULL)";
const UNPAID = "o.payment_id IS NULL AND o.status IN ('pedido','por_subir','entregado')";

type Unpaid = { id: number; provider_id: number; provider: string; cost_cents: number; created_at: string };
const unpaidOrders = (db: Db) => db.all<Unpaid>(
  `SELECT o.id, o.provider_id, v.name AS provider, ${ORDER_COST} AS cost_cents, o.created_at
   FROM orders o JOIN providers v ON v.id=o.provider_id WHERE ${UNPAID} ORDER BY o.id`);

/** Quanto si deve a ogni fornitore, anche dai giorni scorsi. */
export function debts(db: Db) {
  const byProvider = new Map<number, { provider_id: number; provider: string; since: string; cost_cents: number; order_ids: number[] }>();
  for (const order of unpaidOrders(db)) {
    const debt = byProvider.get(order.provider_id)
      ?? { provider_id: order.provider_id, provider: order.provider, since: order.created_at, cost_cents: 0, order_ids: [] };
    debt.cost_cents += order.cost_cents;
    debt.order_ids.push(order.id);
    byProvider.set(order.provider_id, debt);
  }
  return [...byProvider.values()];
}

export function paymentsToday(db: Db) {
  const [from, to] = dayRange(todayPe());
  return db.all(
    `SELECT p.id, v.name AS provider, p.method, p.amount_cents, p.note, p.created_at, u.name AS by
     FROM provider_payments p JOIN providers v ON v.id=p.provider_id JOIN users u ON u.id=p.user_id
     WHERE p.created_at>=? AND p.created_at<? ORDER BY p.id DESC`, from, to);
}

export function pay(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const providerId = c.params[0];
  const orderIds = [...new Set(arr(c.body.order_ids).map((id) => int(id)))];
  const amount = int(c.body.amount_cents, "Escribe el monto pagado");
  const method = c.body.method;
  const note = clean(c.body.note);
  if (typeof method !== "string" || !METHODS.includes(method)) throw bad("Elige cómo se paga");
  if (amount < 1 || amount > MAX_AMOUNT_CENTS) throw bad("Monto no válido");
  if (note && note.length > MAX_NOTE) throw bad("Nota demasiado larga");
  return c.tx(() => {
    const { db } = c;
    const orders = unpaidOrders(db).filter((order) => order.provider_id === providerId && orderIds.includes(order.id));
    if (!orders.length || orders.length !== orderIds.length) throw conflict("Alguno de estos pedidos ya está pagado o cambió: vuelve a mirar la lista");
    const agreed = orders.reduce((sum, order) => sum + order.cost_cents, 0);
    if (amount !== agreed && (note?.length ?? 0) < 3) throw bad(`Lo acordado era ${soles(agreed)}: escribe por qué se paga otro monto`);
    const shift = method === "efectivo" ? requireOpenShift(db) : null;
    const id = db.insert("INSERT INTO provider_payments(provider_id,shift_id,method,amount_cents,note,created_at,user_id) VALUES(?,?,?,?,?,?,?)",
      providerId, shift, method, amount, note, nowS(), c.user.id);
    for (const order of orders) db.run("UPDATE orders SET payment_id=? WHERE id=?", id, order.id);
    // la differenza (mototaxi, prezzo cambiato) entra nel costo del primo pedido, così i conti tornano
    db.run("UPDATE orders SET cost_adjust_cents=? WHERE id=?", amount - agreed, orders[0].id);
    audit(db, c.user.id, "pago_proveedor", null, `${orders[0].provider} · ${soles(amount)} · ${method}${amount !== agreed ? ` · acordado ${soles(agreed)}` : ""}${note ? ` · ${note}` : ""}`);
    return { id };
  });
}

/** Registrato per errore, o il fornitore ha restituito i soldi: i pedidos tornano da pagare. */
export async function voidPayment(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const approval = isAdmin(c.user) ? c.user.id : await adminApproval(c.db, c.body.pin);
  return c.tx(() => {
    const { db } = c;
    const approver = checkAdminPin(db, approval);
    const id = c.params[0];
    const payment = db.one<{ provider: string; amount_cents: number; method: string; closed: number }>(
      `SELECT v.name AS provider, p.amount_cents, p.method, s.closed_at IS NOT NULL AS closed
       FROM provider_payments p JOIN providers v ON v.id=p.provider_id LEFT JOIN cash_shifts s ON s.id=p.shift_id WHERE p.id=?`, id);
    if (!payment) throw notFound("Pago no encontrado");
    if (payment.closed) throw conflict("La caja de ese pago ya se cerró: no se puede anular");
    db.run("UPDATE orders SET payment_id=NULL, cost_adjust_cents=0 WHERE payment_id=?", id);
    db.run("DELETE FROM provider_payments WHERE id=?", id);
    audit(db, c.user.id, "pago_proveedor", null, `ANULADO ${payment.provider} · ${soles(payment.amount_cents)} · ${payment.method} · autoriza admin ${approver}`);
    return { ok: true };
  });
}
