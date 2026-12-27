// Fogli esportati: i fatti grezzi del periodo ("tutto quello che entra ed esce") più i riepiloghi.

import type { Features } from "../ctx.ts";
import type { Column, Table } from "../export/table.ts";
import type { Db } from "../sql.ts";
import { localDateTime, nowS } from "../time.ts";
import { WEEKDAYS, hourLabel } from "./labels.ts";
import { type Metrics, PE_SQL } from "./metrics.ts";
import { findProblems } from "./problems.ts";
import type { Range } from "./range.ts";
import { suggest } from "./suggestions.ts";

type Source = { db: Db; features: Features; range: Range; metrics: Metrics };
type Sheet = (source: Source) => Omit<Table, "name">;

const text = (key: string, label: string, width?: number): Column => ({ key, label, width });
const money = (key: string, label: string, width?: number): Column => ({ key, label, type: "money", width });
const int = (key: string, label: string): Column => ({ key, label, type: "int" });
const num = (key: string, label: string, width?: number): Column => ({ key, label, type: "num", width });

const localTime = (column: string) => `datetime(${column},${PE_SQL})`;

// ---------- riepiloghi ----------

const summarySheet: Sheet = ({ range, metrics: { totals, prev, previous, taxes } }) => ({
  columns: [text("k", "Concepto", 44), money("soles", "Soles", 16), num("n", "Cantidad", 12)],
  rows: [
    { k: `Periodo ${range.from} a ${range.to} (${range.days} días)` },
    { k: "Ingresos cobrados", soles: totals.income_cents, n: totals.payments },
    { k: "  Alojamiento (turnos iniciados)", soles: totals.room_revenue_cents, n: totals.stays },
    { k: "  Productos vendidos", soles: totals.products_cents },
    { k: "Gastos registrados", soles: totals.expenses_cents },
    { k: "Streaming (prorrateado)", soles: totals.streaming_cents },
    { k: "Proveedores de comida y servicios", soles: totals.providers_cents },
    { k: "Resultado (ingresos − gastos)", soles: totals.result_cents },
    { k: "Ticket medio por turno", soles: totals.avg_ticket_cents },
    { k: "Ocupación (% del tiempo)", n: totals.occupancy_pct },
    { k: "Rotación (turnos por habitación por día)", n: totals.rotation },
    { k: `IGV de ventas (${taxes.source})`, soles: taxes.igv_cents },
    { k: "Base imponible", soles: taxes.taxable_cents },
    { k: "Exonerado", soles: taxes.exonerated_cents },
    { k: "IGV de compras con factura (crédito, estimado)", soles: taxes.igv_credit_cents },
    { k: "IGV neto estimado", soles: taxes.igv_net_cents },
    { k: `Periodo anterior ${previous.from} a ${previous.to}: ingresos`, soles: prev.income_cents, n: prev.payments },
  ],
});

const dailySheet: Sheet = ({ metrics }) => ({
  columns: [
    text("date", "Fecha"), money("income_cents", "Ingresos"), money("room_revenue_cents", "Alojamiento"),
    money("products_cents", "Productos"), money("expenses_cents", "Gastos"), money("result_cents", "Resultado"),
    int("stays", "Turnos"), int("cleanings", "Limpiezas"), int("clean_avg_min", "Limpieza prom. (min)"),
  ],
  rows: metrics.series,
  charts: [
    { kind: "line", title: "Ingresos y gastos por día", cat: "date", series: ["income_cents", "expenses_cents"] },
    { kind: "column", title: "Turnos por día", cat: "date", series: ["stays"] },
  ],
});

/** Da lunedì a domenica. */
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

const hourlySheet: Sheet = ({ metrics: { heatmap } }) => ({
  columns: [text("h", "Hora"), ...WEEK_ORDER.map((day) => int(`w${day}`, WEEKDAYS[day].slice(0, 3))), int("total", "Total")],
  rows: Array.from({ length: 24 }, (_, hour) => ({
    h: hourLabel(hour),
    ...Object.fromEntries(WEEK_ORDER.map((day) => [`w${day}`, heatmap[day][hour]])),
    total: heatmap.reduce((sum, day) => sum + day[hour], 0),
  })),
  charts: [{ kind: "column", title: "Turnos por hora de inicio", cat: "h", series: ["total"] }],
});

const productsSheet: Sheet = ({ metrics }) => ({
  columns: [
    text("name", "Producto"), text("category", "Categoría"), int("qty", "Vendidos"), money("revenue_cents", "Ingresos"),
    int("internal_qty", "Uso interno"), money("price_cents", "Precio"), int("stock", "Stock"), int("min_stock", "Mínimo"),
  ],
  rows: metrics.products,
  charts: [{ kind: "bar", title: "Productos que más venden (S/)", cat: "name", series: ["revenue_cents"], rows: 10 }],
});

