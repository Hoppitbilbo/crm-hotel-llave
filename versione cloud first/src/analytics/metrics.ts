// Indicatori del periodo: ogni funzione legge un'area dai fatti grezzi e la aggrega.
//
// Scelte (DDIA cap. 3 "Transaction Processing or Analytics?"):
// - Nessun data warehouse separato: un hotel ha poche migliaia di righe l'anno, "abbastanza piccole da
//   interrogarle in un database SQL normale". Si legge lo stesso SQLite, solo in lettura.
// - Si conservano i fatti grezzi (pagamenti, vendite, turni, pulizie, gastos) e si aggrega al momento:
//   niente tabelle riassuntive da tenere allineate (cubi/viste materializzate tolgono flessibilità).
//   Le dimensioni sono quelle dello schema a stella: giorno e ora del Perù, stanza, tariffa, prodotto,
//   persona, metodo di pagamento.
// - Coerenza (cap. 7, snapshot per le letture lunghe): tutte le query di una richiesta girano di fila
//   senza await, quindi nessuna scrittura si infila in mezzo e i numeri tornano tra loro.

import { COST_IS_REAL, ORDER_COST } from "../provider-payments.ts";
import type { Features } from "../ctx.ts";
import { igvSplit } from "../logic.ts";
import { type Db, settingInt } from "../sql.ts";
import { DAY, addDays, nowS, todayPe, ts } from "../time.ts";
import { type Range, previousRange } from "./range.ts";

/** Spostamento all'ora del Perù in SQL (UTC−5 tutto l'anno, come in time.ts). */
export const PE_SQL = "'-5 hours'";
const MINUTES_PER_DAY = 1440;
const STREAMING_WARN_DAYS = 3;
const OLD_INCIDENT_DAYS = 2;

const sumOf = (db: Db, sql: string, ...params: unknown[]) => db.val<number>(sql, ...params) ?? 0;
const oneDecimal = (value: number) => Math.round(value * 10) / 10;
/** Percentuale di tempo occupato, con un decimale. */
const occupancy = (minutes: number, rooms: number, days: number) => oneDecimal((minutes / (rooms * days * MINUTES_PER_DAY)) * 100);

const income = (db: Db, r: Range) =>
  sumOf(db, "SELECT COALESCE(SUM(amount_cents),0) FROM payments WHERE created_at>=? AND created_at<?", r.start, r.end);

// ---------- totali ----------

function totals(db: Db, r: Range) {
  const stays = db.one<{ count: number; revenue: number; with_extra: number }>(
    `SELECT COUNT(*) AS count, COALESCE(SUM(base_cents+extra_cents),0) AS revenue, COALESCE(SUM(extra_cents>0),0) AS with_extra
     FROM stays WHERE started_at>=? AND started_at<?`, r.start, r.end)!;
  const incomeCents = income(db, r);
  const expenses = sumOf(db, "SELECT COALESCE(SUM(amount_cents),0) FROM expenses WHERE day>=? AND day<=?", r.from, r.to);
  // streaming: costo mensile ripartito sui giorni del periodo (non si registra a mano come gasto)
  const streaming = Math.round((sumOf(db, "SELECT COALESCE(SUM(monthly_cents),0) FROM streaming_accounts") * r.days) / 30);
  // piatti dei fornitori: il costo si conosce dal pedido, non si registra a mano come gasto
  const providers = sumOf(db, `SELECT COALESCE(SUM(${ORDER_COST}),0) FROM orders o WHERE ${COST_IS_REAL} AND o.created_at>=? AND o.created_at<?`, r.start, r.end);
  const rooms = sumOf(db, "SELECT COUNT(*) FROM rooms WHERE active=1");
  const occupiedMinutes = sumOf(db,
    `SELECT COALESCE(SUM((julianday(MIN(COALESCE(ended_at,?3),?2)) - julianday(MAX(started_at,?1)))*1440),0)
     FROM stays WHERE started_at<?2 AND COALESCE(ended_at,?3)>?1`, r.start, r.end, nowS());
  return {
    income_cents: incomeCents,
    payments: sumOf(db, "SELECT COUNT(*) FROM payments WHERE created_at>=? AND created_at<?", r.start, r.end),
    stays: stays.count,
    stays_with_extra: stays.with_extra,
    room_revenue_cents: stays.revenue,
    products_cents: sumOf(db, "SELECT COALESCE(SUM(qty*unit_cents),0) FROM sales WHERE mode IN ('cargo','directa') AND created_at>=? AND created_at<?", r.start, r.end),
    expenses_cents: expenses,
    streaming_cents: streaming,
    providers_cents: providers,
    outflow_cents: expenses + streaming + providers,
    result_cents: incomeCents - expenses - streaming - providers,
    avg_ticket_cents: stays.count ? Math.trunc(incomeCents / stays.count) : 0,
    rotation: rooms ? oneDecimal(stays.count / rooms / r.days) : 0,
    occupancy_pct: rooms ? occupancy(occupiedMinutes, rooms, r.days) : 0,
  };
}

