// Segnalazioni sulle stanze (danni, oggetti dimenticati, TV…): apertura, elenco e chiusura.

import { type Ctx, requireRole } from "./ctx.ts";
import { notFound } from "./errors.ts";
import { type Db, audit } from "./sql.ts";
import { nowS } from "./time.ts";

export type NewIncident = { roomId: number; cleaningId?: number; kind: string; note: string; userId: number };

export const openIncident = (db: Db, incident: NewIncident) =>
  db.run("INSERT INTO incidents(room_id,cleaning_id,kind,note,created_at,user_id) VALUES(?,?,?,?,?,?)",
    incident.roomId, incident.cleaningId, incident.kind, incident.note, nowS(), incident.userId);

export const resolveRoomIncidents = (db: Db, roomId: number, userId: number) =>
  db.run("UPDATE incidents SET status='resuelta', resolved_at=?, resolved_by=? WHERE room_id=? AND status='abierta'", nowS(), userId, roomId);

export function list(c: Ctx) {
  requireRole(c.user, "admin", "recepcion", "limpieza");
  const status = c.query.get("status") ?? "abierta";
  const incidents = c.db.all(
    `SELECT i.id, r.number, i.kind, i.note, i.created_at, u.name AS by, i.cleaning_id, i.room_id FROM incidents i
     JOIN rooms r ON r.id=i.room_id JOIN users u ON u.id=i.user_id WHERE i.status=? ORDER BY i.id DESC LIMIT 200`, status);
  return { incidents };
}

export function resolve(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const id = c.params[0];
  return c.tx(() => {
    const resolved = c.db.run("UPDATE incidents SET status='resuelta', resolved_at=?, resolved_by=? WHERE id=? AND status='abierta'", nowS(), c.user.id, id);
    if (resolved === 0) throw notFound("Reporte no encontrado o ya resuelto");
    audit(c.db, c.user.id, "reporte_resuelto", null, `reporte ${id}`);
    return { ok: true };
  });
}
