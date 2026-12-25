// Personale: schede, cese (che toglie anche l'accesso) e pagamenti mensili. Solo amministrazione.
// Ogni pagamento crea il suo gasto "personal" nella stessa transazione: l'análisis lo conta una volta sola.
// Documento, conto bancario e contatto di emergenza sono cifrati; vederli resta scritto nel Registro.

import { type Ctx, requireRole } from "./ctx";
import { decrypt, encrypt } from "./crypto";
import { STAFF_CONCEPTS, STAFF_PAYOUTS, monthSalary, payDate, payrollMonth, validGuestDoc } from "./logic";
import { DAY, type Db, type Json, addDays, audit, bad, clean, conflict, int, isDate, notFound, nowS, obj, optInt, setSetting, settingInt, soles, todayPe } from "./util";
import { revokeAccess } from "./users";

const CONTRACTS = ["planilla", "honorarios", "otro"];
const PAY_METHODS = ["efectivo", "yape", "plin", "transferencia"];
const KIND_LABEL: Record<string, string> = {
  pago: "Sueldo", adelanto: "Adelanto", horas: "Jornales y horas extra", bono: "Bono", gratificacion: "Gratificación",
  cts: "CTS", liquidacion: "Liquidación", descuento: "Descuento",
};
const CONTRACT_WARN_DAYS = 30;

export const thisMonth = () => todayPe().slice(0, 7);
const isMonth = (v: unknown): v is string => typeof v === "string" && isDate(`${v}-01`);
export function requireMonth(v: unknown): string {
  if (!isMonth(v)) throw bad("Mes no válido");
  return v;
}
const prevMonth = (m: string) => addDays(`${m}-01`, -1).slice(0, 7);

function text(v: unknown, max: number, what: string): string | null {
  const s = clean(v);
  if (s && s.length > max) throw bad(`${what}: máximo ${max} caracteres`);
  return s;
}

export type Employee = {
  id: number; user_id: number | null; name: string; position: string; phone: string | null; contract: string;
  hired_on: string; ended_on: string | null; contract_ends_on: string | null; note: string | null;
};
const COLS = "id,user_id,name,position,phone,contract,hired_on,ended_on,contract_ends_on,note";

export function employee(db: Db, id: number): Employee {
  const e = db.one<Employee>(`SELECT ${COLS} FROM employees WHERE id=?`, id);
  if (!e) throw notFound("Ficha no encontrada");
  return e;
}

type Pay = { from_month: string; salary_cents: number; pension_bp: number };
/** Condizioni valide in un mese. undefined = quel mese non è gestito in Llave. */
const payAt = (db: Db, id: number, month: string) => db.one<Pay>(
  "SELECT from_month, salary_cents, pension_bp FROM employee_pay WHERE employee_id=? AND from_month<=? ORDER BY from_month DESC LIMIT 1", id, month);

export function list(c: Ctx) {
  requireRole(c.user, "admin");
  const { db } = c;
  const month = thisMonth();
  const employees = db.all<Employee & { username: string | null; role: string | null; access: number | null; last_login: string | null; keys: number }>(
    `SELECT ${COLS.split(",").map((x) => `e.${x}`).join(",")}, u.username, u.role, u.active AS access,
       (SELECT MAX(at) FROM audit a WHERE a.user_id=e.user_id AND a.action='ingreso') AS last_login,
       (SELECT COUNT(*) FROM key_loans k WHERE k.employee_id=e.id AND k.returned_at IS NULL) AS keys
     FROM employees e LEFT JOIN users u ON u.id=e.user_id ORDER BY e.ended_on IS NOT NULL, e.name`,
  ).map((e) => {
    const p = payAt(db, e.id, month) ?? db.one<Pay>("SELECT from_month, salary_cents, pension_bp FROM employee_pay WHERE employee_id=? ORDER BY from_month LIMIT 1", e.id)!;
    return { ...e, access: e.access === 1, salary_cents: p.salary_cents, pension_bp: p.pension_bp };
  });
  // utenti che possono entrare ma non hanno una scheda attiva: da collegare o da togliere
  const unlinked = db.all(
    `SELECT id,name,username,role FROM users u WHERE active=1
     AND NOT EXISTS(SELECT 1 FROM employees e WHERE e.user_id=u.id AND e.ended_on IS NULL) ORDER BY name`);
  return { employees, unlinked };
}