// ---------- andamento ----------

function series(db: Db, r: Range) {
  const byDay = (sql: string, from = r.start, to = r.end) =>
    new Map(db.all<{ d: string; v: number }>(sql, from, to).map((row) => [row.d, row.v]));
  const incomes = byDay(`SELECT date(created_at,${PE_SQL}) AS d, SUM(amount_cents) AS v FROM payments WHERE created_at>=? AND created_at<? GROUP BY d`);
  const roomRevenue = byDay(`SELECT date(started_at,${PE_SQL}) AS d, SUM(base_cents+extra_cents) AS v FROM stays WHERE started_at>=? AND started_at<? GROUP BY d`);
  const stays = byDay(`SELECT date(started_at,${PE_SQL}) AS d, COUNT(*) AS v FROM stays WHERE started_at>=? AND started_at<? GROUP BY d`);
  const products = byDay(`SELECT date(created_at,${PE_SQL}) AS d, SUM(qty*unit_cents) AS v FROM sales WHERE mode IN ('cargo','directa') AND created_at>=? AND created_at<? GROUP BY d`);
  const expenses = byDay("SELECT day AS d, SUM(amount_cents) AS v FROM expenses WHERE day>=? AND day<=? GROUP BY day", r.from, r.to);
  const cleanings = byDay(`SELECT date(started_at,${PE_SQL}) AS d, COUNT(*) AS v FROM cleanings WHERE finished_at IS NOT NULL AND started_at>=? AND started_at<? GROUP BY d`);
  const cleaningAverage = byDay(
    `SELECT date(started_at,${PE_SQL}) AS d, ROUND(AVG((julianday(finished_at)-julianday(started_at))*1440)) AS v
     FROM cleanings WHERE finished_at IS NOT NULL AND started_at>=? AND started_at<? GROUP BY d`);

  // anche i giorni senza movimenti hanno la loro riga
  return Array.from({ length: r.days }, (_, i) => {
    const date = addDays(r.from, i);
    const incomeCents = incomes.get(date) ?? 0;
    const expensesCents = expenses.get(date) ?? 0;
    return {
      date, income_cents: incomeCents, room_revenue_cents: roomRevenue.get(date) ?? 0, products_cents: products.get(date) ?? 0,
      expenses_cents: expensesCents, result_cents: incomeCents - expensesCents, stays: stays.get(date) ?? 0,
      cleanings: cleanings.get(date) ?? 0, clean_avg_min: cleaningAverage.get(date) ?? null,
    };
  });
}

/** Turni per giorno della settimana (0 = domenica) e ora del Perù: quando c'è gente. */
function heatmap(db: Db, r: Range): number[][] {
  const grid = Array.from({ length: 7 }, () => new Array<number>(24).fill(0));
  const rows = db.all<{ weekday: number; hour: number; count: number }>(
    `SELECT CAST(strftime('%w',started_at,${PE_SQL}) AS INTEGER) AS weekday, CAST(strftime('%H',started_at,${PE_SQL}) AS INTEGER) AS hour, COUNT(*) AS count
     FROM stays WHERE started_at>=? AND started_at<? GROUP BY weekday, hour`, r.start, r.end);
  for (const { weekday, hour, count } of rows) grid[weekday][hour] = count;
  return grid;
}

