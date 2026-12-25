// Llave — Análisis (solo administración). Se carga solo al abrir la pestaña: la recepción no lo descarga.
// Gráficos en SVG/HTML sin librerías. Cada gráfico tiene su tabla ("Ver tabla") con los mismos números.
import { api, esc, money, toCents, toast, fail, modal, todayISO } from "/static/common.js";

const $ = (s, el = document) => el.querySelector(s);

// Colores: paleta categórica validada (orden fijo, el color sigue a la entidad), rampa azul secuencial,
// colores de estado reservados con ícono y palabra (nunca solo color).
const SERIES = ["#257de0", "#f47230", "#00b894", "#f2a600"];
const SEQ = ["#cce3fd", "#9dc8f7", "#6aabf1", "#338ced", "#2370cd", "#1757ac", "#0e3d7e"];
const EMPTY = "#efefec";
const STATUS = {
  critical: { color: "#dc3c3d", ink: "#fff", icon: "!", word: "Crítico" },
  warning: { color: "#fbb315", ink: "#0b0b0b", icon: "!", word: "Atención" },
  info: { color: "#165abc", ink: "#fff", icon: "i", word: "Idea" },
  good: { color: "#0aac23", ink: "#fff", icon: "✓", word: "Bien" },
};
const METHODS = [["efectivo", "Efectivo"], ["yape", "Yape"], ["plin", "Plin"], ["tarjeta", "Tarjeta"]];
const CATEGORY = { insumos: "Insumos", lavanderia: "Lavandería", servicios: "Luz, agua, internet", personal: "Personal y sueldos", mantenimiento: "Mantenimiento", alquiler: "Alquiler", impuestos: "Impuestos y tasas", otros: "Otros" };
const KIND = { dano: "Daño", faltante: "Faltante", objeto: "Objeto olvidado", tv: "TV", limpieza: "Limpieza", otro: "Otro" };
const DAYS = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
const WEEK = [1, 2, 3, 4, 5, 6, 0]; // filas lunes → domingo

const A = { from: null, to: null, preset: "30" };

// ---------- fechas (calendario de Lima) ----------
const addDays = (d, n) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const dayLabel = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString("es-PE", { day: "numeric", month: "short", timeZone: "UTC" });
const PRESETS = [
  ["7", "7 días", () => [addDays(todayISO(), -6), todayISO()]],
  ["30", "30 días", () => [addDays(todayISO(), -29), todayISO()]],
  ["90", "90 días", () => [addDays(todayISO(), -89), todayISO()]],
  ["mes", "Este mes", () => [todayISO().slice(0, 8) + "01", todayISO()]],
  ["ant", "Mes anterior", () => { const f = addDays(todayISO().slice(0, 8) + "01", -1); return [f.slice(0, 8) + "01", f]; }],
  ["año", "12 meses", () => [addDays(todayISO(), -364), todayISO()]],
];
const setPreset = (k) => { [A.from, A.to] = PRESETS.find((p) => p[0] === k)[2](); A.preset = k; };

// ---------- formato ----------
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const moneyAxis = (c) => { const v = c / 100; return Math.abs(v) >= 10000 ? `S/ ${Math.round(v / 1000)}K` : `S/ ${Math.round(v).toLocaleString("es-PE")}`; };
const moneyRound = (c) => `S/ ${Math.round(c / 100).toLocaleString("es-PE")}`;
function niceMax(v) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v)), f = v / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
}
/** data-tip: filas [valor, etiqueta, color] en JSON; el tooltip las inserta con textContent. */
const tipAttr = (rows) => `data-tip="${esc(JSON.stringify(rows))}"`;

// ---------- tooltip único ----------
const tip = {
  el: null,
  show(x, y, rows) {
    if (!this.el) { this.el = document.createElement("div"); this.el.className = "an-tip"; this.el.setAttribute("aria-hidden", "true"); document.body.append(this.el); }
    this.el.replaceChildren(...rows.map(([val, label, color]) => {
      const r = document.createElement("div");
      if (color) { const k = document.createElement("i"); k.style.background = color; r.append(k); }
      const b = document.createElement("b"); b.textContent = val; r.append(b);
      if (label) { const s = document.createElement("span"); s.textContent = label; r.append(s); }
      return r;
    }));
    this.el.hidden = false;
    const w = this.el.offsetWidth, h = this.el.offsetHeight;
    this.el.style.left = `${Math.max(8, Math.min(x + 14, innerWidth - w - 8))}px`;
    this.el.style.top = `${y - h - 14 < 8 ? y + 18 : y - h - 14}px`;
  },
  hide() { if (this.el) this.el.hidden = true; },
};

// ---------- gráficos ----------
const el = (html) => { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstElementChild; };

