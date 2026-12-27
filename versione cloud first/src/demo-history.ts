// Storico demo dei giorni passati (mai oggi), per vedere l'analisi con dati. Deterministico: stesso seme,
// stessi numeri; cambiare l'ordine delle estrazioni cambia tutto lo storico. Contiene di proposito i casi che
// l'analisi deve scoprire: martedì debole, ore morte al mattino, una stanza poco usata (105), una con guasti
// ripetuti (203), una addetta lenta, differenze di cassa.

import { recordPayment } from "./billing.ts";
import type { Features } from "./ctx.ts";
import { Random, type Weighted } from "./random.ts";
import type { Db } from "./sql.ts";
import { ANON, type Line, lodgingLine, makeLine } from "./sunat.ts";
import { MIN, addDays, peAt, todayPe, ts, weekday } from "./time.ts";

type Room = { id: number; number: string; type_id: number };
type Tariff = { id: number; type_id: number; name: string; minutes: number; price_cents: number; extra_block_min: number; extra_price_cents: number };
type Product = { id: number; name: string; price_cents: number; igv: string };
type Users = { rosa: number; carla: number; doris: number; juana: number };

const SEED = 42;
const OPENING_CENTS = 10_000;
const HOUR_MIN = 60;
const DAY_MIN = 24 * HOUR_MIN;
const MONDAY = 1, THURSDAY = 4;

/** Turni medi per giorno della settimana, da domenica a sabato: martedì è il più debole. */
const STAYS_PER_WEEKDAY = [20, 15, 9, 15, 17, 26, 30];
/** Birra, acqua e preservativi sono i più venduti. */
const PRODUCT_WEIGHT: Record<string, number> = {
  "Cerveza lata": 6, "Agua 625 ml": 5, "Preservativos x3": 4, "Gaseosa 500 ml": 3, "Snack salado": 2, "Chocolate": 2,
  "Energizante": 1.5, "Lubricante": 1, "Toalla extra": 0.6, "Decoración romántica": 0.3,
};
const METHODS: Weighted<string> = [["efectivo", 55], ["yape", 25], ["plin", 8], ["tarjeta", 12]];
const INCIDENTS: Weighted<{ kind: string; note: string }> = [
  [{ kind: "tv", note: "Control remoto no funciona" }, 3],
  [{ kind: "dano", note: "Grifo de la ducha gotea" }, 3],
  [{ kind: "faltante", note: "Falta toalla" }, 2],
  [{ kind: "objeto", note: "Celular olvidado" }, 1],
];

/** Ora d'inizio: mattino quasi vuoto, picco 20–23. */
function hourWeight(hour: number): number {
  if (hour < 6) return 0.8;
  if (hour < 10) return 0.15;
  if (hour < 13) return 0.25;
  if (hour < 16) return 0.7;
  return hour < 19 ? 1.4 : 3;
}
const START_HOURS: Weighted<number> = Array.from({ length: 24 }, (_, hour) => [hour, hourWeight(hour)]);

function roomWeight(room: Room): number {
  if (room.number === "105") return 0.15;
  if (room.type_id === 4) return 0.5;
  return room.type_id === 3 ? 0.8 : 1;
}

/** Istante UTC di un minuto del giorno peruviano (può superare la mezzanotte). */
const at = (day: string, minute: number) => ts(peAt(day, 0) + minute * MIN);

/** Genera un giorno alla volta; tutte le estrazioni passano dallo stesso Random. */
class History {
  private random = new Random(SEED);
  private db: Db;
  private features: Features;
  private users: Users;
  private rooms: Weighted<Room>;
  private tariffs: Tariff[];
  private products: Weighted<Product>;
  private amenityId: number;
  private checklistIds: number[];