// ---------- vendite ----------

const paymentMethods = (db: Db, r: Range) =>
  db.all<{ method: string; cents: number; count: number }>(
    "SELECT method, SUM(amount_cents) AS cents, COUNT(*) AS count FROM payments WHERE created_at>=? AND created_at<? GROUP BY method ORDER BY cents DESC", r.start, r.end);

const roomPerformance = (db: Db, r: Range) =>
  db.all<{ number: string; name: string | null; type: string; stays: number; revenue_cents: number; occupied_min: number; incidents: number }>(
    `SELECT r.number, r.name, t.name AS type,
       COALESCE(SUM(s.started_at>=?1),0) AS stays,
       COALESCE(SUM(CASE WHEN s.started_at>=?1 THEN s.base_cents+s.extra_cents END),0) AS revenue_cents,
       COALESCE(SUM((julianday(MIN(COALESCE(s.ended_at,?3),?2)) - julianday(MAX(s.started_at,?1)))*1440),0) AS occupied_min,
       (SELECT COUNT(*) FROM incidents i WHERE i.room_id=r.id AND i.created_at>=?1 AND i.created_at<?2) AS incidents
     FROM rooms r JOIN room_types t ON t.id=r.type_id
     LEFT JOIN stays s ON s.room_id=r.id AND s.started_at<?2 AND COALESCE(s.ended_at,?3)>?1
     WHERE r.active=1 OR s.id IS NOT NULL GROUP BY r.id ORDER BY r.id`, r.start, r.end, nowS(),
  ).map(({ occupied_min, ...room }) => ({ ...room, occupancy_pct: occupancy(occupied_min, 1, r.days) }));

const tariffPerformance = (db: Db, r: Range) =>
  db.all<{ tariff: string; type: string; stays: number; revenue_cents: number; with_extra: number }>(
    `SELECT t.name AS tariff, ty.name AS type, COUNT(*) AS stays, SUM(s.base_cents+s.extra_cents) AS revenue_cents, SUM(s.extra_cents>0) AS with_extra
     FROM stays s JOIN tariffs t ON t.id=s.tariff_id JOIN room_types ty ON ty.id=t.type_id
     WHERE s.started_at>=? AND s.started_at<? GROUP BY t.type_id, t.name ORDER BY revenue_cents DESC`, r.start, r.end);

export const productPerformance = (db: Db, r: Range) =>
  db.all<{ id: number; name: string; category: string; price_cents: number; stock: number | null; min_stock: number; active: number; amenity: number; qty: number; revenue_cents: number; internal_qty: number }>(
    `SELECT p.id, p.name, p.category, p.price_cents, p.stock, p.min_stock, p.active, p.amenity,
       COALESCE(SUM(CASE WHEN s.mode IN ('cargo','directa') THEN s.qty END),0) AS qty,
       COALESCE(SUM(CASE WHEN s.mode IN ('cargo','directa') THEN s.qty*s.unit_cents END),0) AS revenue_cents,
       COALESCE(SUM(CASE WHEN s.mode='interno' THEN s.qty END),0) AS internal_qty
     FROM products p LEFT JOIN sales s ON s.product_id=p.id AND s.created_at>=? AND s.created_at<?
     GROUP BY p.id ORDER BY revenue_cents DESC, qty DESC, p.name`, r.start, r.end);

// ---------- pulizie e incidenze ----------