const roomsSheet: Sheet = ({ metrics }) => ({
  columns: [
    text("number", "Habitación"), text("type", "Tipo"), int("stays", "Turnos"), money("revenue_cents", "Ingresos"),
    num("occupancy_pct", "Ocupación %"), int("incidents", "Incidencias"),
  ],
  rows: metrics.rooms,
  charts: [{ kind: "column", title: "Ingresos por habitación", cat: "number", series: ["revenue_cents"] }],
});

const tariffsSheet: Sheet = ({ metrics }) => ({
  columns: [text("tariff", "Tarifa"), text("type", "Tipo"), int("stays", "Turnos"), money("revenue_cents", "Ingresos"), int("with_extra", "Con extra")],
  rows: metrics.tariffs,
});

const cashSheet: Sheet = ({ metrics }) => ({
  columns: [text("closed", "Cierre"), text("by", "Cerró"), money("expected_cents", "Esperado"), money("counted_cents", "Contado"), money("difference_cents", "Diferencia")],
  rows: metrics.shifts.map((shift) => ({ ...shift, closed: localDateTime(shift.closed_at) })),
});

const alertsSheet: Sheet = ({ metrics, features }) => ({
  columns: [text("group", "Grupo"), text("level", "Nivel"), text("title", "Qué", 50), text("detail", "Detalle", 80)],
  rows: [
    ...findProblems(metrics, features).map((alert) => ({ ...alert, group: "Problema" })),
    ...suggest(metrics).map((alert) => ({ ...alert, group: "Sugerencia" })),
  ],
});

// ---------- fatti grezzi ----------

const paymentsSheet: Sheet = ({ db, range }) => ({
  columns: [
    text("at", "Fecha y hora"), text("method", "Medio"), money("amount_cents", "Monto"),
    text("room", "Habitación"), text("receipt", "Comprobante"), text("external_ref", "Comprobante externo"), text("user", "Cobró"),
  ],
  rows: db.all(
    `SELECT ${localTime("p.created_at")} AS at, p.method, p.amount_cents, r.number AS room,
       CASE WHEN rc.id IS NULL THEN NULL ELSE rc.series||'-'||printf('%08d',rc.number) END AS receipt, p.external_ref, u.name AS user
     FROM payments p JOIN users u ON u.id=p.user_id LEFT JOIN stays s ON s.id=p.stay_id LEFT JOIN rooms r ON r.id=s.room_id
     LEFT JOIN receipts rc ON rc.id=p.receipt_id WHERE p.created_at>=? AND p.created_at<? ORDER BY p.created_at`, range.start, range.end),
});

const salesSheet: Sheet = ({ db, range }) => ({
  columns: [
    text("at", "Fecha y hora"), text("product", "Producto"), text("category", "Categoría"), int("qty", "Cantidad"),
    money("unit_cents", "Precio"), money("total_cents", "Total"), text("mode", "Tipo"), text("room", "Habitación"), text("user", "Usuario"),
  ],
  rows: db.all(
    `SELECT ${localTime("s.created_at")} AS at, p.name AS product, p.category, s.qty, s.unit_cents, s.qty*s.unit_cents AS total_cents,
       s.mode, r.number AS room, u.name AS user
     FROM sales s JOIN products p ON p.id=s.product_id JOIN users u ON u.id=s.user_id LEFT JOIN stays st ON st.id=s.stay_id LEFT JOIN rooms r ON r.id=st.room_id
     WHERE s.created_at>=? AND s.created_at<? ORDER BY s.created_at`, range.start, range.end),
});

const staysSheet: Sheet = ({ db, range }) => ({
  columns: [
    text("started", "Inicio"), text("ended", "Fin"), text("room", "Habitación"), text("type", "Tipo"), text("tariff", "Tarifa"),
    money("base_cents", "Tarifa S/"), money("extra_cents", "Extra"), money("waived_cents", "Condonado"),
    int("minutes", "Minutos"), text("pay_mode", "Pago"), int("guests", "Huéspedes"), text("user", "Registró"),
  ],
  // senza dati personali degli ospiti: solo il numero
  rows: db.all(
    `SELECT ${localTime("s.started_at")} AS started, ${localTime("s.ended_at")} AS ended, r.number AS room, ty.name AS type, t.name AS tariff,
       s.base_cents, s.extra_cents, s.waived_extra_cents AS waived_cents,
       CAST(ROUND((julianday(COALESCE(s.ended_at,?3))-julianday(s.started_at))*1440) AS INTEGER) AS minutes,
       s.pay_mode, s.guests_count AS guests, u.name AS user
     FROM stays s JOIN rooms r ON r.id=s.room_id JOIN tariffs t ON t.id=s.tariff_id JOIN room_types ty ON ty.id=t.type_id JOIN users u ON u.id=s.user_id
     WHERE s.started_at>=?1 AND s.started_at<?2 ORDER BY s.started_at`, range.start, range.end, nowS()),
});