/** Líneas en el tiempo con cruz que sigue al dedo/puntero. Un solo eje. */
function lineChart({ labels, series, aria, W, ref = null }) {
  const H = 240, L = 62, R = 14, T = 14, B = 28, n = labels.length;
  const max = niceMax(Math.max(1, ...series.flatMap((s) => s.values), ref ? ref.value : 0));
  const x = (i) => L + (n === 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (n - 1));
  const y = (v) => T + (H - T - B) * (1 - v / max);
  // tacche tonde: 50K → ogni 10K, 20K → ogni 5K, 10K → ogni 2,5K
  const lead = max / 10 ** Math.floor(Math.log10(max));
  const parts = lead === 2.5 || lead === 5 ? 5 : 4;
  const ticks = Array.from({ length: parts + 1 }, (_, i) => (max * i) / parts);
  const step = Math.max(1, Math.ceil(n / Math.max(2, Math.floor((W - L - R) / 90))));
  const svg = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(aria)}" tabindex="0">
    ${ticks.map((t) => `<line x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}" stroke="${t ? "#e7e7e7" : "#c2c2c2"}" stroke-width="1"/>
      <text x="${L - 8}" y="${y(t) + 4}" text-anchor="end" class="ax">${moneyAxis(t)}</text>`).join("")}
    ${labels.map((l, i) => (i % step === 0 || i === n - 1) && !(i !== n - 1 && n - 1 - i < step / 2) ? `<text x="${x(i)}" y="${H - 8}" text-anchor="middle" class="ax">${esc(l)}</text>` : "").join("")}
    ${series.map((s) => `<path d="${s.values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join("")}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
      <circle cx="${x(n - 1)}" cy="${y(s.values[n - 1])}" r="4" fill="${s.color}" stroke="#fff" stroke-width="2"/>`).join("")}
    ${ref ? `<line x1="${L}" x2="${W - R}" y1="${y(ref.value)}" y2="${y(ref.value)}" stroke="#666" stroke-width="1.5" stroke-dasharray="6 4"/>
      <text x="${W - R}" y="${y(ref.value) - 6}" text-anchor="end" class="ax ref">${esc(ref.label)}</text>` : ""}
    <line class="xh" x1="0" x2="0" y1="${T}" y2="${H - B}" stroke="#666" stroke-width="1" visibility="hidden"/>
    ${series.map((s, k) => `<circle class="xd" data-k="${k}" r="4.5" fill="${s.color}" stroke="#fff" stroke-width="2" visibility="hidden"/>`).join("")}
    <rect x="${L}" y="${T}" width="${W - L - R}" height="${H - T - B}" fill="transparent"/>
  </svg>`;
  const legend = series.length < 2 ? "" : `<div class="an-legend">${series.map((s) => `<span><i class="ln" style="background:${s.color}"></i>${esc(s.name)}</span>`).join("")}</div>`;
  const root = el(`<div class="chart">${legend}${svg}</div>`);
  const sv = root.querySelector("svg");
  let cur = -1;
  const at = (i, cx, cy) => {
    cur = Math.max(0, Math.min(n - 1, i));
    const xh = sv.querySelector(".xh");
    xh.setAttribute("x1", x(cur)); xh.setAttribute("x2", x(cur)); xh.setAttribute("visibility", "visible");
    sv.querySelectorAll(".xd").forEach((d) => { const s = series[+d.dataset.k]; d.setAttribute("cx", x(cur)); d.setAttribute("cy", y(s.values[cur])); d.setAttribute("visibility", "visible"); });
    tip.show(cx, cy, [[labels[cur], ""], ...series.map((s) => [money(s.values[cur]), s.name, s.color])]);
  };
  const fromEvent = (e) => { const r = sv.getBoundingClientRect(); return Math.round(((((e.clientX - r.left) * W) / r.width - L) / (W - L - R)) * (n - 1)); };
  sv.addEventListener("pointermove", (e) => at(fromEvent(e), e.clientX, e.clientY));
  sv.addEventListener("pointerdown", (e) => at(fromEvent(e), e.clientX, e.clientY));
  const off = () => { tip.hide(); sv.querySelectorAll(".xh,.xd").forEach((d) => d.setAttribute("visibility", "hidden")); };
  sv.addEventListener("pointerleave", off);
  sv.addEventListener("blur", off);
  sv.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const r = sv.getBoundingClientRect();
    const i = cur < 0 ? n - 1 : cur + (e.key === "ArrowRight" ? 1 : -1);
    at(i, r.left + ((x(Math.max(0, Math.min(n - 1, i))) / W) * r.width), r.top + 20);
  });
  return root;
}

/** Columnas (una serie): extremo redondeado de 4px, base recta, máximo 24px de ancho. */
function columnChart({ labels, values, fmt, aria, W, color = SERIES[0] }) {
  const H = 200, L = 40, R = 8, T = 12, B = 28, n = labels.length;
  const max = niceMax(Math.max(1, ...values));
  const band = (W - L - R) / n, bw = Math.min(24, Math.max(2, band - 2));
  const y = (v) => T + (H - T - B) * (1 - v / max);
  const step = Math.max(1, Math.ceil(n / Math.max(2, Math.floor((W - L - R) / 64))));
  const col = (i, v) => {
    const x0 = L + i * band + (band - bw) / 2, y0 = y(v), h = H - B - y0, r = Math.min(4, bw / 2, h);
    if (h <= 0) return "";
    return `<path d="M${x0} ${H - B}V${y0 + r}Q${x0} ${y0} ${x0 + r} ${y0}H${x0 + bw - r}Q${x0 + bw} ${y0} ${x0 + bw} ${y0 + r}V${H - B}Z" fill="${color}"/>`;
  };
  return el(`<div class="chart"><svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(aria)}">
    ${[0, 0.5, 1].map((f) => `<line x1="${L}" x2="${W - R}" y1="${y(max * f)}" y2="${y(max * f)}" stroke="${f ? "#e7e7e7" : "#c2c2c2"}"/><text x="${L - 6}" y="${y(max * f) + 4}" text-anchor="end" class="ax">${Math.round(max * f)}</text>`).join("")}
    ${values.map((v, i) => `<g ${tipAttr([[fmt(v), labels[i]]])}>${col(i, v)}<rect x="${L + i * band}" y="${T}" width="${band}" height="${H - T - B}" fill="transparent"/></g>`).join("")}
    ${labels.map((l, i) => (i % step === 0 ? `<text x="${L + i * band + band / 2}" y="${H - 8}" text-anchor="middle" class="ax">${esc(l)}</text>` : "")).join("")}
  </svg></div>`);
}

/** Mapa de calor día × hora: un solo tono, más oscuro = más turnos. */
function heatmap(grid, W) {
  const L = 40, T = 4, cw = (W - L) / 24, ch = W < 500 ? 22 : 28, H = T + ch * 7 + 24;
  const max = Math.max(1, ...grid.flat());
  const cells = WEEK.map((w, r) => grid[w].map((n, h) => {
    const fill = n ? SEQ[Math.min(SEQ.length - 1, Math.ceil((n / max) * SEQ.length) - 1)] : EMPTY;
    return `<rect x="${L + h * cw + 1}" y="${T + r * ch + 1}" width="${cw - 2}" height="${ch - 2}" rx="3" fill="${fill}" ${tipAttr([[`${n} turnos`, `${DAYS[w]} ${String(h).padStart(2, "0")}:00`]])}/>`;
  }).join("")).join("");
  const rows = WEEK.map((w, r) => `<text x="${L - 6}" y="${T + r * ch + ch / 2 + 4}" text-anchor="end" class="ax">${DAYS[w].slice(0, 3)}</text>`).join("");
  const cols = (W < 500 ? [0, 6, 12, 18] : [0, 3, 6, 9, 12, 15, 18, 21]).map((h) => `<text x="${L + h * cw + cw / 2}" y="${H - 6}" text-anchor="middle" class="ax">${h}h</text>`).join("");
  return el(`<div class="chart"><svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Turnos por día de la semana y hora de inicio">${rows}${cells}${cols}</svg>
    <div class="an-scale"><span>menos</span>${[EMPTY, ...SEQ].map((c) => `<i style="background:${c}"></i>`).join("")}<span>más (máx. ${max})</span></div></div>`);
}

/** Barras horizontales ordenadas (un solo tono). ref = línea de referencia {value, label}. */
function rankedBars(rows, { fmt, ref = null, color = SERIES[0] }) {
  const max = Math.max(1, ...rows.map((r) => r.value), ref ? ref.value * 1.15 : 0);
  if (!rows.length) return el(`<p class="dark-muted">Sin datos en el periodo.</p>`);
  return el(`<div class="rb">${rows.map((r) => `<div class="rb-row" tabindex="0" ${tipAttr([[fmt(r.value), r.name], ...(r.extra ? [[r.extra, ""]] : [])])}>
      <span class="rb-name">${esc(r.name)}</span>
      <span class="rb-track"><i style="width:${(r.value / max) * 100}%;background:${color}"></i>${ref ? `<b class="rb-ref" style="left:${(ref.value / max) * 100}%"></b>` : ""}</span>
      <span class="rb-val mono">${esc(fmt(r.value))}</span></div>`).join("")}
    ${ref ? `<div class="rb-note"><b class="rb-ref-key"></b>${esc(ref.label)}</div>` : ""}</div>`);
}

/** Un todo partido en partes (≤ 6): barra segmentada alta con % dentro si cabe y leyenda. */
function segmentBar(parts) {
  const total = parts.reduce((s, p) => s + p.value, 0);
  if (!total) return el(`<p class="dark-muted">Sin cobros en el periodo.</p>`);
  const shown = parts.filter((p) => p.value > 0);
  return el(`<div><div class="segbar" role="img" aria-label="${esc(shown.map((p) => `${p.name} ${pct(p.value, total)}%`).join(", "))}">
    ${shown.map((p) => `<div tabindex="0" style="flex:${p.value} 1 0;background:${p.color};color:${p.ink}" ${tipAttr([[money(p.value), `${p.name} · ${pct(p.value, total)}%`, p.color]])}>${pct(p.value, total) >= 10 ? `${pct(p.value, total)}%` : ""}</div>`).join("")}</div>
    <div class="an-legend">${shown.map((p) => `<span><i style="background:${p.color}"></i>${esc(p.name)} <span class="mono">${money(p.value)}</span></span>`).join("")}</div></div>`);
}

const tableView = (head, rows, right = []) => `<details class="tv"><summary>Ver tabla</summary><div class="tv-wrap"><table class="tbl"><thead><tr>${head.map((h, i) => `<th class="${right.includes(i) ? "r" : ""}">${esc(h)}</th>`).join("")}</tr></thead>
  <tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<td class="${right.includes(i) ? "r mono" : ""}">${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div></details>`;

// ---------- pantalla ----------
function ensureCss() {
  if (document.querySelector("link[data-an]")) return;
  const l = document.createElement("link");
  l.rel = "stylesheet"; l.href = "/static/analisis.css"; l.dataset.an = "1";
  document.head.append(l);
}

export async function render(root) {
  ensureCss();
  if (!A.from) setPreset("30");
  root.innerHTML = `<h2 class="sec">Análisis</h2>
    <div class="an-filters">
      <div class="seg" role="group" aria-label="Periodo">${PRESETS.map(([k, l]) => `<button data-preset="${k}" class="${A.preset === k ? "on" : ""}" aria-pressed="${A.preset === k}">${l}</button>`).join("")}</div>
      <div class="an-dates"><label>Desde <input type="date" id="anFrom" value="${A.from}" max="${todayISO()}"></label>
        <label>Hasta <input type="date" id="anTo" value="${A.to}" max="${todayISO()}"></label><button class="dbtn" id="anApply">Ver</button></div>
      <div class="an-export">
        <button class="dbtn go" id="anXlsx">Excel con gráficos</button>
        <select id="anCsv" aria-label="Datos para CSV"></select><button class="dbtn" id="anCsvBtn">CSV</button>
        <button class="dbtn" id="anBi">Power BI</button>
        <button class="dbtn" id="anGasto">+ Registrar gasto</button>
      </div>
    </div>
    <div id="anBody" class="an-body"><p class="dark-muted">Cargando…</p></div>`;
  root.onclick = async (e) => {
    const p = e.target.closest("[data-preset]");
    if (p) { setPreset(p.dataset.preset); return render(root); }
    if (e.target.id === "anApply") {
      const f = $("#anFrom", root).value, t = $("#anTo", root).value;
      if (!f || !t || f > t) return toast("Revisa las fechas", true);
      A.from = f; A.to = t; A.preset = null; return render(root);
    }
    if (e.target.id === "anXlsx") return download(`/api/analytics/export?format=xlsx&from=${A.from}&to=${A.to}`, e.target);
    if (e.target.id === "anCsvBtn") return download(`/api/analytics/export?format=csv&dataset=${encodeURIComponent($("#anCsv", root).value)}&from=${A.from}&to=${A.to}`, e.target);
    if (e.target.id === "anBi") return import("/static/powerbi.js").then((m) => m.open()).catch(fail);
    if (e.target.id === "anGasto") return editExpense(() => load(root));
    const del = e.target.closest("[data-del-exp]");
    if (del) return deleteExpense(+del.dataset.delExp, del.dataset.label, () => load(root));
  };
  // tooltip de barras, celdas y segmentos (puntero, toque y teclado)
  const show = (e) => { const t = e.target.closest?.("[data-tip]"); if (!t) return; const r = t.getBoundingClientRect(); tip.show(e.clientX ?? r.left + r.width / 2, e.clientY ?? r.top, JSON.parse(t.dataset.tip)); };
  root.onpointermove = (e) => (e.target.closest("[data-tip]") ? show(e) : e.target.closest("svg[tabindex]") ? null : tip.hide());
  root.onpointerdown = show;
  root.onpointerleave = () => tip.hide();
  if (!root.dataset.anBound) {
    root.dataset.anBound = "1";
    root.addEventListener("focusin", show);
    root.addEventListener("focusout", () => tip.hide());
    addEventListener("scroll", () => tip.hide(), { passive: true });
  }
  await load(root);
}

async function load(root) {
  const body = $("#anBody", root);
  body.style.opacity = ".5"; // al recargar se mantiene el dibujo anterior, sin saltos
  try {
    const q = `from=${A.from}&to=${A.to}`;
    const [d, ex] = await Promise.all([api("GET", `/analytics?${q}`), api("GET", `/expenses?${q}`)]);
    const sel = $("#anCsv", root);
    if (sel && !sel.options.length) sel.innerHTML = d.datasets.map((x) => `<option value="${x.key}">${esc(x.name)}</option>`).join("");
    draw(body, d, ex.expenses);
  } catch (e) { fail(e); } finally { body.style.opacity = ""; }
}

function delta(cur, prev, upIsGood = true, unit = "%") {
  if (!prev) return `<small class="delta">sin periodo anterior</small>`;
  const ch = unit === "pt" ? Math.round((cur - prev) * 10) / 10 : Math.round(((cur - prev) / Math.abs(prev)) * 100);
  if (!ch) return `<small class="delta">igual que el periodo anterior</small>`;
  const good = ch > 0 === upIsGood;
  return `<small class="delta ${good ? "up" : "down"}">${ch > 0 ? "▲" : "▼"} ${ch > 0 ? "+" : ""}${ch}${unit === "pt" ? " pts" : "%"} <span>vs periodo anterior</span></small>`;
}

function alertList(items, empty, infoWord = "Idea") {
  if (!items.length) return `<p class="dark-muted">${empty}</p>`;
  return `<ul class="al-list">${items.map((a) => {
    const s = a.level === "info" ? { ...STATUS.info, word: infoWord } : STATUS[a.level] || STATUS.info;
    return `<li class="al"><span class="al-ic" style="background:${s.color};color:${s.ink}" aria-hidden="true">${s.icon}</span>
      <div><span class="al-lv">${s.word}</span><b>${esc(a.title)}</b><p>${esc(a.detail)}</p></div></li>`;
  }).join("")}</ul>`;
}

/** Más de 62 días: por semana (empieza el lunes), si no por día. */
function buckets(series) {
  if (series.length <= 62) return series.map((s) => ({ ...s, label: dayLabel(s.date) }));
  const out = new Map();
  for (const s of series) {
    const w = new Date(`${s.date}T12:00:00Z`).getUTCDay();
    const k = addDays(s.date, -((w + 6) % 7));
    const b = out.get(k) ?? { label: `sem ${dayLabel(k)}`, income_cents: 0, expenses_cents: 0, stays: 0 };
    b.income_cents += s.income_cents; b.expenses_cents += s.expenses_cents; b.stays += s.stays;
    out.set(k, b);
  }
  return [...out.values()];
}

let last = null;
let resizeT = 0;
addEventListener("resize", () => {
  clearTimeout(resizeT);
  resizeT = setTimeout(() => {
    if (!last || !last.body.isConnected || last.body.offsetParent === null) return;
    if (Math.abs(last.body.clientWidth - last.w) > 24) draw(last.body, last.d, last.expenses);
  }, 200);
});

function draw(body, d, expenses) {
  last = { body, d, expenses, w: body.clientWidth };
  const t = d.totals, p = d.prev, c = d.cleaning;
  const b = buckets(d.series);
  const weekly = d.series.length > 62;
  const tx = d.taxes;
  body.innerHTML = `
    <p class="dark-muted an-range">${dayLabel(d.range.from)} – ${dayLabel(d.range.to)} · ${d.range.days} días · comparado con ${dayLabel(d.previous.from)} – ${dayLabel(d.previous.to)}</p>
    <div class="kpis">
      <div class="kpi an-hero"><span>Ingresos cobrados</span><b>${money(t.income_cents)}</b>${delta(t.income_cents, p.income_cents)}</div>
      <div class="kpi"><span>Gastos</span><b>${money(t.outflow_cents)}</b><small>registrados ${money(t.expenses_cents)} · streaming ${money(t.streaming_cents)}</small></div>
      <div class="kpi ${t.result_cents < 0 ? "bad" : ""}"><span>Resultado</span><b>${money(t.result_cents)}</b>${delta(t.result_cents, p.result_cents)}</div>
      <div class="kpi"><span>Turnos</span><b>${t.stays.toLocaleString("es-PE")}</b>${delta(t.stays, p.stays)}</div>
      <div class="kpi"><span>Ticket medio</span><b>${money(t.avg_ticket_cents)}</b>${delta(t.avg_ticket_cents, p.avg_ticket_cents)}</div>
      <div class="kpi"><span>Ocupación</span><b>${t.occupancy_pct}%</b>${delta(t.occupancy_pct, p.occupancy_pct, true, "pt")}</div>
      <div class="kpi"><span>Productos</span><b>${money(t.products_cents)}</b><small>${pct(t.products_cents, t.income_cents)}% de los ingresos</small></div>
      <div class="kpi"><span>IGV ${tx.source === "estimado" ? "(estimado)" : "del periodo"}</span><b>${money(tx.igv_cents)}</b><small>neto tras compras con factura ${money(tx.igv_net_cents)}</small></div>
    </div>

    <div class="an-grid">
      <div class="panel"><h4 class="sub">Problemas del periodo</h4>${alertList(d.problems, "Nada fuera de lo normal.", "Dato")}</div>
      <div class="panel"><h4 class="sub">Sugerencias</h4>${alertList(d.suggestions, "Sin sugerencias por ahora: hacen falta más datos.")}</div>

      <div class="panel an-wide"><h4 class="sub">Ingresos ${weekly ? "por semana" : "por día"}</h4><div data-slot="line"></div>
        ${tableView(["Periodo", "Ingresos", "Gastos", "Turnos"], b.map((x) => [x.label, money(x.income_cents), money(x.expenses_cents), x.stays]), [1, 2, 3])}</div>
      <div class="panel"><h4 class="sub">Acumulado del periodo: ingresos y gastos</h4><div data-slot="cum"></div>
        <p class="dark-muted">La distancia entre las dos líneas es el resultado. Gastos incluye el streaming prorrateado.</p></div>

      <div class="panel"><h4 class="sub">Turnos ${weekly ? "por semana" : "por día"}</h4><div data-slot="cols"></div></div>
      <div class="panel an-wide"><h4 class="sub">¿Cuándo llegan? Turnos por día y hora</h4><div data-slot="heat"></div>
        ${tableView(["Hora", ...WEEK.map((w) => DAYS[w].slice(0, 3))], Array.from({ length: 24 }, (_, h) => [`${String(h).padStart(2, "0")}:00`, ...WEEK.map((w) => d.heatmap[w][h])]), [1, 2, 3, 4, 5, 6, 7])}</div>

      <div class="panel"><h4 class="sub">Medios de pago</h4><div data-slot="methods"></div>
        ${tableView(["Medio", "Monto", "Cobros"], d.methods.map((m) => [METHODS.find(([k]) => k === m.method)?.[1] ?? m.method, money(m.cents), m.count]), [1, 2])}</div>

      <div class="panel"><h4 class="sub">Productos más vendidos</h4><div data-slot="products"></div>
        ${tableView(["Producto", "Vendidos", "Ingresos", "Stock", "Uso interno"], d.products.map((x) => [x.name, x.qty, money(x.revenue_cents), x.stock ?? "—", x.internal_qty]), [1, 2, 3, 4])}</div>
      <div class="panel"><h4 class="sub">Ingresos por habitación</h4><div data-slot="rooms"></div>
        ${tableView(["Habitación", "Tipo", "Turnos", "Ingresos", "Ocupación", "Incidencias"], d.rooms.map((r) => [r.number, r.type, r.stays, money(r.revenue_cents), `${r.occupancy_pct}%`, r.incidents]), [2, 3, 4, 5])}</div>

      <div class="panel"><h4 class="sub">Tarifas</h4><table class="tbl"><thead><tr><th>Tarifa</th><th class="r">Turnos</th><th class="r">Ingresos</th><th class="r">Con extra</th></tr></thead><tbody>
        ${d.tariffs.map((x) => `<tr><td>${esc(x.type)} · ${esc(x.tariff)}</td><td class="r mono">${x.stays}</td><td class="r mono">${money(x.revenue_cents)}</td><td class="r mono">${pct(x.with_extra, x.stays)}%</td></tr>`).join("") || `<tr><td colspan="4" class="dark-muted">Sin turnos</td></tr>`}</tbody></table></div>
      <div class="panel"><h4 class="sub">Limpieza · minutos promedio</h4><div data-slot="clean"></div>
        <p class="dark-muted">${c.count} limpiezas · ${c.over_limit} pasaron de ${c.limit_min} min${c.orphan ? ` · <b style="color:var(--bad)">${c.orphan} sin turno</b>` : ""}</p>
        ${c.skipped_items.length ? `<p class="dark-muted">Más saltados: ${c.skipped_items.map((x) => `${esc(x.label)} (${x.count})`).join(" · ")}</p>` : ""}
        ${tableView(["Persona", "Limpiezas", "Promedio", "Fuera de meta", "Puntos sin hacer"], c.cleaners.map((x) => [x.name, x.count, `${x.avg_min ?? "–"} min`, x.over_limit, x.skipped]), [1, 2, 3, 4])}</div>

      <div class="panel"><h4 class="sub">Gastos por categoría</h4><div data-slot="expcat"></div></div>
      <div class="panel"><h4 class="sub">Incidencias</h4><div data-slot="incidents"></div>
        <p class="dark-muted">${d.issues.open_incidents} abiertas ahora${d.incidents.resolve_hours != null ? ` · se resuelven en ${d.incidents.resolve_hours} h de promedio` : ""}</p></div>

      <div class="panel"><h4 class="sub">Impuestos (orientativo)</h4><table class="tbl"><tbody>
        <tr><td>Base imponible</td><td class="r mono">${money(tx.taxable_cents)}</td></tr>
        <tr><td>Exonerado</td><td class="r mono">${money(tx.exonerated_cents)}</td></tr>
        <tr><td>IGV de ventas</td><td class="r mono">${money(tx.igv_cents)}</td></tr>
        <tr><td>IGV de compras con factura</td><td class="r mono">− ${money(tx.igv_credit_cents)}</td></tr>
        <tr class="total"><td><b>IGV neto estimado</b></td><td class="r mono"><b>${money(tx.igv_net_cents)}</b></td></tr></tbody></table>
        <p class="dark-muted">${tx.source === "estimado" ? "Calculado desde los cobros (SUNAT desactivado en Llave)." : "Desde los comprobantes emitidos (las notas de crédito restan)."} El cálculo oficial lo hace tu contador.</p></div>
      <div class="panel"><h4 class="sub">Cierres de caja</h4><table class="tbl"><thead><tr><th>Cierre</th><th class="r">Esperado</th><th class="r">Diferencia</th></tr></thead><tbody>
        ${d.shifts.filter((s) => s.difference_cents).map((s) => `<tr><td>${esc(s.by)} · ${dayLabel(s.closed_at.slice(0, 10))}</td><td class="r mono">${money(s.expected_cents)}</td><td class="r mono" style="color:var(--bad)">${money(s.difference_cents)}</td></tr>`).join("") || `<tr><td colspan="3" class="dark-muted">Todos los cierres cuadraron.</td></tr>`}
        </tbody></table><p class="dark-muted">${d.shifts.length} cierres en el periodo.</p></div>

      <div class="panel an-wide"><h4 class="sub">Gastos registrados</h4>
        ${expenses.length ? `<div class="tv-wrap"><table class="tbl"><thead><tr><th>Fecha</th><th>Categoría</th><th>Concepto</th><th class="r">Monto</th><th>Factura</th><th></th></tr></thead><tbody>
        ${expenses.map((x) => `<tr><td class="mono">${esc(x.day)}</td><td>${esc(CATEGORY[x.category] ?? x.category)}</td><td>${esc(x.description)}</td><td class="r mono">${money(x.amount_cents)}</td><td>${x.invoice ? "Sí" : ""}</td>
          <td class="r"><button class="dbtn warn" data-del-exp="${x.id}" data-label="${esc(`${x.description} · ${money(x.amount_cents)}`)}">Borrar</button></td></tr>`).join("")}</tbody></table></div>`
        : `<p class="dark-muted">No hay gastos en este periodo. Usa «+ Registrar gasto» para que el resultado sea real.</p>`}</div>
    </div>`;

  // i grafici SVG si disegnano alla larghezza reale del pannello: il testo resta a 11px su ogni schermo
  const width = (k) => Math.max(260, Math.floor(body.querySelector(`[data-slot="${k}"]`).getBoundingClientRect().width));
  const slot = (k, make) => { const s = body.querySelector(`[data-slot="${k}"]`); s.replaceWith(make(width(k))); };
  const avg = b.length ? Math.round(b.reduce((s, x) => s + x.income_cents, 0) / b.length) : 0;
  slot("line", (W) => lineChart({
    W, labels: b.map((x) => x.label),
    series: [{ name: "Ingresos", color: SERIES[0], values: b.map((x) => x.income_cents) }],
    ref: { value: avg, label: `Promedio ${moneyRound(avg)}` },
    aria: `Ingresos ${weekly ? "por semana" : "por día"}: total ${money(t.income_cents)}, promedio ${money(avg)}.`,
  }));
  let ci = 0, ce = 0;
  const cum = d.series.map((x, i) => { ci += x.income_cents; ce += x.expenses_cents; return { label: dayLabel(x.date), inc: ci, out: ce + Math.round((t.streaming_cents * (i + 1)) / d.series.length) }; });
  slot("cum", (W) => lineChart({
    W, labels: cum.map((x) => x.label),
    series: [{ name: "Ingresos acumulados", color: SERIES[0], values: cum.map((x) => x.inc) }, { name: "Gastos acumulados", color: SERIES[1], values: cum.map((x) => x.out) }],
    aria: `Acumulado: ingresos ${money(t.income_cents)}, gastos ${money(t.outflow_cents)}, resultado ${money(t.result_cents)}.`,
  }));
  slot("heat", (W) => heatmap(d.heatmap, W));
  slot("cols", (W) => columnChart({ W, labels: b.map((x) => x.label), values: b.map((x) => x.stays), fmt: (v) => `${v} turnos`, aria: `Turnos ${weekly ? "por semana" : "por día"}: ${t.stays} en total` }));
  slot("methods", () => segmentBar(METHODS.map(([k, name], i) => ({ name, value: d.methods.find((m) => m.method === k)?.cents ?? 0, color: SERIES[i], ink: i === 3 ? "#0b0b0b" : "#fff" }))));
  slot("products", () => rankedBars(d.products.filter((x) => x.revenue_cents > 0).slice(0, 10).map((x) => ({ name: x.name, value: x.revenue_cents, extra: `${x.qty} vendidos` })), { fmt: moneyRound }));
  slot("rooms", () => rankedBars([...d.rooms].sort((a, b2) => b2.revenue_cents - a.revenue_cents).map((r) => ({ name: `${r.number} · ${r.type}`, value: r.revenue_cents, extra: `${r.stays} turnos · ocupación ${r.occupancy_pct}%` })), { fmt: moneyRound }));
  slot("clean", () => rankedBars(c.cleaners.map((x) => ({ name: x.name, value: x.avg_min ?? 0, extra: `${x.count} limpiezas` })), { fmt: (v) => `${v} min`, ref: { value: c.limit_min, label: `Meta: ${c.limit_min} min` } }));
  slot("expcat", () => rankedBars(d.expense_categories.map((x) => ({ name: CATEGORY[x.category] ?? x.category, value: x.cents, extra: `${x.count} gastos` })), { fmt: moneyRound }));
  slot("incidents", () => rankedBars(d.incidents.kinds.map((x) => ({ name: KIND[x.kind] ?? x.kind, value: x.count })), { fmt: (v) => String(v) }));
}

// ---------- descargas y gastos ----------
async function download(url, btn) {
  btn.disabled = true;
  try {
    const r = await fetch(url, { credentials: "same-origin" });
    if (r.status === 401) { location.href = "/"; return; }
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Error ${r.status}`);
    const name = /filename="([^"]+)"/.exec(r.headers.get("content-disposition") || "")?.[1] || "llave";
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(await r.blob()), download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast(`Descargado: ${esc(name)}`);
  } catch (e) { fail(e); } finally { btn.disabled = false; }
}

