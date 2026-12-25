// Gastos: le uscite che Llave non vede da solo (insumos, lavandería, luz, sueldos…). Solo amministrazione.
// Non toccano la cassa: chi paga un fornitore dal cassetto lo registra qui e lo spiega nella chiusura.

import { type Ctx, requireRole } from "./ctx";
import { EXPENSE_CATEGORIES } from "./db";
import { addDays, audit, bad, bool, conflict, int, isDate, notFound, nowS, soles, str, todayPe } from "./util";

export function list(c: Ctx) {
  requireRole(c.user, "admin");
  const to = c.query.get("to") ?? todayPe();
  const from = c.query.get("from") ?? addDays(to, -30);
  if (!isDate(from) || !isDate(to)) throw bad("Fechas no válidas");
  const expenses = c.db.all(
    `SELECT e.id, e.day, e.category, e.description, e.amount_cents, e.invoice, u.name AS by
     FROM expenses e JOIN users u ON u.id=e.user_id WHERE e.day>=? AND e.day<=? ORDER BY e.day DESC, e.id DESC`, from, to);
  return { expenses, categories: EXPENSE_CATEGORIES };
}

export function create(c: Ctx) {
  requireRole(c.user, "admin");
  const day = c.body.day ?? todayPe();
  if (!isDate(day) || day > todayPe()) throw bad("Fecha no válida");
  const category = c.body.category;
  if (typeof category !== "string" || !(EXPENSE_CATEGORIES as readonly string[]).includes(category)) throw bad("Elige la categoría");
  const description = str(c.body.description, "Escribe el concepto").trim().slice(0, 120);
  if (!description) throw bad("Escribe el concepto");
  const amount = int(c.body.amount_cents, "Monto no válido");
  if (amount <= 0 || amount > 100_000_000) throw bad("Monto no válido");
  const invoice = bool(c.body.invoice);
  return c.tx(() => {
    const id = c.db.insert(
      "INSERT INTO expenses(day,category,description,amount_cents,invoice,created_at,user_id) VALUES(?,?,?,?,?,?,?)",
      day, category, description, amount, invoice, nowS(), c.user.id);
    audit(c.db, c.user.id, "gasto", null, `${category} · ${description} · ${soles(amount)}`);
    return { id };
  });
}

/** Cancellare un gasto sbagliato: la riga sparisce, il registro di audit conserva cosa era. */
export function remove(c: Ctx) {
  requireRole(c.user, "admin");
  return c.tx(() => {
    const e = c.db.one<{ day: string; category: string; description: string; amount_cents: number }>(
      "SELECT day, category, description, amount_cents FROM expenses WHERE id=?", c.params[0]);
    if (!e) throw notFound("Gasto no encontrado");
    if (c.db.val("SELECT COUNT(*) FROM staff_items WHERE expense_id=?", c.params[0]) > 0) {
      throw conflict("Es un pago de personal: bórralo desde Personal → Pagos");
    }
    if (c.db.val("SELECT COUNT(*) FROM purchases WHERE expense_id=?", c.params[0]) > 0) {
      throw conflict("Es una compra de almacén: anúlala desde Almacén");
    }
    c.db.run("DELETE FROM expenses WHERE id=?", c.params[0]);
    audit(c.db, c.user.id, "gasto_borrado", null, `${e.day} · ${e.category} · ${e.description} · ${soles(e.amount_cents)}`);
    return { ok: true };
  });
}
