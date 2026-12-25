// Tablero, check-in, consumi, check-out, blocchi.

import { currentShift, validMethod } from "./cash";
import { type Ctx, adminApproval, checkAdminPin, isAdmin, requireRole } from "./ctx";
import { encrypt } from "./crypto";
import { ageOn, overtime, validGuestDoc } from "./logic";
import { complaintAlerts } from "./awards";
import { keyAlerts } from "./keys";
import { reminderAlerts } from "./reminders";
import { staffAlerts } from "./staff";
import { expiryAlerts, moveStock } from "./stock";
import { accountAlerts, coverage } from "./streaming";
import { externalRef, recordPayment } from "./billing";
import { Line, customer } from "./sunat";
import {
  type Db, MIN, addDays, arr, audit, bad, bool, conflict, dayRange, forbidden, hourPe, int, isDate, minutesBetween,
  notFound, nowS, obj, optStr, parseTs, peAt, setting, settingInt, soles, str, todayPe, ts, datePe,
} from "./util";

type OpenStay = {
  id: number; tariff_name: string; started_at: string; due_at: string; base_cents: number; pay_mode: string;
  extra_block_min: number; extra_price_cents: number; tolerance_min: number;
};

const openStay = (db: Db, roomId: number) =>
  db.one<OpenStay>(
    `SELECT s.id, t.name AS tariff_name, s.started_at, s.due_at, s.base_cents, s.pay_mode,
            t.extra_block_min, t.extra_price_cents, t.tolerance_min
     FROM stays s JOIN tariffs t ON t.id=s.tariff_id WHERE s.room_id=? AND s.status='abierta'`, roomId);

type Charge = { id: number; name: string; qty: number; unit_cents: number; igv: string };
/** Consumi addebitati alla stanza ancora senza scontrino. */
const unbilledCharges = (db: Db, stayId: number) =>
  db.all<Charge>(
    `SELECT s.id, p.name, s.qty, s.unit_cents, p.igv FROM sales s JOIN products p ON p.id=s.product_id
     WHERE s.stay_id=? AND s.mode='cargo' AND s.receipt_id IS NULL ORDER BY s.id`, stayId);

const paid = (db: Db, stayId: number) => db.val<number>("SELECT COALESCE(SUM(amount_cents),0) FROM payments WHERE stay_id=?", stayId);

function roomBasic(db: Db, id: number) {
  const r = db.one<{ number: string; state: string; type_id: number }>("SELECT number,state,type_id FROM rooms WHERE id=?", id);
  if (!r) throw notFound("Habitación no encontrada");
  return r;
}

const setState = (db: Db, id: number, state: string) =>
  db.run("UPDATE rooms SET state=?, state_since=? WHERE id=?", state, nowS(), id);

// ---------------- tablero ----------------

/** section: scheda (e sezione) da aprire con un tocco, es. "personal/pagos". */
type Alert = { level: string; kind: string; text: string; room_id?: number; section?: string };

