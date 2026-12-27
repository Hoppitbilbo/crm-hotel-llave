// Panel del análisis: indicadores, avisos, gráficos y tablas de un periodo.
import { INCIDENT_LABEL, METHODS, esc, money } from "/static/common.js";
import { SERIES, WEEK, columnChart, heatmap, hourLabel, lineChart, moneyRound, percent, rankedBars, segmentBar, tableView } from "/static/analisis/charts.js";
import { CATEGORY_LABEL, expensesTable } from "/static/analisis/expenses.js";
import { buckets, dayLabel, isWeekly } from "/static/analisis/periods.js";

/** Colores de estado reservados, siempre con ícono y palabra (nunca solo color). */
const LEVELS = {
  critical: { color: "#dc3c3d", ink: "#fff", icon: "!", word: "Crítico" },
  warning: { color: "#fbb315", ink: "#0b0b0b", icon: "!", word: "Atención" },
  info: { color: "#165abc", ink: "#fff", icon: "i", word: "Idea" },
  good: { color: "#0aac23", ink: "#fff", icon: "✓", word: "Bien" },
};
const METHOD_INK = ["#fff", "#fff", "#fff", "#0b0b0b"];
const MIN_CHART_WIDTH = 260;
const TOP_PRODUCTS = 10;
const KIND_LABEL = { ...INCIDENT_LABEL, tv: "TV" };
const methodLabel = (method) => METHODS.find(([key]) => key === method)?.[1] ?? method;

export function drawAnalysis(body, data, expenses) {
  body.innerHTML = `
    <p class="dark-muted an-range">${dayLabel(data.range.from)} – ${dayLabel(data.range.to)} · ${data.range.days} días · comparado con ${dayLabel(data.previous.from)} – ${dayLabel(data.previous.to)}</p>
    ${summaryCards(data)}
    <div class="an-grid">
      ${alertPanels(data)}
      ${timePanels(data)}
      ${salesPanels(data)}
      ${operationPanels(data)}
      ${moneyPanels(data)}
      <div class="panel an-wide"><h4 class="sub">Gastos registrados</h4>
        ${expensesTable(expenses)}</div>
    </div>`;
  drawCharts(body, data);
}

// ---------- indicadores ----------
function summaryCards({ totals, prev, taxes }) {
  return `<div class="kpis">
      <div class="kpi an-hero"><span>Ingresos cobrados</span><b>${money(totals.income_cents)}</b>${change(totals.income_cents, prev.income_cents)}</div>
      <div class="kpi"><span>Gastos</span><b>${money(totals.outflow_cents)}</b><small>registrados ${money(totals.expenses_cents)} · streaming ${money(totals.streaming_cents)}${totals.providers_cents ? ` · proveedores ${money(totals.providers_cents)}` : ""}</small></div>
      <div class="kpi ${totals.result_cents < 0 ? "bad" : ""}"><span>Resultado</span><b>${money(totals.result_cents)}</b>${change(totals.result_cents, prev.result_cents)}</div>
      <div class="kpi"><span>Turnos</span><b>${totals.stays.toLocaleString("es-PE")}</b>${change(totals.stays, prev.stays)}</div>
      <div class="kpi"><span>Ticket medio</span><b>${money(totals.avg_ticket_cents)}</b>${change(totals.avg_ticket_cents, prev.avg_ticket_cents)}</div>
      <div class="kpi"><span>Ocupación</span><b>${totals.occupancy_pct}%</b>${pointsChange(totals.occupancy_pct, prev.occupancy_pct)}</div>
      <div class="kpi"><span>Productos</span><b>${money(totals.products_cents)}</b><small>${percent(totals.products_cents, totals.income_cents)}% de los ingresos</small></div>
      <div class="kpi"><span>IGV ${taxes.source === "estimado" ? "(estimado)" : "del periodo"}</span><b>${money(taxes.igv_cents)}</b><small>neto tras compras con factura ${money(taxes.igv_net_cents)}</small></div>
    </div>`;
}

