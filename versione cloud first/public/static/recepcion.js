import { api, esc, money, toCents, hhmm, dayTime, countdown, minsAgo, toast, fail, modal, askAdminPin, docTypes, METHODS, keyLogo, hotelMenu } from "/static/common.js";

const S = { me: null, board: null, offset: 0, tab: "tablero", filter: null, sel: null, products: [], incidents: [], form: null, ticks: 0 };
const LABEL = { libre: "Libre", ocupada: "Ocupada", por_limpiar: "Por limpiar", limpiando: "Limpiando", bloqueada: "Bloqueada" };
const ORDER = ["libre", "ocupada", "por_limpiar", "limpiando", "bloqueada"];
const $ = (s, el = document) => el.querySelector(s);
const now = () => Date.now() + S.offset;

// ---------- estado de formularios: data-k (escribir), data-set/data-val (elegir) ----------
const getPath = (o, p) => p.split(".").reduce((a, k) => (a == null ? a : a[k]), o);
function setPath(o, p, v) {
  const ks = p.split(".");
  let cur = o;
  ks.slice(0, -1).forEach((k) => { cur[k] ??= {}; cur = cur[k]; });
  cur[ks.at(-1)] = v;
}
function bindInputs(root, state) {
  root.querySelectorAll("[data-k]").forEach((el) => {
    el.addEventListener("input", () => setPath(state, el.dataset.k, el.value));
    el.addEventListener("change", () => setPath(state, el.dataset.k, el.value));
  });
  // DNI → nombre desde RENIEC: al completar 8 dígitos (o al pasar el tipo a DNI) se llena "Nombre".
  root.querySelectorAll("[data-dni]").forEach((el) => {
    const base = el.dataset.dni;
    const run = () => lookupDni(root, state, base);
    el.addEventListener("input", run);
    root.querySelector(`[data-k="${base}.doc_type"]`)?.addEventListener("change", run);
  });
}

const dniNames = new Map();
async function lookupDni(root, state, base) {
  if (!S.me.features.reniec) return; // módulo RENIEC desactivado: el nombre se escribe a mano
  const numero = String(getPath(state, `${base}.doc`) ?? "").trim();
  if ((getPath(state, `${base}.doc_type`) || "DNI") !== "DNI" || !/^\d{8}$/.test(numero)) return;
  const nameEl = root.querySelector(`[data-k="${base}.name"]`);
  const hint = nameEl?.placeholder ?? "";
  if (nameEl) nameEl.placeholder = "Buscando en RENIEC…";
  try {
    if (!dniNames.has(numero)) dniNames.set(numero, (await api("GET", `/dni?numero=${numero}`)).name);
    if (String(getPath(state, `${base}.doc`) ?? "").trim() !== numero) return; // ya cambió el número
    const name = dniNames.get(numero);
    setPath(state, `${base}.name`, name);
    if (nameEl) nameEl.value = name;
  } catch (e) { fail(e); }
  finally { if (nameEl) nameEl.placeholder = hint; }
}
const val = (state, k) => esc(getPath(state, k) ?? "");

/** Bloque de comprobante: boleta (identificación opcional u obligatoria) o factura (RUC).
 *  Sin módulo SUNAT: solo el número (opcional) del comprobante hecho en otro sistema. */
function receiptBlock(state, total) {
  if (!S.me.features.sunat) {
    return `<div class="d-sec"><label>Comprobante</label>
      <label class="field"><span>N° de boleta o factura hecha aparte (opcional)</span><input data-k="external_ref" value="${val(state, "external_ref")}" maxlength="40" autocomplete="off" placeholder="ej. B001-245"></label></div>`;
  }
  const r = state.receipt;
  const limit = S.board?.boleta_identificar_desde ?? 70000;
  const need = r.kind === "boleta" && total > limit;
  const seg = `<div class="seg">${["boleta", "factura"].map((k) => `<button data-set="receipt.kind" data-val="${k}" class="${r.kind === k ? "on" : ""}">${k === "boleta" ? "Boleta" : "Factura"}</button>`).join("")}</div>`;
  const fields = r.kind === "factura"
    ? `<div class="row"><label class="field"><span>RUC</span><input data-k="receipt.doc" value="${val(state, "receipt.doc")}" inputmode="numeric" maxlength="11" placeholder="20xxxxxxxxx"></label>
       <label class="field"><span>Razón social</span><input data-k="receipt.name" value="${val(state, "receipt.name")}"></label></div>`
    : `<div class="row3"><label class="field"><span>Doc.</span><select data-k="receipt.doc_type">${docTypes.map((d) => `<option ${r.doc_type === d ? "selected" : ""}>${d}</option>`).join("")}</select></label>
       <label class="field"><span>Número ${need ? "(obligatorio)" : "(opcional)"}</span><input data-k="receipt.doc" data-dni="receipt" value="${val(state, "receipt.doc")}" autocomplete="off"></label>
       <label class="field"><span>Nombre</span><input data-k="receipt.name" value="${val(state, "receipt.name")}"></label></div>
       ${need ? `<div class="note-box">Boleta mayor a ${money(limit)}: SUNAT pide identificar al cliente.</div>` : ""}`;
  return `<div class="d-sec"><label>Comprobante</label>${seg}<div style="margin-top:10px">${fields}</div></div>`;
}
function receiptBody(r) {
  if (r.kind === "factura") return { kind: "factura", doc_type: "RUC", doc: (r.doc || "").trim(), name: (r.name || "").trim() };
  return { kind: "boleta", doc_type: r.doc ? r.doc_type || "DNI" : null, doc: (r.doc || "").trim() || null, name: (r.name || "").trim() || null };
}
/** Datos del comprobante para el cobro: según el módulo SUNAT, comprobante electrónico o referencia externa. */
const billing = (state) => S.me.features.sunat
  ? { receipt: receiptBody(state.receipt) }
  : { external_ref: (state.external_ref || "").trim() || null };
const methodSeg = (state) => `<div class="seg">${METHODS.map(([k, l]) => `<button data-set="method" data-val="${k}" class="${state.method === k ? "on" : ""}">${l}</button>`).join("")}</div>`;
const receiptToast = (rec, prefix) => rec ? `${prefix} · <b>${esc(rec.code)}</b> ${money(rec.total_cents)} · <a href="#" data-print="${rec.id}">imprimir</a>` : prefix;

// ---------- arranque ----------
async function init() {
  S.me = await api("GET", "/me");
  if (S.me.role === "limpieza") { location.href = "/limpieza"; return; }
  $("#logo").innerHTML = keyLogo;
  $("#footLogo").innerHTML = keyLogo;
  hotelMenu($("#hotelMenu"), S.me);
  $("#drawerBack").onclick = closeDrawer;
  const tabs = [["tablero", "Tablero"], ["caja", "Caja"]];
  // sin SUNAT la pestaña queda solo si hay comprobantes antiguos que consultar
  if (S.me.features.sunat || S.me.has_receipts) tabs.push(["comprobantes", "Comprobantes"]);
  tabs.push(["streaming", "Streaming"]);
  if (S.me.role === "admin") tabs.push(["hoy", "Hoy"], ["analisis", "Análisis"], ["usuarios", "Usuarios"], ["registro", "Registro"]);
  $("#tabs").innerHTML = tabs.map(([k, l]) => `<button data-tab="${k}">${l}</button>`).join("");
  $("#tabs").onclick = (e) => { const b = e.target.closest("[data-tab]"); if (b) location.hash = b.dataset.tab; };
  window.addEventListener("hashchange", () => setTab(location.hash.slice(1)));
  document.addEventListener("click", (e) => {
    const p = e.target.closest("[data-print]");
    if (p) { e.preventDefault(); showReceipt(+p.dataset.print, true); }
  });
  S.products = (await api("GET", "/products")).products;
  await refresh();
  setTab(location.hash.slice(1) || "tablero");
  // con la pantalla apagada o en otra pestaña no se consulta el servidor (ahorra datos y batería)
  setInterval(() => !document.hidden && refresh(), 5000);
  document.addEventListener("visibilitychange", () => !document.hidden && refresh());
  setInterval(tick, 1000);
  tick();
}

