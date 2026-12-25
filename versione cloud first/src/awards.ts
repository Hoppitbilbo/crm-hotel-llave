// Quejas e premi della limpieza. Il punteggio nasce dai dati già registrati (pulizie, checklist, reportes) e dalle
// quejas confermate; Llave propone il bono, ma lo assegna sempre l'amministratore. Diventa un concetto "bono" in Pagos.

import { type Ctx, isAdmin, requireRole } from "./ctx";
import { bonusFor, cleaningScore } from "./logic";
import { type Employee, employee, onPayroll, requireMonth, thisMonth } from "./staff";
import { type Db, addDays, audit, bad, clean, conflict, dayRange, int, isDate, notFound, nowS, optInt, setSetting, settingInt, soles, todayPe } from "./util";

const SEVERITY = ["leve", "grave"];

const rules = (db: Db) => ({
  bonus_cents: settingInt(db, "premio_bono_cents", 0),
  best_cents: settingInt(db, "premio_mejor_cents", 0),
  min_cleanings: settingInt(db, "premio_min_limpiezas", 20),
});

const monthEnd = (month: string) => addDays(`${addDays(`${month}-01`, 31).slice(0, 7)}-01`, -1);

/** Una riga per addetta, dalla migliore. Pulizie solo tra ingreso e cese: un utente può avere avuto più schede. */
function scores(db: Db, month: string) {
  const first = `${month}-01`, last = monthEnd(month), limit = settingInt(db, "limpieza_max_min", 20);
  const minutes = "(julianday(c.finished_at)-julianday(c.started_at))*1440";
  const r = rules(db);
  const people = db.all<Employee & { role: string }>(
    `SELECT e.*, u.role FROM employees e JOIN users u ON u.id=e.user_id
     WHERE e.hired_on<=? AND (e.ended_on IS NULL OR e.ended_on>=?) ORDER BY e.name`, last, first);
  const rows = people.flatMap((e) => {
    const a = dayRange(e.hired_on > first ? e.hired_on : first)[0];
    const b = dayRange(e.ended_on && e.ended_on < last ? e.ended_on : last)[1];
    const s = db.one<{ cleanings: number; avg_min: number | null; slow: number; incomplete: number }>(
      `SELECT COUNT(*) AS cleanings, ROUND(AVG(${minutes})) AS avg_min, COALESCE(SUM(${minutes} > ?4),0) AS slow,
         COALESCE(SUM(EXISTS(SELECT 1 FROM cleaning_results cr WHERE cr.cleaning_id=c.id AND cr.status='no_hecho')),0) AS incomplete
       FROM cleanings c WHERE c.user_id=?1 AND c.finished_at IS NOT NULL AND c.started_at>=?2 AND c.started_at<?3`, e.user_id, a, b, limit)!;
    if (e.role !== "limpieza" && s.cleanings === 0) return [];
    // 'limpieza' lo crea Llave quando manca un punto critico: non è una segnalazione della persona
    const reports = db.val<number>(
      "SELECT COUNT(*) FROM incidents WHERE user_id=? AND kind<>'limpieza' AND cleaning_id IS NOT NULL AND created_at>=? AND created_at<?", e.user_id, a, b);
    const q = db.one<{ leve: number; grave: number; pending: number }>(
      `SELECT COALESCE(SUM(status='confirmada' AND severity='leve'),0) AS leve, COALESCE(SUM(status='confirmada' AND severity='grave'),0) AS grave,
         COALESCE(SUM(status='pendiente'),0) AS pending FROM complaints WHERE employee_id=? AND day>=? AND day<=?`, e.id, first, last)!;
    const score = cleaningScore({ ...s, reports, leve: q.leve, grave: q.grave });
    const enough = s.cleanings >= r.min_cleanings;
    const given = db.all<{ award: string; amount_cents: number }>(
      "SELECT award, amount_cents FROM staff_items WHERE employee_id=? AND month=? AND award IS NOT NULL", e.id, month);
    return [{
      id: e.id, name: e.name, ...s, reports, ...q, score, enough, best: false,
      bonus_cents: enough ? bonusFor(score, r.bonus_cents) : 0, best_cents: 0,
      given: Object.fromEntries(given.map((g) => [g.award, g.amount_cents])) as Record<string, number>,
    }];
  }).sort((x, y) => Number(y.enough) - Number(x.enough) || y.score - x.score || y.cleanings - x.cleanings || (x.avg_min ?? 0) - (y.avg_min ?? 0) || x.id - y.id);
  const top = rows[0];
  if (top?.enough && top.score >= 90) { top.best = true; top.best_cents = r.best_cents; }
  return rows;
}