/** Crea (senza id) o modifica una scheda. Uno stipendio nuovo vale da pay_from: i mesi prima non cambiano. */
export async function upsert(c: Ctx) {
  requireRole(c.user, "admin");
  const b = c.body;
  const id = optInt(b.id);
  const name = text(b.name, 80, "Nombre");
  const position = text(b.position, 60, "Cargo");
  const phone = text(b.phone, 20, "Teléfono");
  const note = text(b.note, 300, "Nota");
  const userId = optInt(b.user_id);
  const contract = b.contract;
  const hired = b.hired_on;
  const contractEnds = clean(b.contract_ends_on);
  const salary = int(b.salary_cents, "Sueldo no válido");
  const pension = int(b.pension_bp, "Retención no válida");
  const from = b.pay_from;
  if (!name || name.length < 2) throw bad("Escribe el nombre");
  if (!position) throw bad("Escribe el cargo");
  if (typeof contract !== "string" || !CONTRACTS.includes(contract)) throw bad("Elige el tipo de contrato");
  if (!isDate(hired)) throw bad("Fecha de ingreso no válida");
  if (contractEnds && (!isDate(contractEnds) || contractEnds < hired)) throw bad("Fin de contrato no válido");
  if (salary < 0 || salary > 100_000_000) throw bad("Sueldo no válido");
  if (pension < 0 || pension > 3000) throw bad("La retención de pensión va de 0 a 30 %");
  if (!isMonth(from) || from < hired.slice(0, 7)) throw bad("El sueldo no puede empezar antes del ingreso");

  const p = obj(b.private);
  const priv = {
    doc_type: clean(p.doc_type) ?? "DNI", doc: text(p.doc, 12, "Documento"),
    bank: text(p.bank, 80, "Cuenta"), emergency: text(p.emergency, 120, "Contacto de emergencia"),
  };
  if (priv.doc && !validGuestDoc(priv.doc_type, priv.doc)) throw bad("Documento no válido");
  const enc = priv.doc || priv.bank || priv.emergency ? await encrypt(await c.key(), JSON.stringify(priv)) : null;

  return c.tx(() => {
    const { db } = c;
    const cur = id == null ? null : employee(db, id);
    if (cur?.ended_on && hired > cur.ended_on) throw bad("El ingreso no puede ser posterior al cese");
    if (userId != null) {
      if (db.val("SELECT COUNT(*) FROM users WHERE id=?", userId) === 0) throw notFound("Usuario no encontrado");
      if (!cur?.ended_on && db.val("SELECT COUNT(*) FROM employees WHERE user_id=? AND ended_on IS NULL AND id IS NOT ?", userId, id) > 0) {
        throw conflict("Ese usuario ya está vinculado a otra ficha");
      }
    }
    const values = [userId, name, position, phone, contract, hired, contractEnds, note, enc];
    let eid = id;
    if (eid == null) {
      eid = db.insert(
        "INSERT INTO employees(user_id,name,position,phone,contract,hired_on,contract_ends_on,note,private_enc,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
        ...values, nowS());
    } else {
      db.run("UPDATE employees SET user_id=?,name=?,position=?,phone=?,contract=?,hired_on=?,contract_ends_on=?,note=?,private_enc=? WHERE id=?", ...values, eid);
    }
    const old = payAt(db, eid, from);
    const changed = !old || old.salary_cents !== salary || old.pension_bp !== pension;
    if (changed) {
      db.run(
        `INSERT INTO employee_pay(employee_id,from_month,salary_cents,pension_bp) VALUES(?,?,?,?)
         ON CONFLICT(employee_id,from_month) DO UPDATE SET salary_cents=excluded.salary_cents, pension_bp=excluded.pension_bp`,
        eid, from, salary, pension);
    }
    audit(db, c.user.id, cur ? "personal_cambio" : "personal_nuevo", null,
      `${name} · ${position}${changed ? ` · sueldo ${soles(salary)}, pensión ${pension / 100} % desde ${from}` : ""}`);
    return { id: eid };
  });
}

export async function privateData(c: Ctx): Promise<Json> {
  requireRole(c.user, "admin");
  const e = employee(c.db, c.params[0]);
  const enc = c.db.val<string | null>("SELECT private_enc FROM employees WHERE id=?", e.id);
  if (!enc) return {};
  const plain = await decrypt(await c.key(), enc);
  // mai mostrare campi vuoti al posto di dati illeggibili: salvando la scheda si perderebbero
  if (plain == null) throw conflict("No se pueden leer los datos privados: la clave LLAVE_KEY no es la original");
  audit(c.db, c.user.id, "personal_ver_datos", null, e.name);
  return obj(JSON.parse(plain));
}

