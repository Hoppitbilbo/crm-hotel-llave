// Gráficos en SVG/HTML sin librerías. Cada función devuelve un elemento listo para insertar.
// W es el ancho real del panel: así el texto queda a 11px en cualquier pantalla.
import { esc, money } from "/static/common.js";
import { hideTip, showTip, tipAttr } from "/static/analisis/tooltip.js";

// Colores: paleta categórica validada (orden fijo, el color sigue a la entidad) y rampa azul secuencial.
export const SERIES = ["#257de0", "#f47230", "#00b894", "#f2a600"];
const SEQUENTIAL = ["#cce3fd", "#9dc8f7", "#6aabf1", "#338ced", "#2370cd", "#1757ac", "#0e3d7e"];
const EMPTY = "#efefec";
const GRID = "#e7e7e7", AXIS = "#c2c2c2", GUIDE = "#666";

const DAYS = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
/** Filas de lunes a domingo; weekday es el índice de Date (0 = domingo). */
export const WEEK = [1, 2, 3, 4, 5, 6, 0].map((weekday) => ({ weekday, name: DAYS[weekday], short: DAYS[weekday].slice(0, 3) }));
export const hourLabel = (hour) => `${String(hour).padStart(2, "0")}:00`;

// ---------- formato y escalas ----------
export const percent = (part, whole) => (whole ? Math.round((part / whole) * 100) : 0);
export const moneyRound = (cents) => `S/ ${Math.round(cents / 100).toLocaleString("es-PE")}`;
const moneyAxis = (cents) => (Math.abs(cents) >= 1_000_000 ? `S/ ${Math.round(cents / 100_000)}K` : moneyRound(cents));

/** Primer valor redondo (1, 2, 2,5, 5 o 10 × potencia de 10) que cubre v. */
function niceMax(v) {
  if (v <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].find((step) => v / power <= step) * power;
}
/** Marcas redondas: 50K → cada 10K, 20K → cada 5K, 10K → cada 2,5K. */
function axisTicks(max) {
  const lead = max / 10 ** Math.floor(Math.log10(max));
  const parts = lead === 2.5 || lead === 5 ? 5 : 4;
  return Array.from({ length: parts + 1 }, (_, i) => (max * i) / parts);
}
/** Cada cuántos puntos va una etiqueta para que no se monten. */
const labelStep = (count, width, labelWidth) => Math.max(1, Math.ceil(count / Math.max(2, Math.floor(width / labelWidth))));
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function fromHtml(html) {
  const template = document.createElement("template");
  template.innerHTML = html.trim();
  return template.content.firstElementChild;
}
const emptyNote = (text) => fromHtml(`<p class="dark-muted">${text}</p>`);
const axisText = (x, y, anchor, text) => `<text x="${x}" y="${y}" text-anchor="${anchor}" class="ax">${text}</text>`;

// ---------- líneas ----------
const LINE = { height: 240, left: 62, right: 14, top: 14, bottom: 28, labelWidth: 90 };

