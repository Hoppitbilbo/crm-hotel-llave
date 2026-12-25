// Chiavi fisiche: ogni riga è una chiave (due copie = due righe con codice diverso). Si sa sempre chi ce l'ha.
// La reception consegna e riceve; creare, modificare e lo storico restano all'amministrazione.

import { type Ctx, requireRole } from "./ctx";
import { employee } from "./staff";
import { type Db, audit, bad, bool, clean, conflict, int, notFound, nowS, optInt } from "./util";

const STATUS = ["activa", "perdida", "baja"];

type Key = { id: number; code: string; label: string; room_id: number | null; status: string };
const find = (db: Db, id: number): Key => {
  const k = db.one<Key>("SELECT id,code,label,room_id,status FROM keys WHERE id=?", id);
  if (!k) throw notFound("Llave no encontrada");
  return k;
};
const openLoan = (db: Db, keyId: number) =>
  db.one<{ id: number; name: string }>(
    "SELECT l.id, e.name FROM key_loans l JOIN employees e ON e.id=l.employee_id WHERE l.key_id=? AND l.returned_at IS NULL", keyId);

export function list(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  return {
    keys: c.db.all(
      `SELECT k.id,k.code,k.label,k.room_id,r.number AS room,k.status,l.employee_id,e.name AS holder,
         e.ended_on IS NOT NULL AS holder_ended,l.given_at
       FROM keys k LEFT JOIN rooms r ON r.id=k.room_id
       LEFT JOIN key_loans l ON l.key_id=k.id AND l.returned_at IS NULL LEFT JOIN employees e ON e.id=l.employee_id
       ORDER BY k.status='baja', k.code`),
    rooms: c.db.all("SELECT id,number FROM rooms ORDER BY id"),
    people: c.db.all("SELECT id,name FROM employees WHERE ended_on IS NULL ORDER BY name"),
  };
}

export function upsert(c: Ctx) {
  requireRole(c.user, "admin");
  const id = optInt(c.body.id);
  const code = clean(c.body.code)?.toUpperCase();
  const label = clean(c.body.label);
  const roomId = optInt(c.body.room_id);
  const status = clean(c.body.status) ?? "activa";
  if (!code || code.length > 20) throw bad("Escribe el código (máximo 20 caracteres)");
  if (!label || label.length > 80) throw bad("Escribe qué abre (máximo 80 caracteres)");
  if (!STATUS.includes(status)) throw bad("Estado no válido");
  return c.tx(() => {
    const { db } = c;
    if (roomId != null && db.val("SELECT COUNT(*) FROM rooms WHERE id=?", roomId) === 0) throw notFound("Habitación no encontrada");
    if (db.val("SELECT COUNT(*) FROM keys WHERE code=? AND id IS NOT ?", code, id) > 0) throw conflict(`La llave «${code}» ya existe`);
    let kid = id;
    if (kid == null) {
      kid = db.insert("INSERT INTO keys(code,label,room_id,status) VALUES(?,?,?,?)", code, label, roomId, status);
    } else {
      const k = find(db, kid);
      const loan = openLoan(db, kid);
      if (loan && status !== k.status) throw conflict(`La tiene ${loan.name}: registra antes la devolución o la pérdida`);
      db.run("UPDATE keys SET code=?,label=?,room_id=?,status=? WHERE id=?", code, label, roomId, status, kid);
    }
    audit(db, c.user.id, "llave", roomId, `${code} · ${label} · ${status}`);
    return { id: kid };
  });
}

export function give(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const to = int(c.body.employee_id, "Elige a quién se entrega");
  return c.tx(() => {
    const { db } = c;
    const k = find(db, c.params[0]);
    const e = employee(db, to);
    if (k.status !== "activa") throw conflict(`La llave está ${k.status === "perdida" ? "perdida" : "de baja"}`);
    if (e.ended_on) throw conflict(`${e.name} ya no trabaja aquí`);
    const loan = openLoan(db, k.id);
    if (loan) throw conflict(`La tiene ${loan.name}`);
    db.run("INSERT INTO key_loans(key_id,employee_id,given_at,given_by) VALUES(?,?,?,?)", k.id, e.id, nowS(), c.user.id);
    audit(db, c.user.id, "llave_entregada", k.room_id, `${k.code} → ${e.name}`);
    return { ok: true };
  });
}

/** Devoluzione, oppure perdita (lost): in tutti e due i casi resta scritto chi l'aveva. */
export function giveBack(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const lost = bool(c.body.lost);
  return c.tx(() => {
    const { db } = c;
    const k = find(db, c.params[0]);
    const loan = openLoan(db, k.id);
    if (!loan) throw conflict("Esta llave no está entregada");
    db.run("UPDATE key_loans SET returned_at=?, returned_to=?, outcome=? WHERE id=?", nowS(), c.user.id, lost ? "perdida" : "devuelta", loan.id);
    if (lost) db.run("UPDATE keys SET status='perdida' WHERE id=?", k.id);
    audit(db, c.user.id, lost ? "llave_perdida" : "llave_devuelta", k.room_id, `${k.code} ← ${loan.name}`);
    return { ok: true };
  });
}

export function history(c: Ctx) {
  requireRole(c.user, "admin");
  const k = find(c.db, c.params[0]);
  return {
    code: k.code,
    loans: c.db.all(
      `SELECT e.name, l.given_at, l.returned_at, l.outcome FROM key_loans l JOIN employees e ON e.id=l.employee_id
       WHERE l.key_id=? ORDER BY l.id DESC LIMIT 100`, k.id),
  };
}

export function keyAlerts(db: Db) {
  return db.all<{ code: string; name: string }>(
    `SELECT k.code, e.name FROM key_loans l JOIN keys k ON k.id=l.key_id JOIN employees e ON e.id=l.employee_id
     WHERE l.returned_at IS NULL AND e.ended_on IS NOT NULL ORDER BY k.code`,
  ).map((x) => ({ level: "alta", section: "llaves", text: `Llave ${x.code}: ${x.name} ya no trabaja aquí y no la devolvió` }));
}
