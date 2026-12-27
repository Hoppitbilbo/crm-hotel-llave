// Account streaming per stanza: scadenze, blocchi e stanze senza account.

import { decrypt, encrypt } from "./crypto.ts";
import { type Ctx, requireRole } from "./ctx.ts";
import { bad, notFound } from "./errors.ts";
import { arr, bool, clean, int, optInt, optStr, str } from "./input.ts";
import { ROOM_ORDER } from "./room-state.ts";
import { type Db, audit } from "./sql.ts";
import { DAY, isDate, todayPe } from "./time.ts";

const WARN_DAYS = 5;

type Status = "activa" | "por_vencer" | "vencida" | "bloqueada";
type RoomRef = { id: number; number: string };
type AccountRow = {
  id: number; service: string; login: string; plan: string | null; screens: number; renews_on: string;
  monthly_cents: number; blocked: number; has_secret: number; note: string | null;
};
type Account = Omit<AccountRow, "blocked" | "has_secret"> & {
  blocked: boolean; has_secret: boolean; status: Status; days_left: number; rooms: RoomRef[];
};

function daysUntil(day: string): number {
  if (!isDate(day)) return 0;
  return Math.round((Date.parse(day) - Date.parse(todayPe())) / DAY);
}

function statusOf(daysLeft: number, blocked: boolean): Status {
  if (blocked) return "bloqueada";
  if (daysLeft < 0) return "vencida";
  return daysLeft <= WARN_DAYS ? "por_vencer" : "activa";
}

function accounts(db: Db): Account[] {
  const links = db.all<RoomRef & { account_id: number }>(
    "SELECT rs.account_id, r.id, r.number FROM room_streaming rs JOIN rooms r ON r.id=rs.room_id ORDER BY " + ROOM_ORDER);
  return db.all<AccountRow>(
    `SELECT id,service,login,plan,screens,renews_on,monthly_cents,blocked,secret_enc IS NOT NULL AS has_secret,note
     FROM streaming_accounts ORDER BY renews_on`,
  ).map((row) => {
    const daysLeft = daysUntil(row.renews_on);
    const blocked = row.blocked === 1;
    return {
      ...row, blocked, has_secret: row.has_secret === 1, days_left: daysLeft, status: statusOf(daysLeft, blocked),
      rooms: links.filter((link) => link.account_id === row.id).map(({ id, number }) => ({ id, number })),
    };
  });
}

const tvRooms = (db: Db) =>
  db.all<RoomRef>(`SELECT r.id,r.number FROM rooms r JOIN room_types t ON t.id=r.type_id WHERE t.has_tv=1 AND r.active=1 ORDER BY ${ROOM_ORDER}`);

// ---------------- copertura delle stanze ----------------

type Coverage = "rojo" | "amarillo" | "verde";

/** Colore del migliore tra gli account della stanza. */
function roomCoverage(statuses: Status[], tvReported: boolean): Coverage {
  if (statuses.includes("activa")) return tvReported ? "amarillo" : "verde";
  return statuses.includes("por_vencer") ? "amarillo" : "rojo";
}

/** verde = account in regola · amarillo = in scadenza o TV segnalata · rojo = scaduto, bloccato o senza account. */
export function coverage(db: Db): Map<number, Coverage> {
  const all = accounts(db);
  const reported = new Set(db.all<{ room_id: number }>(
    "SELECT DISTINCT room_id FROM incidents WHERE kind='tv' AND status='abierta'").map((row) => row.room_id));
  return new Map(tvRooms(db).map(({ id }) => {
    const statuses = all.filter((account) => account.rooms.some((room) => room.id === id)).map((account) => account.status);
    return [id, roomCoverage(statuses, reported.has(id))];
  }));
}

type Alert = { level: "alta" | "media"; kind: "streaming"; text: string };

