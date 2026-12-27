// Operazioni su una stanza: check-in, consumi, check-out, blocchi.

import { externalRef, recordPayment } from "./billing.ts";
import { requireOpenShift, validMethod } from "./cash.ts";
import { encrypt } from "./crypto.ts";
import { type Ctx, adminApproval, checkAdminPin, isAdmin, requireRole } from "./ctx.ts";
import { bad, conflict, forbidden } from "./errors.ts";
import { openIncident, resolveRoomIncidents } from "./incidents.ts";
import { arr, bool, int, obj, optStr, str } from "./input.ts";
import { ageOn, dueTime, soles, validGuestDoc } from "./logic.ts";
import { openOrder, orderNote, requireNoActiveOrders } from "./orders.ts";
import { takeFromStock } from "./pos.ts";
import { getRoom, setRoomNote, setRoomState } from "./room-state.ts";
import { type Db, audit, setting } from "./sql.ts";
import { buildBill, paidCents, requireOpenStay } from "./stay.ts";
import { customer, lodgingLine } from "./sunat.ts";
import { isDate, nowS, todayPe, ts } from "./time.ts";

const ADULT_AGE = 18;
const MAX_CHARGE_QTY = 50;
const PAY_MODES = ["adelantado", "al_salir"];

// ---------------- check-in ----------------

type Guest = { name: string; doc_type: string; doc: string; birthdate: string; nationality?: string };
type Tariff = { name: string; kind: string; minutes: number; price_cents: number; type_id: number };

function parseGuest(value: unknown): Guest {
  const o = obj(value);
  const guest: Guest = { name: str(o.name), doc_type: str(o.doc_type), doc: str(o.doc), birthdate: str(o.birthdate) };
  const nationality = optStr(o.nationality);
  return nationality == null ? guest : { ...guest, nationality };
}

/** Registro ospiti (Reglamento de Establecimientos de Hospedaje). */
function validateGuest({ name, doc_type, doc, birthdate }: Guest) {
  if (name.trim().length < 3) throw bad("Falta el nombre completo del huésped");
  const docType = doc_type.toUpperCase();
  if (!validGuestDoc(docType, doc)) throw bad(`${docType} no válido: ${doc}`);
  if (!isDate(birthdate)) throw bad("Fecha de nacimiento no válida");
}

function tariffForRoom(db: Db, tariffId: number, roomTypeId: number): Tariff {
  const tariff = db.one<Tariff>("SELECT name,kind,minutes,price_cents,type_id FROM tariffs WHERE id=? AND active=1", tariffId);
  if (!tariff) throw bad("Tarifa no válida");
  if (tariff.type_id !== roomTypeId) throw bad("La tarifa no corresponde al tipo de habitación");
  return tariff;
}

export async function checkin(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const roomId = c.params[0];
  const tariffId = int(c.body.tariff_id);
  const guests = arr(c.body.guests).map(parseGuest);
  const payMode = str(c.body.pay_mode);
  const buyer = customer(c.body.receipt);
  const receiptRef = externalRef(c.body.external_ref);
  guests.forEach(validateGuest);
  const today = todayPe();
  const hasMinor = guests.some((guest) => ageOn(guest.birthdate, today) < ADULT_AGE);
  const guestsEnc = guests.length ? await encrypt(await c.key(), JSON.stringify(guests)) : null;

  const stay = c.tx(() => {
    const { db } = c;
    const room = getRoom(db, roomId);
    if (room.state !== "libre") throw conflict(`La ${room.number} no está libre`);
    const tariff = tariffForRoom(db, tariffId, room.type_id);
    if (setting(db, "registro_obligatorio") === "1" && !guests.length) {
      throw bad("Registra al menos un huésped (documento y fecha de nacimiento)");
    }
    if (hasMinor) return null;
    if (!PAY_MODES.includes(payMode)) throw bad("Modo de pago no válido");
    const payment = payMode === "adelantado" ? { shift: requireOpenShift(db), method: validMethod(c.body.method) } : null;

    const now = Date.now();
    const dueAt = ts(dueTime(tariff.kind, tariff.minutes, now));
    const stayId = db.insert(
      `INSERT INTO stays(room_id,tariff_id,started_at,due_at,base_cents,pay_mode,guests_enc,guests_count,user_id)
       VALUES(?,?,?,?,?,?,?,?,?)`,
      roomId, tariffId, ts(now), dueAt, tariff.price_cents, payMode, guestsEnc, guests.length, c.user.id);
    const receipt = payment && recordPayment(db, c.features, {
      ...payment, userId: c.user.id, stayId, customer: buyer, externalRef: receiptRef,
      lines: [lodgingLine(tariff.name, tariff.price_cents)],
    }).receipt;
    setRoomState(db, roomId, "ocupada");
    audit(db, c.user.id, "checkin", roomId, `${room.number} · ${tariff.name} · ${soles(tariff.price_cents)} · ${payMode}`);
    return { stay_id: stayId, due_at: dueAt, receipt };
  });

  if (!stay) {
    // il rifiuto resta in audit: si scrive fuori dalla transazione del check-in, che non ha salvato nulla
    audit(c.db, c.user.id, "menor_bloqueado", roomId, "check-in rechazado: huésped menor de edad");
    throw forbidden("No se permite el ingreso de menores de edad");
  }
  return stay;
}

