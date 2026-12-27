// Recepción: arranque, pestañas, cabecera y sondeo. Cada pestaña tiene su módulo en recepcion/.
import { $, brandHtml, fail, hotelMenu, keyLogo } from "/static/common.js";
import { renderAudit } from "/static/recepcion/audit.js";
import { renderBoard } from "/static/recepcion/board.js";
import { renderCaja } from "/static/recepcion/caja.js";
import { paintClock, paintCountdowns } from "/static/recepcion/clock.js";
import { closeDrawer, loadQuote, syncDrawer } from "/static/recepcion/drawer.js";
import { renderOrders } from "/static/recepcion/orders.js";
import { printReceipt, renderReceipts } from "/static/recepcion/receipts.js";
import { hasSunat, isAdmin, loadProducts, onIdentity, onRefresh, refresh, reloadMe, state } from "/static/recepcion/state.js";
import { renderStreaming } from "/static/recepcion/streaming.js";
import { renderToday } from "/static/recepcion/today.js";
import { renderUsers } from "/static/recepcion/users.js";

const DEFAULT_TAB = "tablero";
const POLL_MS = 5000;
const QUOTE_MS = 20_000;

/** isVisible se evalúa después de cargar el usuario. */
const TABS = {
  tablero: { label: "Tablero", render: renderBoard },
  gastos: { label: "Gastos e inventario", render: async () => (await import("/static/analisis/expenses.js")).renderExpenses(), isVisible: isAdmin },
  pedidos: { label: "Pedidos", render: renderOrders },
  caja: { label: "Caja", render: renderCaja },
  // sin SUNAT la pestaña queda solo si hay comprobantes antiguos que consultar
  comprobantes: { label: "Comprobantes", render: renderReceipts, isVisible: () => hasSunat() || state.me.has_receipts },
  streaming: { label: "Streaming", render: renderStreaming },
  hoy: { label: "Hoy", render: renderToday, isVisible: isAdmin },
  analisis: { label: "Análisis", render: renderAnalysis, isVisible: isAdmin },
  usuarios: { label: "Personal · RR. HH.", render: renderUsers, isVisible: isAdmin },
  registro: { label: "Registro", render: renderAudit, isVisible: isAdmin },
  configuracion: { label: "Configuración", render: renderSettings, isVisible: isAdmin },
};
const isAvailable = (name) => Object.hasOwn(TABS, name) && (TABS[name].isVisible?.() ?? true);

/** Módulo aparte: solo se descarga cuando un administrador abre la pestaña. */
async function renderAnalysis() {
  const { render } = await import("/static/analisis.js");
  await render($("#v-analisis"));
}

const loadSettings = () => import("/static/configuracion.js");
async function renderSettings() {
  await (await loadSettings()).render($("#v-configuracion"));
}

async function init() {
  await reloadMe();
  if (state.me.role === "limpieza") { location.href = "/limpieza"; return; }
  drawShell();
  await loadProducts();
  onRefresh(renderHeader);
  onRefresh(() => state.tab === "tablero" && renderBoard());
  onRefresh(syncDrawer);
  onRefresh(() => state.tab === "pedidos" && renderOrders().catch(() => {}));
  onRefresh(paintOrderCount);
  await refresh();
  await showTab(location.hash.slice(1));
  if (window.llaveDemo) {
    const { tour } = await import("/static/configuracion/guide.js");
    $("#trial-guide").onclick = tour;
    if (window.llaveDemo.first) tour();
  }
  startTimers();
  if (state.me.needs_setup) await (await loadSettings()).runSetup();
}

/** Marca y pestañas: cambian al guardar la configuración. */
function drawIdentity() {
  $("#brand").innerHTML = brandHtml(state.me);
  hotelMenu($("#hotelMenu"), state.me);
  $("#tabs").innerHTML = Object.keys(TABS).filter(isAvailable).map((name) => `<button data-tab="${name}">${TABS[name].label}</button>`).join("");
  paintOrderCount();
  markTab();
}

/** Pedidos en curso, junto al nombre de la pestaña. */
function paintOrderCount() {
  const count = state.board?.active_orders;
  $("[data-tab=pedidos]").textContent = count ? `Pedidos (${count})` : "Pedidos";
}

const markTab = () => document.querySelectorAll("[data-tab]").forEach((button) => button.classList.toggle("on", button.dataset.tab === state.tab));

function drawShell() {
  drawIdentity();
  onIdentity(drawIdentity);
  $("#footLogo").innerHTML = keyLogo;
  $("#tabs").onclick = (e) => { const button = e.target.closest("[data-tab]"); if (button) location.hash = button.dataset.tab; };
  window.addEventListener("hashchange", () => showTab(location.hash.slice(1)));
  $("#drawerBack").onclick = closeDrawer;
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$(".modal-back")) closeDrawer(); });
  // enlace «imprimir» de los avisos de cobro
  document.addEventListener("click", (e) => {
    const link = e.target.closest("[data-print]");
    if (link) { e.preventDefault(); printReceipt(+link.dataset.print); }
  });
}

async function showTab(requested) {
  state.tab = isAvailable(requested) ? requested : DEFAULT_TAB;
  markTab();
  document.querySelectorAll("main > section").forEach((section) => { section.hidden = section.id !== `v-${state.tab}`; });
  closeDrawer();
  try { await TABS[state.tab].render(); } catch (error) { fail(error); }
}

function renderHeader() {
  const { rooms, shift_open } = state.board;
  const free = rooms.filter((room) => room.state === "libre").length;
  const sign = $("#neon");
  sign.className = "neon" + (free ? "" : " full");
  sign.innerHTML = free ? `<b class="mono">${free}</b> ${free === 1 ? "disponible" : "disponibles"}` : "Completo";
  const pill = $("#cajaPill");
  pill.className = "pill " + (shift_open ? "open" : "closed");
  pill.textContent = shift_open ? "Caja abierta" : "Caja cerrada";
}

function startTimers() {
  // con la pantalla apagada o en otra pestaña no se consulta el servidor (ahorra datos y batería)
  const refreshIfVisible = () => !document.hidden && refresh();
  setInterval(refreshIfVisible, POLL_MS);
  document.addEventListener("visibilitychange", refreshIfVisible);
  setInterval(loadQuote, QUOTE_MS);
  const tick = () => { paintClock(); paintCountdowns(); };
  setInterval(tick, 1000);
  tick();
}

init().catch(fail);