export function list(c: Ctx) {
  requireRole(c.user, "admin");
  const month = requireMonth(c.query.get("month") ?? thisMonth());
  return { month, closed: month < thisMonth(), rules: rules(c.db), limit_min: settingInt(c.db, "limpieza_max_min", 20), rows: scores(c.db, month) };
}

export function setRules(c: Ctx) {
  requireRole(c.user, "admin");
  const bonus = int(c.body.bonus_cents, "Bono no válido");
  const best = int(c.body.best_cents, "Premio no válido");
  const min = int(c.body.min_cleanings, "Mínimo no válido");
  if (bonus < 0 || best < 0 || bonus > 10_000_000 || best > 10_000_000) throw bad("Monto no válido");
  if (min < 1 || min > 1000) throw bad("El mínimo de limpiezas va de 1 a 1000");
  return c.tx(() => {
    setSetting(c.db, "premio_bono_cents", String(bonus));
    setSetting(c.db, "premio_mejor_cents", String(best));
    setSetting(c.db, "premio_min_limpiezas", String(min));
    audit(c.db, c.user.id, "premio_reglas", null, `bono ${soles(bonus)} · mejor del mes ${soles(best)} · mínimo ${min} limpiezas`);
    return { ok: true };
  });
}

/** Assegna il bono o il premio. L'importo lo ricalcola il server: amount_cents serve solo a non dare un importo
 *  diverso da quello visto (nel frattempo può essere cambiato qualcosa). */
export function give(c: Ctx) {
  requireRole(c.user, "admin");
  const month = requireMonth(c.body.month);
  const award = c.body.award;
  const seen = int(c.body.amount_cents, "Monto no válido");
  const id = int(c.body.employee_id);
  if (award !== "bono" && award !== "premio") throw bad("Elige bono o premio");
  if (month > thisMonth()) throw bad("Ese mes todavía no empieza");
  return c.tx(() => {
    const { db } = c;
    const row = scores(db, month).find((r) => r.id === id);
    if (!row) throw notFound("Sin datos de limpieza en ese mes");
    if (db.val("SELECT COUNT(*) FROM staff_items WHERE month=? AND award=? AND (award='premio' OR employee_id=?)", month, award, id) > 0) {
      throw conflict(award === "premio" ? `El premio de ${month} ya se entregó` : `${row.name} ya tiene el bono de ${month}`);
    }
    if (row.pending > 0) throw conflict(`Revisa antes las quejas pendientes de ${row.name}`);
    const amount = award === "premio" ? row.best_cents : row.bonus_cents;
    if (amount <= 0) throw conflict(`${row.name} no alcanza ${award === "premio" ? "el premio" : "el bono"} en ${month}`);
    if (amount !== seen) throw conflict("Los datos cambiaron: revisa el monto otra vez");
    if (!onPayroll(db, id, month)) throw conflict(`${row.name} no tiene sueldo registrado en ${month}`);
    const note = `${award === "premio" ? "Mejor del mes" : "Bono de limpieza"} · ${row.score}/100 puntos`;
    db.run(
      "INSERT INTO staff_items(employee_id,month,kind,amount_cents,day,note,award,created_at,user_id) VALUES(?,?,'bono',?,?,?,?,?,?)",
      id, month, amount, todayPe(), note, award, nowS(), c.user.id);
    audit(db, c.user.id, "personal_premio", null, `${row.name} · ${month} · ${note} · ${soles(amount)}`);
    return { ok: true };
  });
}

// ---------- quejas ----------