function setTab(t) {
  const allowed = [...document.querySelectorAll("[data-tab]")].map((b) => b.dataset.tab);
  if (!allowed.includes(t)) t = "tablero";
  S.tab = t;
  document.querySelectorAll("[data-tab]").forEach((b) => b.classList.toggle("on", b.dataset.tab === t));
  document.querySelectorAll("main > section").forEach((s) => (s.hidden = s.id !== "v-" + t));
  closeDrawer();
  ({ tablero: renderBoard, caja: renderCaja, comprobantes: renderReceipts, streaming: renderStreaming, hoy: renderToday, analisis: renderAnalysis, usuarios: renderUsers, registro: renderAudit })[t]();
}

async function refresh() {
  try {
    const [b, inc] = await Promise.all([api("GET", "/board"), api("GET", "/incidents")]);
    S.board = b;
    S.incidents = inc.incidents;
    S.offset = new Date(b.now) - Date.now();
    renderHeader();
    if (S.tab === "tablero") renderBoard();
    if (S.sel) {
      const r = room(S.sel);
      if (r && r.state !== S.form?._state) openRoom(S.sel); // cambió de estado: redibujar
    }
  } catch (e) { console.warn(e); }
}
const room = (id) => S.board?.rooms.find((r) => r.id === id);

function renderHeader() {
  const free = S.board.rooms.filter((r) => r.state === "libre").length;
  const n = $("#neon");
  n.className = "neon" + (free ? "" : " full");
  n.innerHTML = free ? `<b class="mono">${free}</b> ${free === 1 ? "disponible" : "disponibles"}` : "Completo";
  const p = $("#cajaPill");
  p.className = "pill " + (S.board.shift_open ? "open" : "closed");
  p.textContent = S.board.shift_open ? "Caja abierta" : "Caja cerrada";
}

function tick() {
  S.ticks++;
  const d = new Date(now());
  $("#clock").textContent = d.toLocaleDateString("es-PE", { day: "2-digit", month: "short", year: "numeric", timeZone: "America/Lima" }) + " · " +
    d.toLocaleTimeString("es-PE", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false, timeZone: "America/Lima" });
  document.querySelectorAll("[data-due]").forEach((el) => {
    const left = new Date(el.dataset.due) - now();
    el.textContent = countdown(left);
    el.classList.toggle("over", left < 0);
  });
  // la cuenta del check-out cambia con el tiempo extra
  if (S.sel && S.form?._state === "ocupada" && S.ticks % 20 === 0) loadQuote();
}

// ---------- tablero ----------
const ico = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON = {
  door: ico('<path d="M5 20V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v15"/><path d="M2 20h20"/><circle cx="15" cy="12" r="1"/>'),
  bath: ico('<path d="M4 12h16v4a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4v-4z"/><path d="M6 12V6a2 2 0 0 1 2-2h3"/>'),
  palm: ico('<path d="M12 21V10"/><path d="M12 10c-3-4-7-3-8 0"/><path d="M12 10c3-4 7-3 8 0"/><path d="M12 10c-2-5 2-7 5-5"/>'),
  person: ico('<circle cx="12" cy="7" r="3"/><path d="M5 20v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2"/>'),
  eye: ico('<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'),
  clock: ico('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  doc: ico('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>'),
};
const typeIcon = (r) => (r.has_tv ? (r.type_id === 3 ? ICON.palm : r.jacuzzi ? ICON.bath : ICON.door) : ICON.person);

function renderBoard() {
  if (!S.board) return;
  const al = S.board.alerts;
  $("#alerts").innerHTML = al.length
    ? al.map((a) => `<button type="button" class="alert ${a.level}" ${a.room_id ? `data-room="${a.room_id}"` : "disabled"}>${a.level === "alta" ? ICON.eye : ICON.clock}<span>${esc(a.text)}</span></button>`).join("")
    : `<div class="calm">Sin alertas. Todo en orden.</div>`;
  $("#alerts").onclick = (e) => { const a = e.target.closest("[data-room]"); if (a) openRoom(+a.dataset.room); };

  const rooms = S.board.rooms;
  const counts = Object.fromEntries(ORDER.map((s) => [s, rooms.filter((r) => r.state === s).length]));
  $("#legend").innerHTML = `<button type="button" data-f="" class="${S.filter ? "" : "on"}" aria-pressed="${!S.filter}">Todos <b>${rooms.length}</b></button>` +
    ORDER.map((s) => `<button type="button" data-f="${s}" class="${S.filter === s ? "on" : ""}" aria-pressed="${S.filter === s}" style="--c:var(--${s})"><i></i>${LABEL[s]} <b>${counts[s]}</b></button>`).join("");
  $("#legend").onclick = (e) => {
    const b = e.target.closest("[data-f]");
    if (!b) return;
    S.filter = b.dataset.f || null;
    renderBoard();
  };

  $("#rack").innerHTML = rooms.filter((r) => !S.filter || r.state === S.filter).map(fob).join("") ||
    `<div class="calm">Ninguna habitación en este estado.</div>`;
  $("#rack").onclick = (e) => { const f = e.target.closest(".fob"); if (f) openRoom(+f.dataset.id); };

  const inc = S.incidents;
  $("#below").innerHTML = `<h4 class="rail-heading">Reportes abiertos</h4>` + (inc.length
    ? inc.map((i) => `<div class="report-row"><span class="report-icon">${ICON.doc}</span>
        <div class="report-body">${esc(i.number)} · ${kindLabel(i.kind)}${i.note ? " · " + esc(i.note) : ""} · ${esc(i.by)}<div class="report-time">${dayTime(i.created_at)}</div></div>
        <button type="button" class="btn-resolve" data-resolve="${i.id}">Resuelto</button></div>`).join("")
    : `<div class="calm">No hay reportes abiertos.</div>`);
  $("#below").onclick = async (e) => {
    const b = e.target.closest("[data-resolve]");
    if (!b) return;
    try { await api("POST", `/incidents/${b.dataset.resolve}/resolve`); toast("Reporte cerrado"); refresh(); } catch (err) { fail(err); }
  };
  tick();
}
const kindLabel = (k) => ({ dano: "Daño", faltante: "Faltante", objeto: "Objeto olvidado", tv: "TV / streaming", limpieza: "Limpieza", otro: "Otro" }[k] || k);

function fob(r) {
  const s = r.stay;
  const notes = [];
  let bottom = "";
  if (r.state === "ocupada" && s) {
    notes.push(esc(s.tariff || r.name || r.type));
    if (s.charges_cents) notes.push(`Consumo +${money(s.charges_cents)}`);
    bottom = `<span class="countdown" data-due="${s.due_at}" data-start="${s.started_at}"></span>
      <span class="pay-status ${s.pay_mode === "adelantado" ? "paid" : "due"}">${s.pay_mode === "adelantado" ? "Pagado" : "Cobrar al salir"}</span>`;
  } else if (r.state === "por_limpiar") {
    notes.push(`Espera ${minsAgo(r.state_since, S.offset)}'`);
  } else if (r.state === "limpiando" && r.cleaning) {
    notes.push(`${esc(r.cleaning.by)} · ${minsAgo(r.cleaning.started_at, S.offset)}'`);
    bottom = `<span class="countdown small">${minsAgo(r.cleaning.started_at, S.offset)} min</span><span class="pay-status due">En limpieza</span>`;
  } else if (r.state === "bloqueada") {
    notes.push(esc((r.note || "Bloqueada").slice(0, 48)));
  } else {
    notes.push(esc(r.name || r.type));
  }
  if (r.incidents) notes.push(`<span class="alert-note">${r.incidents} ${r.incidents === 1 ? "reporte abierto" : "reportes abiertos"}</span>`);
  const tv = r.has_tv ? `<div class="badges"><span class="badge-stream ${r.streaming}" title="Streaming: ${esc(r.streaming)}">TV</span></div>` : "";
  return `<button type="button" class="fob ${S.sel === r.id ? "sel" : ""}" data-id="${r.id}" data-state="${r.state}" style="--c:var(--${r.state})">
    <div><div class="card-top"><span class="room-id">${typeIcon(r)}${esc(r.number)}</span><span class="status-pill">${LABEL[r.state]}</span></div>
    <div class="card-divider"></div>
    <div class="card-notes">${notes.join("<br>")}</div>${tv}</div>
    <div class="card-bottom">${bottom}</div>
  </button>`;
}

// ---------- cajón de habitación ----------
function closeDrawer() {
  S.sel = null; S.form = null;
  $("#drawer").hidden = true;
  $("#drawerBack").hidden = true;
  document.querySelectorAll(".fob.sel").forEach((f) => f.classList.remove("sel"));
}
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !document.querySelector(".modal-back")) closeDrawer(); });

