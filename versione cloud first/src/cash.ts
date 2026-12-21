// Turni di cassa con chiusura cieca: chi chiude conta i contanti senza vedere l'atteso.

import { type Ctx, isAdmin, requireRole } from "./ctx";
import { type Db, audit, bad, conflict, int, nowS, soles } from "./util";

export const METHODS = ["efectivo", "yape", "plin", "tarjeta"];

export function validMethod(m: unknown): string {
  if (typeof m === "string" && METHODS.includes(m)) return m;
  throw bad("Elige el medio de pago");
}

export const currentShift = (db: Db) =>
  db.val<number | null>("SELECT id FROM cash_shifts WHERE closed_at IS NULL ORDER BY id DESC LIMIT 1");

function totals(db: Db, shift: number) {
  const by: Record<string, { cents: number; count: number }> = {};
  for (const m of METHODS) by[m] = { cents: 0, count: 0 };
  for (const r of db.all<{ method: string; cents: number; n: number }>(
    "SELECT method, COALESCE(SUM(amount_cents),0) AS cents, COUNT(*) AS n FROM payments WHERE shift_id=? GROUP BY method", shift)) {
    by[r.method] = { cents: r.cents, count: r.n };
  }
  return by;
}

export function current(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const { db } = c;
  const id = currentShift(db);
  if (id == null) return { open: false };
  const s = db.one<{ opened_at: string; by: string; opening_cents: number }>(
    "SELECT c.opened_at, u.name AS by, c.opening_cents FROM cash_shifts c JOIN users u ON u.id=c.user_id WHERE c.id=?", id)!;
  const v: Record<string, unknown> = {
    open: true, id, opened_at: s.opened_at, opened_by: s.by,
    transactions: db.val("SELECT COUNT(*) FROM payments WHERE shift_id=?", id),
  };
  if (isAdmin(c.user)) {
    const t = totals(db, id);
    v.opening_cents = s.opening_cents;
    v.by_method = t;
    v.expected_cash_cents = s.opening_cents + t.efectivo.cents;
  }
  return v;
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
    const cash = db.val<number>("SELECT COALESCE(SUM(amount_cents),0) FROM payments WHERE shift_id=? AND method='efectivo'", id);
    const expected = opening + cash;
    db.run("UPDATE cash_shifts SET closed_at=?, closed_by=?, counted_cents=?, expected_cents=? WHERE id=?",
      nowS(), c.user.id, counted, expected, id);
    const diff = counted - expected;
    audit(db, c.user.id, "caja_cierre", null, `contado ${soles(counted)} · diferencia ${soles(diff)}`);
    const v: Record<string, unknown> = { closed: true };
    if (isAdmin(c.user)) {
      v.expected_cents = expected;
      v.difference_cents = diff;
    }
    return v;
  });
}
