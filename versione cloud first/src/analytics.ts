// Análisis (business intelligence) per l'amministrazione: indicatori su un periodo, confronto con il
// periodo precedente, problemi, suggerimenti ed esportazione in Excel/CSV.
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
// - Il periodo massimo (366 giorni) limita quanto una richiesta può occupare il server.

import { type Ctx, type Features, requireRole } from "./ctx";
import { forecast } from "./demand";
import { igvSplit } from "./logic";
import { DAY, type Db, addDays, bad, dayRange, isDate, nowS, settingInt, soles, todayPe } from "./util";
import { type Table, toCsv, toXlsx } from "./xlsx";

const MAX_DAYS = 366;
/** Ora del Perù in SQL (UTC−5 tutto l'anno, come PE_MS in util). */
const PE = "'-5 hours'";
const WEEKDAYS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];

type Range = { from: string; to: string; days: number; a: string; b: string };
const mkRange = (from: string, to: string): Range => ({
  from, to, days: Math.round((Date.parse(to) - Date.parse(from)) / DAY) + 1, a: dayRange(from)[0], b: dayRange(to)[1],
});

function parseRange(q: URLSearchParams): Range {
  const to = q.get("to") ?? todayPe();
  const from = q.get("from") ?? addDays(to, -29);
  if (!isDate(from) || !isDate(to) || from > to) throw bad("Rango de fechas no válido");
  const r = mkRange(from, to);
  if (r.days > MAX_DAYS) throw bad(`Máximo ${MAX_DAYS} días por consulta`);
  return r;
}
const previous = (r: Range) => mkRange(addDays(r.from, -r.days), addDays(r.from, -1));

export type Alert = { level: "critical" | "warning" | "info" | "good"; title: string; detail: string };

// ---------- indicatori ----------

function totals(db: Db, r: Range) {
  const v = (sql: string, ...p: unknown[]) => db.val<number>(sql, ...p) ?? 0;
  const st = db.one<{ n: number; room: number; extra: number }>(
    `SELECT COUNT(*) AS n, COALESCE(SUM(base_cents+extra_cents),0) AS room, COALESCE(SUM(extra_cents>0),0) AS extra
     FROM stays WHERE started_at>=? AND started_at<?`, r.a, r.b)!;
  const income = v("SELECT COALESCE(SUM(amount_cents),0) FROM payments WHERE created_at>=? AND created_at<?", r.a, r.b);
  const expenses = v("SELECT COALESCE(SUM(amount_cents),0) FROM expenses WHERE day>=? AND day<=?", r.from, r.to);
  // streaming: costo mensile ripartito sui giorni del periodo (non si registra a mano come gasto)
  const streaming = Math.round((v("SELECT COALESCE(SUM(monthly_cents),0) FROM streaming_accounts") * r.days) / 30);
  const rooms = v("SELECT COUNT(*) FROM rooms");
  const occupied = v(
    `SELECT COALESCE(SUM((julianday(MIN(COALESCE(ended_at,?3),?2)) - julianday(MAX(started_at,?1)))*1440),0)
     FROM stays WHERE started_at<?2 AND COALESCE(ended_at,?3)>?1`, r.a, r.b, nowS());
  return {
    income_cents: income,
    payments: v("SELECT COUNT(*) FROM payments WHERE created_at>=? AND created_at<?", r.a, r.b),
    stays: st.n,
    stays_with_extra: st.extra,
    room_revenue_cents: st.room,
    products_cents: v("SELECT COALESCE(SUM(qty*unit_cents),0) FROM sales WHERE mode IN ('cargo','directa') AND created_at>=? AND created_at<?", r.a, r.b),
    expenses_cents: expenses,
    streaming_cents: streaming,
    outflow_cents: expenses + streaming,
    result_cents: income - expenses - streaming,
    avg_ticket_cents: st.n ? Math.trunc(income / st.n) : 0,
    rotation: rooms ? Math.round((st.n / rooms / r.days) * 10) / 10 : 0,
    occupancy_pct: rooms ? Math.round((occupied / (rooms * r.days * 1440)) * 1000) / 10 : 0,
  };
}

function series(db: Db, r: Range) {
  const byDay = (sql: string, ...p: unknown[]) =>
    new Map(db.all<{ d: string; v: number }>(sql, ...p).map((x) => [x.d, x.v]));
  const income = byDay(`SELECT date(created_at,${PE}) AS d, SUM(amount_cents) AS v FROM payments WHERE created_at>=? AND created_at<? GROUP BY d`, r.a, r.b);
  const rooms = byDay(`SELECT date(started_at,${PE}) AS d, SUM(base_cents+extra_cents) AS v FROM stays WHERE started_at>=? AND started_at<? GROUP BY d`, r.a, r.b);
  const stays = byDay(`SELECT date(started_at,${PE}) AS d, COUNT(*) AS v FROM stays WHERE started_at>=? AND started_at<? GROUP BY d`, r.a, r.b);
  const products = byDay(`SELECT date(created_at,${PE}) AS d, SUM(qty*unit_cents) AS v FROM sales WHERE mode IN ('cargo','directa') AND created_at>=? AND created_at<? GROUP BY d`, r.a, r.b);
  const expenses = byDay("SELECT day AS d, SUM(amount_cents) AS v FROM expenses WHERE day>=? AND day<=? GROUP BY day", r.from, r.to);
  const cleanings = byDay(`SELECT date(started_at,${PE}) AS d, COUNT(*) AS v FROM cleanings WHERE finished_at IS NOT NULL AND started_at>=? AND started_at<? GROUP BY d`, r.a, r.b);
  const cleanAvg = byDay(
    `SELECT date(started_at,${PE}) AS d, ROUND(AVG((julianday(finished_at)-julianday(started_at))*1440)) AS v
     FROM cleanings WHERE finished_at IS NOT NULL AND started_at>=? AND started_at<? GROUP BY d`, r.a, r.b);
  const out = [];
  for (let d = r.from; d <= r.to; d = addDays(d, 1)) {
    const inc = income.get(d) ?? 0, exp = expenses.get(d) ?? 0;
    out.push({
      date: d, income_cents: inc, room_revenue_cents: rooms.get(d) ?? 0, products_cents: products.get(d) ?? 0,
      expenses_cents: exp, result_cents: inc - exp, stays: stays.get(d) ?? 0,
      cleanings: cleanings.get(d) ?? 0, clean_avg_min: cleanAvg.get(d) ?? null,
    });
  }
  return out;
}