export function board(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const { db } = c;
  const t = Date.now();
  const cov = coverage(db);
  const warnMin = settingInt(db, "aviso_vencimiento_min", 10);
  const maxClean = settingInt(db, "limpieza_max_min", 20);
  const alerts: Alert[] = [];

  type R = {
    id: number; number: string; name: string | null; type: string; type_id: number; jacuzzi: number; has_tv: number;
    state: string; state_since: string; note: string | null; incidents: number;
  };
  const base = db.all<R>(
    `SELECT r.id, r.number, r.name, rt.name AS type, r.type_id, rt.jacuzzi, rt.has_tv, r.state, r.state_since, r.note,
            (SELECT COUNT(*) FROM incidents i WHERE i.room_id=r.id AND i.status='abierta') AS incidents
     FROM rooms r JOIN room_types rt ON rt.id=r.type_id ORDER BY r.id`);

  const rooms = base.map((r) => {
    const v: Record<string, unknown> = { ...r, jacuzzi: r.jacuzzi === 1, has_tv: r.has_tv === 1 };
    if (r.has_tv === 1) v.streaming = cov.get(r.id) ?? "rojo";
    if (r.state === "ocupada") {
      const s = openStay(db, r.id);
      if (s) {
        const due = parseTs(s.due_at);
        const [, , extra] = overtime(due, t, s.extra_block_min, s.extra_price_cents, s.tolerance_min);
        const charges = unbilledCharges(db, s.id).reduce((x, ch) => x + ch.qty * ch.unit_cents, 0);
        const minsLeft = minutesBetween(t, due);
        if (minsLeft < 0) alerts.push({ level: "alta", kind: "excedido", room_id: r.id, text: `${r.number}: excedida ${-minsLeft} min` });
        else if (minsLeft <= warnMin) alerts.push({ level: "media", kind: "vence", room_id: r.id, text: `${r.number}: vence en ${minsLeft} min` });
        v.stay = {
          id: s.id, tariff: s.tariff_name, started_at: s.started_at, due_at: s.due_at, base_cents: s.base_cents,
          pay_mode: s.pay_mode, charges_cents: charges, extra_cents: extra, paid_cents: paid(db, s.id),
        };
      }
    }
    if (r.state === "limpiando") {
      const cl = db.one<{ by: string; started_at: string; orphan: number }>(
        `SELECT u.name AS by, c.started_at, c.orphan FROM cleanings c JOIN users u ON u.id=c.user_id
         WHERE c.room_id=? AND c.finished_at IS NULL ORDER BY c.id DESC LIMIT 1`, r.id);
      if (cl) {
        const mins = minutesBetween(parseTs(cl.started_at), t);
        if (mins > maxClean) alerts.push({ level: "media", kind: "limpieza_lenta", room_id: r.id, text: `${r.number}: limpieza lleva ${mins} min (${cl.by})` });
        v.cleaning = { by: cl.by, started_at: cl.started_at, orphan: cl.orphan === 1 };
      }
    }
    return v;
  });

  // alert generali
  const shiftOpen = currentShift(db) != null;
  if (!shiftOpen) alerts.unshift({ level: "alta", kind: "caja", text: "Caja cerrada: ábrela para cobrar" });
  const [d0, d1] = dayRange(todayPe());
  for (const { number } of db.all<{ number: string }>(
    "SELECT r.number FROM cleanings c JOIN rooms r ON r.id=c.room_id WHERE c.orphan=1 AND c.started_at>=? AND c.started_at<?", d0, d1)) {
    alerts.push({ level: "alta", kind: "sin_turno", text: `${number}: limpieza sin turno registrado` });
  }
  const stale = db.val("SELECT COUNT(*) FROM receipts WHERE status='pendiente' AND created_at < ?", ts(t - 30 * MIN));
  if (stale > 0) alerts.push({ level: "media", kind: "sunat", text: `${stale} comprobantes sin enviar a SUNAT` });
  const rejected = db.val("SELECT COUNT(*) FROM receipts WHERE status='rechazado'");
  if (rejected > 0) alerts.push({ level: "alta", kind: "sunat", text: `${rejected} comprobantes rechazados` });
  const low = db.all<{ name: string; stock: number }>("SELECT name,stock FROM products WHERE active=1 AND stock IS NOT NULL AND stock<=min_stock");
  if (low.length) alerts.push({ level: "media", kind: "stock", text: `Stock bajo: ${low.map((p) => `${p.name} (${p.stock})`).join(", ")}`, section: isAdmin(c.user) ? "almacen" : undefined });
  alerts.push(...accountAlerts(db));
  if (isAdmin(c.user)) {
    alerts.push(...[...reminderAlerts(db), ...keyAlerts(db), ...staffAlerts(db), ...complaintAlerts(db)].map((a) => ({ ...a, kind: "personal", section: `personal/${a.section}` })));
    alerts.push(...expiryAlerts(db).map((a) => ({ ...a, kind: "vencimiento", section: "almacen" })));
  }

  const tariffs = db.all(
    `SELECT id,type_id,name,kind,minutes,price_cents,extra_block_min,extra_price_cents,tolerance_min
     FROM tariffs WHERE active=1 ORDER BY type_id, minutes`);

  return {
    now: ts(t), sede: setting(db, "sede_nombre"), shift_open: shiftOpen,
    registro_obligatorio: setting(db, "registro_obligatorio") === "1",
    boleta_identificar_desde: settingInt(db, "boleta_identificar_desde", 70000),
    rooms, tariffs, alerts,
  };
}

// ---------------- check-in ----------------

type Guest = { name: string; doc_type: string; doc: string; birthdate: string; nationality?: string | null };

function guest(v: unknown): Guest {
  const o = obj(v);
  const g: Guest = { name: str(o.name), doc_type: str(o.doc_type), doc: str(o.doc), birthdate: str(o.birthdate) };
  const nat = optStr(o.nationality);
  if (nat != null) g.nationality = nat;
  return g;
}

