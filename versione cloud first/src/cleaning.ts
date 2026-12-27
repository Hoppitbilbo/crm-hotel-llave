// Pulizie: la stanza torna in vendita solo con la checklist chiusa.

import { type Ctx, isAdmin, requireRole } from "./ctx.ts";
import { bad, conflict, forbidden, notFound } from "./errors.ts";
import { openIncident } from "./incidents.ts";
import { arr, int, obj, optStr, str } from "./input.ts";
import { ROOM_ORDER, type RoomState, getRoom, setRoomNote, setRoomState } from "./room-state.ts";
import { type Db, audit } from "./sql.ts";
import { minutesBetween, nowS, parseTs } from "./time.ts";

const MIN_TEXT = 3;
const ANSWERS = ["hecho", "no_hecho", "no_aplica"];
const INCIDENT_KINDS = ["dano", "faltante", "objeto", "tv", "otro"];

// ---------------- coda ----------------

function roomsToClean(db: Db, now: number, priority: boolean) {
  return db.all<{ id: number; number: string; name: string | null; type: string; jacuzzi: number; state_since: string }>(
    `SELECT r.id, r.number, r.name, rt.name AS type, rt.jacuzzi, r.state_since FROM rooms r JOIN room_types rt ON rt.id=r.type_id
     WHERE r.state='por_limpiar' AND r.active=1 ORDER BY r.state_since`,
  ).map(({ state_since, ...room }) => ({
    ...room, jacuzzi: room.jacuzzi === 1, waiting_min: minutesBetween(parseTs(state_since), now), priority,
  }));
}

function cleaningsInProgress(db: Db, now: number, userId: number) {
  return db.all<{ cleaning_id: number; number: string; by: string; user_id: number; started_at: string; orphan: number }>(
    `SELECT c.id AS cleaning_id, r.number, u.name AS by, c.user_id, c.started_at, c.orphan FROM cleanings c
     JOIN rooms r ON r.id=c.room_id JOIN users u ON u.id=c.user_id WHERE c.finished_at IS NULL ORDER BY c.started_at`,
  ).map((cleaning) => ({
    cleaning_id: cleaning.cleaning_id, number: cleaning.number, by: cleaning.by, mine: cleaning.user_id === userId,
    minutes: minutesBetween(parseTs(cleaning.started_at), now), orphan: cleaning.orphan === 1,
  }));
}

export function queue(c: Ctx) {
  requireRole(c.user, "admin", "limpieza", "recepcion");
  const now = Date.now();
  const freeRooms = c.db.all(`SELECT r.id,r.number FROM rooms r WHERE r.state='libre' AND r.active=1 ORDER BY ${ROOM_ORDER}`);
  return {
    free_count: freeRooms.length,
    // senza stanze libere ci sono clienti in attesa
    to_clean: roomsToClean(c.db, now, freeRooms.length === 0),
    in_progress: cleaningsInProgress(c.db, now, c.user.id),
    free_rooms: freeRooms,
  };
}

// ---------------- inizio ----------------

function requireNoActiveCleaning(db: Db, userId: number) {
  const active = db.val<number | null>("SELECT id FROM cleanings WHERE user_id=? AND finished_at IS NULL LIMIT 1", userId);
  if (active != null) throw conflict(`Ya tienes una limpieza en curso (#${active})`);
}

/** Ultimo turno chiuso della stanza non ancora pulito. */
const stayToClean = (db: Db, roomId: number) =>
  db.val<number | null>(
    `SELECT s.id FROM stays s WHERE s.room_id=? AND s.status='cerrada'
       AND NOT EXISTS (SELECT 1 FROM cleanings c WHERE c.stay_id=s.id) ORDER BY s.ended_at DESC LIMIT 1`, roomId);