/** Turni per giorno della settimana (0 = domenica) e ora del Perù: quando c'è gente. */
function heatmap(db: Db, r: Range): number[][] {
  const grid = Array.from({ length: 7 }, () => new Array<number>(24).fill(0));
  for (const x of db.all<{ w: number; h: number; n: number }>(
    `SELECT CAST(strftime('%w',started_at,${PE}) AS INTEGER) AS w, CAST(strftime('%H',started_at,${PE}) AS INTEGER) AS h, COUNT(*) AS n
     FROM stays WHERE started_at>=? AND started_at<? GROUP BY w, h`, r.a, r.b)) grid[x.w][x.h] = x.n;
  return grid;
}

function detail(db: Db, features: Features, r: Range) {
  const now = nowS();
  const maxClean = settingInt(db, "limpieza_max_min", 20);
  const minutes = "(julianday(c.finished_at)-julianday(c.started_at))*1440";

  const methods = db.all<{ method: string; cents: number; count: number }>(
    "SELECT method, SUM(amount_cents) AS cents, COUNT(*) AS count FROM payments WHERE created_at>=? AND created_at<? GROUP BY method ORDER BY cents DESC", r.a, r.b);

  const rooms = db.all<{ number: string; name: string | null; type: string; stays: number; revenue_cents: number; occupied_min: number; incidents: number }>(
    `SELECT r.number, r.name, t.name AS type,
       COALESCE(SUM(s.started_at>=?1),0) AS stays,
       COALESCE(SUM(CASE WHEN s.started_at>=?1 THEN s.base_cents+s.extra_cents END),0) AS revenue_cents,
       COALESCE(SUM((julianday(MIN(COALESCE(s.ended_at,?3),?2)) - julianday(MAX(s.started_at,?1)))*1440),0) AS occupied_min,
       (SELECT COUNT(*) FROM incidents i WHERE i.room_id=r.id AND i.created_at>=?1 AND i.created_at<?2) AS incidents
     FROM rooms r JOIN room_types t ON t.id=r.type_id
     LEFT JOIN stays s ON s.room_id=r.id AND s.started_at<?2 AND COALESCE(s.ended_at,?3)>?1
     GROUP BY r.id ORDER BY r.id`, r.a, r.b, now,
  ).map(({ occupied_min, ...x }) => ({ ...x, occupancy_pct: Math.round((occupied_min / (r.days * 1440)) * 1000) / 10 }));

  const tariffs = db.all<{ tariff: string; type: string; stays: number; revenue_cents: number; with_extra: number }>(
    `SELECT t.name AS tariff, ty.name AS type, COUNT(*) AS stays, SUM(s.base_cents+s.extra_cents) AS revenue_cents, SUM(s.extra_cents>0) AS with_extra
     FROM stays s JOIN tariffs t ON t.id=s.tariff_id JOIN room_types ty ON ty.id=t.type_id
     WHERE s.started_at>=? AND s.started_at<? GROUP BY t.id ORDER BY revenue_cents DESC`, r.a, r.b);

  const products = db.all<{ name: string; category: string; price_cents: number; cost_cents: number | null; stock: number | null; min_stock: number; active: number; amenity: number; qty: number; revenue_cents: number; internal_qty: number }>(
    `SELECT p.name, p.category, p.price_cents, p.cost_cents, p.stock, p.min_stock, p.active, p.amenity,
       COALESCE(SUM(CASE WHEN s.mode IN ('cargo','directa') THEN s.qty END),0) AS qty,
       COALESCE(SUM(CASE WHEN s.mode IN ('cargo','directa') THEN s.qty*s.unit_cents END),0) AS revenue_cents,
       COALESCE(SUM(CASE WHEN s.mode='interno' THEN s.qty END),0) AS internal_qty
     FROM products p LEFT JOIN sales s ON s.product_id=p.id AND s.created_at>=? AND s.created_at<?
     GROUP BY p.id ORDER BY revenue_cents DESC, qty DESC, p.name`, r.a, r.b);

  const cleaners = db.all<{ name: string; count: number; avg_min: number | null; over_limit: number; skipped: number }>(
    `SELECT u.name, COUNT(c.id) AS count, ROUND(AVG(${minutes})) AS avg_min, SUM(${minutes} > ?3) AS over_limit,
       (SELECT COUNT(*) FROM cleaning_results cr JOIN cleanings c2 ON c2.id=cr.cleaning_id
         WHERE c2.user_id=u.id AND cr.status='no_hecho' AND c2.started_at>=?1 AND c2.started_at<?2) AS skipped
     FROM cleanings c JOIN users u ON u.id=c.user_id
     WHERE c.finished_at IS NOT NULL AND c.started_at>=?1 AND c.started_at<?2 GROUP BY u.id ORDER BY count DESC`, r.a, r.b, maxClean);
  const clean = db.one<{ count: number; avg_min: number | null; over_limit: number; orphan: number }>(
    `SELECT COUNT(*) AS count, ROUND(AVG(${minutes})) AS avg_min, COALESCE(SUM(${minutes} > ?3),0) AS over_limit, COALESCE(SUM(c.orphan),0) AS orphan
     FROM cleanings c WHERE c.finished_at IS NOT NULL AND c.started_at>=?1 AND c.started_at<?2`, r.a, r.b, maxClean)!;
  const skippedItems = db.all<{ label: string; critical: number; count: number }>(
    `SELECT ci.label, ci.critical, COUNT(*) AS count FROM cleaning_results cr
     JOIN checklist_items ci ON ci.id=cr.item_id JOIN cleanings c ON c.id=cr.cleaning_id
     WHERE cr.status='no_hecho' AND c.started_at>=? AND c.started_at<? GROUP BY ci.id ORDER BY count DESC LIMIT 5`, r.a, r.b);

  const incidentKinds = db.all<{ kind: string; count: number }>(
    "SELECT kind, COUNT(*) AS count FROM incidents WHERE created_at>=? AND created_at<? GROUP BY kind ORDER BY count DESC", r.a, r.b);
  const oldIncidents = db.all<{ room: string; kind: string; note: string; created_at: string }>(
    `SELECT r.number AS room, i.kind, i.note, i.created_at FROM incidents i JOIN rooms r ON r.id=i.room_id
     WHERE i.status='abierta' AND i.created_at<? ORDER BY i.created_at LIMIT 10`, new Date(Date.now() - 2 * DAY).toISOString());
  const resolveHours = db.val<number | null>(
    `SELECT ROUND(AVG((julianday(resolved_at)-julianday(created_at))*24),1) FROM incidents
     WHERE resolved_at IS NOT NULL AND created_at>=? AND created_at<?`, r.a, r.b);

  const shifts = db.all<{ by: string; closed_at: string; expected_cents: number; counted_cents: number }>(
    `SELECT u.name AS by, c.closed_at, c.expected_cents, c.counted_cents FROM cash_shifts c
     JOIN users u ON u.id=COALESCE(c.closed_by,c.user_id) WHERE c.closed_at>=? AND c.closed_at<? ORDER BY c.closed_at`, r.a, r.b,
  ).map((s) => ({ ...s, difference_cents: s.counted_cents - s.expected_cents }));

  const expenseCats = db.all<{ category: string; cents: number; count: number }>(
    "SELECT category, SUM(amount_cents) AS cents, COUNT(*) AS count FROM expenses WHERE day>=? AND day<=? GROUP BY category ORDER BY cents DESC", r.from, r.to);

  const v = (sql: string, ...p: unknown[]) => db.val<number>(sql, ...p) ?? 0;
  const issues = {
    waived_cents: v("SELECT COALESCE(SUM(waived_extra_cents),0) FROM stays WHERE ended_at>=? AND ended_at<?", r.a, r.b),
    extra_cents: v("SELECT COALESCE(SUM(extra_cents),0) FROM stays WHERE ended_at>=? AND ended_at<?", r.a, r.b),
    voids: v("SELECT COUNT(*) FROM receipts WHERE kind='nota_credito' AND created_at>=? AND created_at<?", r.a, r.b),
    rejected: v("SELECT COUNT(*) FROM receipts WHERE status='rechazado' AND created_at>=? AND created_at<?", r.a, r.b),
    pending_now: v("SELECT COUNT(*) FROM receipts WHERE status='pendiente'"),
    minors_blocked: v("SELECT COUNT(*) FROM audit WHERE action='menor_bloqueado' AND at>=? AND at<?", r.a, r.b),
    open_incidents: v("SELECT COUNT(*) FROM incidents WHERE status='abierta'"),
    rejected_list: db.all<{ code: string; msg: string | null }>(
      `SELECT series||'-'||printf('%08d',number) AS code, provider_msg AS msg FROM receipts
       WHERE status='rechazado' AND created_at>=? AND created_at<? ORDER BY id DESC LIMIT 5`, r.a, r.b),
    streaming_due: db.all<{ service: string; login: string; renews_on: string }>(
      "SELECT service, login, renews_on FROM streaming_accounts WHERE renews_on<=? ORDER BY renews_on", addDays(todayPe(), 3)),
  };

  return {
    methods, rooms, tariffs, products, expense_categories: expenseCats, shifts,
    cleaning: { ...clean, limit_min: maxClean, cleaners, skipped_items: skippedItems },
    incidents: { kinds: incidentKinds, old_open: oldIncidents, resolve_hours: resolveHours },
    issues,
    taxes: taxes(db, features, r),
  };
}