  constructor(db: Db, features: Features, users: Users) {
    this.db = db;
    this.features = features;
    this.users = users;
    this.rooms = db.all<Room>("SELECT id, number, type_id FROM rooms").map((room) => [room, roomWeight(room)]);
    this.tariffs = db.all<Tariff>("SELECT id, type_id, name, minutes, price_cents, extra_block_min, extra_price_cents FROM tariffs");
    this.products = db.all<Product>("SELECT id, name, price_cents, igv FROM products WHERE amenity=0")
      .map((product) => [product, PRODUCT_WEIGHT[product.name] ?? 0.2]);
    this.amenityId = db.val<number>("SELECT id FROM products WHERE amenity=1");
    this.checklistIds = db.all<{ id: number }>("SELECT id FROM checklist_items").map((item) => item.id);
  }

  addDay(day: string, isLastDay: boolean) {
    const shift = this.openShift(day);
    this.addStays(day, shift, isLastDay);
    this.addCounterSales(day, shift);
    this.closeShift(shift);
    this.addIncident(day);
    this.addExpenses(day);
  }

  // ---------- cassa ----------

  private openShift(day: string): number {
    const { carla } = this.users;
    return this.db.insert(
      "INSERT INTO cash_shifts(user_id,opened_at,opening_cents,closed_at,closed_by,counted_cents,expected_cents) VALUES(?,?,?,?,?,0,0)",
      carla, at(day, 7 * HOUR_MIN), OPENING_CENTS, at(day, 23 * HOUR_MIN + 50), carla);
  }

  /** Di solito i conti tornano, a volte manca o avanza qualcosa. */
  private closeShift(shift: number) {
    const cash = this.db.val<number>("SELECT COALESCE(SUM(amount_cents),0) FROM payments WHERE shift_id=? AND method='efectivo'", shift);
    const expected = OPENING_CENTS + cash;
    this.db.run("UPDATE cash_shifts SET expected_cents=?, counted_cents=? WHERE id=?", expected, expected + this.cashDifference(), shift);
  }

  private cashDifference(): number {
    if (this.random.chance(0.12)) return -this.random.int(1, 4) * 500;
    return this.random.chance(0.05) ? 200 : 0;
  }

  private pay(shift: number, paidAt: string, lines: Line[], stayId: number | null, saleIds: number[]) {
    recordPayment(this.db, this.features, {
      userId: this.users.carla, shift, method: this.random.pick(METHODS), lines, stayId, saleIds, customer: ANON, externalRef: null,
    }, paidAt);
  }

  // ---------- turni ----------

  private addStays(day: string, shift: number, isLastDay: boolean) {
    const { random } = this;
    const count = Math.round(STAYS_PER_WEEKDAY[weekday(day)] * (0.85 + random.next() * 0.3));
    const starts = Array.from({ length: count }, () => random.pick(START_HOURS) * HOUR_MIN + random.int(0, 59)).sort((a, b) => a - b);
    const busyUntil = new Map<number, number>();
    for (const start of starts) {
      const free = this.rooms.filter(([room]) => (busyUntil.get(room.id) ?? 0) <= start);
      if (!free.length) continue;
      const room = random.pick(free);
      const end = this.addStay(day, shift, room, start, isLastDay);
      if (end != null) busyUntil.set(room.id, end + 30);
    }
  }

  private pickTariff(room: Room, start: number): Tariff {
    const options = this.tariffs.filter((tariff) => tariff.type_id === room.type_id);
    const overnight = options.length > 1 && start >= 21 * HOUR_MIN && this.random.chance(0.35);
    if (overnight) return options.find((tariff) => tariff.name === "Pernocte") ?? options[0];
    return options[this.random.int(0, Math.min(1, options.length - 1))];
  }

