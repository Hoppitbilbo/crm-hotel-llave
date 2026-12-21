// Riepilogo del giorno per il proprietario e registro di audit.

import { type Ctx, requireRole } from "./ctx";
import { dayRange, hourPe, isDate, parseTs, todayPe } from "./util";

export function today(c: Ctx) {
  requireRole(c.user, "admin");
  const { db } = c;
  const qd = c.query.get("date");
  const day = qd && isDate(qd) ? qd : todayPe();
  const [d0, d1] = dayRange(day);
  const one = (sql: string) => db.val<number>(sql, d0, d1) ?? 0;

  const byMethod: Record<string, { cents: number; count: number }> = {};
  for (const r of db.all<{ method: string; cents: number; n: number }>(
    "SELECT method, SUM(amount_cents) AS cents, COUNT(*) AS n FROM payments WHERE created_at>=? AND created_at<? GROUP BY method", d0, d1)) {
    byMethod[r.method] = { cents: r.cents, count: r.n };
  }
  const income = one("SELECT COALESCE(SUM(amount_cents),0) FROM payments WHERE created_at>=? AND created_at<?");
  const products = one("SELECT COALESCE(SUM(qty*unit_cents),0) FROM sales WHERE mode IN ('cargo','directa') AND created_at>=? AND created_at<?");
  const stays = one("SELECT COUNT(*) FROM stays WHERE started_at>=? AND started_at<?");
  const rooms = db.val<number>("SELECT COUNT(*) FROM rooms");

  // turni per ora (ora del Perù) → curva della domanda
  const hours = new Array<number>(24).fill(0);
  for (const r of db.all<{ started_at: string }>("SELECT started_at FROM stays WHERE started_at>=? AND started_at<?", d0, d1)) {
    hours[hourPe(parseTs(r.started_at))] += 1;
  }

  const perRoom = db.all(
    `SELECT r.number, COUNT(s.id) AS stays FROM rooms r LEFT JOIN stays s ON s.room_id=r.id AND s.started_at>=?1 AND s.started_at<?2
     GROUP BY r.id ORDER BY r.id`, d0, d1);

  const cleaners = db.all<{ name: string; count: number; avg_min: number | null; skipped: number }>(
    `SELECT u.name, COUNT(c.id) AS count,
            AVG((julianday(c.finished_at)-julianday(c.started_at))*1440) AS avg_min,
            (SELECT COUNT(*) FROM cleaning_results cr JOIN cleanings c2 ON c2.id=cr.cleaning_id
              WHERE c2.user_id=u.id AND cr.status='no_hecho' AND c2.started_at>=?1 AND c2.started_at<?2) AS skipped
     FROM cleanings c JOIN users u ON u.id=c.user_id
     WHERE c.finished_at IS NOT NULL AND c.started_at>=?1 AND c.started_at<?2 GROUP BY u.id`, d0, d1,
  ).map((r) => ({ ...r, avg_min: r.avg_min == null ? null : Math.round(r.avg_min) }));
  const avgClean = db.val<number | null>(
    `SELECT AVG((julianday(finished_at)-julianday(started_at))*1440) FROM cleanings
     WHERE finished_at IS NOT NULL AND started_at>=? AND started_at<?`, d0, d1);

  const shifts = db.all<{ by: string; opened_at: string; closed_at: string; expected_cents: number; counted_cents: number }>(
    `SELECT u.name AS by, c.opened_at, c.closed_at, c.expected_cents, c.counted_cents FROM cash_shifts c
     JOIN users u ON u.id=COALESCE(c.closed_by,c.user_id) WHERE c.closed_at>=? AND c.closed_at<? ORDER BY c.id`, d0, d1,
  ).map((s) => ({ ...s, difference_cents: s.counted_cents - s.expected_cents }));

  const top = db.all(
    `SELECT p.name, SUM(s.qty) AS qty, SUM(s.qty*s.unit_cents) AS cents FROM sales s JOIN products p ON p.id=s.product_id
     WHERE s.mode IN ('cargo','directa') AND s.created_at>=? AND s.created_at<? GROUP BY p.id ORDER BY 3 DESC LIMIT 5`, d0, d1);

  return {
    date: day,
    income_cents: income, products_cents: products, by_method: byMethod,
    stays, rooms,
    rotation: rooms > 0 ? Math.round((stays / rooms) * 10) / 10 : 0,
    avg_ticket_cents: stays > 0 ? Math.trunc(income / stays) : 0,
    hours, per_room: perRoom,
    cleanings: one("SELECT COUNT(*) FROM cleanings WHERE finished_at IS NOT NULL AND started_at>=? AND started_at<?"),
    avg_clean_min: avgClean == null ? null : Math.round(avgClean),
    cleaners,
    orphan_cleanings: one("SELECT COUNT(*) FROM cleanings WHERE orphan=1 AND started_at>=? AND started_at<?"),
    waived_cents: one("SELECT COALESCE(SUM(waived_extra_cents),0) FROM stays WHERE ended_at>=? AND ended_at<?"),
    extra_cents: one("SELECT COALESCE(SUM(extra_cents),0) FROM stays WHERE ended_at>=? AND ended_at<?"),
    voids: one("SELECT COUNT(*) FROM receipts WHERE kind='nota_credito' AND created_at>=? AND created_at<?"),
    minors_blocked: one("SELECT COUNT(*) FROM audit WHERE action='menor_bloqueado' AND at>=? AND at<?"),
    receipts_pending: one("SELECT COUNT(*) FROM receipts WHERE status='pendiente' AND created_at>=? AND created_at<?"),
    receipts_total: one("SELECT COUNT(*) FROM receipts WHERE created_at>=? AND created_at<?"),
    shifts, top_products: top,
  };
}

export function auditLog(c: Ctx) {
  requireRole(c.user, "admin");
  const action = c.query.get("action");
  const lim = Math.min(Math.max(Number.parseInt(c.query.get("limit") ?? "150", 10) || 150, 1), 1000);
  const audit = c.db.all(
    `SELECT a.id, a.at, u.name AS user, a.action, r.number AS room, a.detail FROM audit a JOIN users u ON u.id=a.user_id
     LEFT JOIN rooms r ON r.id=a.room_id WHERE (?1 IS NULL OR a.action=?1) ORDER BY a.id DESC LIMIT ?2`, action, lim);
  return { audit };
}