/** Recepción vede solo quelle che ha registrato lei; la decisione spetta all'amministratore. */
export function complaints(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  return {
    complaints: c.db.all(
      `SELECT q.id,q.day,q.severity,q.note,q.status,r.number AS room,e.name AS person,u.name AS by FROM complaints q
       JOIN employees e ON e.id=q.employee_id JOIN users u ON u.id=q.user_id LEFT JOIN rooms r ON r.id=q.room_id
       WHERE ?1 OR q.user_id=?2 ORDER BY q.status='pendiente' DESC, q.day DESC, q.id DESC LIMIT 200`, isAdmin(c.user), c.user.id),
    rooms: c.db.all("SELECT id,number FROM rooms ORDER BY id"),
    people: c.db.all("SELECT e.id,e.name FROM employees e JOIN users u ON u.id=e.user_id WHERE e.ended_on IS NULL AND u.role='limpieza' ORDER BY e.name"),
  };
}

/** Senza persona, la queja va a chi ha chiuso l'ultima pulizia di quella stanza fino a quel giorno. */
export function complain(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const day = c.body.day ?? todayPe();
  const severity = c.body.severity;
  const note = clean(c.body.note);
  const roomId = optInt(c.body.room_id);
  const person = optInt(c.body.employee_id);
  if (!isDate(day) || day > todayPe()) throw bad("Fecha no válida");
  if (typeof severity !== "string" || !SEVERITY.includes(severity)) throw bad("Elige la gravedad");
  if (!note || note.length < 3 || note.length > 300) throw bad("Describe la queja (de 3 a 300 caracteres)");
  if (roomId == null && person == null) throw bad("Elige la habitación o la persona");
  return c.tx(() => {
    const { db } = c;
    if (roomId != null && db.val("SELECT COUNT(*) FROM rooms WHERE id=?", roomId) === 0) throw notFound("Habitación no encontrada");
    let id = person;
    if (id == null) {
      const last = db.one<{ user_id: number; at: string }>(
        "SELECT user_id, finished_at AS at FROM cleanings WHERE room_id=? AND finished_at<? ORDER BY finished_at DESC LIMIT 1", roomId, dayRange(day)[1]);
      id = last ? db.val<number | null>(
        "SELECT id FROM employees WHERE user_id=? AND (ended_on IS NULL OR ended_on>=?) ORDER BY ended_on IS NULL DESC, id DESC LIMIT 1", last.user_id, day) : null;
      if (id == null) throw conflict("No se sabe quién limpió esa habitación: elige la persona");
    }
    const e = employee(db, id);
    if (day < e.hired_on || (e.ended_on && day > e.ended_on)) throw bad(`${e.name} no trabajaba aquí ese día`);
    const qid = db.insert("INSERT INTO complaints(employee_id,room_id,day,severity,note,created_at,user_id) VALUES(?,?,?,?,?,?,?)",
      e.id, roomId, day, severity, note, nowS(), c.user.id);
    audit(db, c.user.id, "queja", roomId, `${e.name} · ${severity} · ${note}`);
    return { id: qid, person: e.name };
  });
}

/** Conferma o scarta: solo le confermate tolgono punti. Si può cambiare idea; un bono già dato non cambia. */
export function review(c: Ctx) {
  requireRole(c.user, "admin");
  const status = c.body.status;
  if (status !== "confirmada" && status !== "descartada") throw bad("Confirma o descarta la queja");
  return c.tx(() => {
    const { db } = c;
    const q = db.one<{ employee_id: number; room_id: number | null; note: string }>("SELECT employee_id,room_id,note FROM complaints WHERE id=?", c.params[0]);
    if (!q) throw notFound("Queja no encontrada");
    db.run("UPDATE complaints SET status=?, reviewed_at=?, reviewed_by=? WHERE id=?", status, nowS(), c.user.id, c.params[0]);
    audit(db, c.user.id, `queja_${status}`, q.room_id, `${employee(db, q.employee_id).name} · ${q.note}`);
    return { ok: true };
  });
}

export function complaintAlerts(db: Db) {
  const n = db.val<number>("SELECT COUNT(*) FROM complaints WHERE status='pendiente'");
  return n ? [{ level: "media", section: "quejas", text: `${n} ${n === 1 ? "queja de limpieza por revisar" : "quejas de limpieza por revisar"}` }] : [];
}