export async function checkin(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const id = c.params[0];
  const tariffId = int(c.body.tariff_id);
  const guests = arr(c.body.guests).map(guest);
  const payMode = str(c.body.pay_mode);
  const cust = customer(c.body.receipt);
  const extRef = externalRef(c.body.external_ref);

  // Registro ospiti (Reglamento de Establecimientos de Hospedaje) e blocco dei minori.
  // Il rifiuto per minore resta in audit: si scrive fuori dalla transazione del check-in.
  const today = todayPe();
  for (const g of guests) {
    if (g.name.trim().length < 3) throw bad("Falta el nombre completo del huésped");
    const dt = g.doc_type.toUpperCase();
    if (!validGuestDoc(dt, g.doc)) throw bad(`${dt} no válido: ${g.doc}`);
    if (!isDate(g.birthdate)) throw bad("Fecha de nacimiento no válida");
  }
  const guestsEnc = guests.length ? await encrypt(await c.key(), JSON.stringify(guests)) : null;

  const out = c.tx(() => {
    const { db } = c;
    const room = roomBasic(db, id);
    if (room.state !== "libre") throw conflict(`La ${room.number} no está libre`);
    const tf = db.one<{ name: string; kind: string; minutes: number; price_cents: number; type_id: number }>(
      "SELECT name,kind,minutes,price_cents,type_id FROM tariffs WHERE id=? AND active=1", tariffId);
    if (!tf) throw bad("Tarifa no válida");
    if (tf.type_id !== room.type_id) throw bad("La tarifa no corresponde al tipo de habitación");
    if (setting(db, "registro_obligatorio") === "1" && !guests.length) {
      throw bad("Registra al menos un huésped (documento y fecha de nacimiento)");
    }
    if (guests.some((g) => ageOn(g.birthdate, today) < 18)) return { minor: true as const };

    if (!["adelantado", "al_salir"].includes(payMode)) throw bad("Modo de pago no válido");
    const shift = currentShift(db);
    let method: string | null = null;
    if (payMode === "adelantado") {
      if (shift == null) throw bad("Abre la caja antes de cobrar");
      method = validMethod(c.body.method);
    }

    const t = Date.now();
    let due: number;
    if (tf.kind === "pernocte") {
      // fino alle 08:00 (ora del Perù)
      const day = hourPe(t) >= 8 ? addDays(datePe(t), 1) : datePe(t);
      due = peAt(day, 8);
    } else {
      due = t + tf.minutes * MIN;
    }

    const stayId = db.insert(
      `INSERT INTO stays(room_id,tariff_id,started_at,due_at,base_cents,pay_mode,guests_enc,guests_count,user_id)
       VALUES(?,?,?,?,?,?,?,?,?)`,
      id, tariffId, ts(t), ts(due), tf.price_cents, payMode, guestsEnc, guests.length, c.user.id);

    let receipt: unknown = null;
    if (payMode === "adelantado") {
      const lines = [Line(`Servicio de alojamiento ${tf.name}`, 1, tf.price_cents, "gravado")];
      receipt = recordPayment(db, c.features, {
        userId: c.user.id, shift: shift!, method: method!, lines, stayId, customer: cust, externalRef: extRef,
      }).receipt;
    }
    setState(db, id, "ocupada");
    audit(db, c.user.id, "checkin", id, `${room.number} · ${tf.name} · ${soles(tf.price_cents)} · ${payMode}`);
    return { minor: false as const, res: { stay_id: stayId, due_at: ts(due), receipt } };
  });

  if (out.minor) {
    audit(c.db, c.user.id, "menor_bloqueado", id, "check-in rechazado: huésped menor de edad");
    throw forbidden("No se permite el ingreso de menores de edad");
  }
  return out.res;
}

// ---------------- consumo alla stanza ----------------

export function charge(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const id = c.params[0];
  const productId = int(c.body.product_id);
  const qty = int(c.body.qty);
  if (qty < 1 || qty > 50) throw bad("Cantidad no válida");
  return c.tx(() => {
    const { db } = c;
    const { number } = roomBasic(db, id);
    const s = openStay(db, id);
    if (!s) throw conflict(`La ${number} no tiene turno abierto`);
    const p = db.one<{ name: string; price_cents: number }>(
      "SELECT name,price_cents FROM products WHERE id=? AND active=1 AND amenity=0", productId);
    if (!p) throw bad("Producto no disponible");
    moveStock(db, c.user.id, productId, -qty, "venta", { note: `habitación ${number}` });
    db.run("INSERT INTO sales(stay_id,product_id,qty,unit_cents,mode,created_at,user_id) VALUES(?,?,?,?,'cargo',?,?)",
      s.id, productId, qty, p.price_cents, nowS(), c.user.id);
    audit(db, c.user.id, "cargo", id, `${number} · ${qty} x ${p.name}`);
    return { ok: true };
  });
}

// ---------------- check-out ----------------

