// Riepilogo del giorno per il proprietario e registro di audit.

import { type Ctx, requireRole } from "./ctx.ts";
import { queryLimit } from "./input.ts";
import type { Db } from "./sql.ts";
import { dayRange, hourPe, isDate, parseTs, todayPe } from "./time.ts";

type Totals = Record<string, { cents: number; count: number }>;

function paymentsByMethod(db: Db, from: string, to: string): Totals {
  const rows = db.all<{ method: string; cents: number; count: number }>(
    "SELECT method, SUM(amount_cents) AS cents, COUNT(*) AS count FROM payments WHERE created_at>=? AND created_at<? GROUP BY method", from, to);
  return Object.fromEntries(rows.map(({ method, cents, count }) => [method, { cents, count }]));
}

/** Turni iniziati in ogni ora del Perù: la curva della domanda. */
function staysByHour(db: Db, from: string, to: string): number[] {
  const hours = new Array<number>(24).fill(0);
  for (const { started_at } of db.all<{ started_at: string }>("SELECT started_at FROM stays WHERE started_at>=? AND started_at<?", from, to)) {
    hours[hourPe(parseTs(started_at))] += 1;
  }
  return hours;
}

const staysByRoom = (db: Db, from: string, to: string) =>
  db.all(
    `SELECT r.number, COUNT(s.id) AS stays FROM rooms r LEFT JOIN stays s ON s.room_id=r.id AND s.started_at>=?1 AND s.started_at<?2
     WHERE r.active=1 OR s.id IS NOT NULL GROUP BY r.id ORDER BY r.id`, from, to);

const roundOrNull = (value: number | null) => (value == null ? null : Math.round(value));

const cleaningsByPerson = (db: Db, from: string, to: string) =>
  db.all<{ name: string; count: number; avg_min: number | null; skipped: number }>(
    `SELECT u.name, COUNT(c.id) AS count,
            AVG((julianday(c.finished_at)-julianday(c.started_at))*1440) AS avg_min,
            (SELECT COUNT(*) FROM cleaning_results cr JOIN cleanings c2 ON c2.id=cr.cleaning_id
              WHERE c2.user_id=u.id AND cr.status='no_hecho' AND c2.started_at>=?1 AND c2.started_at<?2) AS skipped
     FROM cleanings c JOIN users u ON u.id=c.user_id
     WHERE c.finished_at IS NOT NULL AND c.started_at>=?1 AND c.started_at<?2 GROUP BY u.id`, from, to,
  ).map((person) => ({ ...person, avg_min: roundOrNull(person.avg_min) }));

const averageCleaningMinutes = (db: Db, from: string, to: string) =>
  roundOrNull(db.val<number | null>(
    `SELECT AVG((julianday(finished_at)-julianday(started_at))*1440) FROM cleanings
     WHERE finished_at IS NOT NULL AND started_at>=? AND started_at<?`, from, to));

const closedShifts = (db: Db, from: string, to: string) =>
  db.all<{ by: string; opened_at: string; closed_at: string; expected_cents: number; counted_cents: number }>(
    `SELECT u.name AS by, c.opened_at, c.closed_at, c.expected_cents, c.counted_cents FROM cash_shifts c
     JOIN users u ON u.id=COALESCE(c.closed_by,c.user_id) WHERE c.closed_at>=? AND c.closed_at<? ORDER BY c.id`, from, to,
  ).map((shift) => ({ ...shift, difference_cents: shift.counted_cents - shift.expected_cents }));

const topProducts = (db: Db, from: string, to: string) =>
  db.all(
    `SELECT p.name, SUM(s.qty) AS qty, SUM(s.qty*s.unit_cents) AS cents FROM sales s JOIN products p ON p.id=s.product_id
     WHERE s.mode IN ('cargo','directa') AND s.created_at>=? AND s.created_at<? GROUP BY p.id ORDER BY 3 DESC LIMIT 5`, from, to);

export function today(c: Ctx) {
  requireRole(c.user, "admin");
  const { db } = c;
  const requested = c.query.get("date");
  const day = isDate(requested) ? requested : todayPe();
  const [from, to] = dayRange(day);
  const value = (sql: string) => db.val<number>(sql, from, to) ?? 0;

  const income = value("SELECT COALESCE(SUM(amount_cents),0) FROM payments WHERE created_at>=? AND created_at<?");
  const stays = value("SELECT COUNT(*) FROM stays WHERE started_at>=? AND started_at<?");
  const rooms = db.val<number>("SELECT COUNT(*) FROM rooms WHERE active=1");
  return {
    date: day,
    income_cents: income,
    products_cents: value("SELECT COALESCE(SUM(qty*unit_cents),0) FROM sales WHERE mode IN ('cargo','directa') AND created_at>=? AND created_at<?"),
    by_method: paymentsByMethod(db, from, to),
    stays, rooms,
    rotation: rooms > 0 ? Math.round((stays / rooms) * 10) / 10 : 0,
    avg_ticket_cents: stays > 0 ? Math.trunc(income / stays) : 0,
    hours: staysByHour(db, from, to),
    per_room: staysByRoom(db, from, to),
    cleanings: value("SELECT COUNT(*) FROM cleanings WHERE finished_at IS NOT NULL AND started_at>=? AND started_at<?"),
    avg_clean_min: averageCleaningMinutes(db, from, to),
    cleaners: cleaningsByPerson(db, from, to),
    orphan_cleanings: value("SELECT COUNT(*) FROM cleanings WHERE orphan=1 AND started_at>=? AND started_at<?"),
    waived_cents: value("SELECT COALESCE(SUM(waived_extra_cents),0) FROM stays WHERE ended_at>=? AND ended_at<?"),
    extra_cents: value("SELECT COALESCE(SUM(extra_cents),0) FROM stays WHERE ended_at>=? AND ended_at<?"),
    voids: value("SELECT COUNT(*) FROM receipts WHERE kind='nota_credito' AND created_at>=? AND created_at<?"),
    minors_blocked: value("SELECT COUNT(*) FROM audit WHERE action='menor_bloqueado' AND at>=? AND at<?"),
    receipts_pending: value("SELECT COUNT(*) FROM receipts WHERE status='pendiente' AND created_at>=? AND created_at<?"),
    receipts_total: value("SELECT COUNT(*) FROM receipts WHERE created_at>=? AND created_at<?"),
    shifts: closedShifts(db, from, to),
    top_products: topProducts(db, from, to),
  };
}

export function auditLog(c: Ctx) {
  requireRole(c.user, "admin");
  const action = c.query.get("action");
  const audit = c.db.all(
    `SELECT a.id, a.at, u.name AS user, a.action, r.number AS room, a.detail FROM audit a JOIN users u ON u.id=a.user_id
     LEFT JOIN rooms r ON r.id=a.room_id WHERE (?1 IS NULL OR a.action=?1) ORDER BY a.id DESC LIMIT ?2`, action, queryLimit(c.query, 150, 1000));
  return { audit };
}