  /** Un turno chiuso con consumi, incasso e pulizia. Restituisce il minuto di fine, o null se troppo breve. */
  private addStay(day: string, shift: number, room: Room, start: number, isLastDay: boolean): number | null {
    const { db, random } = this;
    const tariff = this.pickTariff(room, start);
    const extraBlocks = random.chance(0.32) ? random.int(1, 2) : 0;
    const fullExtra = extraBlocks * tariff.extra_price_cents;
    const waived = fullExtra && random.chance(0.2) ? fullExtra : 0;
    const extra = fullExtra - waived;
    let duration = tariff.minutes + extraBlocks * tariff.extra_block_min - random.int(0, Math.min(40, tariff.minutes / 3));
    // l'ultimo giorno finisce prima di mezzanotte: lo storico non tocca il report di oggi
    if (isLastDay) duration = Math.min(duration, DAY_MIN - 45 - start);
    if (duration < 20) return null;
    const end = start + duration;

    const payMode = random.chance(0.6) ? "adelantado" : "al_salir";
    const stayId = db.insert(
      `INSERT INTO stays(room_id,tariff_id,started_at,due_at,ended_at,base_cents,extra_cents,waived_extra_cents,status,pay_mode,guests_count,user_id)
       VALUES(?,?,?,?,?,?,?,?,'cerrada',?,2,?)`,
      room.id, tariff.id, at(day, start), at(day, start + tariff.minutes), at(day, end), tariff.price_cents, extra, waived, payMode, this.users.carla);

    const { lines, saleIds } = this.addCharges(day, stayId, start, duration);
    if (extra > 0) lines.push(makeLine("Tiempo adicional", 1, extra, "gravado"));
    const lodging = lodgingLine(tariff.name, tariff.price_cents);
    if (payMode === "adelantado") {
      this.pay(shift, at(day, start), [lodging], stayId, []);
      if (lines.length) this.pay(shift, at(day, end), lines, stayId, saleIds);
    } else {
      this.pay(shift, at(day, end), [lodging, ...lines], stayId, saleIds);
    }
    this.addCleaning(day, room.id, stayId, end);
    return end;
  }

  private addCharges(day: string, stayId: number, start: number, duration: number) {
    const { db, random } = this;
    const lines: Line[] = [];
    const saleIds: number[] = [];
    const count = random.chance(0.45) ? random.int(1, 2) : 0;
    for (let i = 0; i < count; i++) {
      const product = random.pick(this.products);
      const qty = random.int(1, 2);
      const minute = start + random.int(10, Math.max(11, duration - 10));
      saleIds.push(db.insert("INSERT INTO sales(stay_id,product_id,qty,unit_cents,mode,created_at,user_id) VALUES(?,?,?,?,'cargo',?,?)",
        stayId, product.id, qty, product.price_cents, at(day, minute), this.users.carla));
      lines.push(makeLine(product.name, qty, product.price_cents, product.igv));
    }
    return { lines, saleIds };
  }

  /** Juana è più lenta e a volte salta un punto della checklist. */
  private addCleaning(day: string, roomId: number, stayId: number, stayEnd: number) {
    const { db, random, users } = this;
    const cleaner = random.chance(0.5) ? users.doris : users.juana;
    const isSlow = cleaner === users.juana;
    const start = stayEnd + random.int(3, 15);
    const end = start + (isSlow ? random.int(16, 30) : random.int(10, 19));
    const cleaningId = db.insert("INSERT INTO cleanings(room_id,stay_id,user_id,started_at,finished_at,result) VALUES(?,?,?,?,?,'libre')",
      roomId, stayId, cleaner, at(day, start), at(day, end));
    if (isSlow && random.chance(0.12)) {
      const itemId = this.checklistIds[random.int(0, this.checklistIds.length - 1)];
      db.run("INSERT INTO cleaning_results(cleaning_id,item_id,status,reason) VALUES(?,?,'no_hecho','Faltó tiempo')", cleaningId, itemId);
    }
    db.run("INSERT INTO sales(product_id,qty,unit_cents,mode,created_at,user_id) VALUES(?,1,0,'interno',?,?)", this.amenityId, at(day, end), cleaner);
  }

  private addCounterSales(day: string, shift: number) {
    const { db, random } = this;
    for (let left = random.int(0, 3); left > 0; left--) {
      const product = random.pick(this.products);
      const soldAt = at(day, random.int(9 * HOUR_MIN, 22 * HOUR_MIN));
      const saleId = db.insert("INSERT INTO sales(product_id,qty,unit_cents,mode,created_at,user_id) VALUES(?,1,?,'directa',?,?)",
        product.id, product.price_cents, soldAt, this.users.carla);
      this.pay(shift, soldAt, [makeLine(product.name, 1, product.price_cents, product.igv)], null, [saleId]);
    }
  }