function buildQuote(db: Db, s: OpenStay, waive: boolean) {
  const [minsOver, blocks, extra] = overtime(parseTs(s.due_at), Date.now(), s.extra_block_min, s.extra_price_cents, s.tolerance_min);
  const charges = unbilledCharges(db, s.id);
  const lines: Line[] = [];
  if (s.pay_mode === "al_salir") lines.push(Line(`Servicio de alojamiento ${s.tariff_name}`, 1, s.base_cents, "gravado"));
  const chargedExtra = waive ? 0 : extra;
  if (chargedExtra > 0) lines.push(Line(`Tiempo adicional (${s.extra_block_min} min)`, blocks, s.extra_price_cents, "gravado"));
  for (const ch of charges) lines.push(Line(ch.name, ch.qty, ch.unit_cents, ch.igv));
  const due = lines.reduce((x, l) => x + l.total_cents, 0);
  const quote = {
    stay_id: s.id, tariff: s.tariff_name, started_at: s.started_at, due_at: s.due_at, pay_mode: s.pay_mode,
    base_cents: s.base_cents, minutes_over: minsOver, extra_blocks: blocks, extra_cents: extra,
    tolerance_min: s.tolerance_min, waived: waive,
    charges: charges.map((ch) => ({ name: ch.name, qty: ch.qty, unit_cents: ch.unit_cents })),
    paid_cents: paid(db, s.id), to_pay_cents: due, lines,
  };
  return { quote, lines, saleIds: charges.map((ch) => ch.id), chargedExtra, fullExtra: extra };
}

export function quote(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const id = c.params[0];
  const { number } = roomBasic(c.db, id);
  const s = openStay(c.db, id);
  if (!s) throw conflict(`La ${number} no tiene turno abierto`);
  return buildQuote(c.db, s, false).quote;
}

export async function checkout(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const id = c.params[0];
  const waive = bool(c.body.waive);
  const cust = customer(c.body.receipt);
  const extRef = externalRef(c.body.external_ref);
  const approval = waive ? await adminApproval(c.db, c.body.waive_pin) : null;
  return c.tx(() => {
    const { db } = c;
    const { number } = roomBasic(db, id);
    const s = openStay(db, id);
    if (!s) throw conflict(`La ${number} no tiene turno abierto`);
    const approver = waive ? checkAdminPin(db, approval) : null;
    const { lines, saleIds, chargedExtra, fullExtra } = buildQuote(db, s, waive);
    const total = lines.reduce((x, l) => x + l.total_cents, 0);

    let receipt: unknown = null;
    if (total > 0) {
      const shift = currentShift(db);
      if (shift == null) throw bad("Abre la caja antes de cobrar");
      const method = validMethod(c.body.method);
      receipt = recordPayment(db, c.features, {
        userId: c.user.id, shift, method, lines, stayId: s.id, saleIds, customer: cust, externalRef: extRef,
      }).receipt;
    }
    const waived = waive ? fullExtra : 0;
    db.run("UPDATE stays SET status='cerrada', ended_at=?, extra_cents=?, waived_extra_cents=? WHERE id=?",
      nowS(), chargedExtra, waived, s.id);
    setState(db, id, "por_limpiar");
    if (approver != null) audit(db, c.user.id, "condonacion", id, `${number} · tiempo extra ${soles(waived)} condonado · autoriza admin ${approver}`);
    audit(db, c.user.id, "checkout", id, `${number} · cobrado ${soles(total)}`);
    return { charged_cents: total, receipt };
  });
}

// ---------------- blocco / manutenzione ----------------

export function block(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const id = c.params[0];
  const note = str(c.body.note).trim();
  return c.tx(() => {
    const { db } = c;
    const { number, state } = roomBasic(db, id);
    if (!["libre", "por_limpiar"].includes(state)) throw conflict(`La ${number} no se puede bloquear ahora (${state})`);
    if (note.length < 3) throw bad("Escribe el motivo");
    db.run("UPDATE rooms SET note=? WHERE id=?", note, id);
    db.run("INSERT INTO incidents(room_id,kind,note,created_at,user_id) VALUES(?,'otro',?,?,?)", id, note, nowS(), c.user.id);
    setState(db, id, "bloqueada");
    audit(db, c.user.id, "bloqueo", id, note);
    return { ok: true };
  });
}

export async function unblock(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const id = c.params[0];
  const approval = isAdmin(c.user) ? null : await adminApproval(c.db, c.body.pin);
  return c.tx(() => {
    const { db } = c;
    const approver = isAdmin(c.user) ? c.user.id : checkAdminPin(db, approval);
    const { number, state } = roomBasic(db, id);
    if (state !== "bloqueada") throw conflict(`La ${number} no está bloqueada`);
    db.run("UPDATE incidents SET status='resuelta', resolved_at=?, resolved_by=? WHERE room_id=? AND status='abierta'", nowS(), approver, id);
    db.run("UPDATE rooms SET note=NULL WHERE id=?", id);
    // dopo una manutenzione si pulisce sempre prima di vendere
    setState(db, id, "por_limpiar");
    audit(db, c.user.id, "desbloqueo", id, `${number} · autoriza admin ${approver}`);
    return { ok: true };
  });
}