/** IGV del periodo. Con SUNAT: dai comprobantes (le note di credito sottraggono, i rifiutati non contano).
 *  Senza SUNAT: stima dagli incassi (tutto gravato tranne i prodotti esonerati). Credito fiscale stimato
 *  dai gastos con factura. È un orientamento: il calcolo ufficiale lo fa il contador. */
function taxes(db: Db, features: Features, r: Range) {
  let sales: { taxable: number; igv: number; exonerated: number };
  if (features.sunat) {
    sales = db.one<{ taxable: number; igv: number; exonerated: number }>(
      `SELECT COALESCE(SUM(CASE WHEN kind='nota_credito' THEN -taxable_cents ELSE taxable_cents END),0) AS taxable,
              COALESCE(SUM(CASE WHEN kind='nota_credito' THEN -igv_cents ELSE igv_cents END),0) AS igv,
              COALESCE(SUM(CASE WHEN kind='nota_credito' THEN -exonerated_cents ELSE exonerated_cents END),0) AS exonerated
       FROM receipts WHERE status<>'rechazado' AND created_at>=? AND created_at<?`, r.a, r.b)!;
  } else {
    const income = db.val<number>("SELECT COALESCE(SUM(amount_cents),0) FROM payments WHERE created_at>=? AND created_at<?", r.a, r.b) ?? 0;
    const exonerated = db.val<number>(
      `SELECT COALESCE(SUM(s.qty*s.unit_cents),0) FROM sales s JOIN products p ON p.id=s.product_id
       WHERE p.igv='exonerado' AND s.mode IN ('cargo','directa') AND s.created_at>=? AND s.created_at<?`, r.a, r.b) ?? 0;
    const split = igvSplit(Math.max(0, income - exonerated));
    sales = { taxable: split.taxable, igv: split.igv, exonerated };
  }
  const invoiced = db.val<number>("SELECT COALESCE(SUM(amount_cents),0) FROM expenses WHERE invoice=1 AND day>=? AND day<=?", r.from, r.to) ?? 0;
  const credit = igvSplit(invoiced).igv;
  return {
    source: features.sunat ? "comprobantes" : "estimado",
    taxable_cents: sales.taxable, igv_cents: sales.igv, exonerated_cents: sales.exonerated,
    purchases_invoiced_cents: invoiced, igv_credit_cents: credit, igv_net_cents: sales.igv - credit,
  };
}

