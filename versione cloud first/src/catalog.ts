// Stanze, tipi e tariffe: l'amministratore li crea, li modifica e li toglie.
// Quello che ha uno storico non si cancella: si disattiva, così report e turni passati restano interi.

import { type Ctx, requireRole } from "./ctx.ts";
import { bad, conflict, notFound } from "./errors.ts";
import { arr, bool, clean, int, optInt, str } from "./input.ts";
import { soles } from "./logic.ts";
import { ROOM_ORDER, getRoom } from "./room-state.ts";
import { type Db, audit } from "./sql.ts";
import { nowS } from "./time.ts";

const ROOM_NUMBER = /^[A-Z0-9-]{1,8}$/;
const MAX_NAME = 40;
const MAX_NEW_ROOMS = 100;
const DAY_MINUTES = 24 * 60;
const MAX_PRICE_CENTS = 10_000_000;
/** Un pernocte finisce alle 08:00 (logic.ts): i minuti servono solo a metterlo in ordine. */
const OVERNIGHT_MINUTES = 600;

const exists = (db: Db, sql: string, id: number) => db.val(`SELECT EXISTS(${sql})`, id) === 1;

export function get(c: Ctx) {
  requireRole(c.user, "admin");
  const flag = (value: unknown) => value === 1;
  return {
    types: c.db.all("SELECT id,name,jacuzzi,has_tv FROM room_types ORDER BY id")
      .map((type) => ({ ...type, jacuzzi: flag(type.jacuzzi), has_tv: flag(type.has_tv) })),
    rooms: c.db.all(`SELECT r.id,r.number,r.name,r.type_id,r.active FROM rooms r ORDER BY r.active DESC, ${ROOM_ORDER}`)
      .map((room) => ({ ...room, active: flag(room.active) })),
    tariffs: c.db.all(
      `SELECT id,type_id,name,kind,minutes,price_cents,extra_block_min,extra_price_cents,tolerance_min
       FROM tariffs WHERE active=1 ORDER BY type_id, minutes`),
  };
}

// ---------------- tipi ----------------

function requireType(db: Db, id: number) {
  const type = db.one<{ name: string }>("SELECT name FROM room_types WHERE id=?", id);
  if (!type) throw notFound("Tipo de habitación no encontrado");
  return type;
}

export function saveType(c: Ctx) {
  requireRole(c.user, "admin");
  const id = optInt(c.body.id);
  const name = clean(c.body.name);
  const jacuzzi = bool(c.body.jacuzzi), hasTv = bool(c.body.has_tv);
  if (!name || name.length > MAX_NAME) throw bad("Escribe el nombre del tipo");
  return c.tx(() => {
    const { db } = c;
    audit(db, c.user.id, "tipo_habitacion", null, name);
    if (id == null) return { id: db.insert("INSERT INTO room_types(name,jacuzzi,has_tv) VALUES(?,?,?)", name, jacuzzi, hasTv) };
    requireType(db, id);
    db.run("UPDATE room_types SET name=?,jacuzzi=?,has_tv=? WHERE id=?", name, jacuzzi, hasTv, id);
    return { id };
  });
}

export function removeType(c: Ctx) {
  requireRole(c.user, "admin");
  const id = c.params[0];
  return c.tx(() => {
    const { db } = c;
    const { name } = requireType(db, id);
    if (exists(db, "SELECT 1 FROM rooms WHERE type_id=?", id)) throw conflict(`Hay habitaciones de tipo ${name}: cámbiales el tipo primero`);
    if (exists(db, "SELECT 1 FROM stays s JOIN tariffs t ON t.id=s.tariff_id WHERE t.type_id=?", id)) {
      throw conflict(`${name} tiene turnos en el historial: no se puede quitar`);
    }
    db.run("DELETE FROM tariffs WHERE type_id=?", id);
    db.run("DELETE FROM room_types WHERE id=?", id);
    audit(db, c.user.id, "tipo_habitacion", null, `${name} quitado`);
    return { ok: true };
  });
}

// ---------------- stanze ----------------

function roomNumber(value: unknown): string {
  const number = str(value).trim().toUpperCase();
  if (!ROOM_NUMBER.test(number)) throw bad(`Número de habitación no válido: «${number}» (hasta 8 letras, números o guion)`);
  return number;
}

function roomName(value: unknown): string | null {
  const name = clean(value);
  if (name && name.length > MAX_NAME) throw bad(`Nombre demasiado largo (máximo ${MAX_NAME})`);
  return name;
}

function requireFreeNumber(db: Db, number: string, roomId: number | null) {
  const taken = db.one<{ active: number }>("SELECT active FROM rooms WHERE number=? AND id IS NOT ?", number, roomId);
  if (taken) throw conflict(`La ${number} ya existe${taken.active ? "" : " (desactivada: puedes reactivarla)"}`);
}

/** Una o molte in una volta: o si creano tutte o nessuna. */
export function createRooms(c: Ctx) {
  requireRole(c.user, "admin");
  const numbers = [...new Set(arr(c.body.numbers).map(roomNumber))];
  const typeId = int(c.body.type_id, "Elige el tipo");
  const name = roomName(c.body.name);
  if (!numbers.length || numbers.length > MAX_NEW_ROOMS) throw bad(`Escribe de 1 a ${MAX_NEW_ROOMS} números de habitación`);
  return c.tx(() => {
    const { db } = c;
    const type = requireType(db, typeId);
    for (const number of numbers) {
      requireFreeNumber(db, number, null);
      db.run("INSERT INTO rooms(number,name,type_id,state,state_since) VALUES(?,?,?,'libre',?)", number, name, typeId, nowS());
    }
    audit(db, c.user.id, "habitacion", null, `${numbers.join(", ")} creadas · ${type.name}`);
    return { created: numbers.length };
  });
}