/** Líneas en el tiempo con cruz que sigue al dedo/puntero. Un solo eje. ref = línea de referencia {value, label}. */
export function lineChart({ labels, series, aria, W, ref = null }) {
  const plotWidth = W - LINE.left - LINE.right, plotHeight = LINE.height - LINE.top - LINE.bottom;
  const last = labels.length - 1;
  const max = niceMax(Math.max(1, ...series.flatMap((s) => s.values), ref ? ref.value : 0));
  const scale = {
    x: (i) => LINE.left + (last === 0 ? plotWidth / 2 : (i * plotWidth) / last),
    y: (value) => LINE.top + plotHeight * (1 - value / max),
    /** Punto más cercano a una posición horizontal del SVG. */
    index: (x) => Math.round(((x - LINE.left) / plotWidth) * last),
  };
  const chart = fromHtml(`<div class="chart">${lineLegend(series)}
    <svg viewBox="0 0 ${W} ${LINE.height}" width="${W}" height="${LINE.height}" role="img" aria-label="${esc(aria)}" tabindex="0">
    ${axisTicks(max).map((tick) => `<line x1="${LINE.left}" x2="${W - LINE.right}" y1="${scale.y(tick)}" y2="${scale.y(tick)}" stroke="${tick ? GRID : AXIS}" stroke-width="1"/>
      ${axisText(LINE.left - 8, scale.y(tick) + 4, "end", moneyAxis(tick))}`).join("")}
    ${timeLabels(labels, scale, labelStep(labels.length, plotWidth, LINE.labelWidth))}
    ${series.map((s) => linePath(s, scale)).join("")}
    ${ref ? referenceLine(ref, scale, W) : ""}
    <line class="xh" x1="0" x2="0" y1="${LINE.top}" y2="${LINE.height - LINE.bottom}" stroke="${GUIDE}" stroke-width="1" visibility="hidden"/>
    ${series.map((s, k) => `<circle class="xd" data-k="${k}" r="4.5" fill="${s.color}" stroke="#fff" stroke-width="2" visibility="hidden"/>`).join("")}
    <rect x="${LINE.left}" y="${LINE.top}" width="${plotWidth}" height="${plotHeight}" fill="transparent"/>
  </svg></div>`);
  bindCrosshair(chart.querySelector("svg"), { labels, series, scale, W });
  return chart;
}

const lineLegend = (series) => (series.length < 2 ? "" : `<div class="an-legend">${series.map((s) => `<span><i class="ln" style="background:${s.color}"></i>${esc(s.name)}</span>`).join("")}</div>`);

/** Una etiqueta cada step puntos y siempre la última; se salta la que quedaría pegada a la última. */
function timeLabels(labels, scale, step) {
  const last = labels.length - 1;
  return labels.map((label, i) => (i === last || (i % step === 0 && last - i >= step / 2) ? axisText(scale.x(i), LINE.height - 8, "middle", esc(label)) : "")).join("");
}

function linePath({ values, color }, scale) {
  const last = values.length - 1;
  const path = values.map((value, i) => `${i ? "L" : "M"}${scale.x(i).toFixed(1)} ${scale.y(value).toFixed(1)}`).join("");
  return `<path d="${path}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
      <circle cx="${scale.x(last)}" cy="${scale.y(values[last])}" r="4" fill="${color}" stroke="#fff" stroke-width="2"/>`;
}

const referenceLine = ({ value, label }, scale, W) => `<line x1="${LINE.left}" x2="${W - LINE.right}" y1="${scale.y(value)}" y2="${scale.y(value)}" stroke="${GUIDE}" stroke-width="1.5" stroke-dasharray="6 4"/>
      <text x="${W - LINE.right}" y="${scale.y(value) - 6}" text-anchor="end" class="ax ref">${esc(label)}</text>`;

/** Cruz y tooltip: siguen al puntero; con teclado, flechas izquierda y derecha. */
function bindCrosshair(svg, { labels, series, scale, W }) {
  const last = labels.length - 1;
  const cross = svg.querySelector(".xh");
  const dots = [...svg.querySelectorAll(".xd")];
  let current = null;

  const setVisible = (visibility) => [cross, ...dots].forEach((mark) => mark.setAttribute("visibility", visibility));
  const select = (index, clientX, clientY) => {
    current = clamp(index, 0, last);
    const x = scale.x(current);
    cross.setAttribute("x1", x);
    cross.setAttribute("x2", x);
    dots.forEach((dot, k) => {
      dot.setAttribute("cx", x);
      dot.setAttribute("cy", scale.y(series[k].values[current]));
    });
    setVisible("visible");
    showTip(clientX, clientY, [[labels[current], ""], ...series.map((s) => [money(s.values[current]), s.name, s.color])]);
  };
  const followPointer = ({ clientX, clientY }) => {
    const { left, width } = svg.getBoundingClientRect();
    select(scale.index(((clientX - left) * W) / width), clientX, clientY);
  };
  const clear = () => { hideTip(); setVisible("hidden"); };

  svg.addEventListener("pointermove", followPointer);
  svg.addEventListener("pointerdown", followPointer);
  svg.addEventListener("pointerleave", clear);
  svg.addEventListener("blur", clear);
  svg.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const index = clamp(current === null ? last : current + (event.key === "ArrowRight" ? 1 : -1), 0, last);
    const { left, top, width } = svg.getBoundingClientRect();
    select(index, left + (scale.x(index) / W) * width, top + 20);
  });
}