/** Variación en porcentaje frente al periodo anterior. */
const change = (current, previous) => delta(previous, Math.round(((current - previous) / Math.abs(previous)) * 100), "%");
/** Variación de un porcentaje, en puntos. */
const pointsChange = (current, previous) => delta(previous, Math.round((current - previous) * 10) / 10, " pts");

function delta(previous, difference, unit) {
  if (!previous) return `<small class="delta">sin periodo anterior</small>`;
  if (!difference) return `<small class="delta">igual que el periodo anterior</small>`;
  const up = difference > 0;
  return `<small class="delta ${up ? "up" : "down"}">${up ? "▲ +" : "▼ "}${difference}${unit} <span>vs periodo anterior</span></small>`;
}

// ---------- avisos ----------
const alertPanels = ({ problems, suggestions }) => `<div class="panel"><h4 class="sub">Problemas del periodo</h4>${alertList(problems, "Nada fuera de lo normal.", "Dato")}</div>
      <div class="panel"><h4 class="sub">Sugerencias</h4>${alertList(suggestions, "Sin sugerencias por ahora: hacen falta más datos.")}</div>`;

/** infoWord: palabra para el nivel info ("Dato" entre los problemas, "Idea" entre las sugerencias). */
function alertList(alerts, emptyText, infoWord = LEVELS.info.word) {
  if (!alerts.length) return `<p class="dark-muted">${emptyText}</p>`;
  return `<ul class="al-list">${alerts.map(({ level, title, detail }) => {
    const { color, ink, icon, word } = LEVELS[level];
    return `<li class="al"><span class="al-ic" style="background:${color};color:${ink}" aria-hidden="true">${icon}</span>
      <div><span class="al-lv">${level === "info" ? infoWord : word}</span><b>${esc(title)}</b><p>${esc(detail)}</p></div></li>`;
  }).join("")}</ul>`;
}

// ---------- paneles ----------
// data-slot marca dónde va cada gráfico: se dibuja después, cuando ya se conoce el ancho del panel.
const unitLabel = (series) => (isWeekly(series) ? "por semana" : "por día");

function timePanels({ series, heatmap: grid }) {
  const rows = buckets(series).map((bucket) => [bucket.label, money(bucket.income_cents), money(bucket.expenses_cents), bucket.stays]);
  const hours = Array.from({ length: 24 }, (_, hour) => [hourLabel(hour), ...WEEK.map(({ weekday }) => grid[weekday][hour])]);
  return `<div class="panel an-wide"><h4 class="sub">Ingresos ${unitLabel(series)}</h4><div data-slot="line"></div>
        ${tableView(["Periodo", "Ingresos", "Gastos", "Turnos"], rows, [1, 2, 3])}</div>
      <div class="panel"><h4 class="sub">Acumulado del periodo: ingresos y gastos</h4><div data-slot="cum"></div>
        <p class="dark-muted">La distancia entre las dos líneas es el resultado. Gastos incluye el streaming prorrateado.</p></div>
      <div class="panel"><h4 class="sub">Turnos ${unitLabel(series)}</h4><div data-slot="cols"></div></div>
      <div class="panel an-wide"><h4 class="sub">¿Cuándo llegan? Turnos por día y hora</h4><div data-slot="heat"></div>
        ${tableView(["Hora", ...WEEK.map(({ short }) => short)], hours, [1, 2, 3, 4, 5, 6, 7])}</div>`;
}