  // ---------- incidenze e gastos ----------

  /** Nei giorni che finiscono per 5 si guasta quasi sempre la 203. */
  private addIncident(day: string) {
    const { random } = this;
    const is203Day = day.endsWith("5");
    if (!random.chance(0.22) && !(is203Day && random.chance(0.8))) return;
    const rooms = this.rooms.map(([room]) => room);
    const room = is203Day ? rooms.find((r) => r.number === "203")! : rooms[random.int(0, rooms.length - 1)];
    const { kind, note } = random.pick(INCIDENTS);
    const opened = random.int(10 * HOUR_MIN, 22 * HOUR_MIN);
    const resolved = opened + random.int(4, 30) * HOUR_MIN;
    this.db.run("INSERT INTO incidents(room_id,kind,note,status,created_at,user_id,resolved_at,resolved_by) VALUES(?,?,?,'resuelta',?,?,?,?)",
      room.id, kind, note, at(day, opened), this.users.doris, at(day, resolved), this.users.rosa);
  }

  private addExpenses(day: string) {
    const { random } = this;
    const add = (category: string, description: string, cents: number, invoice: boolean) =>
      this.db.run("INSERT INTO expenses(day,category,description,amount_cents,invoice,created_at,user_id) VALUES(?,?,?,?,?,?,?)",
        day, category, description, cents, invoice, at(day, 10 * HOUR_MIN), this.users.rosa);
    if (weekday(day) === MONDAY) add("lavanderia", "Lavandería semanal", random.int(160, 220) * 100, true);
    if (weekday(day) === THURSDAY) add("insumos", "Bebidas y snacks (reposición)", random.int(250, 420) * 100, true);
    if (day.endsWith("-01")) {
      add("personal", "Sueldos del mes", 600_000, false);
      add("alquiler", "Alquiler del local", 450_000, true);
    }
    if (day.endsWith("-10")) add("servicios", "Luz, agua e internet", random.int(900, 1200) * 100, true);
    if (random.chance(0.05)) add("mantenimiento", "Gasfitero", random.int(80, 200) * 100, false);
  }
}

/** Due pulizie senza turno e un minore bloccato. */
function addSuspiciousEvents(db: Db, today: string, users: Users) {
  const roomId = (number: string) => db.val<number>("SELECT id FROM rooms WHERE number=?", number);
  for (const daysAgo of [9, 23]) {
    const day = addDays(today, -daysAgo);
    db.run("INSERT INTO cleanings(room_id,user_id,started_at,finished_at,result,orphan) VALUES(?,?,?,?,'libre',1)",
      roomId("103"), users.juana, at(day, 15 * HOUR_MIN), at(day, 15 * HOUR_MIN + 18));
  }
  db.run("INSERT INTO audit(at,user_id,action,room_id,detail) VALUES(?,?,'menor_bloqueado',?,'demo')",
    at(addDays(today, -12), 22 * HOUR_MIN), users.carla, roomId("101"));
}

/** I comprobantes dello storico prendono la data del pagamento (emit usa l'ora attuale) e sono già accettati dal PSE. */
function backdateReceipts(db: Db, today: string) {
  db.run(`UPDATE receipts SET created_at=(SELECT p.created_at FROM payments p WHERE p.receipt_id=receipts.id),
            status='aceptado', provider_ref='DEMO'
          WHERE id IN (SELECT receipt_id FROM payments WHERE receipt_id IS NOT NULL AND created_at<?)`, at(today, 0));
  db.run("UPDATE receipts SET sent_at=created_at WHERE provider_ref='DEMO'");
}

export function seedHistory(db: Db, features: Features, days: number, users: Users) {
  const today = todayPe();
  const history = new History(db, features, users);
  for (let daysAgo = days; daysAgo >= 1; daysAgo--) history.addDay(addDays(today, -daysAgo), daysAgo === 1);
  addSuspiciousEvents(db, today, users);
  backdateReceipts(db, today);
}