/** Cese: chiude la scheda e toglie l'accesso. ended_on null annulla un cese sbagliato (l'accesso si ridà da Usuarios). */
export function end(c: Ctx) {
  requireRole(c.user, "admin");
  const day = clean(c.body.ended_on);
  return c.tx(() => {
    const { db } = c;
    const e = employee(db, c.params[0]);
    if (day == null) {
      if (!e.ended_on) throw conflict("Esta persona no está cesada");
      if (e.user_id != null && db.val("SELECT COUNT(*) FROM employees WHERE user_id=? AND ended_on IS NULL", e.user_id) > 0) {
        throw conflict("Su usuario ya está vinculado a otra ficha");
      }
      db.run("UPDATE employees SET ended_on=NULL WHERE id=?", e.id);
      audit(db, c.user.id, "personal_cese_anulado", null, e.name);
      return { ok: true };
    }
    if (e.ended_on) throw conflict("Esta persona ya está cesada");
    if (!isDate(day) || day > todayPe() || day < e.hired_on) throw bad("La fecha de cese va del ingreso hasta hoy");
    const revoked = e.user_id != null && revokeAccess(c, e.user_id);
    db.run("UPDATE employees SET ended_on=? WHERE id=?", day, e.id);
    audit(db, c.user.id, "personal_cese", null, `${e.name} · ${day}${revoked ? " · acceso retirado" : ""}`);
    const keys = db.all<{ code: string }>(
      "SELECT k.code FROM key_loans l JOIN keys k ON k.id=l.key_id WHERE l.employee_id=? AND l.returned_at IS NULL ORDER BY k.code", e.id);
    return { ok: true, access_revoked: revoked, keys: keys.map((k) => k.code) };
  });
}

// ---------- pagamenti ----------

type Item = { id: number; employee_id: number; kind: string; amount_cents: number; day: string; method: string | null; note: string | null; by: string };

/** Conto di un mese: chi ha lavorato quel mese (e ha uno stipendio registrato) con i suoi movimenti. */
function sheet(db: Db, month: string) {
  const items = db.all<Item>(
    `SELECT i.id,i.employee_id,i.kind,i.amount_cents,i.day,i.method,i.note,u.name AS by
     FROM staff_items i JOIN users u ON u.id=i.user_id WHERE i.month=? ORDER BY i.id`, month);
  return db.all<Employee>(
    `SELECT ${COLS} FROM employees WHERE substr(hired_on,1,7)<=?1 AND (ended_on IS NULL OR substr(ended_on,1,7)>=?1) ORDER BY name`, month,
  ).flatMap((e) => {
    const p = payAt(db, e.id, month);
    if (!p) return [];
    const mine = items.filter((i) => i.employee_id === e.id);
    return [{
      id: e.id, name: e.name, position: e.position, contract: e.contract, ended_on: e.ended_on,
      ...payrollMonth(monthSalary(p.salary_cents, e.hired_on, e.ended_on, month), p.pension_bp, mine), items: mine,
    }];
  });
}

export const onPayroll = (db: Db, id: number, month: string) => sheet(db, month).some((r) => r.id === id);

export function payroll(c: Ctx) {
  requireRole(c.user, "admin");
  const month = requireMonth(c.query.get("month") ?? thisMonth());
  const p = payday(c.db);
  return { month, pay_on: payDate(month, p.day), payday: p, rows: sheet(c.db, month) };
}

/** Giorno di paga del mese e giorni di anticipo dell'avviso. */
const payday = (db: Db) => ({ day: settingInt(db, "sueldo_dia", 30), notice_days: settingInt(db, "sueldo_aviso_dias", 3) });

export function setPayday(c: Ctx) {
  requireRole(c.user, "admin");
  const day = int(c.body.day, "Día de pago no válido");
  const notice = int(c.body.notice_days, "Días de aviso no válidos");
  if (day < 1 || day > 31) throw bad("El día de pago va de 1 a 31");
  if (notice < 0 || notice > 30) throw bad("El aviso va de 0 a 30 días antes");
  return c.tx(() => {
    setSetting(c.db, "sueldo_dia", String(day));
    setSetting(c.db, "sueldo_aviso_dias", String(notice));
    audit(c.db, c.user.id, "personal_dia_pago", null, `día ${day} · avisa ${notice} d antes`);
    return { ok: true };
  });
}