const salesPanels = ({ methods, products, rooms, tariffs }) => `<div class="panel"><h4 class="sub">Medios de pago</h4><div data-slot="methods"></div>
        ${tableView(["Medio", "Monto", "Cobros"], methods.map((m) => [methodLabel(m.method), money(m.cents), m.count]), [1, 2])}</div>
      <div class="panel"><h4 class="sub">Productos más vendidos</h4><div data-slot="products"></div>
        ${tableView(["Producto", "Vendidos", "Ingresos", "Stock", "Uso interno"], products.map((p) => [p.name, p.qty, money(p.revenue_cents), p.stock ?? "—", p.internal_qty]), [1, 2, 3, 4])}</div>
      <div class="panel"><h4 class="sub">Ingresos por habitación</h4><div data-slot="rooms"></div>
        ${tableView(["Habitación", "Tipo", "Turnos", "Ingresos", "Ocupación", "Incidencias"], rooms.map((r) => [r.number, r.type, r.stays, money(r.revenue_cents), `${r.occupancy_pct}%`, r.incidents]), [2, 3, 4, 5])}</div>
      <div class="panel"><h4 class="sub">Tarifas</h4><table class="tbl"><thead><tr><th>Tarifa</th><th class="r">Turnos</th><th class="r">Ingresos</th><th class="r">Con extra</th></tr></thead><tbody>
        ${tariffs.map((t) => `<tr><td>${esc(t.type)} · ${esc(t.tariff)}</td><td class="r mono">${t.stays}</td><td class="r mono">${money(t.revenue_cents)}</td><td class="r mono">${percent(t.with_extra, t.stays)}%</td></tr>`).join("") || `<tr><td colspan="4" class="dark-muted">Sin turnos</td></tr>`}</tbody></table></div>`;

const operationPanels = ({ cleaning, incidents, issues }) => `<div class="panel"><h4 class="sub">Limpieza · minutos promedio</h4><div data-slot="clean"></div>
        <p class="dark-muted">${cleaning.count} limpiezas · ${cleaning.over_limit} pasaron de ${cleaning.limit_min} min${cleaning.orphan ? ` · <b style="color:var(--bad)">${cleaning.orphan} sin turno</b>` : ""}</p>
        ${cleaning.skipped_items.length ? `<p class="dark-muted">Más saltados: ${cleaning.skipped_items.map((item) => `${esc(item.label)} (${item.count})`).join(" · ")}</p>` : ""}
        ${tableView(["Persona", "Limpiezas", "Promedio", "Fuera de meta", "Puntos sin hacer"], cleaning.cleaners.map((c) => [c.name, c.count, `${c.avg_min ?? "–"} min`, c.over_limit, c.skipped]), [1, 2, 3, 4])}</div>
      <div class="panel"><h4 class="sub">Gastos por categoría</h4><div data-slot="expcat"></div></div>
      <div class="panel"><h4 class="sub">Incidencias</h4><div data-slot="incidents"></div>
        <p class="dark-muted">${issues.open_incidents} abiertas ahora${incidents.resolve_hours != null ? ` · se resuelven en ${incidents.resolve_hours} h de promedio` : ""}</p></div>`;

const moneyPanels = ({ taxes, shifts }) => `<div class="panel"><h4 class="sub">Impuestos (orientativo)</h4><table class="tbl"><tbody>
        <tr><td>Base imponible</td><td class="r mono">${money(taxes.taxable_cents)}</td></tr>
        <tr><td>Exonerado</td><td class="r mono">${money(taxes.exonerated_cents)}</td></tr>
        <tr><td>IGV de ventas</td><td class="r mono">${money(taxes.igv_cents)}</td></tr>
        <tr><td>IGV de compras con factura</td><td class="r mono">− ${money(taxes.igv_credit_cents)}</td></tr>
        <tr class="total"><td><b>IGV neto estimado</b></td><td class="r mono"><b>${money(taxes.igv_net_cents)}</b></td></tr></tbody></table>
        <p class="dark-muted">${taxes.source === "estimado" ? "Calculado desde los cobros (SUNAT desactivado en Llave)." : "Desde los comprobantes emitidos (las notas de crédito restan)."} El cálculo oficial lo hace tu contador.</p></div>
      <div class="panel"><h4 class="sub">Cierres de caja</h4><table class="tbl"><thead><tr><th>Cierre</th><th class="r">Esperado</th><th class="r">Diferencia</th></tr></thead><tbody>
        ${shifts.filter((s) => s.difference_cents).map((s) => `<tr><td>${esc(s.by)} · ${dayLabel(s.closed_at.slice(0, 10))}</td><td class="r mono">${money(s.expected_cents)}</td><td class="r mono" style="color:var(--bad)">${money(s.difference_cents)}</td></tr>`).join("") || `<tr><td colspan="3" class="dark-muted">Todos los cierres cuadraron.</td></tr>`}
        </tbody></table><p class="dark-muted">${shifts.length} cierres en el periodo.</p></div>`;

