// Turni di cassa con chiusura cieca: chi chiude conta i contanti senza vedere l'atteso.

import { type Ctx, isAdmin, requireRole } from "./ctx.ts";
import { bad, conflict } from "./errors.ts";
import { int } from "./input.ts";
import { soles } from "./logic.ts";
import { type Db, audit } from "./sql.ts";
import { nowS } from "./time.ts";

const METHODS = ["efectivo", "yape", "plin", "tarjeta"];

export function validMethod(method: unknown): string {
  if (typeof method === "string" && METHODS.includes(method)) return method;
  throw bad("Elige el medio de pago");
}

export const currentShift = (db: Db) =>
  db.val<number | null>("SELECT id FROM cash_shifts WHERE closed_at IS NULL ORDER BY id DESC LIMIT 1");

/** Turno di cassa aperto: senza, non si può incassare. */
export function requireOpenShift(db: Db): number {
  const shift = currentShift(db);
  if (shift == null) throw bad("Abre la caja primero");
  return shift;
}

function totalsByMethod(db: Db, shift: number) {
  const totals: Record<string, { cents: number; count: number }> = {};
  for (const method of METHODS) totals[method] = { cents: 0, count: 0 };
  const rows = db.all<{ method: string; cents: number; count: number }>(
    "SELECT method, COALESCE(SUM(amount_cents),0) AS cents, COUNT(*) AS count FROM payments WHERE shift_id=? GROUP BY method", shift);
  for (const { method, cents, count } of rows) totals[method] = { cents, count };
  return totals;
}

/** Contanti usciti dal cassetto per pagare i fornitori. */
const paidToProviders = (db: Db, shift: number) =>
  db.val<number>("SELECT COALESCE(SUM(amount_cents),0) FROM provider_payments WHERE shift_id=?", shift);

export function current(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const { db } = c;
  const id = currentShift(db);
  if (id == null) return { open: false };
  const shift = db.one<{ opened_at: string; by: string; opening_cents: number }>(
    "SELECT c.opened_at, u.name AS by, c.opening_cents FROM cash_shifts c JOIN users u ON u.id=c.user_id WHERE c.id=?", id)!;
  const summary = {
    open: true, id, opened_at: shift.opened_at, opened_by: shift.by,
    transactions: db.val("SELECT COUNT(*) FROM payments WHERE shift_id=?", id),
  };
  if (!isAdmin(c.user)) return summary;
  const byMethod = totalsByMethod(db, id);
  const paidOut = paidToProviders(db, id);
  return {
    ...summary, opening_cents: shift.opening_cents, by_method: byMethod, paid_out_cents: paidOut,
    expected_cash_cents: shift.opening_cents + byMethod.efectivo.cents - paidOut,
  };
}

export function open(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const opening = int(c.body.opening_cents);
  if (opening < 0) throw bad("Fondo no válido");
  return c.tx(() => {
    if (currentShift(c.db) != null) throw conflict("Ya hay una caja abierta");
    c.db.run("INSERT INTO cash_shifts(user_id,opened_at,opening_cents) VALUES(?,?,?)", c.user.id, nowS(), opening);
    audit(c.db, c.user.id, "caja_apertura", null, `fondo ${soles(opening)}`);
    return { ok: true };
  });
}

export function close(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const counted = int(c.body.counted_cents);
  if (counted < 0) throw bad("Monto no válido");
  return c.tx(() => {
    const { db } = c;
    const id = currentShift(db);
    if (id == null) throw conflict("No hay caja abierta");
    const opening = db.val<number>("SELECT opening_cents FROM cash_shifts WHERE id=?", id);
    const expected = opening + totalsByMethod(db, id).efectivo.cents - paidToProviders(db, id);
    const difference = counted - expected;
    db.run("UPDATE cash_shifts SET closed_at=?, closed_by=?, counted_cents=?, expected_cents=? WHERE id=?",
      nowS(), c.user.id, counted, expected, id);
    audit(db, c.user.id, "caja_cierre", null, `contado ${soles(counted)} · diferencia ${soles(difference)}`);
    return isAdmin(c.user) ? { closed: true, expected_cents: expected, difference_cents: difference } : { closed: true };
  });
}
