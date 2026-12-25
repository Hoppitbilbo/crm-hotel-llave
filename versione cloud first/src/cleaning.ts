// Pulizie: la stanza torna in vendita solo con la checklist chiusa.

import { type Ctx, isAdmin, requireRole } from "./ctx";
import { moveStock } from "./stock";
import { type Db, DAY, arr, audit, bad, conflict, forbidden, int, minutesBetween, notFound, nowS, obj, optInt, optStr, parseTs, settingInt, str, ts } from "./util";

export function queue(c: Ctx) {
  requireRole(c.user, "admin", "limpieza", "recepcion");
  const { db } = c;
  const t = Date.now();
  const free = db.val("SELECT COUNT(*) FROM rooms WHERE state='libre'");
  const toClean = db.all<{ id: number; number: string; name: string | null; type: string; jacuzzi: number; state_since: string }>(
    `SELECT r.id, r.number, r.name, rt.name AS type, rt.jacuzzi, r.state_since FROM rooms r JOIN room_types rt ON rt.id=r.type_id
     WHERE r.state='por_limpiar' ORDER BY r.state_since`,
  ).map((r) => ({
    id: r.id, number: r.number, name: r.name, type: r.type, jacuzzi: r.jacuzzi === 1,
    waiting_min: minutesBetween(parseTs(r.state_since), t), priority: free === 0,
  }));
  const inProgress = db.all<{ cleaning_id: number; number: string; by: string; user_id: number; started_at: string; orphan: number }>(
    `SELECT c.id AS cleaning_id, r.number, u.name AS by, c.user_id, c.started_at, c.orphan FROM cleanings c
     JOIN rooms r ON r.id=c.room_id JOIN users u ON u.id=c.user_id WHERE c.finished_at IS NULL ORDER BY c.started_at`,
  ).map((r) => ({
    cleaning_id: r.cleaning_id, number: r.number, by: r.by, mine: r.user_id === c.user.id,
    minutes: minutesBetween(parseTs(r.started_at), t), orphan: r.orphan === 1,
  }));
  const freeRooms = db.all("SELECT id,number FROM rooms WHERE state='libre' ORDER BY id");
  return { free_count: free, to_clean: toClean, in_progress: inProgress, free_rooms: freeRooms };
}

const hasActive = (db: Db, userId: number) =>
  db.val<number | null>("SELECT id FROM cleanings WHERE user_id=? AND finished_at IS NULL LIMIT 1", userId);

function roomOf(db: Db, id: number) {
  const r = db.one<{ number: string; state: string }>("SELECT number,state FROM rooms WHERE id=?", id);
  if (!r) throw notFound("Habitación no encontrada");
  return r;
}

export function start(c: Ctx) {
  requireRole(c.user, "admin", "limpieza");
  const roomId = int(c.body.room_id);
  return c.tx(() => {
    const { db } = c;
    const active = hasActive(db, c.user.id);
    if (active != null) throw conflict(`Ya tienes una limpieza en curso (#${active})`);
    const { number, state } = roomOf(db, roomId);
    if (state !== "por_limpiar") throw conflict(`La ${number} no está por limpiar`);
    const stay = db.val<number | null>(
      `SELECT s.id FROM stays s WHERE s.room_id=? AND s.status='cerrada'
         AND NOT EXISTS (SELECT 1 FROM cleanings c WHERE c.stay_id=s.id) ORDER BY s.ended_at DESC LIMIT 1`, roomId);
    const id = db.insert("INSERT INTO cleanings(room_id,stay_id,user_id,started_at) VALUES(?,?,?,?)", roomId, stay, c.user.id, nowS());
    db.run("UPDATE rooms SET state='limpiando', state_since=? WHERE id=?", nowS(), roomId);
    audit(db, c.user.id, "limpieza_inicio", roomId, number);
    return { cleaning_id: id };
  });
}

/** Una stanza "libera" trovata usata = possibile turno non registrato. */
export function orphan(c: Ctx) {
  requireRole(c.user, "admin", "limpieza");
  const roomId = int(c.body.room_id);
  const note = (optStr(c.body.note) ?? "").trim();
  return c.tx(() => {
    const { db } = c;
    const active = hasActive(db, c.user.id);
    if (active != null) throw conflict(`Ya tienes una limpieza en curso (#${active})`);
    const { number, state } = roomOf(db, roomId);
    if (state !== "libre") throw conflict(`La ${number} no figura como libre`);
    const id = db.insert("INSERT INTO cleanings(room_id,user_id,started_at,orphan,note) VALUES(?,?,?,1,?)", roomId, c.user.id, nowS(), note);
    db.run("UPDATE rooms SET state='limpiando', state_since=? WHERE id=?", nowS(), roomId);
    audit(db, c.user.id, "limpieza_sin_turno", roomId, `${number} figuraba libre y estaba usada. ${note}`);
    return { cleaning_id: id };
  });
}

const applies = (scope: string, jac: number, tv: number) => (scope === "jacuzzi" ? jac === 1 : scope === "tv" ? tv === 1 : true);

