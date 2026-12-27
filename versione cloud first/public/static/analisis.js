// Análisis (solo administración): filtros, carga de datos y descargas. Se carga solo al abrir la pestaña:
// la recepción no lo descarga. Cada gráfico tiene su tabla ("Ver tabla") con los mismos números.
import { $, api, request, esc, fail, onClick, toast, todayISO } from "/static/common.js";
import { addExpense, deleteExpense, documents } from "/static/analisis/expenses.js";
import { PRESETS } from "/static/analisis/periods.js";
import { bindTips } from "/static/analisis/tooltip.js";
import { drawAnalysis } from "/static/analisis/view.js";

const DEFAULT_PRESET = "30";
const RESIZE_WAIT_MS = 200;
const MIN_RESIZE_PX = 24;

/** Periodo elegido; preset null = fechas escritas a mano. */
let period = null;
/** Lo último dibujado, para volver a dibujarlo si cambia el ancho de la pantalla. */
let drawn = null;

const presetPeriod = (preset) => ({ preset, ...PRESETS[preset].range() });
const periodQuery = () => `from=${period.from}&to=${period.to}`;

export async function render(root) {
  if (!period) start(root);
  root.innerHTML = `<h2 class="sec">Análisis</h2>
    <div class="an-filters">
      <div class="seg" role="group" aria-label="Periodo">${Object.keys(PRESETS).map(presetButton).join("")}</div>
      <div class="an-dates"><label>Desde <input type="date" id="anFrom" value="${period.from}" max="${todayISO()}"></label>
        <label>Hasta <input type="date" id="anTo" value="${period.to}" max="${todayISO()}"></label><button class="dbtn" id="anApply">Ver</button></div>
      <div class="an-export">
        <button class="dbtn go" id="anXlsx">Excel con gráficos</button>
        <select id="anCsv" aria-label="Datos para CSV"></select><button class="dbtn" id="anCsvBtn">CSV</button>
        <button class="dbtn" id="anGasto">+ Registrar gasto</button>
      </div>
    </div>
    <div id="anBody" class="an-body"><p class="dark-muted">Cargando…</p></div>`;
  const reload = () => load(root);
  onClick(root, {
    "[data-preset]": (button) => { period = presetPeriod(button.dataset.preset); return render(root); },
    "#anApply": () => applyDates(root),
    "#anXlsx": (button) => download("format=xlsx", button),
    "#anCsvBtn": (button) => download(`format=csv&dataset=${encodeURIComponent($("#anCsv", root).value)}`, button),
    "#anGasto": () => addExpense(reload),
    "[data-files]": ({ dataset }) => documents(+dataset.files, reload),
    "[data-del-exp]": ({ dataset }) => deleteExpense(+dataset.delExp, dataset.label, reload),
  });
  await load(root);
}

/** Solo la primera vez que se abre la pestaña. */
function start(root) {
  period = presetPeriod(DEFAULT_PRESET);
  document.head.append(Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/static/analisis.css" }));
  bindTips(root);
  redrawOnResize();
}

function presetButton(preset) {
  const selected = period.preset === preset;
  return `<button data-preset="${preset}" class="${selected ? "on" : ""}" aria-pressed="${selected}">${PRESETS[preset].label}</button>`;
}

function applyDates(root) {
  const from = $("#anFrom", root).value, to = $("#anTo", root).value;
  if (!from || !to || from > to) return toast("Revisa las fechas", true);
  period = { preset: null, from, to };
  return render(root);
}

async function load(root) {
  const body = $("#anBody", root);
  body.style.opacity = ".5"; // al recargar se mantiene el dibujo anterior, sin saltos
  try {
    const [data, { expenses }] = await Promise.all([api("GET", `/analytics?${periodQuery()}`), api("GET", `/expenses?${periodQuery()}`)]);
    const datasets = $("#anCsv", root);
    if (datasets && !datasets.options.length) datasets.innerHTML = data.datasets.map(({ key, name }) => `<option value="${key}">${esc(name)}</option>`).join("");
    draw(body, data, expenses);
  } catch (error) { fail(error); } finally { body.style.opacity = ""; }
}

function draw(body, data, expenses) {
  drawn = { body, data, expenses, width: body.clientWidth };
  drawAnalysis(body, data, expenses);
}

function redrawOnResize() {
  let timer = 0;
  addEventListener("resize", () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const isVisible = drawn?.body.isConnected && drawn.body.offsetParent !== null;
      if (isVisible && Math.abs(drawn.body.clientWidth - drawn.width) > MIN_RESIZE_PX) draw(drawn.body, drawn.data, drawn.expenses);
    }, RESIZE_WAIT_MS);
  });
}

async function download(options, button) {
  button.disabled = true;
  try {
    const response = await request(`/api/analytics/export?${options}&${periodQuery()}`, { credentials: "same-origin" });
    if (response.status === 401) { location.href = "/"; return; }
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || `Error ${response.status}`);
    const name = /filename="([^"]+)"/.exec(response.headers.get("content-disposition") || "")?.[1] || "llave";
    saveFile(await response.blob(), name);
    toast(`Descargado: ${esc(name)}`);
  } finally { button.disabled = false; }
}

function saveFile(blob, name) {
  const link = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 2000);
}
