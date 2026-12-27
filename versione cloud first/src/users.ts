// Utenti: l'amministratore crea gli accessi (utente + password + ruolo); ognuno può cambiare la propria password.

import { type Ctx, requireRole } from "./ctx.ts";
import { isDate } from "./time.ts";
import { MIN_PASSWORD, randomToken, hashPassword, verifyPassword } from "./crypto.ts";
import { bad, conflict, forbidden, notFound } from "./errors.ts";
import { bool, clean, optInt, optStr, str } from "./input.ts";
import { parsePhone } from "./logic.ts";
import { brand, needsSetup } from "./settings.ts";
import { audit, setting } from "./sql.ts";

const ROLES = ["admin", "recepcion", "limpieza"];
const USERNAME = /^[a-z0-9._-]{3,32}$/;

const MAX_PASSWORD = 128;

function checkPassword(password: string) {
  if (password.length < MIN_PASSWORD) throw bad(`La contraseña debe tener al menos ${MIN_PASSWORD} caracteres`);
  if (password.length > MAX_PASSWORD) throw bad("Contraseña demasiado larga");
}

/** Chi è entrato e che cosa può vedere. */
export function me(c: Ctx) {
  return {
    id: c.user.id, name: c.user.name, role: c.user.role,
    sede: setting(c.db, "sede_nombre"), hotel: setting(c.db, "nombre_comercial"),
    logo: brand(c.db, c.demo).logo,
    needs_setup: c.user.role === "admin" && needsSetup(c.db, c.demo),
    features: c.features,
    // con SUNAT spento la scheda Comprobantes resta visibile solo se c'è uno storico da consultare
    has_receipts: c.db.val("SELECT EXISTS(SELECT 1 FROM receipts)") === 1,
  };
}

export function list(c: Ctx) {
  requireRole(c.user, "admin");
  return {
    users: c.db.all<{ id: number; name: string; username: string; role: string; active: number; phone: string | null }>(
      "SELECT id,name,username,role,active,phone,position,hired_on,work_shift,salary_cents FROM users ORDER BY active DESC, role, name",
    ).map((u) => ({ ...u, active: u.active === 1 })),
  };
}

/** Crea (senza id) o modifica (con id) un utente. La password è obbligatoria solo alla creazione. */
export async function upsert(c: Ctx) {
  requireRole(c.user, "admin");
  const id = optInt(c.body.id);
  const name = clean(c.body.name);
  const active = bool(c.body.active, true);
  const username = (clean(c.body.username) ?? (id == null && !active ? "personal-" + randomToken().slice(0,10) : "")).toLowerCase();
  const role = str(c.body.role, "Elige el rol");
  const password = optStr(c.body.password) || (id == null && !active ? randomToken() : "");
  const position = clean(c.body.position), shift = clean(c.body.work_shift);
  const hired = clean(c.body.hired_on), salary = optInt(c.body.salary_cents);
  if (hired && !isDate(hired)) throw bad("Fecha de ingreso no válida");
  if ((position?.length ?? 0) > 80 || (shift?.length ?? 0) > 80) throw bad("Máximo 80 caracteres por campo laboral");
  if (salary != null && (salary < 0 || salary > 100000000)) throw bad("Sueldo no válido");
  const phoneText = clean(c.body.phone);
  const phone = phoneText && parsePhone(phoneText);
  if (!name || name.length < 2) throw bad("Escribe el nombre");
  if (!USERNAME.test(username)) throw bad("Usuario: de 3 a 32 letras minúsculas, números, punto o guion, sin espacios");
  if (phoneText && !phone) throw bad("Teléfono no válido: escribe los 9 dígitos del celular");
  if (!ROLES.includes(role)) throw bad("Rol no válido");
  if (id == null && !password) throw bad("Escribe una contraseña para el nuevo usuario");
  if (password) checkPassword(password);
  const hash = password ? await hashPassword(password) : null;

  return c.tx(() => {
    const { db } = c;
    const taken = db.val<number | null>("SELECT id FROM users WHERE username=? AND id IS NOT ?", username, id);
    if (taken != null) throw conflict(`El usuario «${username}» ya existe`);
    const saveProfile = (userId: number) => {
      if (["position","hired_on","work_shift","salary_cents"].some(key => key in c.body)) {
        db.run("UPDATE users SET position=?, hired_on=?, work_shift=?, salary_cents=? WHERE id=?", position,hired,shift,salary,userId);
      }
    };
    if (id == null) {
      const newId = db.insert("INSERT INTO users(name,username,role,pass_hash,active,phone) VALUES(?,?,?,?,?,?)", name, username, role, hash, active, phone);
      saveProfile(newId);
      audit(db, c.user.id, "usuario_nuevo", null, `${username} (${role})`);
      return { id: newId };
    }
    const previous = db.one<{ role: string; active: number }>("SELECT role,active FROM users WHERE id=?", id);
    if (!previous) throw notFound("Usuario no encontrado");
    if (id === c.user.id && (!active || role !== "admin")) throw forbidden("No puedes quitarte el acceso de administrador a ti mismo");
    if (id === c.user.id && hash) throw forbidden("Usa Cambiar contraseña en tu menú personal");
    const losesAdmin = previous.role === "admin" && previous.active === 1 && (role !== "admin" || !active);
    if (losesAdmin && db.val("SELECT COUNT(*) FROM users WHERE role='admin' AND active=1") <= 1) {
      throw conflict("Debe quedar al menos un administrador activo");
    }
    db.run("UPDATE users SET name=?, username=?, role=?, active=?, phone=? WHERE id=?", name, username, role, active, phone, id);
    if (!previous.active && active && !hash) throw bad("Define una contraseña para habilitar el acceso");
    saveProfile(id);
    if (hash) db.run("UPDATE users SET pass_hash=? WHERE id=?", hash, id);
    // con una nuova password, un ruolo diverso o l'accesso tolto, le sessioni aperte si chiudono
    if (hash || !active || role !== previous.role) db.run("DELETE FROM sessions WHERE user_id=?", id);
    const changes = [hash && "contraseña cambiada", !active && "desactivado", role !== previous.role && `rol ${role}`].filter(Boolean).join(", ");
    audit(db, c.user.id, "usuario_cambio", null, `${username}${changes ? " · " + changes : ""}`);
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