function editExpense(done) {
  const m = modal(`<h3>Registrar gasto</h3>
    <div class="row"><label class="field"><span>Fecha</span><input id="g_d" type="date" value="${todayISO()}" max="${todayISO()}"></label>
      <label class="field"><span>Categoría</span><select id="g_c">${Object.entries(CATEGORY).map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select></label></div>
    <label class="field"><span>Concepto</span><input id="g_t" maxlength="120" placeholder="ej. Lavandería semana 12" autocomplete="off"></label>
    <div class="row"><label class="field"><span>Monto (S/)</span><input id="g_m" inputmode="decimal" placeholder="0.00" autocomplete="off"></label>
      <label style="display:flex;gap:8px;align-items:center;min-height:48px;margin-top:18px"><input type="checkbox" id="g_f" style="width:24px;height:24px"> Con factura (IGV recuperable)</label></div>
    <div class="actions"><button class="btn ghost" data-close>Cancelar</button><button class="btn dark" id="g_ok">Guardar</button></div>`);
  $("#g_ok", m.el).onclick = async () => {
    try {
      await api("POST", "/expenses", {
        day: $("#g_d", m.el).value, category: $("#g_c", m.el).value, description: $("#g_t", m.el).value,
        amount_cents: toCents($("#g_m", m.el).value), invoice: $("#g_f", m.el).checked,
      });
      m.close(); toast("Gasto registrado"); done();
    } catch (e) { fail(e); }
  };
}

function deleteExpense(id, label, done) {
  const m = modal(`<h3>¿Borrar este gasto?</h3><p>${esc(label)}</p><p class="dark-muted">Queda anotado en el Registro.</p>
    <div class="actions"><button class="btn ghost" data-close>Cancelar</button><button class="btn danger" id="g_del">Borrar</button></div>`);
  $("#g_del", m.el).onclick = async () => {
    try { await api("POST", `/expenses/${id}/delete`); m.close(); toast("Gasto borrado"); done(); } catch (e) { fail(e); }
  };
}