function cleaningPerformance(db: Db, r: Range) {
  const limit = settingInt(db, "limpieza_max_min", 20);
  const minutes = "(julianday(c.finished_at)-julianday(c.started_at))*1440";
  const summary = db.one<{ count: number; avg_min: number | null; over_limit: number; orphan: number }>(
    `SELECT COUNT(*) AS count, ROUND(AVG(${minutes})) AS avg_min, COALESCE(SUM(${minutes} > ?3),0) AS over_limit, COALESCE(SUM(c.orphan),0) AS orphan
     FROM cleanings c WHERE c.finished_at IS NOT NULL AND c.started_at>=?1 AND c.started_at<?2`, r.start, r.end, limit)!;
  const cleaners = db.all<{ name: string; count: number; avg_min: number | null; over_limit: number; skipped: number }>(
    `SELECT u.name, COUNT(c.id) AS count, ROUND(AVG(${minutes})) AS avg_min, SUM(${minutes} > ?3) AS over_limit,
       (SELECT COUNT(*) FROM cleaning_results cr JOIN cleanings c2 ON c2.id=cr.cleaning_id
         WHERE c2.user_id=u.id AND cr.status='no_hecho' AND c2.started_at>=?1 AND c2.started_at<?2) AS skipped
     FROM cleanings c JOIN users u ON u.id=c.user_id
     WHERE c.finished_at IS NOT NULL AND c.started_at>=?1 AND c.started_at<?2 GROUP BY u.id ORDER BY count DESC`, r.start, r.end, limit);
  const skippedItems = db.all<{ label: string; critical: number; count: number }>(
    `SELECT ci.label, ci.critical, COUNT(*) AS count FROM cleaning_results cr
     JOIN checklist_items ci ON ci.id=cr.item_id JOIN cleanings c ON c.id=cr.cleaning_id
     WHERE cr.status='no_hecho' AND c.started_at>=? AND c.started_at<? GROUP BY ci.id ORDER BY count DESC LIMIT 5`, r.start, r.end);
  return { ...summary, limit_min: limit, cleaners, skipped_items: skippedItems };
}

function incidentSummary(db: Db, r: Range) {
  return {
    kinds: db.all<{ kind: string; count: number }>(
      "SELECT kind, COUNT(*) AS count FROM incidents WHERE created_at>=? AND created_at<? GROUP BY kind ORDER BY count DESC", r.start, r.end),
    old_open: db.all<{ room: string; kind: string; note: string; created_at: string }>(
      `SELECT r.number AS room, i.kind, i.note, i.created_at FROM incidents i JOIN rooms r ON r.id=i.room_id
       WHERE i.status='abierta' AND i.created_at<? ORDER BY i.created_at LIMIT 10`, ts(Date.now() - OLD_INCIDENT_DAYS * DAY)),
    resolve_hours: db.val<number | null>(
      `SELECT ROUND(AVG((julianday(resolved_at)-julianday(created_at))*24),1) FROM incidents
       WHERE resolved_at IS NOT NULL AND created_at>=? AND created_at<?`, r.start, r.end),
  };
}

// ---------- cassa, gastos e controlli ----------

const closedShifts = (db: Db, r: Range) =>
  db.all<{ by: string; closed_at: string; expected_cents: number; counted_cents: number }>(
    `SELECT u.name AS by, c.closed_at, c.expected_cents, c.counted_cents FROM cash_shifts c
     JOIN users u ON u.id=COALESCE(c.closed_by,c.user_id) WHERE c.closed_at>=? AND c.closed_at<? ORDER BY c.closed_at`, r.start, r.end,
  ).map((shift) => ({ ...shift, difference_cents: shift.counted_cents - shift.expected_cents }));

const expenseCategories = (db: Db, r: Range) =>
  db.all<{ category: string; cents: number; count: number }>(
    "SELECT category, SUM(amount_cents) AS cents, COUNT(*) AS count FROM expenses WHERE day>=? AND day<=? GROUP BY category ORDER BY cents DESC", r.from, r.to);