export function detail(c: Ctx) {
  requireRole(c.user, "admin", "limpieza", "recepcion");
  const { db } = c;
  const id = c.params[0];
  const h = db.one<{ room_id: number; number: string; name: string | null; jacuzzi: number; has_tv: number; started_at: string; finished_at: string | null; orphan: number; user_id: number }>(
    `SELECT r.id AS room_id, r.number, r.name, rt.jacuzzi, rt.has_tv, c.started_at, c.finished_at, c.orphan, c.user_id
     FROM cleanings c JOIN rooms r ON r.id=c.room_id JOIN room_types rt ON rt.id=r.type_id WHERE c.id=?`, id);
  if (!h) throw notFound("Limpieza no encontrada");
  const items = db.all<{ id: number; label: string; critical: number; photo: number; scope: string; status: string | null; reason: string | null }>(
    `SELECT i.id, i.label, i.critical, i.photo, i.scope, cr.status, cr.reason FROM checklist_items i
     LEFT JOIN cleaning_results cr ON cr.item_id=i.id AND cr.cleaning_id=? ORDER BY i.sort`, id,
  ).filter((i) => applies(i.scope, h.jacuzzi, h.has_tv))
    .map((i) => ({ id: i.id, label: i.label, critical: i.critical === 1, photo: i.photo === 1, status: i.status, reason: i.reason }));
  return {
    id, room_id: h.room_id, number: h.number, name: h.name, jacuzzi: h.jacuzzi === 1,
    started_at: h.started_at, finished_at: h.finished_at, orphan: h.orphan === 1, mine: h.user_id === c.user.id,
    items,
    photos: db.all("SELECT id,item_id FROM photos WHERE cleaning_id=? ORDER BY id", id),
    amenities: db.all("SELECT id,name,stock FROM products WHERE amenity=1 AND active=1"),
  };
}

export function photo(c: Ctx) {
  requireRole(c.user, "admin", "limpieza");
  const id = c.params[0];
  const itemId = optInt(c.body.item_id);
  const m = /^data:([^;]+);base64,(.*)$/s.exec(str(c.body.data));
  if (!m) throw bad("Formato de imagen no válido");
  const [, mime, b64] = m;
  if (!["image/jpeg", "image/png", "image/webp"].includes(mime)) throw bad("Solo fotos JPG, PNG o WEBP");
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
  } catch {
    throw bad("Imagen dañada");
  }
  // il telefono la riduce a ~100 KB (WEBP o JPG): oltre 1 MB qualcosa non va
  if (bytes.length > 1_000_000) throw bad("Foto demasiado grande");
  return c.tx(() => {
    const { db } = c;
    const cl = db.one<{ user_id: number; finished_at: string | null }>("SELECT user_id,finished_at FROM cleanings WHERE id=?", id);
    if (!cl) throw notFound("Limpieza no encontrada");
    if (cl.finished_at != null || (cl.user_id !== c.user.id && !isAdmin(c.user))) throw forbidden("Esta limpieza no está abierta a tu nombre");
    const pid = db.insert("INSERT INTO photos(cleaning_id,item_id,mime,data,created_at) VALUES(?,?,?,?,?)", id, itemId, mime, bytes, nowS());
    return { photo_id: pid };
  });
}

export function getPhoto(c: Ctx): Response {
  requireRole(c.user, "admin", "limpieza", "recepcion");
  const p = c.db.one<{ mime: string; data: Uint8Array }>("SELECT mime,data FROM photos WHERE id=?", c.params[0]);
  if (!p) throw notFound("Foto no encontrada");
  // una foto non cambia mai: il browser la tiene in cache e non la riscarica
  return new Response(p.data, { headers: { "content-type": p.mime, "cache-control": "private, max-age=31536000, immutable" } });
}

/** Cancella le foto delle pulizie chiuse da più di `fotos_dias` giorni, tranne quelle con segnalazioni ancora aperte. */
export function purgeOldPhotos(db: Db): number {
  const days = settingInt(db, "fotos_dias", 60);
  if (days <= 0) return 0;
  return db.run(
    `DELETE FROM photos WHERE cleaning_id IN (
       SELECT c.id FROM cleanings c WHERE c.finished_at IS NOT NULL AND c.finished_at < ?
         AND NOT EXISTS (SELECT 1 FROM incidents i WHERE i.cleaning_id=c.id AND i.status='abierta'))`,
    ts(Date.now() - days * DAY));
}

