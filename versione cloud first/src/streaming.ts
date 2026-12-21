// Account streaming per stanza: scadenze, blocchi e stanze senza account.

import { type Ctx, requireRole } from "./ctx";
import { decrypt, encrypt } from "./crypto";
import { DAY, type Db, arr, audit, bad, bool, clean, int, isDate, notFound, optInt, optStr, str, todayPe } from "./util";

const WARN_DAYS = 5;

function statusOf(renewsOn: string, blocked: boolean): [string, number] {
  const today = todayPe();
  const d = isDate(renewsOn) ? renewsOn : today;
  const days = Math.round((Date.parse(`${d}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY);
  const s = blocked ? "bloqueada" : days < 0 ? "vencida" : days <= WARN_DAYS ? "por_vencer" : "activa";
  return [s, days];
}

type Acct = {
  id: number; service: string; login: string; plan: string | null; screens: number; renews_on: string;
  monthly_cents: number; blocked: boolean; has_secret: boolean; note: string | null; rooms: [number, string][];
};

function accounts(db: Db): Acct[] {
  const out = db.all<Omit<Acct, "rooms" | "blocked" | "has_secret"> & { blocked: number; has_secret: number }>(
    `SELECT id,service,login,plan,screens,renews_on,monthly_cents,blocked,secret_enc IS NOT NULL AS has_secret,note
     FROM streaming_accounts ORDER BY renews_on`,
  ).map((a) => ({ ...a, blocked: a.blocked === 1, has_secret: a.has_secret === 1, rooms: [] as [number, string][] }));
  const links = db.all<{ account_id: number; id: number; number: string }>(
    "SELECT rs.account_id, r.id, r.number FROM room_streaming rs JOIN rooms r ON r.id=rs.room_id ORDER BY r.id");
  for (const a of out) a.rooms = links.filter((l) => l.account_id === a.id).map((l) => [l.id, l.number]);
  return out;
}

/** verde = account in regola · amarillo = in scadenza o TV segnalata · rojo = scaduto, bloccato o senza account. */
export function coverage(db: Db): Map<number, string> {
  const accts = accounts(db);
  const tvIssue = new Set(db.all<{ room_id: number }>(
    "SELECT DISTINCT room_id FROM incidents WHERE kind='tv' AND status='abierta'").map((r) => r.room_id));
  const tvRooms = db.all<{ id: number }>("SELECT r.id FROM rooms r JOIN room_types t ON t.id=r.type_id WHERE t.has_tv=1");
  const out = new Map<number, string>();
  for (const { id: rid } of tvRooms) {
    let best = 0; // 0 rojo, 1 amarillo, 2 verde
    for (const a of accts.filter((a) => a.rooms.some(([id]) => id === rid))) {
      const s = statusOf(a.renews_on, a.blocked)[0];
      best = Math.max(best, s === "activa" ? 2 : s === "por_vencer" ? 1 : 0);
    }
    if (best === 2 && tvIssue.has(rid)) best = 1;
    out.set(rid, ["rojo", "amarillo", "verde"][best]);
  }
  return out;
}

export function accountAlerts(db: Db) {
  const out: { level: string; kind: string; text: string }[] = [];
  for (const a of accounts(db)) {
    const [s, days] = statusOf(a.renews_on, a.blocked);
    const rooms = a.rooms.map((r) => r[1]).join(", ");
    if (s === "vencida" || s === "bloqueada") out.push({ level: "alta", kind: "streaming", text: `${a.service} ${a.login} ${s}: ${rooms} sin streaming` });
    else if (s === "por_vencer") out.push({ level: "media", kind: "streaming", text: `${a.service} ${a.login} vence en ${days} días` });
  }
  const cov = coverage(db);
  const none = db.all<{ id: number; number: string }>(
    `SELECT r.id,r.number FROM rooms r JOIN room_types t ON t.id=r.type_id WHERE t.has_tv=1
     AND NOT EXISTS(SELECT 1 FROM room_streaming rs WHERE rs.room_id=r.id)`,
  ).filter((r) => cov.get(r.id) === "rojo").map((r) => r.number);
  if (none.length) out.push({ level: "media", kind: "streaming", text: `Sin cuenta de streaming: ${none.join(", ")}` });
  return out;
}

export function list(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const { db } = c;
  const cov = coverage(db);
  const accts = accounts(db);
  const total = accts.reduce((s, a) => s + a.monthly_cents, 0);
  const listOut = accts.map((a) => {
    const [status, days] = statusOf(a.renews_on, a.blocked);
    return {
      id: a.id, service: a.service, login: a.login, plan: a.plan, screens: a.screens, renews_on: a.renews_on,
      days_left: days, monthly_cents: a.monthly_cents, blocked: a.blocked, status, has_secret: a.has_secret, note: a.note,
      rooms: a.rooms.map(([id, number]) => ({ id, number })), over_screens: a.rooms.length > a.screens,
    };
  });
  const rooms = db.all<{ id: number; number: string }>(
    "SELECT r.id,r.number FROM rooms r JOIN room_types t ON t.id=r.type_id WHERE t.has_tv=1 ORDER BY r.id",
  ).map((r) => ({ ...r, coverage: cov.get(r.id) ?? "rojo" }));
  const perRoom = rooms.length ? Math.trunc(total / rooms.length) : 0;
  return { accounts: listOut, rooms, monthly_total_cents: total, per_room_cents: perRoom, warn_days: WARN_DAYS };
}

export async function upsert(c: Ctx) {
  requireRole(c.user, "admin");
  const b = c.body;
  const id = optInt(b.id);
  const service = str(b.service).trim();
  const login = str(b.login).trim();
  const plan = optStr(b.plan);
  const screens = int(b.screens);
  const renews = str(b.renews_on);
  const monthly = int(b.monthly_cents);
  const blocked = bool(b.blocked) ? 1 : 0;
  const note = optStr(b.note);
  const rooms = arr(b.rooms).map((r) => int(r));
  if (!service || !login || screens < 1) throw bad("Completa servicio, usuario y pantallas");
  if (!isDate(renews)) throw bad("Fecha de renovación no válida");
  const plain = clean(b.secret);
  const secret = plain ? await encrypt(await c.key(), plain) : null;
  return c.tx(() => {
    const { db } = c;
    let aid: number;
    if (id != null) {
      db.run("UPDATE streaming_accounts SET service=?,login=?,plan=?,screens=?,renews_on=?,monthly_cents=?,blocked=?,note=? WHERE id=?",
        service, login, plan, screens, renews, monthly, blocked, note, id);
      if (secret) db.run("UPDATE streaming_accounts SET secret_enc=? WHERE id=?", secret, id);
      aid = id;
    } else {
      aid = db.insert(
        "INSERT INTO streaming_accounts(service,login,secret_enc,plan,screens,renews_on,monthly_cents,blocked,note) VALUES(?,?,?,?,?,?,?,?,?)",
        service, login, secret, plan, screens, renews, monthly, blocked, note);
    }
    db.run("DELETE FROM room_streaming WHERE account_id=?", aid);
    for (const r of rooms) db.run("INSERT OR IGNORE INTO room_streaming(room_id,account_id) VALUES(?,?)", r, aid);
    audit(db, c.user.id, "streaming", null, `${service} ${login} · renueva ${renews}`);
    return { id: aid };
  });
}

export async function secret(c: Ctx) {
  requireRole(c.user, "admin");
  const a = c.db.one<{ secret_enc: string | null; login: string }>("SELECT secret_enc,login FROM streaming_accounts WHERE id=?", c.params[0]);
  if (!a) throw notFound("Cuenta no encontrada");
  const plain = a.secret_enc ? await decrypt(await c.key(), a.secret_enc) : null;
  if (plain == null) throw notFound("Sin clave guardada");
  audit(c.db, c.user.id, "streaming_ver_clave", null, a.login);
  return { secret: plain };
}