function openRoom(id) {
  const r = room(id);
  if (!r) return;
  if (S.tab !== "tablero") location.hash = "tablero";
  const same = S.sel === id && S.form?._state === r.state;
  S.sel = id;
  document.querySelectorAll(".fob").forEach((f) => f.classList.toggle("sel", +f.dataset.id === id));
  if (!same) {
    S.form = { _state: r.state, receipt: { kind: "boleta", doc_type: "DNI" }, method: "efectivo" };
    if (r.state === "libre") {
      const ts = S.board.tariffs.filter((t) => t.type_id === r.type_id);
      Object.assign(S.form, { tariff_id: ts[0]?.id, guests: [{ doc_type: "DNI" }], pay_mode: "adelantado" });
    }
    if (r.state === "ocupada") { S.form.quote = null; loadQuote(); }
  }
  drawDrawer();
}

function drawDrawer() {
  const r = room(S.sel);
  if (!r) return closeDrawer();
  const d = $("#drawer");
  d.hidden = false;
  $("#drawerBack").hidden = false;
  const head = `<button class="x" data-act="close" aria-label="Cerrar">×</button>
    <div class="d-head" style="--c:var(--${r.state})"><div class="big">${esc(r.number)}</div>
      <div><span class="chip">${LABEL[r.state]}</span><div class="info">${esc(r.name ? r.name + " · " : "")}${esc(r.type)}${r.jacuzzi ? " · jacuzzi" : ""}${r.has_tv ? ` · streaming ${r.streaming}` : ""}</div></div></div>`;
  const body = { libre: drawerLibre, ocupada: drawerOcupada, por_limpiar: drawerSimple, limpiando: drawerSimple, bloqueada: drawerBloqueada }[r.state](r);
  d.innerHTML = head + body;
  bindInputs(d, S.form);
  d.onclick = onDrawerClick;
  tick();
}

async function onDrawerClick(e) {
  const t = e.target.closest("[data-set],[data-act]");
  if (!t) return;
  const r = room(S.sel);
  if (t.dataset.set) {
    let v = t.dataset.val;
    if (/^\d+$/.test(v)) v = +v;
    setPath(S.form, t.dataset.set, v);
    return drawDrawer();
  }
  const act = t.dataset.act;
  try {
    if (act === "close") closeDrawer();
    if (act === "add-guest") { S.form.guests.push({ doc_type: "DNI" }); drawDrawer(); }
    if (act === "rm-guest") { S.form.guests.splice(+t.dataset.i, 1); drawDrawer(); }
    if (act === "checkin") await doCheckin(r, t);
    if (act === "charge") await doCharge(r, +t.dataset.p);
    if (act === "waive") { S.form.waive = !S.form.waive; drawDrawer(); }
    if (act === "checkout") await doCheckout(r, t);
    if (act === "block") await doBlock(r);
    if (act === "unblock") await doUnblock(r);
  } catch (err) { fail(err); t.disabled = false; }
}