function issues(db: Db, r: Range) {
  const inRange = (sql: string) => sumOf(db, sql, r.start, r.end);
  return {
    waived_cents: inRange("SELECT COALESCE(SUM(waived_extra_cents),0) FROM stays WHERE ended_at>=? AND ended_at<?"),
    extra_cents: inRange("SELECT COALESCE(SUM(extra_cents),0) FROM stays WHERE ended_at>=? AND ended_at<?"),
    voids: inRange("SELECT COUNT(*) FROM receipts WHERE kind='nota_credito' AND created_at>=? AND created_at<?"),
    rejected: inRange("SELECT COUNT(*) FROM receipts WHERE status='rechazado' AND created_at>=? AND created_at<?"),
    pending_now: sumOf(db, "SELECT COUNT(*) FROM receipts WHERE status='pendiente'"),
    minors_blocked: inRange("SELECT COUNT(*) FROM audit WHERE action='menor_bloqueado' AND at>=? AND at<?"),
    open_incidents: sumOf(db, "SELECT COUNT(*) FROM incidents WHERE status='abierta'"),
    rejected_list: db.all<{ code: string; msg: string | null }>(
      `SELECT series||'-'||printf('%08d',number) AS code, provider_msg AS msg FROM receipts
       WHERE status='rechazado' AND created_at>=? AND created_at<? ORDER BY id DESC LIMIT 5`, r.start, r.end),
    streaming_due: db.all<{ service: string; login: string; renews_on: string }>(
      "SELECT service, login, renews_on FROM streaming_accounts WHERE renews_on<=? ORDER BY renews_on", addDays(todayPe(), STREAMING_WARN_DAYS)),
  };
}

// ---------- imposte ----------

type SalesTax = { taxable: number; igv: number; exonerated: number };

/** Dai comprobantes emessi: le note di credito sottraggono, i rifiutati non contano. */
const taxFromReceipts = (db: Db, r: Range): SalesTax =>
  db.one<SalesTax>(
    `SELECT COALESCE(SUM(CASE WHEN kind='nota_credito' THEN -taxable_cents ELSE taxable_cents END),0) AS taxable,
            COALESCE(SUM(CASE WHEN kind='nota_credito' THEN -igv_cents ELSE igv_cents END),0) AS igv,
            COALESCE(SUM(CASE WHEN kind='nota_credito' THEN -exonerated_cents ELSE exonerated_cents END),0) AS exonerated
     FROM receipts WHERE status<>'rechazado' AND created_at>=? AND created_at<?`, r.start, r.end)!;

/** Stima dagli incassi: tutto gravato tranne i prodotti esonerati. */
function taxFromIncome(db: Db, r: Range): SalesTax {
  const exonerated = sumOf(db,
    `SELECT COALESCE(SUM(s.qty*s.unit_cents),0) FROM sales s JOIN products p ON p.id=s.product_id
     WHERE p.igv='exonerado' AND s.mode IN ('cargo','directa') AND s.created_at>=? AND s.created_at<?`, r.start, r.end);
  return { ...igvSplit(Math.max(0, income(db, r) - exonerated)), exonerated };
}

/** IGV del periodo, meno il credito fiscale stimato dai gastos con factura.
 *  È un orientamento: il calcolo ufficiale lo fa il contador. */
function taxes(db: Db, features: Features, r: Range) {
  const sales = features.sunat ? taxFromReceipts(db, r) : taxFromIncome(db, r);
  const invoiced = sumOf(db, "SELECT COALESCE(SUM(amount_cents),0) FROM expenses WHERE invoice=1 AND day>=? AND day<=?", r.from, r.to);
  const credit = igvSplit(invoiced).igv;
  return {
    source: features.sunat ? "comprobantes" : "estimado",
    taxable_cents: sales.taxable, igv_cents: sales.igv, exonerated_cents: sales.exonerated,
    purchases_invoiced_cents: invoiced, igv_credit_cents: credit, igv_net_cents: sales.igv - credit,
  };
}

// ---------- tutto insieme ----------

export type Metrics = ReturnType<typeof computeMetrics>;

export function computeMetrics(db: Db, features: Features, range: Range) {
  const previous = previousRange(range);
  return {
    range: { from: range.from, to: range.to, days: range.days },
    previous: { from: previous.from, to: previous.to },
    totals: totals(db, range),
    prev: totals(db, previous),
    series: series(db, range),
    heatmap: heatmap(db, range),
    methods: paymentMethods(db, range),
    rooms: roomPerformance(db, range),
    tariffs: tariffPerformance(db, range),
    products: productPerformance(db, range),
    expense_categories: expenseCategories(db, range),
    shifts: closedShifts(db, range),
    cleaning: cleaningPerformance(db, range),
    incidents: incidentSummary(db, range),
    issues: issues(db, range),
    taxes: taxes(db, features, range),
  };
}