// ---------- columnas ----------
const COLUMN = { height: 200, left: 40, right: 8, top: 12, bottom: 28, labelWidth: 64, maxWidth: 24, radius: 4 };

/** Columnas (una serie): extremo redondeado, base recta. */
export function columnChart({ labels, values, fmt, aria, W, color = SERIES[0] }) {
  const plotWidth = W - COLUMN.left - COLUMN.right, plotHeight = COLUMN.height - COLUMN.top - COLUMN.bottom;
  const base = COLUMN.height - COLUMN.bottom;
  const max = niceMax(Math.max(1, ...values));
  const band = plotWidth / labels.length;
  const width = clamp(band - 2, 2, COLUMN.maxWidth);
  const y = (value) => COLUMN.top + plotHeight * (1 - value / max);
  const step = labelStep(labels.length, plotWidth, COLUMN.labelWidth);

  const column = (value, i) => {
    const left = COLUMN.left + i * band + (band - width) / 2, right = left + width, top = y(value);
    const radius = Math.min(COLUMN.radius, width / 2, base - top);
    if (base <= top) return "";
    return `<path d="M${left} ${base}V${top + radius}Q${left} ${top} ${left + radius} ${top}H${right - radius}Q${right} ${top} ${right} ${top + radius}V${base}Z" fill="${color}"/>`;
  };
  const gridLine = (value) => `<line x1="${COLUMN.left}" x2="${W - COLUMN.right}" y1="${y(value)}" y2="${y(value)}" stroke="${value ? GRID : AXIS}"/>${axisText(COLUMN.left - 6, y(value) + 4, "end", Math.round(value))}`;
  return fromHtml(`<div class="chart"><svg viewBox="0 0 ${W} ${COLUMN.height}" width="${W}" height="${COLUMN.height}" role="img" aria-label="${esc(aria)}">
    ${[0, max / 2, max].map(gridLine).join("")}
    ${values.map((value, i) => `<g ${tipAttr([[fmt(value), labels[i]]])}>${column(value, i)}<rect x="${COLUMN.left + i * band}" y="${COLUMN.top}" width="${band}" height="${plotHeight}" fill="transparent"/></g>`).join("")}
    ${labels.map((label, i) => (i % step === 0 ? axisText(COLUMN.left + i * band + band / 2, COLUMN.height - 8, "middle", esc(label)) : "")).join("")}
  </svg></div>`);
}

// ---------- mapa de calor ----------
const HEAT = { left: 40, top: 4, labelHeight: 24, narrowBelow: 500 };

/** Día × hora: un solo tono, más oscuro = más turnos. */
export function heatmap(grid, W) {
  const narrow = W < HEAT.narrowBelow;
  const cellWidth = (W - HEAT.left) / 24, cellHeight = narrow ? 22 : 28;
  const height = HEAT.top + cellHeight * WEEK.length + HEAT.labelHeight;
  const max = Math.max(1, ...grid.flat());
  const shade = (count) => (count ? SEQUENTIAL[Math.min(SEQUENTIAL.length, Math.ceil((count / max) * SEQUENTIAL.length)) - 1] : EMPTY);
  const cell = ({ name }, row, count, hour) =>
    `<rect x="${HEAT.left + hour * cellWidth + 1}" y="${HEAT.top + row * cellHeight + 1}" width="${cellWidth - 2}" height="${cellHeight - 2}" rx="3" fill="${shade(count)}" ${tipAttr([[`${count} turnos`, `${name} ${hourLabel(hour)}`]])}/>`;
  const cells = WEEK.map((day, row) => grid[day.weekday].map((count, hour) => cell(day, row, count, hour)).join("")).join("");
  const dayNames = WEEK.map(({ short }, row) => axisText(HEAT.left - 6, HEAT.top + row * cellHeight + cellHeight / 2 + 4, "end", short)).join("");
  const hourNames = (narrow ? [0, 6, 12, 18] : [0, 3, 6, 9, 12, 15, 18, 21])
    .map((hour) => axisText(HEAT.left + hour * cellWidth + cellWidth / 2, height - 6, "middle", `${hour}h`)).join("");
  return fromHtml(`<div class="chart"><svg viewBox="0 0 ${W} ${height}" width="${W}" height="${height}" role="img" aria-label="Turnos por día de la semana y hora de inicio">${dayNames}${cells}${hourNames}</svg>
    <div class="an-scale"><span>menos</span>${[EMPTY, ...SEQUENTIAL].map((color) => `<i style="background:${color}"></i>`).join("")}<span>más (máx. ${max})</span></div></div>`);
}