const cleaningsSheet: Sheet = ({ db, range }) => ({
  columns: [
    text("started", "Inicio"), int("minutes", "Minutos"), text("room", "Habitación"), text("by", "Persona"),
    text("result", "Resultado"), text("orphan", "Sin turno"), int("skipped", "Puntos sin hacer"),
  ],
  rows: db.all(
    `SELECT ${localTime("c.started_at")} AS started, CAST(ROUND((julianday(c.finished_at)-julianday(c.started_at))*1440) AS INTEGER) AS minutes,
       r.number AS room, u.name AS by, c.result, CASE WHEN c.orphan=1 THEN 'sí' ELSE '' END AS orphan,
       (SELECT COUNT(*) FROM cleaning_results cr WHERE cr.cleaning_id=c.id AND cr.status='no_hecho') AS skipped
     FROM cleanings c JOIN rooms r ON r.id=c.room_id JOIN users u ON u.id=c.user_id
     WHERE c.started_at>=? AND c.started_at<? ORDER BY c.started_at`, range.start, range.end),
});

const incidentsSheet: Sheet = ({ db, range }) => ({
  columns: [text("at", "Fecha"), text("room", "Habitación"), text("kind", "Tipo"), text("note", "Detalle", 40), text("status", "Estado"), text("resolved", "Resuelta"), text("by", "Reportó")],
  rows: db.all(
    `SELECT ${localTime("i.created_at")} AS at, r.number AS room, i.kind, i.note, i.status, ${localTime("i.resolved_at")} AS resolved, u.name AS by
     FROM incidents i JOIN rooms r ON r.id=i.room_id JOIN users u ON u.id=i.user_id WHERE i.created_at>=? AND i.created_at<? ORDER BY i.created_at`, range.start, range.end),
});

const expensesSheet: Sheet = ({ db, range }) => ({
  columns: [text("day", "Fecha"), text("category", "Categoría"), text("description", "Concepto", 36), money("amount_cents", "Monto"), text("invoice", "Con factura"), text("by", "Registró")],
  rows: db.all(
    `SELECT e.day, e.category, e.description, e.amount_cents, CASE WHEN e.invoice=1 THEN 'sí' ELSE '' END AS invoice, u.name AS by
     FROM expenses e JOIN users u ON u.id=e.user_id WHERE e.day>=? AND e.day<=? ORDER BY e.day, e.id`, range.from, range.to),
});

const receiptsSheet: Sheet = ({ db, range }) => ({
  columns: [
    text("at", "Fecha"), text("code", "Número"), text("kind", "Tipo"), text("doc_type", "Doc."), text("doc", "N° doc."), text("customer", "Cliente"),
    money("taxable_cents", "Gravado"), money("exonerated_cents", "Exonerado"), money("igv_cents", "IGV"),
    money("total_cents", "Total"), text("status", "Estado"), text("voided", "Anulado"),
  ],
  rows: db.all(
`SELECT ${localTime("created_at")} AS at, series||'-'||printf('%08d',number) AS code, kind, customer_doc_type AS doc_type, customer_doc AS doc, customer_name AS customer,
   taxable_cents, exonerated_cents, igv_cents, total_cents, status, CASE WHEN voided=1 THEN 'sí' ELSE '' END AS voided
 FROM receipts WHERE created_at>=? AND created_at<? ORDER BY id`, range.start, range.end),
});

// ---------- elenco ----------

const RECEIPTS = "Comprobantes";

/** I fogli nell'ordine del file Excel. */
const SHEETS: [name: string, sheet: Sheet][] = [
  ["Resumen", summarySheet],
  ["Por día", dailySheet],
  ["Por hora", hourlySheet],
  ["Pagos", paymentsSheet],
  ["Ventas", salesSheet],
  ["Turnos", staysSheet],
  ["Productos", productsSheet],
  ["Habitaciones", roomsSheet],
  ["Tarifas", tariffsSheet],
  ["Limpiezas", cleaningsSheet],
  ["Incidencias", incidentsSheet],
  ["Caja", cashSheet],
  ["Gastos", expensesSheet],
  [RECEIPTS, receiptsSheet],
  ["Alertas", alertsSheet],
];

/** Tutti i fogli del periodo; quello dei comprobantes solo se ce ne sono (con SUNAT spento non esistono). */
export const buildTables = (source: Source): Table[] =>
  SHEETS.map(([name, sheet]) => ({ name, ...sheet(source) })).filter((table) => table.name !== RECEIPTS || table.rows.length > 0);

/** Chiave per il CSV: nome del foglio senza accenti né spazi ("Por día" → "por-dia"). */
export const datasetKey = (name: string) => name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-");

/** Elenco dei dataset esportabili in CSV (per il menu della dashboard). */
export const CSV_DATASETS = SHEETS.map(([name]) => ({ key: datasetKey(name), name }));