/** Modifica o riattiva. */
export function updateRoom(c: Ctx) {
  requireRole(c.user, "admin");
  const id = c.params[0];
  const number = roomNumber(c.body.number);
  const typeId = int(c.body.type_id, "Elige el tipo");
  const name = roomName(c.body.name);
  return c.tx(() => {
    const { db } = c;
    if (!exists(db, "SELECT 1 FROM rooms WHERE id=?", id)) throw notFound("Habitación no encontrada");
    requireFreeNumber(db, number, id);
    const type = requireType(db, typeId);
    db.run("UPDATE rooms SET number=?,name=?,type_id=?,active=1 WHERE id=?", number, name, typeId, id);
    audit(db, c.user.id, "habitacion", null, `${number} · ${type.name}`);
    return { ok: true };
  });
}

/** audit compreso: l'id di una stanza cancellata può essere riusato e le sue righe finirebbero su un'altra. */
const ROOM_HISTORY = ["stays", "cleanings", "incidents", "audit"];

/** Cancella una stanza mai usata; con uno storico la disattiva. */
export function removeRoom(c: Ctx) {
  requireRole(c.user, "admin");
  const id = c.params[0];
  return c.tx(() => {
    const { db } = c;
    const { number, state } = getRoom(db, id);
    if (state === "ocupada" || state === "limpiando") throw conflict(`La ${number} está ${state}: espera a que termine`);
    const used = ROOM_HISTORY.some((table) => exists(db, `SELECT 1 FROM ${table} WHERE room_id=?`, id));
    db.run("DELETE FROM room_streaming WHERE room_id=?", id);
    if (used) db.run("UPDATE rooms SET active=0 WHERE id=?", id);
    else db.run("DELETE FROM rooms WHERE id=?", id);
    audit(db, c.user.id, "habitacion", used ? id : null, `${number} ${used ? "desactivada" : "borrada"}`);
    return { deleted: !used };
  });
}

// ---------------- tariffe ----------------

function parseTariff(c: Ctx) {
  const { body } = c;
  const kind = str(body.kind);
  const tariff = {
    name: clean(body.name), kind,
    minutes: kind === "pernocte" ? OVERNIGHT_MINUTES : int(body.minutes, "Escribe la duración"),
    price: int(body.price_cents, "Escribe el precio"),
    extraBlock: int(body.extra_block_min, "Escribe el bloque de tiempo extra"),
    extraPrice: int(body.extra_price_cents, "Escribe el precio del tiempo extra"),
    tolerance: int(body.tolerance_min, "Escribe la tolerancia"),
  };
  const between = (value: number, min: number, max: number) => value >= min && value <= max;
  if (!tariff.name || tariff.name.length > MAX_NAME) throw bad("Escribe el nombre de la tarifa");
  if (!["bloque", "pernocte"].includes(kind)) throw bad("Tipo de tarifa no válido");
  if (!between(tariff.minutes, 5, 7 * DAY_MINUTES)) throw bad("Duración no válida");
  if (!between(tariff.price, 1, MAX_PRICE_CENTS)) throw bad("El precio debe ser mayor que cero");
  if (!between(tariff.extraBlock, 5, DAY_MINUTES)) throw bad("El bloque de tiempo extra va de 5 minutos a 24 horas");
  if (!between(tariff.extraPrice, 0, MAX_PRICE_CENTS)) throw bad("Precio del tiempo extra no válido");
  if (!between(tariff.tolerance, 0, 120)) throw bad("La tolerancia va de 0 a 120 minutos");
  return tariff;
}

const requireTariff = (db: Db, id: number) => {
  const tariff = db.one<{ name: string; type_id: number }>("SELECT name,type_id FROM tariffs WHERE id=? AND active=1", id);
  if (!tariff) throw notFound("Tarifa no encontrada");
  return tariff;
};

/** Cancella una tariffa mai usata; se ha turni la disattiva: quelli aperti ne leggono ancora il tempo extra. */
function retireTariff(db: Db, id: number) {
  if (exists(db, "SELECT 1 FROM stays WHERE tariff_id=?", id)) db.run("UPDATE tariffs SET active=0 WHERE id=?", id);
  else db.run("DELETE FROM tariffs WHERE id=?", id);
}

/** Una modifica crea una tariffa nuova e ritira la vecchia: chi è già dentro paga il prezzo con cui è entrato. */
export function saveTariff(c: Ctx) {
  requireRole(c.user, "admin");
  const id = optInt(c.body.id);
  const newTypeId = id == null ? int(c.body.type_id, "Elige el tipo") : null;
  const t = parseTariff(c);
  return c.tx(() => {
    const { db } = c;
    const typeId = newTypeId ?? requireTariff(db, id!).type_id;
    const type = requireType(db, typeId);
    if (id != null) retireTariff(db, id);
    const newId = db.insert(
      "INSERT INTO tariffs(type_id,name,kind,minutes,price_cents,extra_block_min,extra_price_cents,tolerance_min) VALUES(?,?,?,?,?,?,?,?)",
      typeId, t.name, t.kind, t.minutes, t.price, t.extraBlock, t.extraPrice, t.tolerance);
    audit(db, c.user.id, "tarifa", null, `${type.name} · ${t.name} · ${soles(t.price)}`);
    return { id: newId };
  });
}

export function removeTariff(c: Ctx) {
  requireRole(c.user, "admin");
  const id = c.params[0];
  return c.tx(() => {
    const { name } = requireTariff(c.db, id);
    retireTariff(c.db, id);
    audit(c.db, c.user.id, "tarifa", null, `${name} quitada`);
    return { ok: true };
  });
}