// ---------------- consumo alla stanza ----------------

export function charge(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const roomId = c.params[0];
  const productId = int(c.body.product_id);
  const qty = int(c.body.qty);
  const note = orderNote(c.body.note);
  if (qty < 1 || qty > MAX_CHARGE_QTY) throw bad("Cantidad no válida");
  return c.tx(() => {
    const { db } = c;
    const { number, stay } = requireOpenStay(db, roomId);
    const product = takeFromStock(db, productId, qty);
    const saleId = db.insert("INSERT INTO sales(stay_id,product_id,qty,unit_cents,mode,created_at,user_id) VALUES(?,?,?,?,'cargo',?,?)",
      stay.id, productId, qty, product.price_cents, nowS(), c.user.id);
    audit(db, c.user.id, "cargo", roomId, `${number} · ${qty} x ${product.name}`);
    if (product.room_service) openOrder(db, { userId: c.user.id, roomId, stayId: stay.id, saleId, productId, qty, priceCents: product.price_cents, note });
    return { ok: true };
  });
}

// ---------------- check-out ----------------

export function quote(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const { stay } = requireOpenStay(c.db, c.params[0]);
  const { extra, charges, lines, total } = buildBill(c.db, stay, false);
  return {
    stay_id: stay.id, tariff: stay.tariff_name, started_at: stay.started_at, due_at: stay.due_at, pay_mode: stay.pay_mode,
    base_cents: stay.base_cents, minutes_over: extra.minutesOver, extra_blocks: extra.blocks, extra_cents: extra.cents,
    tolerance_min: stay.tolerance_min, waived: false,
    charges: charges.map(({ name, qty, unit_cents }) => ({ name, qty, unit_cents })),
    paid_cents: paidCents(c.db, stay.id), to_pay_cents: total, lines,
  };
}

export async function checkout(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const roomId = c.params[0];
  const waiveExtra = bool(c.body.waive);
  const buyer = customer(c.body.receipt);
  const receiptRef = externalRef(c.body.external_ref);
  const approval = waiveExtra ? await adminApproval(c.db, c.body.waive_pin) : null;
  return c.tx(() => {
    const { db } = c;
    const { number, stay } = requireOpenStay(db, roomId);
    requireNoActiveOrders(db, roomId);
    const approver = waiveExtra ? checkAdminPin(db, approval) : null;
    const bill = buildBill(db, stay, waiveExtra);

    const receipt = bill.total > 0
      ? recordPayment(db, c.features, {
        userId: c.user.id, shift: requireOpenShift(db), method: validMethod(c.body.method), lines: bill.lines,
        stayId: stay.id, saleIds: bill.charges.map((sale) => sale.id), customer: buyer, externalRef: receiptRef,
      }).receipt
      : null;
    db.run("UPDATE stays SET status='cerrada', ended_at=?, extra_cents=?, waived_extra_cents=? WHERE id=?",
      nowS(), bill.chargedExtra, bill.waivedExtra, stay.id);
    setRoomState(db, roomId, "por_limpiar");
    if (approver != null) {
      audit(db, c.user.id, "condonacion", roomId, `${number} · tiempo extra ${soles(bill.waivedExtra)} condonado · autoriza admin ${approver}`);
    }
    audit(db, c.user.id, "checkout", roomId, `${number} · cobrado ${soles(bill.total)}`);
    return { charged_cents: bill.total, receipt };
  });
}

// ---------------- blocco / manutenzione ----------------

export function block(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const roomId = c.params[0];
  const note = str(c.body.note).trim();
  return c.tx(() => {
    const { db } = c;
    const { number, state } = getRoom(db, roomId);
    if (state !== "libre" && state !== "por_limpiar") throw conflict(`La ${number} no se puede bloquear ahora (${state})`);
    if (note.length < 3) throw bad("Escribe el motivo");
    setRoomNote(db, roomId, note);
    openIncident(db, { roomId, kind: "otro", note, userId: c.user.id });
    setRoomState(db, roomId, "bloqueada");
    audit(db, c.user.id, "bloqueo", roomId, note);
    return { ok: true };
  });
}

export async function unblock(c: Ctx) {
  requireRole(c.user, "admin", "recepcion");
  const roomId = c.params[0];
  const approval = isAdmin(c.user) ? null : await adminApproval(c.db, c.body.pin);
  return c.tx(() => {
    const { db } = c;
    const approver = isAdmin(c.user) ? c.user.id : checkAdminPin(db, approval);
    const { number, state } = getRoom(db, roomId);
    if (state !== "bloqueada") throw conflict(`La ${number} no está bloqueada`);
    resolveRoomIncidents(db, roomId, approver);
    setRoomNote(db, roomId, null);
    // dopo una manutenzione si pulisce sempre prima di vendere
    setRoomState(db, roomId, "por_limpiar");
    audit(db, c.user.id, "desbloqueo", roomId, `${number} · autoriza admin ${approver}`);
    return { ok: true };
  });
}