// ---------- gráficos ----------
/** Un gráfico por data-slot; cada función recibe el ancho del panel. */
function chartsFor(data) {
  const { totals, series, methods, products, rooms, cleaning } = data;
  const points = buckets(series);
  const labels = points.map((point) => point.label);
  const average = points.length ? Math.round(points.reduce((sum, point) => sum + point.income_cents, 0) / points.length) : 0;
  const running = cumulative(series, totals.streaming_cents + totals.providers_cents);
  return {
    line: (W) => lineChart({
      W, labels,
      series: [{ name: "Ingresos", color: SERIES[0], values: points.map((point) => point.income_cents) }],
      ref: { value: average, label: `Promedio ${moneyRound(average)}` },
      aria: `Ingresos ${unitLabel(series)}: total ${money(totals.income_cents)}, promedio ${money(average)}.`,
    }),
    cum: (W) => lineChart({
      W, labels: series.map((day) => dayLabel(day.date)),
      series: [
        { name: "Ingresos acumulados", color: SERIES[0], values: running.map((day) => day.income) },
        { name: "Gastos acumulados", color: SERIES[1], values: running.map((day) => day.outflow) },
      ],
      aria: `Acumulado: ingresos ${money(totals.income_cents)}, gastos ${money(totals.outflow_cents)}, resultado ${money(totals.result_cents)}.`,
    }),
    heat: (W) => heatmap(data.heatmap, W),
    cols: (W) => columnChart({ W, labels, values: points.map((point) => point.stays), fmt: (n) => `${n} turnos`, aria: `Turnos ${unitLabel(series)}: ${totals.stays} en total` }),
    methods: () => segmentBar(METHODS.map(([key, name], i) => ({ name, value: methods.find((m) => m.method === key)?.cents ?? 0, color: SERIES[i], ink: METHOD_INK[i] }))),
    products: () => rankedBars(products.filter((p) => p.revenue_cents > 0).slice(0, TOP_PRODUCTS).map((p) => ({ name: p.name, value: p.revenue_cents, extra: `${p.qty} vendidos` })), { fmt: moneyRound }),
    rooms: () => rankedBars([...rooms].sort((a, b) => b.revenue_cents - a.revenue_cents)
      .map((r) => ({ name: `${r.number} · ${r.type}`, value: r.revenue_cents, extra: `${r.stays} turnos · ocupación ${r.occupancy_pct}%` })), { fmt: moneyRound }),
    clean: () => rankedBars(cleaning.cleaners.map((c) => ({ name: c.name, value: c.avg_min ?? 0, extra: `${c.count} limpiezas` })), {
      fmt: (minutes) => `${minutes} min`, ref: { value: cleaning.limit_min, label: `Meta: ${cleaning.limit_min} min` },
    }),
    expcat: () => rankedBars(data.expense_categories.map((c) => ({ name: CATEGORY_LABEL[c.category] ?? c.category, value: c.cents, extra: `${c.count} gastos` })), { fmt: moneyRound }),
    incidents: () => rankedBars(data.incidents.kinds.map((k) => ({ name: KIND_LABEL[k.kind] ?? k.kind, value: k.count })), { fmt: String }),
  };
}

/** Ingresos y gastos acumulados día a día; el streaming se reparte en partes iguales. */
function cumulative(series, streamingCents) {
  let income = 0, expenses = 0;
  return series.map((day, i) => {
    income += day.income_cents;
    expenses += day.expenses_cents;
    return { income, outflow: expenses + Math.round((streamingCents * (i + 1)) / series.length) };
  });
}

function drawCharts(body, data) {
  for (const [name, chart] of Object.entries(chartsFor(data))) {
    const slot = body.querySelector(`[data-slot="${name}"]`);
    slot.replaceWith(chart(Math.max(MIN_CHART_WIDTH, Math.floor(slot.getBoundingClientRect().width))));
  }
}