// ---------- barras ----------
/** Barras horizontales ordenadas (un solo tono). rows: {name, value, extra}. ref = línea de referencia {value, label}. */
export function rankedBars(rows, { fmt, ref = null, color = SERIES[0] }) {
  if (!rows.length) return emptyNote("Sin datos en el periodo.");
  const max = Math.max(1, ...rows.map((row) => row.value), ref ? ref.value * 1.15 : 0);
  const share = (value) => `${(value / max) * 100}%`;
  const refMark = ref ? `<b class="rb-ref" style="left:${share(ref.value)}"></b>` : "";
  const bar = ({ name, value, extra }) => `<div class="rb-row" tabindex="0" ${tipAttr([[fmt(value), name], ...(extra ? [[extra, ""]] : [])])}>
      <span class="rb-name">${esc(name)}</span>
      <span class="rb-track"><i style="width:${share(value)};background:${color}"></i>${refMark}</span>
      <span class="rb-val mono">${esc(fmt(value))}</span></div>`;
  return fromHtml(`<div class="rb">${rows.map(bar).join("")}
    ${ref ? `<div class="rb-note"><b class="rb-ref-key"></b>${esc(ref.label)}</div>` : ""}</div>`);
}

/** Menos que esto no deja sitio para el texto dentro del segmento. */
const MIN_LABEL_PCT = 10;

/** Un todo partido en partes (≤ 6): barra segmentada alta con % dentro si cabe y leyenda. */
export function segmentBar(parts) {
  const total = parts.reduce((sum, part) => sum + part.value, 0);
  if (!total) return emptyNote("Sin cobros en el periodo.");
  const shown = parts.filter((part) => part.value > 0).map((part) => ({ ...part, pct: percent(part.value, total) }));
  const segment = ({ name, value, color, ink, pct }) =>
    `<div tabindex="0" style="flex:${value} 1 0;background:${color};color:${ink}" ${tipAttr([[money(value), `${name} · ${pct}%`, color]])}>${pct >= MIN_LABEL_PCT ? `${pct}%` : ""}</div>`;
  return fromHtml(`<div><div class="segbar" role="img" aria-label="${esc(shown.map(({ name, pct }) => `${name} ${pct}%`).join(", "))}">
    ${shown.map(segment).join("")}</div>
    <div class="an-legend">${shown.map(({ name, value, color }) => `<span><i style="background:${color}"></i>${esc(name)} <span class="mono">${money(value)}</span></span>`).join("")}</div></div>`);
}

// ---------- tabla ----------
/** Los mismos números del gráfico en tabla. right: columnas alineadas a la derecha. */
export function tableView(head, rows, right = []) {
  const isRight = (i) => right.includes(i);
  return `<details class="tv"><summary>Ver tabla</summary><div class="tv-wrap"><table class="tbl"><thead><tr>${head.map((title, i) => `<th class="${isRight(i) ? "r" : ""}">${esc(title)}</th>`).join("")}</tr></thead>
  <tbody>${rows.map((row) => `<tr>${row.map((cell, i) => `<td class="${isRight(i) ? "r mono" : ""}">${esc(cell)}</td>`).join("")}</tr>`).join("")}</tbody></table></div></details>`;
}
