// Utenti: l'amministratore crea gli accessi (utente + password + ruolo); ognuno può cambiare la propria password.

import { type Ctx, requireRole } from "./ctx";
import { MIN_PASSWORD, hashPassword, verifyPassword } from "./crypto";
import { type Db, audit, bad, bool, clean, conflict, forbidden, notFound, optInt, optStr, str } from "./util";

const ROLES = ["admin", "recepcion", "limpieza"];
const USERNAME = /^[a-z0-9._-]{3,32}$/;

function checkPassword(pw: string) {
  if (pw.length < MIN_PASSWORD) throw bad(`La contraseña debe tener al menos ${MIN_PASSWORD} caracteres`);
  if (pw.length > 128) throw bad("Contraseña demasiado larga");
}

/** Da chiamare prima di togliere un amministratore attivo. */
function assertOtherAdmin(db: Db) {
  if (db.val("SELECT COUNT(*) FROM users WHERE role='admin' AND active=1") <= 1) {
    throw conflict("Debe quedar al menos un administrador activo");
  }
}

/** Toglie l'accesso e chiude le sessioni aperte. Dentro una transazione. false se l'accesso era già tolto. */
export function revokeAccess(c: Ctx, id: number): boolean {
  const { db } = c;
  const u = db.one<{ username: string; role: string; active: number }>("SELECT username,role,active FROM users WHERE id=?", id);
  if (!u) throw notFound("Usuario no encontrado");
  if (!u.active) return false;
  if (id === c.user.id) throw forbidden("No puedes quitarte el acceso a ti mismo");
  if (u.role === "admin") assertOtherAdmin(db);
  db.run("UPDATE users SET active=0 WHERE id=?", id);
  db.run("DELETE FROM sessions WHERE user_id=?", id);
  audit(db, c.user.id, "usuario_cambio", null, `${u.username} · desactivado`);
  return true;
}

/** Primo amministratore: stesse regole degli utenti creati dopo. */
export function checkNew(name: string | null, username: string, password: string) {
  if (!name || name.length < 2) throw bad("Escribe el nombre");
  if (!USERNAME.test(username)) throw bad("Usuario: de 3 a 32 letras minúsculas, números, punto o guion, sin espacios");
  checkPassword(password);
}

export function list(c: Ctx) {
  requireRole(c.user, "admin");
  return {
    users: c.db.all<{ id: number; name: string; username: string; role: string; active: number }>(
      "SELECT id,name,username,role,active FROM users ORDER BY active DESC, role, name",
    ).map((u) => ({ ...u, active: u.active === 1 })),
  };
}

/** Crea (senza id) o modifica (con id) un utente. La password è obbligatoria solo alla creazione. */
export async function upsert(c: Ctx) {
  requireRole(c.user, "admin");
  const b = c.body;
  const id = optInt(b.id);
  const name = clean(b.name);
  const username = (clean(b.username) ?? "").toLowerCase();
  const role = str(b.role, "Elige el rol");
  const active = bool(b.active, true);
  const password = optStr(b.password) ?? "";
  if (!name || name.length < 2) throw bad("Escribe el nombre");
  if (!USERNAME.test(username)) throw bad("Usuario: de 3 a 32 letras minúsculas, números, punto o guion, sin espacios");
  if (!ROLES.includes(role)) throw bad("Rol no válido");
  if (id == null && !password) throw bad("Escribe una contraseña para el nuevo usuario");
  if (password) checkPassword(password);
  const hash = password ? await hashPassword(password) : null;

  return c.tx(() => {
    const { db } = c;
    const taken = db.val<number | null>("SELECT id FROM users WHERE username=? AND id IS NOT ?", username, id);
    if (taken != null) throw conflict(`El usuario «${username}» ya existe`);
    if (id == null) {
      const nid = db.insert("INSERT INTO users(name,username,role,pass_hash,active) VALUES(?,?,?,?,?)", name, username, role, hash, active);
      audit(db, c.user.id, "usuario_nuevo", null, `${username} (${role})`);
      return { id: nid };
    }
    const cur = db.one<{ role: string; active: number }>("SELECT role,active FROM users WHERE id=?", id);
    if (!cur) throw notFound("Usuario no encontrado");
    if (id === c.user.id && (!active || role !== "admin")) throw forbidden("No puedes quitarte el acceso de administrador a ti mismo");
    if (cur.role === "admin" && cur.active === 1 && (role !== "admin" || !active)) assertOtherAdmin(db);
    db.run("UPDATE users SET name=?, username=?, role=?, active=? WHERE id=?", name, username, role, active, id);
    if (hash) db.run("UPDATE users SET pass_hash=? WHERE id=?", hash, id);
    // con una nuova password, un ruolo diverso o l'accesso tolto, le sessioni aperte si chiudono
    if (hash || !active || role !== cur.role) db.run("DELETE FROM sessions WHERE user_id=?", id);
    const what = [hash && "contraseña cambiada", !active && "desactivado", role !== cur.role && `rol ${role}`].filter(Boolean).join(", ");
    audit(db, c.user.id, "usuario_cambio", null, `${username}${what ? " · " + what : ""}`);
    return { id };
  });
}

/** Cambio della propria password: serve quella attuale. Le altre sessioni dell'utente si chiudono. */
export async function changeOwn(c: Ctx) {
  const current = str(c.body.current ?? "");
  const password = str(c.body.password ?? "");
  checkPassword(password);
  const stored = c.db.val<string>("SELECT pass_hash FROM users WHERE id=?", c.user.id);
  if (!(await verifyPassword(current, stored))) throw forbidden("La contraseña actual no es correcta");
  const hash = await hashPassword(password);
  return c.tx(() => {
    c.db.run("UPDATE users SET pass_hash=? WHERE id=?", hash, c.user.id);
    c.db.run("DELETE FROM sessions WHERE user_id=? AND token<>?", c.user.id, c.token);
    audit(c.db, c.user.id, "contrasena_propia", null, "");
    return { ok: true };
  });
}