export function start(c: Ctx) {
  requireRole(c.user, "admin", "limpieza");
  const roomId = int(c.body.room_id);
  return c.tx(() => {
    const { db } = c;
    requireNoActiveCleaning(db, c.user.id);
    const { number, state } = getRoom(db, roomId);
    if (state !== "por_limpiar") throw conflict(`La ${number} no está por limpiar`);
    const id = db.insert("INSERT INTO cleanings(room_id,stay_id,user_id,started_at) VALUES(?,?,?,?)",
      roomId, stayToClean(db, roomId), c.user.id, nowS());
    setRoomState(db, roomId, "limpiando");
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
    requireNoActiveCleaning(db, c.user.id);
    const { number, state } = getRoom(db, roomId);
    if (state !== "libre") throw conflict(`La ${number} no figura como libre`);
    const id = db.insert("INSERT INTO cleanings(room_id,user_id,started_at,orphan,note) VALUES(?,?,?,1,?)", roomId, c.user.id, nowS(), note);
    setRoomState(db, roomId, "limpiando");
    audit(db, c.user.id, "limpieza_sin_turno", roomId, `${number} figuraba libre y estaba usada. ${note}`);
    return { cleaning_id: id };
  });
}

// ---------------- checklist ----------------

type Cleaning = {
  room_id: number; number: string; name: string | null; jacuzzi: number; has_tv: number;
  started_at: string; finished_at: string | null; orphan: number; user_id: number;
};

function getCleaning(db: Db, id: number): Cleaning {
  const cleaning = db.one<Cleaning>(
    `SELECT r.id AS room_id, r.number, r.name, rt.jacuzzi, rt.has_tv, c.started_at, c.finished_at, c.orphan, c.user_id
     FROM cleanings c JOIN rooms r ON r.id=c.room_id JOIN room_types rt ON rt.id=r.type_id WHERE c.id=?`, id);
  if (!cleaning) throw notFound("Limpieza no encontrada");
  return cleaning;
}

/** Una voce con ambito "jacuzzi" o "tv" vale solo per le stanze che ce l'hanno. */
function appliesTo(item: { scope: string }, room: { jacuzzi: number; has_tv: number }): boolean {
  if (item.scope === "jacuzzi") return room.jacuzzi === 1;
  if (item.scope === "tv") return room.has_tv === 1;
  return true;
}

function checklistWithAnswers(db: Db, cleaningId: number, room: Cleaning) {
  return db.all<{ id: number; label: string; critical: number; photo: number; scope: string; status: string | null; reason: string | null }>(
    `SELECT i.id, i.label, i.critical, i.photo, i.scope, cr.status, cr.reason FROM checklist_items i
     LEFT JOIN cleaning_results cr ON cr.item_id=i.id AND cr.cleaning_id=? ORDER BY i.sort`, cleaningId,
  ).filter((item) => appliesTo(item, room))
    .map(({ scope, ...item }) => ({ ...item, critical: item.critical === 1, photo: item.photo === 1 }));
}

export function detail(c: Ctx) {
  requireRole(c.user, "admin", "limpieza", "recepcion");
  const { db } = c;
  const id = c.params[0];
  const cleaning = getCleaning(db, id);
  return {
    id, room_id: cleaning.room_id, number: cleaning.number, name: cleaning.name, jacuzzi: cleaning.jacuzzi === 1,
    started_at: cleaning.started_at, finished_at: cleaning.finished_at, orphan: cleaning.orphan === 1, mine: cleaning.user_id === c.user.id,
    items: checklistWithAnswers(db, id, cleaning),
    photos: db.all("SELECT id,item_id FROM photos WHERE cleaning_id=? ORDER BY id", id),
    amenities: db.all("SELECT id,name,stock FROM products WHERE amenity=1 AND active=1"),
  };
}

// ---------------- chiusura ----------------

type Answer = { item_id: number; status: string; reason: string | null };
type Report = {
  answers: Answer[];
  incidents: { kind: string; note: string }[];
  used: { product_id: number; qty: number }[];
};
type ChecklistItem = { id: number; label: string; critical: number; scope: string };

const parseReport = (body: Ctx["body"]): Report => ({
  answers: arr(body.results).map(obj).map((o) => ({ item_id: int(o.item_id), status: str(o.status), reason: optStr(o.reason) })),
  incidents: arr(body.incidents).map(obj).map((o) => ({ kind: str(o.kind), note: str(o.note) })),
  used: arr(body.used).map(obj).map((o) => ({ product_id: int(o.product_id), qty: int(o.qty) })),
});

