// Tablero della reception: stato di ogni stanza e avvisi.

import { currentShift } from "./cash.ts";
import { type Ctx, requireRole } from "./ctx.ts";
import { activeOrders, orderAlerts } from "./orders.ts";
import { ROOM_ORDER } from "./room-state.ts";
import { type Db, setting, settingInt } from "./sql.ts";
import { openStay, paidCents, stayOvertime, unbilledCharges } from "./stay.ts";
import { accountAlerts, coverage } from "./streaming.ts";
import { MIN, dayRange, minutesBetween, parseTs, todayPe, ts } from "./time.ts";

const STALE_RECEIPT_MIN = 30;

type Alert = { level: "alta" | "media"; kind: string; text: string; room_id?: number };
type RoomRow = {
  id: number; number: string; name: string | null; type: string; type_id: number; jacuzzi: number; has_tv: number;
  state: string; state_since: string; note: string | null; incidents: number;
};

// ---------------- stanze ----------------

function stayView(db: Db, room: RoomRow, now: number, alerts: Alert[]) {
  const stay = openStay(db, room.id);
  if (!stay) return undefined;
  const minutesLeft = minutesBetween(now, parseTs(stay.due_at));
  const warnMinutes = settingInt(db, "aviso_vencimiento_min", 10);
  if (minutesLeft < 0) alerts.push({ level: "alta", kind: "excedido", room_id: room.id, text: `${room.number}: excedida ${-minutesLeft} min` });
  else if (minutesLeft <= warnMinutes) alerts.push({ level: "media", kind: "vence", room_id: room.id, text: `${room.number}: vence en ${minutesLeft} min` });
  return {
    id: stay.id, tariff: stay.tariff_name, started_at: stay.started_at, due_at: stay.due_at, base_cents: stay.base_cents, pay_mode: stay.pay_mode,
    charges_cents: unbilledCharges(db, stay.id).reduce((sum, charge) => sum + charge.qty * charge.unit_cents, 0),
    extra_cents: stayOvertime(stay, now).cents,
    paid_cents: paidCents(db, stay.id),
  };
}

function cleaningView(db: Db, room: RoomRow, now: number, alerts: Alert[]) {
  const cleaning = db.one<{ by: string; started_at: string; orphan: number }>(
    `SELECT u.name AS by, c.started_at, c.orphan FROM cleanings c JOIN users u ON u.id=c.user_id
     WHERE c.room_id=? AND c.finished_at IS NULL ORDER BY c.id DESC LIMIT 1`, room.id);
  if (!cleaning) return undefined;
  const minutes = minutesBetween(parseTs(cleaning.started_at), now);
  if (minutes > settingInt(db, "limpieza_max_min", 20)) {
    alerts.push({ level: "media", kind: "limpieza_lenta", room_id: room.id, text: `${room.number}: limpieza lleva ${minutes} min (${cleaning.by})` });
  }
  return { ...cleaning, orphan: cleaning.orphan === 1 };
}

/** Le stanze come le mostra il tablero. Aggiunge ad `alerts` gli avvisi di ogni stanza. */
function roomViews(db: Db, now: number, alerts: Alert[]) {
  const streaming = coverage(db);
  const rooms = db.all<RoomRow>(
    `SELECT r.id, r.number, r.name, rt.name AS type, r.type_id, rt.jacuzzi, rt.has_tv, r.state, r.state_since, r.note,
            (SELECT COUNT(*) FROM incidents i WHERE i.room_id=r.id AND i.status='abierta') AS incidents
     FROM rooms r JOIN room_types rt ON rt.id=r.type_id WHERE r.active=1 ORDER BY ${ROOM_ORDER}`);
  // le chiavi undefined non compaiono nel JSON
  return rooms.map((room) => ({
    ...room, jacuzzi: room.jacuzzi === 1, has_tv: room.has_tv === 1,
    streaming: room.has_tv === 1 ? streaming.get(room.id) ?? "rojo" : undefined,
    stay: room.state === "ocupada" ? stayView(db, room, now, alerts) : undefined,
    cleaning: room.state === "limpiando" ? cleaningView(db, room, now, alerts) : undefined,
  }));
}

// ---------------- avvisi generali ----------------

function orphanAlerts(db: Db): Alert[] {
  const [from, to] = dayRange(todayPe());
  return db.all<{ number: string }>(
    "SELECT r.number FROM cleanings c JOIN rooms r ON r.id=c.room_id WHERE c.orphan=1 AND c.started_at>=? AND c.started_at<?", from, to,
  ).map(({ number }) => ({ level: "alta", kind: "sin_turno", text: `${number}: limpieza sin turno registrado` }));
}

function receiptAlerts(db: Db, now: number): Alert[] {
  const alerts: Alert[] = [];
  const stale = db.val("SELECT COUNT(*) FROM receipts WHERE status='pendiente' AND created_at < ?", ts(now - STALE_RECEIPT_MIN * MIN));
  if (stale > 0) alerts.push({ level: "media", kind: "sunat", text: `${stale} comprobantes sin enviar a SUNAT` });
  const rejected = db.val("SELECT COUNT(*) FROM receipts WHERE status='rechazado'");
  if (rejected > 0) alerts.push({ level: "alta", kind: "sunat", text: `${rejected} comprobantes rechazados` });
  return alerts;
}

function stockAlerts(db: Db): Alert[] {
  const low = db.all<{ name: string; stock: number }>("SELECT name,stock FROM products WHERE active=1 AND stock IS NOT NULL AND stock<=min_stock");
  if (!low.length) return [];
  return [{ level: "media", kind: "stock", text: `Stock bajo: ${low.map((p) => `${p.name} (${p.stock})`).join(", ")}` }];
}

export function board(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const { db } = c;
  const now = Date.now();
  const shiftOpen = currentShift(db) != null;
  const cashAlerts: Alert[] = shiftOpen ? [] : [{ level: "alta", kind: "caja", text: "Caja cerrada: ábrela para cobrar" }];
  const roomAlerts: Alert[] = [];
  const rooms = roomViews(db, now, roomAlerts);
  return {
    now: ts(now), sede: setting(db, "sede_nombre"), shift_open: shiftOpen,
    registro_obligatorio: setting(db, "registro_obligatorio") === "1",
    boleta_identificar_desde: settingInt(db, "boleta_identificar_desde", 70000),
    rooms,
    active_orders: activeOrders(db).length,
    tariffs: db.all(
      `SELECT id,type_id,name,kind,minutes,price_cents,extra_block_min,extra_price_cents,tolerance_min
       FROM tariffs WHERE active=1 ORDER BY type_id, minutes`),
    alerts: [...cashAlerts, ...orderAlerts(db, now), ...roomAlerts, ...orphanAlerts(db), ...receiptAlerts(db, now), ...stockAlerts(db), ...accountAlerts(db)],
  };
}