export function finish(c: Ctx) {
  requireRole(c.user, "admin", "limpieza");
  const id = c.params[0];
  const results = arr(c.body.results).map((x) => { const o = obj(x); return { item_id: int(o.item_id), status: str(o.status), reason: optStr(o.reason) }; });
  const incidents = arr(c.body.incidents).map((x) => { const o = obj(x); return { kind: str(o.kind), note: str(o.note) }; });
  const used = arr(c.body.used).map((x) => { const o = obj(x); return { product_id: int(o.product_id), qty: int(o.qty) }; });
  return c.tx(() => {
    const { db } = c;
    const h = db.one<{ room_id: number; number: string; jacuzzi: number; has_tv: number; user_id: number; finished_at: string | null }>(
      `SELECT r.id AS room_id, r.number, rt.jacuzzi, rt.has_tv, c.user_id, c.finished_at FROM cleanings c
       JOIN rooms r ON r.id=c.room_id JOIN room_types rt ON rt.id=r.type_id WHERE c.id=?`, id);
    if (!h) throw notFound("Limpieza no encontrada");
    if (h.finished_at != null) throw conflict("Esta limpieza ya se cerró");
    if (h.user_id !== c.user.id && !isAdmin(c.user)) throw forbidden("Esta limpieza la empezó otra persona");

    // voci che valgono per questa stanza
    const applicable = db.all<{ id: number; label: string; critical: number; scope: string }>(
      "SELECT id,label,critical,scope FROM checklist_items ORDER BY sort").filter((i) => applies(i.scope, h.jacuzzi, h.has_tv));
    const failedCritical: string[] = [];
    for (const item of applicable) {
      const r = results.find((x) => x.item_id === item.id);
      if (!r) throw bad(`Falta responder: ${item.label}`);
      if (!["hecho", "no_hecho", "no_aplica"].includes(r.status)) throw bad("Estado no válido");
      if (r.status === "no_hecho") {
        if ((r.reason ?? "").trim().length < 3) throw bad(`Explica por qué no se hizo: ${item.label}`);
        if (item.critical === 1) failedCritical.push(item.label);
      }
    }
    for (const inc of incidents) {
      if (!["dano", "faltante", "objeto", "tv", "otro"].includes(inc.kind) || inc.note.trim().length < 3) {
        throw bad("Revisa los reportes: tipo y descripción");
      }
    }

    for (const r of results) {
      if (applicable.some((i) => i.id === r.item_id)) {
        db.run("INSERT OR REPLACE INTO cleaning_results(cleaning_id,item_id,status,reason) VALUES(?,?,?,?)",
          id, r.item_id, r.status, r.reason?.trim() ?? null);
      }
    }
    for (const inc of incidents) {
      db.run("INSERT INTO incidents(room_id,cleaning_id,kind,note,created_at,user_id) VALUES(?,?,?,?,?,?)",
        h.room_id, id, inc.kind, inc.note.trim(), nowS(), c.user.id);
    }
    for (const u of used) {
      if (u.qty < 1) continue;
      const p = db.one<{ stock: number | null }>("SELECT stock FROM products WHERE id=? AND amenity=1", u.product_id);
      if (p) {
        // la pulizia si chiude anche se la scorta registrata è più bassa di quanto usato
        moveStock(db, c.user.id, u.product_id, -Math.min(u.qty, p.stock ?? 0), "interno", { note: `habitación ${h.number}` });
        db.run("INSERT INTO sales(product_id,qty,unit_cents,mode,created_at,user_id) VALUES(?,?,0,'interno',?,?)", u.product_id, u.qty, nowS(), c.user.id);
      }
    }
    const result = failedCritical.length ? "bloqueada" : "libre";
    if (result === "bloqueada") {
      const note = `Limpieza incompleta: ${failedCritical.join(", ")}`;
      db.run("INSERT INTO incidents(room_id,cleaning_id,kind,note,created_at,user_id) VALUES(?,?,'limpieza',?,?,?)", h.room_id, id, note, nowS(), c.user.id);
      db.run("UPDATE rooms SET note=? WHERE id=?", note, h.room_id);
    }
    db.run("UPDATE cleanings SET finished_at=?, result=? WHERE id=?", nowS(), result, id);
    db.run("UPDATE rooms SET state=?, state_since=? WHERE id=?", result, nowS(), h.room_id);
    audit(db, c.user.id, "limpieza_fin", h.room_id, `${h.number} → ${result}`);
    return { result, failed_critical: failedCritical };
  });
}

export function incidents(c: Ctx) {
  requireRole(c.user, "admin", "recepcion", "limpieza");
  const status = c.query.get("status") ?? "abierta";
  const rows = c.db.all(
    `SELECT i.id, r.number, i.kind, i.note, i.created_at, u.name AS by, i.cleaning_id, i.room_id FROM incidents i
     JOIN rooms r ON r.id=i.room_id JOIN users u ON u.id=i.user_id WHERE i.status=? ORDER BY i.id DESC LIMIT 200`, status);
  return { incidents: rows };
}

export function resolveIncident(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const id = c.params[0];
  return c.tx(() => {
    const n = c.db.run("UPDATE incidents SET status='resuelta', resolved_at=?, resolved_by=? WHERE id=? AND status='abierta'", nowS(), c.user.id, id);
    if (n === 0) throw notFound("Reporte no encontrado o ya resuelto");
    audit(c.db, c.user.id, "reporte_resuelto", null, `reporte ${id}`);
    return { ok: true };
  });
}