// ---------- problemi e suggerimenti ----------

type Data = ReturnType<typeof build>;

const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : 0);
const list = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} y ${xs[xs.length - 1]}` : xs[0] ?? "");
const hh = (h: number) => `${String(h).padStart(2, "0")}:00`;
/** "1 limpieza", "3 limpiezas" */
const pl = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Cose andate storte nel periodo: fatti, non opinioni. */
function problems(d: Data, features: Features): Alert[] {
  const out: Alert[] = [];
  const { issues, cleaning, shifts } = d;
  const diffs = shifts.filter((s) => s.difference_cents !== 0);
  if (diffs.length) {
    const abs = diffs.reduce((s, x) => s + Math.abs(x.difference_cents), 0);
    out.push({ level: abs >= 2000 ? "critical" : "warning", title: `Diferencias de caja en ${diffs.length} de ${pl(shifts.length, "cierre", "cierres")}`,
      detail: `Suman ${soles(abs)} en valor absoluto. ${list(diffs.slice(-3).map((s) => `${s.by} ${soles(s.difference_cents)}`))}.` });
  }
  if (cleaning.orphan) {
    out.push({ level: "critical", title: `${pl(cleaning.orphan, "limpieza", "limpiezas")} sin turno registrado`,
      detail: "Una habitación limpiada sin turno previo puede ser un turno cobrado y no registrado." });
  }
  if (issues.waived_cents) {
    out.push({ level: issues.waived_cents > issues.extra_cents ? "warning" : "info", title: `Tiempo extra condonado: ${soles(issues.waived_cents)}`,
      detail: `Cobrado por tiempo extra: ${soles(issues.extra_cents)}.` });
  }
  if (features.sunat && issues.rejected) {
    out.push({ level: "critical", title: `${pl(issues.rejected, "comprobante rechazado", "comprobantes rechazados")} por el PSE`,
      detail: issues.rejected_list.map((x) => `${x.code}: ${x.msg ?? "sin detalle"}`).join(" · ") });
  }
  if (issues.pending_now) {
    out.push({ level: "warning", title: `${pl(issues.pending_now, "comprobante pendiente", "comprobantes pendientes")} de envío`, detail: "Revisa la conexión con el PSE en Comprobantes." });
  }
  if (issues.voids) out.push({ level: "info", title: `${pl(issues.voids, "anulación", "anulaciones")} (notas de crédito)`, detail: "Detalle en Comprobantes y en Registro." });
  if (cleaning.over_limit) {
    out.push({ level: pct(cleaning.over_limit, cleaning.count) > 25 ? "warning" : "info",
      title: `${pl(cleaning.over_limit, "limpieza pasó", "limpiezas pasaron")} de ${cleaning.limit_min} min`, detail: `${pct(cleaning.over_limit, cleaning.count)}% de ${cleaning.count} limpiezas.` });
  }
  const critSkipped = cleaning.skipped_items.filter((x) => x.critical);
  if (critSkipped.length) {
    out.push({ level: "warning", title: "Puntos críticos de limpieza no hechos",
      detail: critSkipped.map((x) => `${x.label} (${x.count})`).join(" · ") });
  }
  if (d.incidents.old_open.length) {
    out.push({ level: "warning", title: `${pl(d.incidents.old_open.length, "incidencia abierta", "incidencias abiertas")} hace más de 2 días`,
      detail: d.incidents.old_open.slice(0, 3).map((i) => `${i.room}: ${i.note}`).join(" · ") });
  }
  if (issues.minors_blocked) out.push({ level: "info", title: `${pl(issues.minors_blocked, "intento", "intentos")} de ingreso con menores, bloqueado${issues.minors_blocked === 1 ? "" : "s"}`, detail: "El sistema los rechazó en el check-in." });
  for (const s of issues.streaming_due) {
    out.push({ level: s.renews_on < todayPe() ? "critical" : "warning", title: `Streaming ${s.service}: renovación ${s.renews_on}`, detail: s.login });
  }
  return out;
}

/** Suggerimenti: regole semplici e spiegabili, ognuna dice su quale numero si basa. */
function advise(d: Data): Alert[] {
  const out: Alert[] = [];
  const { totals: t, prev } = d;

  // andamento
  if (prev.income_cents > 0) {
    const ch = pct(t.income_cents - prev.income_cents, prev.income_cents);
    if (ch >= 10) out.push({ level: "good", title: `Ingresos +${ch}% frente al periodo anterior`, detail: `${soles(t.income_cents)} contra ${soles(prev.income_cents)}.` });
    else if (ch <= -10) out.push({ level: "warning", title: `Ingresos ${ch}% frente al periodo anterior`, detail: `${soles(t.income_cents)} contra ${soles(prev.income_cents)}. Mira qué días y horas bajaron en el mapa de calor.` });
  }

  // ore morte → promozione
  const hours = new Array<number>(24).fill(0);
  d.heatmap.forEach((row) => row.forEach((n, h) => { hours[h] += n; }));
  const total = hours.reduce((s, n) => s + n, 0);
  if (total >= 30) {
    let best = 10, low = Infinity;
    for (let h = 10; h <= 20; h++) {
      const n = hours[h] + hours[h + 1] + hours[h + 2];
      if (n < low) { low = n; best = h; }
    }
    if (pct(low, total) <= 8) {
      out.push({ level: "info", title: `Horas flojas: ${hh(best)}–${hh(best + 3)}`,
        detail: `Solo el ${pct(low, total)}% de los turnos empieza en esa franja. Prueba una tarifa promocional o un combo con bebida.` });
    }
    const peak = hours.indexOf(Math.max(...hours));
    out.push({ level: "info", title: `Hora pico: ${hh(peak)}`, detail: `Ten habitaciones limpias y personal de limpieza disponible antes de esa hora.` });
  }

  // giorno della settimana più debole
  if (d.range.days >= 14) {
    const sum = new Array<number>(7).fill(0), cnt = new Array<number>(7).fill(0);
    for (const s of d.series) {
      const w = new Date(`${s.date}T12:00:00Z`).getUTCDay();
      sum[w] += s.income_cents; cnt[w] += 1;
    }
    const avg = sum.map((s, w) => (cnt[w] ? s / cnt[w] : 0));
    const mean = avg.reduce((s, x) => s + x, 0) / 7;
    const weak = avg.indexOf(Math.min(...avg));
    if (mean > 0 && avg[weak] < mean * 0.75) {
      out.push({ level: "info", title: `El ${WEEKDAYS[weak]} es el día más bajo`,
        detail: `Promedio ${soles(Math.round(avg[weak]))} contra ${soles(Math.round(mean))} de un día normal. Una promoción ese día puede subir la ocupación.` });
    }
  }

  // stanze poco usate o con molte incidenze
  // si confronta ogni stanza con quelle del suo tipo: una cabina da 30 minuti non è una suite da pernocte
  const byType = new Map<string, number[]>();
  for (const r of d.rooms) byType.set(r.type, [...(byType.get(r.type) ?? []), r.stays]);
  const lazy = d.rooms.filter((r) => {
    const xs = byType.get(r.type)!;
    if (xs.length < 2) return false;
    const others = (xs.reduce((s, x) => s + x, 0) - r.stays) / (xs.length - 1);
    return others >= 5 && r.stays < others / 2;
  }).map((r) => r.number);
  if (lazy.length) {
    out.push({ level: "info", title: `Habitaciones poco usadas: ${list(lazy.slice(0, 4))}`,
      detail: "Menos de la mitad de turnos que las otras de su tipo. Revisa su estado, precio o cómo se ofrecen." });
  }
  const broken = d.rooms.filter((r) => r.incidents >= 3).map((r) => `${r.number} (${r.incidents})`);
  if (broken.length) out.push({ level: "warning", title: "Habitaciones con incidencias repetidas", detail: `${list(broken)}: conviene un mantenimiento a fondo.` });

  // tempo extra frequente → tariffa intermedia
  if (t.stays >= 20 && pct(t.stays_with_extra, t.stays) >= 30) {
    out.push({ level: "info", title: `${pct(t.stays_with_extra, t.stays)}% de los turnos pasa del tiempo`,
      detail: "Una tarifa intermedia (por ejemplo 4 horas) puede cobrar mejor lo que hoy se cobra como extra o se condona." });
  }

  // prodotti
  const sellable = d.products.filter((p) => p.active && !p.amenity && p.price_cents > 0);
  const low = sellable.filter((p) => p.stock != null && p.stock <= p.min_stock);
  if (low.length) out.push({ level: "warning", title: "Reponer stock", detail: low.map((p) => `${p.name} (quedan ${p.stock})`).join(" · ") });
  const soon = sellable.filter((p) => p.stock != null && p.stock > p.min_stock && p.qty > 0 && p.stock / (p.qty / d.range.days) < 7)
    .map((p) => `${p.name} (~${Math.floor(p.stock! / (p.qty / d.range.days))} días)`);
  if (soon.length) out.push({ level: "info", title: "Stock para menos de una semana", detail: soon.join(" · ") });
  const prodTotal = sellable.reduce((s, p) => s + p.revenue_cents, 0);
  if (prodTotal > 0 && sellable[0] && pct(sellable[0].revenue_cents, prodTotal) >= 35) {
    out.push({ level: "info", title: `${sellable[0].name}: ${pct(sellable[0].revenue_cents, prodTotal)}% de la venta de productos`,
      detail: "Que nunca falte: es el producto que más deja." });
  }
  const dead = sellable.filter((p) => p.qty === 0).map((p) => p.name);
  if (d.range.days >= 14 && dead.length) {
    out.push({ level: "info", title: "Productos sin ventas en el periodo", detail: `${list(dead.slice(0, 5))}. Cambia precio, ubicación o retíralos.` });
  }
  if (t.income_cents > 0 && t.products_cents < t.income_cents * 0.1 && t.stays >= 20) {
    out.push({ level: "info", title: `Productos: solo ${pct(t.products_cents, t.income_cents)}% de los ingresos`,
      detail: "Ofrece un combo en el check-in (bebida + snack) o deja una carta en la habitación." });
  }

  // pulizia
  const c = d.cleaning;
  if (c.avg_min != null && c.avg_min > c.limit_min) {
    out.push({ level: "warning", title: `Limpieza promedio ${c.avg_min} min (meta ${c.limit_min})`,
      detail: "Las habitaciones tardan en volver a estar libres: revisa turnos del personal en la hora pico." });
  }
  const skipper = [...c.cleaners].sort((a, b) => b.skipped - a.skipped)[0];
  if (skipper && skipper.skipped >= 3) {
    out.push({ level: "warning", title: `${skipper.name}: ${pl(skipper.skipped, "punto", "puntos")} del checklist sin hacer`, detail: "Conviene repasar el checklist con esa persona." });
  }

  // pagamenti
  const cash = d.methods.find((m) => m.method === "efectivo")?.cents ?? 0;
  if (t.income_cents > 0 && pct(cash, t.income_cents) >= 70) {
    out.push({ level: "info", title: `${pct(cash, t.income_cents)}% se cobra en efectivo`,
      detail: "Más Yape/Plin/tarjeta = menos dinero en caja y menos diferencias al cierre." });
  }
  const diffs = d.shifts.filter((s) => s.difference_cents !== 0).length;
  if (diffs >= 2) out.push({ level: "warning", title: "Diferencias de caja repetidas", detail: "Cierra caja en cada cambio de turno y revisa el registro de quien cobró." });

  // uscite
  if (t.expenses_cents === 0) {
    out.push({ level: "info", title: "Registra tus gastos", detail: "Sin gastos el resultado es solo ingresos. Anota insumos, lavandería, luz, sueldos en Análisis → Gastos." });
  } else if (t.income_cents > 0 && t.outflow_cents > t.income_cents * 0.7) {
    out.push({ level: "warning", title: `Los gastos son el ${pct(t.outflow_cents, t.income_cents)}% de los ingresos`,
      detail: `Las categorías más altas: ${list(d.expense_categories.slice(0, 3).map((x) => `${x.category} ${soles(x.cents)}`))}.` });
  }
  if (d.taxes.source === "estimado" && d.taxes.igv_net_cents > 0) {
    out.push({ level: "info", title: `Reserva para IGV: ~${soles(d.taxes.igv_net_cents)}`,
      detail: "Estimado desde los cobros menos el IGV de gastos con factura. Confírmalo con tu contador." });
  }
  return out;
}

function build(db: Db, features: Features, r: Range) {
  const p = previous(r);
  return {
    range: { from: r.from, to: r.to, days: r.days },
    previous: { from: p.from, to: p.to },
    totals: totals(db, r),
    prev: totals(db, p),
    series: series(db, r),
    heatmap: heatmap(db, r),
    ...detail(db, features, r),
  };
}

export function dashboard(c: Ctx) {
  requireRole(c.user, "admin");
  const d = build(c.db, c.features, parseRange(c.query));
  return { ...d, problems: problems(d, c.features), suggestions: advise(d), datasets: CSV_DATASETS };
}

// ---------- esportazione ----------

/** Fatti grezzi del periodo (le tabelle "tutto quello che entra ed esce") più i riepiloghi. */
function tables(db: Db, features: Features, r: Range): Table[] {
  const d = build(db, features, r);
  const t = d.totals;
  const local = (col: string) => `datetime(${col},${PE})`;
  const resumen: Table = {
    name: "Resumen", columns: [{ key: "k", label: "Concepto", width: 44 }, { key: "soles", label: "Soles", type: "money", width: 16 }, { key: "n", label: "Cantidad", type: "num", width: 12 }],
    rows: [
      { k: `Periodo ${r.from} a ${r.to} (${r.days} días)` },
      { k: "Ingresos cobrados", soles: t.income_cents, n: t.payments },
      { k: "  Alojamiento (turnos iniciados)", soles: t.room_revenue_cents, n: t.stays },
      { k: "  Productos vendidos", soles: t.products_cents },
      { k: "Gastos registrados", soles: t.expenses_cents },
      { k: "Streaming (prorrateado)", soles: t.streaming_cents },
      { k: "Resultado (ingresos − gastos)", soles: t.result_cents },
      { k: "Ticket medio por turno", soles: t.avg_ticket_cents },
      { k: "Ocupación (% del tiempo)", n: t.occupancy_pct },
      { k: "Rotación (turnos por habitación por día)", n: t.rotation },
      { k: `IGV de ventas (${d.taxes.source})`, soles: d.taxes.igv_cents },
      { k: "Base imponible", soles: d.taxes.taxable_cents },
      { k: "Exonerado", soles: d.taxes.exonerated_cents },
      { k: "IGV de compras con factura (crédito, estimado)", soles: d.taxes.igv_credit_cents },
      { k: "IGV neto estimado", soles: d.taxes.igv_net_cents },
      { k: `Periodo anterior ${d.previous.from} a ${d.previous.to}: ingresos`, soles: d.prev.income_cents, n: d.prev.payments },
    ],
  };
  const tabs: Table[] = [resumen];
  tabs.push({
    name: "Por día",
    columns: [
      { key: "date", label: "Fecha" }, { key: "income_cents", label: "Ingresos", type: "money" }, { key: "room_revenue_cents", label: "Alojamiento", type: "money" },
      { key: "products_cents", label: "Productos", type: "money" }, { key: "expenses_cents", label: "Gastos", type: "money" }, { key: "result_cents", label: "Resultado", type: "money" },
      { key: "stays", label: "Turnos", type: "int" }, { key: "cleanings", label: "Limpiezas", type: "int" }, { key: "clean_avg_min", label: "Limpieza prom. (min)", type: "int" },
    ],
    rows: d.series,
    charts: [
      { kind: "line", title: "Ingresos y gastos por día", cat: "date", series: ["income_cents", "expenses_cents"] },
      { kind: "column", title: "Turnos por día", cat: "date", series: ["stays"] },
    ],
  });
  const hourRows = Array.from({ length: 24 }, (_, h) => {
    const row: Record<string, unknown> = { h: hh(h) };
    [1, 2, 3, 4, 5, 6, 0].forEach((w) => { row[`w${w}`] = d.heatmap[w][h]; });
    row.total = d.heatmap.reduce((s, x) => s + x[h], 0);
    return row;
  });
  tabs.push({
    name: "Por hora",
    columns: [{ key: "h", label: "Hora" }, ...[1, 2, 3, 4, 5, 6, 0].map((w) => ({ key: `w${w}`, label: WEEKDAYS[w].slice(0, 3), type: "int" as const })), { key: "total", label: "Total", type: "int" }],
    rows: hourRows,
    charts: [{ kind: "column", title: "Turnos por hora de inicio", cat: "h", series: ["total"] }],
  });
  tabs.push({
    name: "Pagos",
    columns: [
      { key: "at", label: "Fecha y hora" }, { key: "method", label: "Medio" }, { key: "amount_cents", label: "Monto", type: "money" },
      { key: "room", label: "Habitación" }, { key: "receipt", label: "Comprobante" }, { key: "external_ref", label: "Comprobante externo" }, { key: "user", label: "Cobró" },
    ],
    rows: db.all(
      `SELECT ${local("p.created_at")} AS at, p.method, p.amount_cents, r.number AS room,
         CASE WHEN rc.id IS NULL THEN NULL ELSE rc.series||'-'||printf('%08d',rc.number) END AS receipt, p.external_ref, u.name AS user
       FROM payments p JOIN users u ON u.id=p.user_id LEFT JOIN stays s ON s.id=p.stay_id LEFT JOIN rooms r ON r.id=s.room_id
       LEFT JOIN receipts rc ON rc.id=p.receipt_id WHERE p.created_at>=? AND p.created_at<? ORDER BY p.created_at`, r.a, r.b),
  });
  tabs.push({
    name: "Ventas",
    columns: [
      { key: "at", label: "Fecha y hora" }, { key: "product", label: "Producto" }, { key: "category", label: "Categoría" }, { key: "qty", label: "Cantidad", type: "int" },
      { key: "unit_cents", label: "Precio", type: "money" }, { key: "total_cents", label: "Total", type: "money" }, { key: "mode", label: "Tipo" }, { key: "room", label: "Habitación" }, { key: "user", label: "Usuario" },
    ],
    rows: db.all(
      `SELECT ${local("s.created_at")} AS at, p.name AS product, p.category, s.qty, s.unit_cents, s.qty*s.unit_cents AS total_cents,
         s.mode, r.number AS room, u.name AS user
       FROM sales s JOIN products p ON p.id=s.product_id JOIN users u ON u.id=s.user_id LEFT JOIN stays st ON st.id=s.stay_id LEFT JOIN rooms r ON r.id=st.room_id
       WHERE s.created_at>=? AND s.created_at<? ORDER BY s.created_at`, r.a, r.b),
  });
  tabs.push({
    name: "Turnos",
    columns: [
      { key: "started", label: "Inicio" }, { key: "ended", label: "Fin" }, { key: "room", label: "Habitación" }, { key: "type", label: "Tipo" }, { key: "tariff", label: "Tarifa" },
      { key: "base_cents", label: "Tarifa S/", type: "money" }, { key: "extra_cents", label: "Extra", type: "money" }, { key: "waived_cents", label: "Condonado", type: "money" },
      { key: "minutes", label: "Minutos", type: "int" }, { key: "pay_mode", label: "Pago" }, { key: "guests", label: "Huéspedes", type: "int" }, { key: "user", label: "Registró" },
    ],
    // senza dati personali degli ospiti: solo il numero
    rows: db.all(
      `SELECT ${local("s.started_at")} AS started, ${local("s.ended_at")} AS ended, r.number AS room, ty.name AS type, t.name AS tariff,
         s.base_cents, s.extra_cents, s.waived_extra_cents AS waived_cents,
         CAST(ROUND((julianday(COALESCE(s.ended_at,?3))-julianday(s.started_at))*1440) AS INTEGER) AS minutes,
         s.pay_mode, s.guests_count AS guests, u.name AS user
       FROM stays s JOIN rooms r ON r.id=s.room_id JOIN tariffs t ON t.id=s.tariff_id JOIN room_types ty ON ty.id=t.type_id JOIN users u ON u.id=s.user_id
       WHERE s.started_at>=?1 AND s.started_at<?2 ORDER BY s.started_at`, r.a, r.b, nowS()),
  });
  tabs.push({
    name: "Productos",
    columns: [
      { key: "name", label: "Producto" }, { key: "category", label: "Categoría" }, { key: "qty", label: "Vendidos", type: "int" }, { key: "revenue_cents", label: "Ingresos", type: "money" },
      { key: "internal_qty", label: "Uso interno", type: "int" }, { key: "price_cents", label: "Precio", type: "money" }, { key: "cost_cents", label: "Costo promedio", type: "money" }, { key: "stock", label: "Stock", type: "int" }, { key: "min_stock", label: "Mínimo", type: "int" },
    ],
    rows: d.products,
    charts: [{ kind: "bar", title: "Productos que más venden (S/)", cat: "name", series: ["revenue_cents"], rows: 10 }],
  });
  tabs.push({
    name: "Habitaciones",
    columns: [
      { key: "number", label: "Habitación" }, { key: "type", label: "Tipo" }, { key: "stays", label: "Turnos", type: "int" }, { key: "revenue_cents", label: "Ingresos", type: "money" },
      { key: "occupancy_pct", label: "Ocupación %", type: "num" }, { key: "incidents", label: "Incidencias", type: "int" },
    ],
    rows: d.rooms,
    charts: [{ kind: "column", title: "Ingresos por habitación", cat: "number", series: ["revenue_cents"] }],
  });
  tabs.push({
    name: "Tarifas",
    columns: [{ key: "tariff", label: "Tarifa" }, { key: "type", label: "Tipo" }, { key: "stays", label: "Turnos", type: "int" }, { key: "revenue_cents", label: "Ingresos", type: "money" }, { key: "with_extra", label: "Con extra", type: "int" }],
    rows: d.tariffs,
  });
  tabs.push({
    name: "Limpiezas",
    columns: [
      { key: "started", label: "Inicio" }, { key: "minutes", label: "Minutos", type: "int" }, { key: "room", label: "Habitación" }, { key: "by", label: "Persona" },
      { key: "result", label: "Resultado" }, { key: "orphan", label: "Sin turno" }, { key: "skipped", label: "Puntos sin hacer", type: "int" },
    ],
    rows: db.all(
      `SELECT ${local("c.started_at")} AS started, CAST(ROUND((julianday(c.finished_at)-julianday(c.started_at))*1440) AS INTEGER) AS minutes,
         r.number AS room, u.name AS by, c.result, CASE WHEN c.orphan=1 THEN 'sí' ELSE '' END AS orphan,
         (SELECT COUNT(*) FROM cleaning_results cr WHERE cr.cleaning_id=c.id AND cr.status='no_hecho') AS skipped
       FROM cleanings c JOIN rooms r ON r.id=c.room_id JOIN users u ON u.id=c.user_id
       WHERE c.started_at>=? AND c.started_at<? ORDER BY c.started_at`, r.a, r.b),
  });
  tabs.push({
    name: "Incidencias",
    columns: [{ key: "at", label: "Fecha" }, { key: "room", label: "Habitación" }, { key: "kind", label: "Tipo" }, { key: "note", label: "Detalle", width: 40 }, { key: "status", label: "Estado" }, { key: "resolved", label: "Resuelta" }, { key: "by", label: "Reportó" }],
    rows: db.all(
      `SELECT ${local("i.created_at")} AS at, r.number AS room, i.kind, i.note, i.status, ${local("i.resolved_at")} AS resolved, u.name AS by
       FROM incidents i JOIN rooms r ON r.id=i.room_id JOIN users u ON u.id=i.user_id WHERE i.created_at>=? AND i.created_at<? ORDER BY i.created_at`, r.a, r.b),
  });
  tabs.push({
    name: "Caja",
    columns: [{ key: "closed", label: "Cierre" }, { key: "by", label: "Cerró" }, { key: "expected_cents", label: "Esperado", type: "money" }, { key: "counted_cents", label: "Contado", type: "money" }, { key: "difference_cents", label: "Diferencia", type: "money" }],
    rows: d.shifts.map((s) => ({ ...s, closed: new Date(Date.parse(s.closed_at) - 5 * 3600_000).toISOString().slice(0, 19).replace("T", " ") })),
  });
  tabs.push({
    name: "Gastos",
    columns: [{ key: "day", label: "Fecha" }, { key: "category", label: "Categoría" }, { key: "description", label: "Concepto", width: 36 }, { key: "amount_cents", label: "Monto", type: "money" }, { key: "invoice", label: "Con factura" }, { key: "by", label: "Registró" }],
    rows: db.all(
      `SELECT e.day, e.category, e.description, e.amount_cents, CASE WHEN e.invoice=1 THEN 'sí' ELSE '' END AS invoice, u.name AS by
       FROM expenses e JOIN users u ON u.id=e.user_id WHERE e.day>=? AND e.day<=? ORDER BY e.day, e.id`, r.from, r.to),
  });
  const receipts = db.all(
    `SELECT ${local("created_at")} AS at, series||'-'||printf('%08d',number) AS code, kind, customer_doc_type AS doc_type, customer_doc AS doc, customer_name AS customer,
       taxable_cents, exonerated_cents, igv_cents, total_cents, status, CASE WHEN voided=1 THEN 'sí' ELSE '' END AS voided
     FROM receipts WHERE created_at>=? AND created_at<? ORDER BY id`, r.a, r.b);
  if (receipts.length) {
    tabs.push({
      name: "Comprobantes",
      columns: [
        { key: "at", label: "Fecha" }, { key: "code", label: "Número" }, { key: "kind", label: "Tipo" }, { key: "doc_type", label: "Doc." }, { key: "doc", label: "N° doc." }, { key: "customer", label: "Cliente" },
        { key: "taxable_cents", label: "Gravado", type: "money" }, { key: "exonerated_cents", label: "Exonerado", type: "money" }, { key: "igv_cents", label: "IGV", type: "money" },
        { key: "total_cents", label: "Total", type: "money" }, { key: "status", label: "Estado" }, { key: "voided", label: "Anulado" },
      ],
      rows: receipts,
    });
  }
  const alerts = [...problems(d, features).map((a) => ({ ...a, group: "Problema" })), ...advise(d).map((a) => ({ ...a, group: "Sugerencia" }))];
  tabs.push({
    name: "Alertas",
    columns: [{ key: "group", label: "Grupo" }, { key: "level", label: "Nivel" }, { key: "title", label: "Qué", width: 50 }, { key: "detail", label: "Detalle", width: 80 }],
    rows: alerts,
  });
  return tabs;
}

/** Tabelle per Power BI: ultimi 366 giorni, senza riepiloghi e senza ospiti. Fuori anche i testi liberi (note delle
 *  incidenze, descrizioni dei sueldos), dove può esserci il nome di qualcuno. */
export function biTables(db: Db, features: Features): Table[] {
  const to = todayPe();
  const hidden: Record<string, string[]> = { Comprobantes: ["doc_type", "doc", "customer"], Incidencias: ["note"] };
  const out = tables(db, features, mkRange(addDays(to, 1 - MAX_DAYS), to)).filter((t) => !["Resumen", "Por hora", "Alertas"].includes(t.name))
    .map((t) => ({ ...t, columns: t.columns.filter((c) => !hidden[t.name]?.includes(c.key)) }));
  const gastos = out.find((t) => t.name === "Gastos")!;
  gastos.rows = gastos.rows.map((r) => (r.category === "personal" ? { ...r, description: "Personal" } : r));
  out.push({
    name: "Demanda prevista",
    columns: [{ key: "day", label: "Fecha" }, { key: "hour", label: "Hora", type: "int" }, { key: "level", label: "Nivel" }, { key: "occupancy", label: "Ocupación prevista %", type: "num" }, { key: "special", label: "Día especial" }],
    rows: forecast(db).week.flatMap((d) => d.hours.map((h, i) => ({ day: d.day, hour: i, level: h.level, occupancy: h.occupancy == null ? null : Math.round(h.occupancy * 100), special: d.special?.name }))),
  });
  return out;
}

/** Chiave per il CSV: nome del foglio senza accenti né spazi ("Por día" → "por-dia"). */
const slug = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-");

export function exportData(c: Ctx) {
  requireRole(c.user, "admin");
  const r = parseRange(c.query);
  const format = c.query.get("format") ?? "xlsx";
  const tabs = tables(c.db, c.features, r);
  const base = `llave-${r.from}_${r.to}`;
  if (format === "xlsx") {
    return new Response(new Uint8Array(toXlsx(tabs)), { headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="${base}.xlsx"`,
    } });
  }
  if (format === "csv") {
    const key = c.query.get("dataset") ?? "por-dia";
    const t = tabs.find((x) => slug(x.name) === key);
    if (!t) throw bad(`Datos desconocidos. Opciones: ${tabs.map((x) => slug(x.name)).join(", ")}`);
    return new Response(toCsv(t), { headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${base}_${key}.csv"`,
    } });
  }
  throw bad("Formato no válido (xlsx o csv)");
}

/** Elenco dei dataset esportabili in CSV (per il menu della dashboard). */
export const CSV_DATASETS = ["Resumen", "Por día", "Por hora", "Pagos", "Ventas", "Turnos", "Productos", "Habitaciones", "Tarifas", "Limpiezas", "Incidencias", "Caja", "Gastos", "Comprobantes", "Alertas"]
  .map((name) => ({ key: slug(name), name }));
