// Recordatorios: scadenze fiscali, di planilla, licenze… Le date le decide l'amministratore: il calendario
// SUNAT dipende dall'ultima cifra del RUC e cambia ogni anno, quindi Llave propone la prossima e si può correggere.

import { type Ctx, requireRole } from "./ctx";
import { REPEATS, nextDue } from "./logic";
import { DAY, type Db, audit, bad, clean, conflict, int, isDate, notFound, nowS, optInt, todayPe } from "./util";

const CATEGORIES = ["sunat", "planilla", "municipal", "seguros", "otros"];

type Reminder = {
  id: number; title: string; category: string; due_on: string; day: number; repeat: string; notice_days: number;
  note: string | null; active: number;
};
const find = (db: Db, id: number): Reminder => {
  const r = db.one<Reminder>("SELECT * FROM reminders WHERE id=?", id);
  if (!r) throw notFound("Recordatorio no encontrado");
  return r;
};
const daysLeft = (due: string) => Math.round((Date.parse(due) - Date.parse(todayPe())) / DAY);

export function list(c: Ctx) {
  requireRole(c.user, "admin");
  return {
    reminders: c.db.all<Reminder>("SELECT * FROM reminders WHERE active=1 ORDER BY due_on, id")
      .map((r) => ({ ...r, days_left: daysLeft(r.due_on), next_due: nextDue(r.due_on, r.repeat, r.day) })),
    done: c.db.all(
      `SELECT r.title, d.due_on, d.done_at, u.name AS by FROM reminder_done d JOIN reminders r ON r.id=d.reminder_id
       JOIN users u ON u.id=d.user_id ORDER BY d.id DESC LIMIT 30`),
  };
}

export function upsert(c: Ctx) {
  requireRole(c.user, "admin");
  const b = c.body;
  const id = optInt(b.id);
  const title = clean(b.title);
  const { category, due_on: due, repeat } = b;
  const notice = int(b.notice_days, "Días de aviso no válidos");
  const note = clean(b.note);
  if (!title || title.length > 100) throw bad("Escribe el título (máximo 100 caracteres)");
  if (typeof category !== "string" || !CATEGORIES.includes(category)) throw bad("Elige la categoría");
  if (!isDate(due)) throw bad("Fecha de vencimiento no válida");
  if (typeof repeat !== "string" || !REPEATS.includes(repeat)) throw bad("Elige cada cuánto se repite");
  if (notice < 0 || notice > 90) throw bad("El aviso va de 0 a 90 días antes");
  if (note && note.length > 300) throw bad("Nota: máximo 300 caracteres");
  return c.tx(() => {
    const { db } = c;
    const cur = id == null ? null : find(db, id);
    if (cur && !cur.active) throw conflict("Este recordatorio ya está cerrado");
    // se la data non cambia si conserva il giorno voluto (il 31, anche se ora la scadenza è il 28)
    const day = cur?.due_on === due ? cur.day : Number(due.slice(8));
    const v = [title, category, due, day, repeat, notice, note];
    let rid = id;
    if (rid == null) rid = db.insert("INSERT INTO reminders(title,category,due_on,day,repeat,notice_days,note) VALUES(?,?,?,?,?,?,?)", ...v);
    else db.run("UPDATE reminders SET title=?,category=?,due_on=?,day=?,repeat=?,notice_days=?,note=? WHERE id=?", ...v, rid);
    audit(db, c.user.id, "recordatorio", null, `${title} · vence ${due}`);
    return { id: rid };
  });
}

/** Fatto: resta nello storico e, se si ripete, passa alla scadenza seguente (next_on la corregge).
 *  due_on dice quale scadenza si sta chiudendo: un doppio tocco non ne salta una. */
export function done(c: Ctx) {
  requireRole(c.user, "admin");
  return c.tx(() => {
    const { db } = c;
    const r = find(db, c.params[0]);
    if (!r.active || c.body.due_on !== r.due_on) throw conflict("Ese vencimiento ya se marcó como hecho");
    const proposed = nextDue(r.due_on, r.repeat, r.day);
    const next = proposed && (clean(c.body.next_on) ?? proposed);
    if (next && (!isDate(next) || next <= r.due_on)) throw bad("La próxima fecha debe ser posterior a esta");
    db.run("INSERT INTO reminder_done(reminder_id,due_on,done_at,user_id) VALUES(?,?,?,?)", r.id, r.due_on, nowS(), c.user.id);
    if (next) db.run("UPDATE reminders SET due_on=?, day=? WHERE id=?", next, next === proposed ? r.day : Number(next.slice(8)), r.id);
    else db.run("UPDATE reminders SET active=0 WHERE id=?", r.id);
    audit(db, c.user.id, "recordatorio_hecho", null, `${r.title} · vencía ${r.due_on}${next ? ` · próximo ${next}` : ""}`);
    return { next_due: next };
  });
}

/** Toglie un promemoria che non serve più; lo storico di quelli già fatti resta. */
export function remove(c: Ctx) {
  requireRole(c.user, "admin");
  return c.tx(() => {
    const r = find(c.db, c.params[0]);
    c.db.run("UPDATE reminders SET active=0 WHERE id=?", r.id);
    audit(c.db, c.user.id, "recordatorio_quitado", null, `${r.title} · vencía ${r.due_on}`);
    return { ok: true };
  });
}

export function reminderAlerts(db: Db) {
  return db.all<Reminder>("SELECT * FROM reminders WHERE active=1 AND julianday(due_on)-julianday(?)<=notice_days ORDER BY due_on", todayPe())
    .map((r) => {
      const d = daysLeft(r.due_on);
      return {
        level: d <= 0 ? "alta" : "media", section: "recordatorios",
        text: `${r.title}: ${d < 0 ? `venció hace ${-d} d` : d === 0 ? "vence hoy" : `vence en ${d} d`}`,
      };
    });
}