export function accountAlerts(db: Db): Alert[] {
  const alerts: Alert[] = [];
  const all = accounts(db);
  for (const { service, login, status, days_left, rooms } of all) {
    const numbers = rooms.map((room) => room.number).join(", ");
    if (status === "vencida" || status === "bloqueada") {
      alerts.push({ level: "alta", kind: "streaming", text: `${service} ${login} ${status}: ${numbers} sin streaming` });
    } else if (status === "por_vencer") {
      alerts.push({ level: "media", kind: "streaming", text: `${service} ${login} vence en ${days_left} días` });
    }
  }
  const linked = new Set(all.flatMap((account) => account.rooms.map((room) => room.id)));
  const unlinked = tvRooms(db).filter((room) => !linked.has(room.id)).map((room) => room.number);
  if (unlinked.length) alerts.push({ level: "media", kind: "streaming", text: `Sin cuenta de streaming: ${unlinked.join(", ")}` });
  return alerts;
}

// ---------------- API ----------------

export function list(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const { db } = c;
  const all = accounts(db);
  const colors = coverage(db);
  const rooms = tvRooms(db).map((room) => ({ ...room, coverage: colors.get(room.id) }));
  const total = all.reduce((sum, account) => sum + account.monthly_cents, 0);
  return {
    accounts: all.map((account) => ({ ...account, over_screens: account.rooms.length > account.screens })),
    rooms, monthly_total_cents: total,
    per_room_cents: rooms.length ? Math.trunc(total / rooms.length) : 0,
    warn_days: WARN_DAYS,
  };
}

export async function upsert(c: Ctx) {
  requireRole(c.user, "admin");
  const { body } = c;
  const id = optInt(body.id);
  const service = str(body.service).trim();
  const login = str(body.login).trim();
  const plan = optStr(body.plan);
  const screens = int(body.screens);
  const renewsOn = str(body.renews_on);
  const monthly = int(body.monthly_cents);
  const blocked = bool(body.blocked);
  const note = optStr(body.note);
  const roomIds = arr(body.rooms).map((room) => int(room));
  if (!service || !login || screens < 1) throw bad("Completa servicio, usuario y pantallas");
  if (!isDate(renewsOn)) throw bad("Fecha de renovación no válida");
  const plainSecret = clean(body.secret);
  const secretEnc = plainSecret ? await encrypt(await c.key(), plainSecret) : null;
  return c.tx(() => {
    const { db } = c;
    let accountId = id;
    if (accountId == null) {
      accountId = db.insert(
        "INSERT INTO streaming_accounts(service,login,secret_enc,plan,screens,renews_on,monthly_cents,blocked,note) VALUES(?,?,?,?,?,?,?,?,?)",
        service, login, secretEnc, plan, screens, renewsOn, monthly, blocked, note);
    } else {
      db.run("UPDATE streaming_accounts SET service=?,login=?,plan=?,screens=?,renews_on=?,monthly_cents=?,blocked=?,note=? WHERE id=?",
        service, login, plan, screens, renewsOn, monthly, blocked, note, accountId);
      if (secretEnc) db.run("UPDATE streaming_accounts SET secret_enc=? WHERE id=?", secretEnc, accountId);
    }
    db.run("DELETE FROM room_streaming WHERE account_id=?", accountId);
    for (const roomId of roomIds) db.run("INSERT OR IGNORE INTO room_streaming(room_id,account_id) VALUES(?,?)", roomId, accountId);
    audit(db, c.user.id, "streaming", null, `${service} ${login} · renueva ${renewsOn}`);
    return { id: accountId };
  });
}

/** La password in chiaro: solo per l'amministratore, e ogni consultazione resta in audit. */
export async function secret(c: Ctx) {
  requireRole(c.user, "admin");
  const account = c.db.one<{ secret_enc: string | null; login: string }>("SELECT secret_enc,login FROM streaming_accounts WHERE id=?", c.params[0]);
  if (!account) throw notFound("Cuenta no encontrada");
  const plain = account.secret_enc ? await decrypt(await c.key(), account.secret_enc) : null;
  if (plain == null) throw notFound("Sin clave guardada");
  audit(c.db, c.user.id, "streaming_ver_clave", null, account.login);
  return { secret: plain };
}