/** Ogni voce della stanza vuole una risposta, e ogni "no" un motivo. Restituisce le voci critiche non fatte. */
function checkAnswers(items: ChecklistItem[], answers: Answer[]): string[] {
  const failedCritical: string[] = [];
  for (const item of items) {
    const answer = answers.find((a) => a.item_id === item.id);
    if (!answer) throw bad(`Falta responder: ${item.label}`);
    if (!ANSWERS.includes(answer.status)) throw bad("Estado no válido");
    if (answer.status !== "no_hecho") continue;
    if ((answer.reason ?? "").trim().length < MIN_TEXT) throw bad(`Explica por qué no se hizo: ${item.label}`);
    if (item.critical === 1) failedCritical.push(item.label);
  }
  return failedCritical;
}

function checkIncidents(incidents: Report["incidents"]) {
  const valid = incidents.every(({ kind, note }) => INCIDENT_KINDS.includes(kind) && note.trim().length >= MIN_TEXT);
  if (!valid) throw bad("Revisa los reportes: tipo y descripción");
}

function saveAnswers(db: Db, cleaningId: number, items: ChecklistItem[], answers: Answer[]) {
  for (const answer of answers) {
    if (!items.some((item) => item.id === answer.item_id)) continue;
    db.run("INSERT OR REPLACE INTO cleaning_results(cleaning_id,item_id,status,reason) VALUES(?,?,?,?)",
      cleaningId, answer.item_id, answer.status, answer.reason?.trim());
  }
}

/** Insumos usati: escono dalle scorte come vendita interna a prezzo zero. */
function consumeAmenities(db: Db, used: Report["used"], userId: number) {
  for (const { product_id, qty } of used) {
    if (qty < 1) continue;
    const item = db.one<{ name: string; stock: number | null }>("SELECT name,stock FROM products WHERE id=? AND amenity=1", product_id);
    if (!item) throw bad("Insumo no válido");
    if (item.stock != null) {
      if (qty > item.stock) throw conflict(`Solo quedan ${item.stock} de ${item.name}. Revisa el consumo o registra la entrada pendiente.`);
      db.run("UPDATE products SET stock=stock-? WHERE id=?", qty, product_id);
    }
    db.run("INSERT INTO sales(product_id,qty,unit_cents,mode,created_at,user_id) VALUES(?,?,0,'interno',?,?)", product_id, qty, nowS(), userId);
  }
}

export function finish(c: Ctx) {
  requireRole(c.user, "admin", "limpieza");
  const id = c.params[0];
  const userId = c.user.id;
  const { answers, incidents, used } = parseReport(c.body);
  return c.tx(() => {
    const { db } = c;
    const cleaning = getCleaning(db, id);
    if (cleaning.finished_at != null) throw conflict("Esta limpieza ya se cerró");
    if (cleaning.user_id !== userId && !isAdmin(c.user)) throw forbidden("Esta limpieza la empezó otra persona");
    const roomId = cleaning.room_id;

    const items = db.all<ChecklistItem>("SELECT id,label,critical,scope FROM checklist_items ORDER BY sort")
      .filter((item) => appliesTo(item, cleaning));
    const failedCritical = checkAnswers(items, answers);
    checkIncidents(incidents);

    saveAnswers(db, id, items, answers);
    for (const { kind, note } of incidents) openIncident(db, { roomId, cleaningId: id, kind, note: note.trim(), userId });
    consumeAmenities(db, used, userId);

    // una voce critica non fatta blocca la stanza finché qualcuno non la risolve
    const result: RoomState = failedCritical.length ? "bloqueada" : "libre";
    if (result === "bloqueada") {
      const note = `Limpieza incompleta: ${failedCritical.join(", ")}`;
      openIncident(db, { roomId, cleaningId: id, kind: "limpieza", note, userId });
      setRoomNote(db, roomId, note);
    }
    db.run("UPDATE cleanings SET finished_at=?, result=? WHERE id=?", nowS(), result, id);
    setRoomState(db, roomId, result);
    audit(db, userId, "limpieza_fin", roomId, `${cleaning.number} → ${result}`);
    return { result, failed_critical: failedCritical };
  });
}