export function addItem(c: Ctx) {
  requireRole(c.user, "admin");
  const b = c.body;
  const { month, kind } = b;
  const day = b.day ?? todayPe();
  const amount = int(b.amount_cents, "Monto no válido");
  const note = text(b.note, 120, "Nota");
  if (!isMonth(month)) throw bad("Mes no válido");
  const payout = (STAFF_PAYOUTS as readonly unknown[]).includes(kind);
  if (typeof kind !== "string" || (!payout && !(STAFF_CONCEPTS as readonly string[]).includes(kind))) throw bad("Elige el concepto");
  if (amount <= 0 || amount > 100_000_000) throw bad("Monto no válido");
  if (!isDate(day) || day > todayPe()) throw bad("Fecha no válida");
  const method = payout ? b.method : null;
  if (payout && (typeof method !== "string" || !PAY_METHODS.includes(method))) throw bad("Elige el medio de pago");
  return c.tx(() => {
    const { db } = c;
    const e = employee(db, int(b.employee_id));
    const row = sheet(db, month).find((r) => r.id === e.id);
    if (!row) throw conflict(`${e.name} no tiene sueldo registrado en ${month}`);
    // protegge dal doppio pagamento: per dare di più si registra prima il concetto (bono, horas…)
    if (payout && amount > row.pending_cents) {
      throw conflict(`Solo quedan ${soles(Math.max(0, row.pending_cents))} por pagar en ${month}. Si corresponde más, registra antes el concepto.`);
    }
    const what = `${KIND_LABEL[kind]} ${month} · ${e.name}`;
    const expense = payout ? db.insert(
      "INSERT INTO expenses(day,category,description,amount_cents,invoice,created_at,user_id) VALUES(?,'personal',?,?,0,?,?)",
      day, what, amount, nowS(), c.user.id) : null;
    const id = db.insert(
      "INSERT INTO staff_items(employee_id,month,kind,amount_cents,day,method,note,expense_id,created_at,user_id) VALUES(?,?,?,?,?,?,?,?,?,?)",
      e.id, month, kind, amount, day, method, note, expense, nowS(), c.user.id);
    audit(db, c.user.id, payout ? "personal_pago" : "personal_concepto", null, `${what} · ${soles(amount)}`);
    return { id };
  });
}

/** Cancella un movimento sbagliato insieme al suo gasto; il Registro conserva cosa era. */
export function removeItem(c: Ctx) {
  requireRole(c.user, "admin");
  return c.tx(() => {
    const { db } = c;
    const i = db.one<{ kind: string; month: string; amount_cents: number; expense_id: number | null; name: string }>(
      "SELECT i.kind,i.month,i.amount_cents,i.expense_id,e.name FROM staff_items i JOIN employees e ON e.id=i.employee_id WHERE i.id=?", c.params[0]);
    if (!i) throw notFound("Movimiento no encontrado");
    db.run("DELETE FROM staff_items WHERE id=?", c.params[0]);
    if (i.expense_id != null) db.run("DELETE FROM expenses WHERE id=?", i.expense_id);
    audit(db, c.user.id, "personal_borrado", null, `${KIND_LABEL[i.kind]} ${i.month} · ${i.name} · ${soles(i.amount_cents)}`);
    return { ok: true };
  });
}

/** Avvisi per il tablero dell'amministratore. */
export function staffAlerts(db: Db): { level: string; text: string; section: string }[] {
  const out: { level: string; text: string; section: string }[] = [];
  const today = todayPe();
  for (const e of db.all<{ name: string; contract_ends_on: string }>(
    "SELECT name,contract_ends_on FROM employees WHERE ended_on IS NULL AND contract_ends_on<=? ORDER BY contract_ends_on", addDays(today, CONTRACT_WARN_DAYS))) {
    const over = e.contract_ends_on < today;
    out.push({ level: over ? "alta" : "media", section: "equipo", text: `Contrato de ${e.name}: ${over ? "venció" : "vence"} el ${e.contract_ends_on}` });
  }
  const month = today.slice(0, 7);
  const p = payday(db);
  const left = Math.round((Date.parse(payDate(month, p.day)) - Date.parse(today)) / DAY);
  const toPay = left <= p.notice_days ? sheet(db, month).filter((r) => r.pending_cents > 0) : [];
  if (toPay.length) {
    const when = left < 0 ? `vencieron hace ${-left} d` : left === 0 ? "se pagan hoy" : `se pagan en ${left} d`;
    out.push({
      level: left <= 0 ? "alta" : "media", section: "pagos",
      text: `Sueldos de ${month}: ${when} · faltan ${soles(toPay.reduce((s, r) => s + r.pending_cents, 0))} (${toPay.length} ${toPay.length === 1 ? "persona" : "personas"})`,
    });
  }
  const prev = prevMonth(month);
  const unpaid = sheet(db, prev).filter((r) => r.pending_cents > 0);
  if (unpaid.length) out.push({ level: "alta", section: "pagos", text: `Pagos de ${prev} pendientes: ${unpaid.map((r) => r.name).join(", ")}` });
  return out;
}