function drawerLibre(r) {
  const f = S.form;
  const ts = S.board.tariffs.filter((t) => t.type_id === r.type_id);
  const t = ts.find((x) => x.id === f.tariff_id) || ts[0];
  const price = t?.price_cents || 0;
  const tiles = ts.map((x) => `<button class="tile ${x.id === f.tariff_id ? "on" : ""}" data-set="tariff_id" data-val="${x.id}">
      <b>${esc(x.name)}</b><span class="mono">${money(x.price_cents)}</span><br><small>${x.kind === "pernocte" ? "hasta 08:00" : `+${money(x.extra_price_cents)} c/${x.extra_block_min}'`}</small></button>`).join("");
  const guests = f.guests.map((g, i) => `<div class="guest">
      <label class="field"><span>Nombre completo ${i ? "(acompañante)" : ""}</span><input data-k="guests.${i}.name" value="${val(f, `guests.${i}.name`)}" autocomplete="off"></label>
      <div class="row3"><label class="field"><span>Doc.</span><select data-k="guests.${i}.doc_type">${docTypes.map((d) => `<option ${g.doc_type === d ? "selected" : ""}>${d}</option>`).join("")}</select></label>
        <label class="field"><span>Número</span><input data-k="guests.${i}.doc" data-dni="guests.${i}" value="${val(f, `guests.${i}.doc`)}" autocomplete="off"></label>
        <label class="field"><span>Nacimiento</span><input type="date" data-k="guests.${i}.birthdate" value="${val(f, `guests.${i}.birthdate`)}"></label></div>
      ${i ? `<button class="btn ghost" data-act="rm-guest" data-i="${i}" style="padding:2px 0;font-size:13px">Quitar</button>` : ""}</div>`).join("");
  const pay = `<div class="seg"><button data-set="pay_mode" data-val="adelantado" class="${f.pay_mode === "adelantado" ? "on" : ""}">Cobrar ahora</button>
      <button data-set="pay_mode" data-val="al_salir" class="${f.pay_mode === "al_salir" ? "on" : ""}">Al salir</button></div>`;
  const noShift = f.pay_mode === "adelantado" && !S.board.shift_open;
  return `<div class="d-sec"><label>Tarifa</label><div class="tiles">${tiles}</div></div>
    <div class="d-sec"><label>Registro de huéspedes</label>${guests}
      ${f.guests.length < 3 ? `<button class="btn" data-act="add-guest" style="font-size:13px;padding:6px 10px">+ acompañante</button>` : ""}
      <p class="muted">Con DNI, el nombre se completa solo desde RENIEC. Datos cifrados. Menores de edad: el sistema no permite el ingreso.</p></div>
    <div class="d-sec"><label>Pago</label>${pay}${f.pay_mode === "adelantado" ? `<div style="margin-top:8px">${methodSeg(f)}</div>` : ""}</div>
    ${f.pay_mode === "adelantado" ? receiptBlock(f, price) : ""}
    ${noShift ? `<div class="note-box bad">Caja cerrada: ábrela en Caja o elige “Al salir”.</div>` : ""}
    <button class="cta" data-act="checkin" ${noShift ? "disabled" : ""}><span>Entregar llave</span><span class="amt">${f.pay_mode === "adelantado" ? money(price) : "al salir"}</span></button>
    <p style="margin-top:20px"><button class="btn ghost" data-act="block" style="padding:0;font-size:13px;text-decoration:underline">Bloquear por mantenimiento</button></p>`;
}

async function doCheckin(r, btn) {
  const f = S.form;
  const guests = f.guests
    .filter((g, i) => i === 0 || g.name || g.doc)
    .map((g) => ({ name: (g.name || "").trim(), doc_type: g.doc_type || "DNI", doc: (g.doc || "").trim(), birthdate: g.birthdate || "" }));
  btn.disabled = true;
  const res = await api("POST", `/rooms/${r.id}/checkin`, {
    tariff_id: f.tariff_id, guests, pay_mode: f.pay_mode,
    method: f.pay_mode === "adelantado" ? f.method : null,
    ...billing(f),
  });
  toast(receiptToast(res.receipt?.code ? res.receipt : null, `Llave ${esc(r.number)} entregada · vence ${hhmm(res.due_at)}`), false, 7000);
  closeDrawer();
  refresh();
}

async function loadQuote() {
  const id = S.sel;
  try {
    const q = await api("GET", `/rooms/${id}/quote`);
    if (S.sel === id && S.form?._state === "ocupada") { S.form.quote = q; drawDrawer(); }
  } catch (e) { /* turno cerrado entre tanto */ }
}

function drawerOcupada(r) {
  const f = S.form, s = r.stay, q = f.quote;
  const prods = S.products.filter((p) => p.active && !p.amenity);
  const prodTiles = prods.map((p) => `<button class="tile mini" data-act="charge" data-p="${p.id}" ${p.stock !== null && p.stock <= 0 ? "disabled" : ""}>
      <b>${esc(p.name)}</b><span class="mono">+${money(p.price_cents)}</span></button>`).join("");
  let account = `<p class="muted">Calculando la cuenta…</p>`;
  let total = 0;
  if (q) {
    const extraLine = q.extra_cents ? q.lines.find((l) => l.desc.startsWith("Tiempo adicional")) : null;
    const lines = q.lines.filter((l) => !(f.waive && l === extraLine));
    total = lines.reduce((a, l) => a + l.total_cents, 0);
    account = `<table class="lines"><tbody>
        ${q.pay_mode === "adelantado" ? `<tr><td>Alojamiento ${esc(q.tariff)} (pagado)</td><td>${money(q.base_cents)}</td></tr>` : ""}
        ${lines.map((l) => `<tr><td>${l.qty > 1 ? l.qty + " × " : ""}${esc(l.desc)}</td><td>${money(l.total_cents)}</td></tr>`).join("")}
        ${f.waive && extraLine ? `<tr><td><s>${esc(extraLine.desc)}</s> condonado</td><td><s>${money(extraLine.total_cents)}</s></td></tr>` : ""}
        <tr class="total"><td>Por cobrar</td><td>${money(total)}</td></tr></tbody></table>
      ${q.minutes_over > 0 ? `<div class="note-box ${q.extra_cents ? "bad" : ""}">${q.minutes_over} min pasado el horario${q.extra_cents ? ` · ${q.extra_blocks} bloque(s) de tiempo adicional` : ` · dentro de la tolerancia (${q.tolerance_min} min)`}.
        ${q.extra_cents ? `<br><label style="display:flex;gap:6px;align-items:center;margin-top:6px"><input type="checkbox" data-act="waive" ${f.waive ? "checked" : ""} style="width:auto"> Condonar tiempo extra (contraseña de administrador)</label>` : ""}</div>` : ""}`;
  }
  const noShift = total > 0 && !S.board.shift_open;
  return `<div class="d-sec"><div class="big-timer" data-due="${s.due_at}" data-start="${s.started_at}"></div>
      <p class="muted">Entró ${hhmm(s.started_at)} · vence ${hhmm(s.due_at)} · ${esc(s.tariff)} · ${s.pay_mode === "adelantado" ? "pagado al entrar" : "paga al salir"}</p></div>
    <div class="d-sec"><label>Cuenta</label>${account}</div>
    ${total > 0 ? `<div class="d-sec"><label>Pago</label>${methodSeg(f)}</div>${receiptBlock(f, total)}` : ""}
    ${noShift ? `<div class="note-box bad">Caja cerrada: ábrela en Caja para cobrar.</div>` : ""}
    <button class="cta" data-act="checkout" ${!q || noShift ? "disabled" : ""}><span>Recibir llave</span><span class="amt">${total > 0 ? "cobrar " + money(total) : "sin saldo"}</span></button>
    <div class="d-sec" style="margin-top:26px;border-top:2px dashed var(--line);padding-top:14px"><label>Cargar consumo a la habitación</label><div class="tiles minis">${prodTiles}</div></div>`;
}

async function doCharge(r, pid) {
  await api("POST", `/rooms/${r.id}/charge`, { product_id: pid, qty: 1 });
  const p = S.products.find((x) => x.id === pid);
  if (p && p.stock !== null) p.stock--;
  toast(`${esc(p?.name)} cargado a la ${esc(r.number)}`);
  loadQuote();
}

async function doCheckout(r, btn) {
  const f = S.form;
  let pin = null;
  if (f.waive) { pin = await askAdminPin("Condonar tiempo extra"); if (!pin) return; }
  btn.disabled = true;
  const res = await api("POST", `/rooms/${r.id}/checkout`, { method: f.method, ...billing(f), waive: !!f.waive, waive_pin: pin });
  toast(receiptToast(res.receipt?.code ? res.receipt : null, `Llave ${esc(r.number)} recibida · pasa a limpieza`), false, 7000);
  closeDrawer();
  refresh();
}

function drawerSimple(r) {
  if (r.state === "limpiando") {
    const c = r.cleaning || {};
    return `<div class="d-sec"><p style="font-size:18px">${esc(c.by || "Personal")} está limpiando desde hace <b>${minsAgo(c.started_at, S.offset)} min</b>.</p>
      ${c.orphan ? `<div class="note-box bad">Esta habitación figuraba libre y se encontró usada: posible turno no registrado.</div>` : ""}
      <p class="muted">Vuelve a la venta cuando cierre la checklist en su celular.</p></div>`;
  }
  return `<div class="d-sec"><p style="font-size:18px">Esperando limpieza desde hace <b>${minsAgo(r.state_since, S.offset)} min</b>.</p>
    <p class="muted">Aparece en la cola del personal de limpieza.</p></div>
    <button class="btn" data-act="block">Bloquear por mantenimiento</button>`;
}

function drawerBloqueada(r) {
  const inc = S.incidents.filter((i) => i.room_id === r.id);
  return `<div class="d-sec"><div class="note-box bad">${esc(r.note || "Bloqueada")}</div>
      ${inc.length ? `<table class="lines"><tbody>${inc.map((i) => `<tr><td>${kindLabel(i.kind)}: ${esc(i.note)}<br><span class="muted">${esc(i.by)} · ${dayTime(i.created_at)}</span></td><td></td></tr>`).join("")}</tbody></table>` : ""}</div>
    <button class="cta" data-act="unblock"><span>Desbloquear</span><span class="amt">${S.me.role === "admin" ? "" : "con admin"}</span></button>
    <p class="muted">Al desbloquear, la habitación pasa a limpieza antes de volver a la venta.</p>`;
}

async function doBlock(r) {
  const m = modal(`<h3>Bloquear ${esc(r.number)}</h3><label class="field"><span>Motivo</span><input id="bn" placeholder="Ej.: fuga en la ducha"></label>
    <div class="actions"><button class="btn ghost" data-close>Cancelar</button><button class="btn dark" id="bok">Bloquear</button></div>`);
  $("#bok", m.el).onclick = async () => {
    try { await api("POST", `/rooms/${r.id}/block`, { note: $("#bn", m.el).value }); m.close(); toast(`${esc(r.number)} bloqueada`); await refresh(); openRoom(r.id); } catch (e) { fail(e); }
  };
}
async function doUnblock(r) {
  let pin = null;
  if (S.me.role !== "admin") { pin = await askAdminPin(`Desbloquear ${r.number}`); if (!pin) return; }
  await api("POST", `/rooms/${r.id}/unblock`, { pin });
  toast(`${esc(r.number)} desbloqueada · pasa a limpieza`);
  closeDrawer(); refresh();
}

// ---------- caja / POS ----------
const POS = { cart: new Map(), method: "efectivo", receipt: { kind: "boleta", doc_type: "DNI" } };

async function renderCaja() {
  const el = $("#v-caja");
  const [cash, prods] = await Promise.all([api("GET", "/cash"), api("GET", "/products")]);
  S.products = prods.products;
  const sale = S.products.filter((p) => p.active && !p.amenity);
  const cats = [...new Set(sale.map((p) => p.category))];
  const total = [...POS.cart].reduce((a, [id, q]) => a + q * (S.products.find((p) => p.id === id)?.price_cents || 0), 0);
  const cartHtml = POS.cart.size
    ? [...POS.cart].map(([id, q]) => { const p = S.products.find((x) => x.id === id); return `<div class="cart-line"><span>${esc(p.name)}</span>
        <span class="qty"><button data-q="${id}" data-d="-1">−</button><b class="mono">${q}</b><button data-q="${id}" data-d="1">+</button></span><span class="mono">${money(q * p.price_cents)}</span></div>`; }).join("")
    : `<p class="muted">Toca un producto para agregarlo.</p>`;

  let shift;
  if (!cash.open) {
    shift = `<div class="panel paper"><span class="lbl">Caja cerrada</span><p class="muted">Abre la caja con el fondo en efectivo para empezar a cobrar.</p>
      <div class="row"><label class="field"><span>Fondo inicial (S/)</span><input id="fondo" class="inp mono" inputmode="decimal" value="100.00"></label>
      <div style="align-self:end;margin-bottom:8px"><button class="btn dark wide" id="openCash">Abrir caja</button></div></div></div>`;
  } else {
    const adminTotals = cash.by_method ? `<table class="lines" style="margin-top:8px"><tbody>
        <tr><td>Fondo inicial</td><td>${money(cash.opening_cents)}</td></tr>
        ${METHODS.map(([k, l]) => `<tr><td>${l} (${cash.by_method[k].count})</td><td>${money(cash.by_method[k].cents)}</td></tr>`).join("")}
        <tr class="total"><td>Efectivo esperado</td><td>${money(cash.expected_cash_cents)}</td></tr></tbody></table>` : "";
    shift = `<div class="panel paper"><span class="lbl">Turno de caja</span>
      <p class="muted">Abierta por ${esc(cash.opened_by)} · ${dayTime(cash.opened_at)} · ${cash.transactions} cobros</p>${adminTotals}
      <div class="row" style="margin-top:12px"><label class="field"><span>Efectivo contado al cerrar (S/)</span><input id="contado" class="inp mono" inputmode="decimal" placeholder="0.00"></label>
      <div style="align-self:end;margin-bottom:8px"><button class="btn wide" id="closeCash">Cerrar caja</button></div></div>
      ${S.me.role !== "admin" ? `<p class="muted">Cierre ciego: cuenta el efectivo sin ver lo esperado. La diferencia la revisa el administrador.</p>` : ""}</div>`;
  }

  const stock = S.me.role === "admin" ? `<h4 class="sub">Stock</h4><div class="panel"><table class="tbl"><thead><tr><th>Producto</th><th class="r">Precio</th><th class="r">Stock</th><th class="r">Mínimo</th><th></th></tr></thead><tbody>
      ${S.products.filter((p) => p.stock !== null).map((p) => `<tr><td>${esc(p.name)}${p.amenity ? ' <span class="dark-muted">· insumo</span>' : ""}</td><td class="r mono">${money(p.price_cents)}</td>
        <td class="r mono" style="${p.stock <= p.min_stock ? "color:var(--bad)" : ""}">${p.stock}</td><td class="r mono">${p.min_stock}</td>
        <td class="r"><button class="dbtn" data-stock="${p.id}">Ajustar</button></td></tr>`).join("")}</tbody></table></div>` : "";

  el.innerHTML = `<h2 class="sec">Caja</h2><div class="grid2">
    <div>${cats.map((c) => `<div class="cat">${esc(c)}</div><div class="pos">${sale.filter((p) => p.category === c).map((p) => `
        <button class="prod ${p.stock !== null && p.stock <= p.min_stock ? "low" : ""}" data-add="${p.id}" ${p.stock !== null && p.stock <= 0 ? "disabled" : ""}>
          <b>${esc(p.name)}</b><span class="mono">${money(p.price_cents)}</span><small>${p.stock === null ? "servicio" : `stock ${p.stock}`}</small></button>`).join("")}</div>`).join("")}
      ${stock}</div>
    <div style="display:grid;gap:14px">
      <div class="panel paper" id="cartPanel"><span class="lbl">Venta directa</span>${cartHtml}
        ${POS.cart.size ? `<div class="d-sec"><label>Pago</label>${methodSeg(POS)}</div>${receiptBlock(POS, total)}
        <button class="cta" id="sell" ${cash.open ? "" : "disabled"}><span>Cobrar</span><span class="amt">${money(total)}</span></button>` : ""}</div>
      ${shift}</div></div>`;

  const cp = $("#cartPanel", el);
  bindInputs(cp, POS);
  el.onclick = async (e) => {
    const a = e.target.closest("[data-add]"), q = e.target.closest("[data-q]"), st = e.target.closest("[data-set]"), sk = e.target.closest("[data-stock]");
    if (a) { const id = +a.dataset.add; POS.cart.set(id, (POS.cart.get(id) || 0) + 1); return renderCaja(); }
    if (q) { const id = +q.dataset.q, n = (POS.cart.get(id) || 0) + +q.dataset.d; n > 0 ? POS.cart.set(id, n) : POS.cart.delete(id); return renderCaja(); }
    if (st) { setPath(POS, st.dataset.set, st.dataset.val); return renderCaja(); }
    if (sk) return adjustStock(+sk.dataset.stock);
    try {
      if (e.target.id === "sell") {
        e.target.disabled = true;
        const res = await api("POST", "/sales/direct", { items: [...POS.cart].map(([product_id, qty]) => ({ product_id, qty })), method: POS.method, ...billing(POS) });
        POS.cart.clear(); POS.receipt = { kind: "boleta", doc_type: "DNI" };
        toast(receiptToast(res.receipt, "Venta cobrada"), false, 7000);
        renderCaja();
      }
      if (e.target.id === "openCash") { await api("POST", "/cash/open", { opening_cents: toCents($("#fondo").value) }); toast("Caja abierta"); refresh(); renderCaja(); }
      if (e.target.id === "closeCash") {
        const v = $("#contado").value;
        if (v === "") return toast("Escribe el efectivo contado", true);
        const res = await api("POST", "/cash/close", { counted_cents: toCents(v) });
        toast(res.difference_cents !== undefined ? `Caja cerrada · diferencia ${money(res.difference_cents)}` : "Caja cerrada. El administrador revisará el cuadre.");
        refresh(); renderCaja();
      }
    } catch (err) { fail(err); e.target.disabled = false; }
  };
}

function adjustStock(id) {
  const p = S.products.find((x) => x.id === id);
  const m = modal(`<h3>${esc(p.name)}</h3><p class="muted">Stock actual: ${p.stock}. Usa números negativos para mermas.</p>
    <div class="row"><label class="field"><span>Cantidad (+/−)</span><input id="sd" class="mono" inputmode="numeric" placeholder="+24"></label>
    <label class="field"><span>Motivo</span><input id="sr" placeholder="Compra a proveedor"></label></div>
    <div class="actions"><button class="btn ghost" data-close>Cancelar</button><button class="btn dark" id="sok">Guardar</button></div>`);
  $("#sok", m.el).onclick = async () => {
    try { await api("POST", `/products/${id}/stock`, { delta: parseInt($("#sd", m.el).value, 10) || 0, reason: $("#sr", m.el).value }); m.close(); toast("Stock actualizado"); renderCaja(); } catch (e) { fail(e); }
  };
}

// ---------- comprobantes ----------
async function renderReceipts() {
  const el = $("#v-comprobantes");
  const d = await api("GET", "/receipts?limit=200");
  const h = d.health;
  const kindL = { boleta: "Boleta", factura: "Factura", nota_credito: "Nota de crédito" };
  el.innerHTML = `<h2 class="sec">Comprobantes · SUNAT</h2>
    <div class="kpis">
      <div class="kpi"><span>Envío al PSE</span><b style="color:${h.pse_online ? "var(--ok)" : "var(--warn)"}">${h.pse_online ? "EN LÍNEA" : "EN PAUSA"}</b>
        ${S.me.role === "admin" && S.me.features.sunat ? `<button class="dbtn" id="psetoggle" style="margin-top:6px">${h.pse_online ? "Simular corte" : "Reanudar envío"}</button>` : `<small>Cola automática cada 4 s</small>`}</div>
      <div class="kpi ${h.pendiente ? "bad" : ""}"><span>Pendientes</span><b>${h.pendiente}</b><small>${h.oldest_pending ? "desde " + dayTime(h.oldest_pending) : "nada en cola"}</small></div>
      <div class="kpi"><span>Aceptados</span><b>${h.aceptado}</b><small>con CDR</small></div>
      <div class="kpi ${h.rechazado ? "bad" : ""}"><span>Rechazados</span><b>${h.rechazado}</b><small>revisar y corregir</small></div>
      <div class="kpi ${h.at_risk ? "bad" : ""}"><span>En riesgo de plazo</span><b>${h.at_risk}</b><small>boletas ${h.plazo_boleta_dias} d · facturas ${h.plazo_factura_dias} d</small></div>
    </div>
    <div class="panel" style="margin-top:16px;overflow-x:auto"><table class="tbl"><thead><tr><th>Número</th><th>Tipo</th><th>Fecha</th><th>Cliente</th><th class="r">IGV</th><th class="r">Total</th><th>Estado</th><th></th></tr></thead><tbody>
      ${d.receipts.map((r) => `<tr><td class="mono">${esc(r.code)}</td><td>${kindL[r.kind]}</td><td>${dayTime(r.created_at)}</td>
        <td>${esc(r.customer_name || r.customer_doc || "Cliente varios")}</td><td class="r mono">${money(r.igv_cents)}</td><td class="r mono">${money(r.total_cents)}</td>
        <td><span class="st-chip ${r.voided ? "anulado" : r.status}">${r.voided ? "anulado" : r.status}</span>${r.at_risk ? ' <span class="st-chip rechazado">plazo</span>' : ""}</td>
        <td class="r" style="white-space:nowrap"><button class="dbtn" data-view="${r.id}">Ver</button> ${S.me.features.sunat && r.kind !== "nota_credito" && !r.voided ? `<button class="dbtn warn" data-void="${r.id}">Anular</button>` : ""}</td></tr>`).join("")}
    </tbody></table></div>`;
  el.onclick = async (e) => {
    const v = e.target.closest("[data-view]"), x = e.target.closest("[data-void]");
    try {
      if (v) showReceipt(+v.dataset.view);
      if (x) voidReceipt(+x.dataset.void);
      if (e.target.id === "psetoggle") { await api("POST", "/settings/pse", { online: !h.pse_online }); renderReceipts(); }
    } catch (err) { fail(err); }
  };
}

function ticketHtml(d) {
  const r = d.receipt, em = d.emitter;
  const title = { boleta: "BOLETA DE VENTA ELECTRÓNICA", factura: "FACTURA ELECTRÓNICA", nota_credito: "NOTA DE CRÉDITO ELECTRÓNICA" }[r.kind];
  return `<div class="ticket"><h6>${esc(em.razon_social)}</h6><div class="c">${esc(em.nombre_comercial || "")}<br>RUC ${esc(em.ruc)}</div><hr>
    <div class="c"><b>${title}</b><br>${esc(r.code)}</div><hr>
    Fecha: ${dayTime(r.created_at)}<br>${r.customer_doc ? `${esc(r.customer_doc_type)}: ${esc(r.customer_doc)}<br>` : ""}${r.customer_name ? `Cliente: ${esc(r.customer_name)}<br>` : ""}
    ${r.reason ? `Motivo: ${esc(r.reason)}<br>` : ""}<hr>
    <table>${r.lines.map((l) => `<tr><td>${l.qty} ${esc(l.desc)}</td><td>${money(l.total_cents)}</td></tr>`).join("")}</table><hr>
    <table><tr><td>Op. gravada</td><td>${money(r.taxable_cents)}</td></tr>${r.exonerated_cents ? `<tr><td>Op. exonerada</td><td>${money(r.exonerated_cents)}</td></tr>` : ""}
    <tr><td>IGV 18%</td><td>${money(r.igv_cents)}</td></tr><tr><td><b>TOTAL</b></td><td><b>${money(r.total_cents)}</b></td></tr></table><hr>
    <div class="c">Estado SUNAT: ${esc(r.status)}${r.provider_ref ? `<br>${esc(r.provider_ref)}` : ""}<br>Representación impresa del comprobante electrónico</div></div>`;
}

async function showReceipt(id, print = false) {
  try {
    const d = await api("GET", `/receipts/${id}`);
    const html = ticketHtml(d);
    if (print) { $("#printArea").innerHTML = html; window.print(); return; }
    const m = modal(`<div style="display:grid;place-items:center;background:#fff;padding:12px;border-radius:8px">${html}</div>
      <div class="actions"><button class="btn ghost" data-close>Cerrar</button><button class="btn dark" id="pr">Imprimir</button></div>`);
    $("#pr", m.el).onclick = () => { $("#printArea").innerHTML = html; window.print(); };
  } catch (e) { fail(e); }
}

function voidReceipt(id) {
  const m = modal(`<h3>Anular comprobante</h3><p>Se emitirá una nota de crédito por el total. Queda en el registro.</p>
    <label class="field"><span>Motivo</span><input id="vr" placeholder="Ej.: error en el RUC"></label>
    <label class="field"><span>Contraseña de administrador</span><input id="vp" type="password" autocomplete="off"></label>
    <div class="actions"><button class="btn ghost" data-close>Cancelar</button><button class="btn dark" id="vok">Emitir nota de crédito</button></div>`);
  $("#vok", m.el).onclick = async () => {
    try {
      const r = await api("POST", `/receipts/${id}/void`, { reason: $("#vr", m.el).value, pin: $("#vp", m.el).value });
      m.close(); toast(`Nota de crédito ${esc(r.nota_credito.code)} emitida`); renderReceipts();
    } catch (e) { fail(e); }
  };
}

// ---------- streaming ----------
async function renderStreaming() {
  const el = $("#v-streaming");
  const d = await api("GET", "/streaming");
  const admin = S.me.role === "admin";
  const statusL = { activa: "al día", por_vencer: "por vencer", vencida: "vencida", bloqueada: "bloqueada" };
  el.innerHTML = `<h2 class="sec">Streaming</h2>
    <div class="grid2"><div>
      <div class="panel"><h4 class="sub" style="margin-top:0">Habitaciones con TV</h4><div class="minirack">${d.rooms.map((r) => `<div class="minifob ${r.coverage}" title="${r.coverage}">${esc(r.number)}</div>`).join("")}</div>
        <p class="dark-muted" style="margin-top:12px">Verde: cuenta al día · Amarillo: por vencer o TV reportada · Rojo: vencida, bloqueada o sin cuenta.</p></div>
      <h4 class="sub">Cuentas</h4>
      ${d.accounts.map((a) => {
        const pct = Math.max(4, Math.min(100, (a.days_left / 30) * 100));
        const color = { activa: "var(--libre)", por_vencer: "var(--por_limpiar)" }[a.status] || "var(--bad)";
        return `<div class="acct"><div><h5>${esc(a.service)}</h5><div class="dark-muted">${esc(a.login)} · ${esc(a.plan || "")} · ${a.rooms.length}/${a.screens} pantallas${a.over_screens ? ' · <span style="color:var(--bad)">más TVs que pantallas</span>' : ""}</div></div>
          <div style="text-align:right"><span class="st-chip ${a.status}">${statusL[a.status]}</span><div class="mono" style="margin-top:4px">${money(a.monthly_cents)}/mes</div></div>
          <div class="life"><i style="width:${a.days_left < 0 ? 100 : pct}%;background:${color}"></i></div>
          <div class="chips">${a.rooms.map((r) => `<span>${esc(r.number)}</span>`).join("") || '<span>sin habitaciones</span>'}</div>
          <div style="text-align:right;white-space:nowrap" class="dark-muted">${a.days_left < 0 ? `venció hace ${-a.days_left} d` : `renueva en ${a.days_left} d`} · ${a.renews_on}
            ${admin ? ` <button class="dbtn" data-edit="${a.id}">Editar</button>${a.has_secret ? ` <button class="dbtn" data-secret="${a.id}">Ver clave</button>` : ""}` : ""}</div></div>`;
      }).join("")}
      ${admin ? `<button class="dbtn go" id="newAcct">+ Nueva cuenta</button>` : ""}
    </div>
    <div class="panel paper"><span class="lbl">Costo</span><table class="lines"><tbody>
      <tr><td>Total mensual</td><td>${money(d.monthly_total_cents)}</td></tr><tr><td>Por habitación con TV</td><td>${money(d.per_room_cents)}</td></tr></tbody></table>
      <div class="note-box">Las cuentas personales de Netflix son para uso personal y no comercial. Con la modalidad “huésped”, el cliente entra con su cuenta y limpieza cierra la sesión al salir.</div></div></div>`;
  el.onclick = async (e) => {
    const ed = e.target.closest("[data-edit]"), sc = e.target.closest("[data-secret]");
    try {
      if (ed) editAccount(d, d.accounts.find((a) => a.id === +ed.dataset.edit));
      if (e.target.id === "newAcct") editAccount(d, null);
      if (sc) { const r = await api("GET", `/streaming/${sc.dataset.secret}/secret`); modal(`<h3>Clave</h3><p class="mono" style="font-size:22px">${esc(r.secret)}</p><p class="muted">Consulta registrada en auditoría.</p><div class="actions"><button class="btn dark" data-close>Listo</button></div>`); }
    } catch (err) { fail(err); }
  };
}

function editAccount(d, a) {
  const sel = new Set((a?.rooms || []).map((r) => r.id));
  const m = modal(`<h3>${a ? "Editar cuenta" : "Nueva cuenta"}</h3>
    <div class="row"><label class="field"><span>Servicio</span><input id="a_s" value="${esc(a?.service || "Netflix")}"></label><label class="field"><span>Usuario / correo</span><input id="a_l" value="${esc(a?.login || "")}"></label></div>
    <div class="row"><label class="field"><span>Clave ${a?.has_secret ? "(vacío = no cambiar)" : ""}</span><input id="a_p" type="password" autocomplete="new-password"></label><label class="field"><span>Plan</span><input id="a_pl" value="${esc(a?.plan || "")}"></label></div>
    <div class="row"><label class="field"><span>Pantallas</span><input id="a_sc" inputmode="numeric" value="${a?.screens || 4}"></label><label class="field"><span>Renueva el</span><input id="a_r" type="date" value="${esc(a?.renews_on || "")}"></label></div>
    <div class="row"><label class="field"><span>Costo mensual (S/)</span><input id="a_c" inputmode="decimal" value="${a ? (a.monthly_cents / 100).toFixed(2) : ""}"></label>
      <label class="field"><span>Estado</span><select id="a_b"><option value="0">Funciona</option><option value="1" ${a?.blocked ? "selected" : ""}>Bloqueada / clave cambiada</option></select></label></div>
    <span class="lbl">Habitaciones</span><div class="tiles" id="a_rooms">${d.rooms.map((r) => `<button class="tile ${sel.has(r.id) ? "on" : ""}" data-r="${r.id}"><b>${esc(r.number)}</b></button>`).join("")}</div>
    <div class="actions"><button class="btn ghost" data-close>Cancelar</button><button class="btn dark" id="a_ok">Guardar</button></div>`);
  $("#a_rooms", m.el).onclick = (e) => { const b = e.target.closest("[data-r]"); if (!b) return; const id = +b.dataset.r; sel.has(id) ? sel.delete(id) : sel.add(id); b.classList.toggle("on"); };
  $("#a_ok", m.el).onclick = async () => {
    try {
      await api("POST", "/streaming", {
        id: a?.id ?? null, service: $("#a_s", m.el).value, login: $("#a_l", m.el).value, secret: $("#a_p", m.el).value || null, plan: $("#a_pl", m.el).value || null,
        screens: parseInt($("#a_sc", m.el).value, 10) || 1, renews_on: $("#a_r", m.el).value, monthly_cents: toCents($("#a_c", m.el).value || "0"),
        blocked: $("#a_b", m.el).value === "1", rooms: [...sel],
      });
      m.close(); toast("Cuenta guardada"); renderStreaming(); refresh();
    } catch (e) { fail(e); }
  };
}

// ---------- hoy (dueño) ----------
async function renderToday() {
  const el = $("#v-hoy");
  const r = await api("GET", "/report/today");
  const maxH = Math.max(1, ...r.hours);
  const maxR = Math.max(1, ...r.per_room.map((x) => x.stays));
  const bm = r.by_method;
  el.innerHTML = `<h2 class="sec">Hoy · ${esc(r.date)}</h2>
    <div class="kpis">
      <div class="kpi"><span>Ingresos</span><b>${money(r.income_cents)}</b><small>${METHODS.filter(([k]) => bm[k]).map(([k, l]) => `${l} ${money(bm[k].cents)}`).join(" · ") || "sin cobros"}</small></div>
      <div class="kpi"><span>Turnos</span><b>${r.stays}</b><small>rotación ${r.rotation} por habitación</small></div>
      <div class="kpi"><span>Ticket medio</span><b>${money(r.avg_ticket_cents)}</b><small>productos ${money(r.products_cents)}</small></div>
      <div class="kpi"><span>Limpieza promedio</span><b>${r.avg_clean_min ?? "–"}<small style="font-size:16px"> min</small></b><small>${r.cleanings} limpiezas</small></div>
      <div class="kpi ${r.orphan_cleanings ? "bad" : ""}"><span>Limpiezas sin turno</span><b>${r.orphan_cleanings}</b><small>posibles turnos no registrados</small></div>
      <div class="kpi ${r.waived_cents ? "bad" : ""}"><span>Tiempo extra condonado</span><b>${money(r.waived_cents)}</b><small>cobrado ${money(r.extra_cents)}</small></div>
      <div class="kpi ${r.voids ? "bad" : ""}"><span>Anulaciones</span><b>${r.voids}</b><small>notas de crédito</small></div>
      <div class="kpi"><span>Menores bloqueados</span><b>${r.minors_blocked}</b><small>en el check-in</small></div>
    </div>
    <div class="grid2" style="margin-top:16px">
      <div class="panel"><h4 class="sub" style="margin-top:0">Turnos por hora</h4><div class="bars">${r.hours.map((h) => `<div class="${h ? "" : "zero"}" style="height:${(h / maxH) * 100}%" title="${h}"></div>`).join("")}</div>
        <div class="bars-x">${r.hours.map((_, i) => `<span>${i % 3 === 0 ? i : ""}</span>`).join("")}</div></div>
      <div class="panel"><h4 class="sub" style="margin-top:0">Turnos por habitación</h4>${r.per_room.map((x) => `<div class="hbar"><span class="mono">${esc(x.number)}</span><i style="width:${(x.stays / maxR) * 100}%;${x.stays ? "" : "background:var(--line)"}"></i><span class="mono">${x.stays}</span></div>`).join("")}</div>
    </div>
    <div class="grid3" style="margin-top:16px">
      <div class="panel"><h4 class="sub" style="margin-top:0">Limpieza</h4><table class="tbl"><thead><tr><th>Persona</th><th class="r">Hab.</th><th class="r">Prom.</th><th class="r">Saltados</th></tr></thead><tbody>
        ${r.cleaners.map((c) => `<tr><td>${esc(c.name)}</td><td class="r mono">${c.count}</td><td class="r mono">${c.avg_min ?? "–"}'</td><td class="r mono" style="${c.skipped ? "color:var(--bad)" : ""}">${c.skipped}</td></tr>`).join("") || `<tr><td colspan="4" class="dark-muted">Sin limpiezas cerradas</td></tr>`}</tbody></table></div>
      <div class="panel"><h4 class="sub" style="margin-top:0">Cierres de caja</h4><table class="tbl"><thead><tr><th>Cerró</th><th class="r">Esperado</th><th class="r">Diferencia</th></tr></thead><tbody>
        ${r.shifts.map((s) => `<tr><td>${esc(s.by)} · ${dayTime(s.closed_at)}</td><td class="r mono">${money(s.expected_cents)}</td><td class="r mono" style="${s.difference_cents ? "color:var(--bad)" : "color:var(--ok)"}">${money(s.difference_cents)}</td></tr>`).join("") || `<tr><td colspan="3" class="dark-muted">Ningún cierre hoy</td></tr>`}</tbody></table></div>
      <div class="panel"><h4 class="sub" style="margin-top:0">Más vendidos</h4><table class="tbl"><tbody>
        ${r.top_products.map((p) => `<tr><td>${esc(p.name)}</td><td class="r mono">${p.qty}</td><td class="r mono">${money(p.cents)}</td></tr>`).join("") || `<tr><td class="dark-muted">Sin ventas</td></tr>`}</tbody></table></div>
    </div>`;
}

// ---------- análisis (módulo aparte: solo se descarga cuando un administrador abre la pestaña) ----------
function renderAnalysis() {
  import("/static/analisis.js").then((m) => m.render($("#v-analisis"))).catch(fail);
}

// ---------- usuarios ----------
const ROLES = [["recepcion", "Recepción"], ["limpieza", "Limpieza"], ["admin", "Administración"]];
const roleName = (r) => (ROLES.find(([k]) => k === r) || [r, r])[1];

async function renderUsers() {
  const el = $("#v-usuarios");
  const d = await api("GET", "/users");
  el.innerHTML = `<h2 class="sec">Usuarios</h2>
    <p class="dark-muted">Cada persona entra con su usuario y su contraseña. Limpieza solo ve la app de limpieza.</p>
    <div class="panel" style="overflow-x:auto"><table class="tbl"><thead><tr><th>Nombre</th><th>Usuario</th><th>Rol</th><th>Estado</th><th></th></tr></thead><tbody>
    ${d.users.map((u) => `<tr style="${u.active ? "" : "opacity:.55"}"><td>${esc(u.name)}</td><td class="mono">${esc(u.username)}</td><td>${esc(roleName(u.role))}</td>
      <td>${u.active ? "Activo" : "Sin acceso"}</td><td class="r"><button class="dbtn" data-user="${u.id}">Editar</button></td></tr>`).join("")}</tbody></table></div>
    <button class="dbtn go" id="newUser" style="margin-top:12px">+ Nuevo usuario</button>`;
  el.onclick = (e) => {
    const b = e.target.closest("[data-user]");
    if (b) editUser(d.users.find((u) => u.id === +b.dataset.user));
    if (e.target.id === "newUser") editUser(null);
  };
}

function editUser(u) {
  const m = modal(`<h3>${u ? "Editar usuario" : "Nuevo usuario"}</h3>
    <div class="row"><label class="field"><span>Nombre</span><input id="u_n" value="${esc(u?.name || "")}" autocomplete="off"></label>
      <label class="field"><span>Usuario</span><input id="u_u" value="${esc(u?.username || "")}" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="off" placeholder="ej. maria"></label></div>
    <div class="row"><label class="field"><span>Contraseña ${u ? "(vacío = no cambiar)" : "(mínimo 8)"}</span><input id="u_p" type="password" autocomplete="new-password"></label>
      <label class="field"><span>Rol</span><select id="u_r">${ROLES.map(([k, l]) => `<option value="${k}" ${(u?.role || "limpieza") === k ? "selected" : ""}>${l}</option>`).join("")}</select></label></div>
    ${u ? `<label style="display:flex;gap:8px;align-items:center;min-height:48px"><input type="checkbox" id="u_a" ${u.active ? "checked" : ""} style="width:24px;height:24px"> Puede entrar</label>` : ""}
    <div class="actions"><button class="btn ghost" data-close>Cancelar</button><button class="btn dark" id="u_ok">Guardar</button></div>`);
  $("#u_ok", m.el).onclick = async () => {
    try {
      await api("POST", "/users", {
        id: u?.id, name: $("#u_n", m.el).value, username: $("#u_u", m.el).value.trim().toLowerCase(),
        role: $("#u_r", m.el).value, active: u ? $("#u_a", m.el).checked : true, password: $("#u_p", m.el).value || null,
      });
      m.close(); toast("Usuario guardado"); renderUsers();
    } catch (e) { fail(e); }
  };
}

// ---------- registro ----------
async function renderAudit() {
  const el = $("#v-registro");
  const d = await api("GET", "/audit?limit=300");
  el.innerHTML = `<h2 class="sec">Registro</h2><p class="dark-muted">Cada acción con usuario, hora y habitación. No se puede editar ni borrar.</p>
    <div class="panel" style="overflow-x:auto"><table class="tbl"><thead><tr><th>Hora</th><th>Usuario</th><th>Acción</th><th>Hab.</th><th>Detalle</th></tr></thead><tbody>
    ${d.audit.map((a) => `<tr><td class="mono">${dayTime(a.at)}</td><td>${esc(a.user)}</td><td><span class="st-chip ${["menor_bloqueado", "limpieza_sin_turno", "anulacion", "condonacion"].includes(a.action) ? "rechazado" : "aceptado"}">${esc(a.action.replaceAll("_", " "))}</span></td>
      <td class="mono">${esc(a.room || "")}</td><td>${esc(a.detail)}</td></tr>`).join("")}</tbody></table></div>`;
}

init().catch(fail);
