// App de limpieza (celular): cola de habitaciones y checklist.
import { contactLinks, pickupPayment } from "/static/orders.js";
import { $, INCIDENT_LABEL, api, brandHtml, countdown, esc, fail, hotelMenu, minsAgo, modal, onClick, toast } from "/static/common.js";

const QUEUE_POLL_MS = 10_000;
const ERRAND_TOAST_MS = 9000;
const MAX_PHOTO_SIDE = 1024;
const MIN_TEXT = 3;
const REASONS = ["Falta insumo", "Daño", "No hubo tiempo"];
const INCIDENT_KINDS = { dano: INCIDENT_LABEL.dano, faltante: "Falta algo", objeto: INCIDENT_LABEL.objeto, tv: INCIDENT_LABEL.tv, otro: INCIDENT_LABEL.otro };

const app = $("#app");
let me = null;
let isQueueVisible = false;
/** Limpieza abierta en pantalla, o null. answers: id del punto → {status, reason}. used: id del insumo → cantidad. */
let current = null; // { id, data, answers, incidents, used }

async function init() {
  me = await api("GET", "/me");
  $("#brand").innerHTML = brandHtml(me);
  hotelMenu($("#hotelMenu"), me);
  startTimers();
  onClick($("#errands"), { "[data-deliver]": deliver });
  await Promise.all([showQueue(), loadErrands()]);
}

function startTimers() {
  // con la pantalla apagada no se consulta el servidor (ahorra datos y batería)
  setInterval(() => isQueueVisible && !document.hidden && showQueue().catch(() => {}), QUEUE_POLL_MS);
  setInterval(() => !document.hidden && loadErrands().catch(() => {}), QUEUE_POLL_MS);
  // al volver a la app se ve enseguida lo que llegó mientras tanto
  document.addEventListener("visibilitychange", () => !document.hidden && loadErrands().catch(() => {}));
  setInterval(() => {
    const clock = $("#clk");
    if (clock && current) clock.textContent = countdown(Date.now() - new Date(current.data.started_at)).replace("+", "");
  }, 1000);
}

// ---------- encargos: recoger o subir algo a una habitación ----------
/** Encargos ya vistos: solo los nuevos suenan. null = primera lectura. */
let knownErrands = null;

/** El mismo pedido puede avisar dos veces: primero recoger, después subir. */
const errandKey = ({ id, pickup }) => `${id}${pickup ? "-recoger" : ""}`;

/** Se ven siempre, también durante una limpieza. */
async function loadErrands() {
  const { errands } = await api("GET", "/errands");
  const arrived = errands.filter((errand) => !knownErrands?.has(errandKey(errand)));
  knownErrands = new Set(errands.map(errandKey));
  $("#errands").innerHTML = errands.map(errandCard).join("");
  if (!arrived.length) return;
  toast(arrived.map((errand) => `${errand.pickup ? `Recoge en ${esc(errand.pickup.provider)} y sube` : "Sube"} a la <b>${esc(errand.room)}</b>: ${errand.qty} × ${esc(errand.product)}`).join("<br>"), false, ERRAND_TOAST_MS);
  ring();
}

const errandCard = (errand) => `<div class="errand ${errand.pickup ? "pickup" : ""}"><div class="n">${esc(errand.room)}</div><div><b>${errand.qty} × ${esc(errand.product)}</b>
    ${errand.pickup ? pickupLines(errand.pickup) : ""}
    ${[errand.details, errand.note && `Nota: ${errand.note}`, `${errand.mine ? "Te toca a ti" : "Para quien pueda"} · hace ${minsAgo(errand.since)} min`].filter(Boolean).map((line) => `<div class="t">${esc(line)}</div>`).join("")}</div>
  <button class="mid go" data-deliver="${errand.id}">Entregado</button></div>`;

const pickupLines = (pickup) => `<div class="t"><b>Recoge en ${esc(pickup.provider)}</b>${pickup.address ? ` · ${esc(pickup.address)}` : ""}</div>
    ${pickup.order_text ? `<div class="t">Pide: ${esc(pickup.order_text)}</div>` : ""}<div class="t"><b>${esc(pickupPayment(pickup))}</b></div><div class="errand-links">${contactLinks(pickup, pickup.provider)}</div>`;

async function deliver(button) {
  button.disabled = true;
  try { await api("POST", `/orders/${button.dataset.deliver}/deliver`, {}); toast("Entregado. ¡Gracias!"); } finally { await loadErrands(); }
}

/** Vibración y dos tonos. El navegador los bloquea hasta que se toca la pantalla. */
function ring() {
  if (navigator.userActivation?.hasBeenActive === false) return;
  navigator.vibrate?.([300, 150, 300]);
  try {
    const audio = new AudioContext();
    [0, 0.25].forEach((at, i) => {
      const tone = audio.createOscillator();
      tone.frequency.value = i ? 1100 : 880;
      tone.connect(audio.destination);
      tone.start(audio.currentTime + at);
      tone.stop(audio.currentTime + at + 0.18);
    });
    setTimeout(() => audio.close(), 1000);
  } catch { /* sin sonido */ }
}

// ---------- cola ----------
async function showQueue() {
  isQueueVisible = true;
  current = null;
  const queue = await api("GET", "/cleaning/queue");
  if (!isQueueVisible) return; // mientras tanto se abrió una limpieza
  const mine = queue.in_progress.find((cleaning) => cleaning.mine);
  const others = queue.in_progress.filter((cleaning) => !cleaning.mine);
  const waiting = queue.to_clean;
  app.innerHTML = `
    <p class="hello">${greeting()}, ${esc(me.name)}</p>
    <p class="sub">${waiting.length ? `${waiting.length} por limpiar · ${queue.free_count} libres` : `${queue.free_count} habitaciones libres`}</p>
    ${window.llaveDemo && !mine && !waiting.length && queue.free_count ? `<button class="mid go" id="simulate">Poner la habitación ${esc(queue.free_rooms[0].number)} en la cola de limpieza</button>` : ""}
    ${mine ? myCleaningCard(mine) : ""}
    ${queue.free_count === 0 && waiting.length ? `<div class="banner"><b>No hay cuartos libres</b>Hay clientes esperando: empieza por la que lleva más tiempo.</div>` : ""}
    ${waiting.map((room, i) => waitingCard(room, { isFirst: i === 0, isBusy: !!mine })).join("") || `<div class="empty"><b>TODO LIMPIO</b>No hay habitaciones por limpiar.</div>`}
    ${others.length ? `<h3 class="sec">Limpiando ahora</h3><p class="others">${others.map((other) => `${esc(other.number)} · ${esc(other.by)} (${other.minutes}')`).join("<br>")}</p>` : ""}
    <h3 class="sec">¿Algo raro?</h3>
    <button class="mid" id="orphan" ${mine ? "disabled" : ""} style="width:100%">Encontré usada una habitación “libre”</button>`;
  onClick(app, {
    "#simulate": () => { window.llaveDemo.prepareCleaning(); return showQueue(); },
    "[data-start]": orRefreshQueue(async (button) => {
      button.disabled = true;
      const { cleaning_id } = await api("POST", "/cleaning/start", { room_id: +button.dataset.start });
      await openChecklist(cleaning_id);
    }),
    "[data-go]": orRefreshQueue((button) => openChecklist(+button.dataset.go)),
    "#orphan": () => reportOrphan(queue.free_rooms),
  });
}

/** Si falla, la cola en pantalla puede estar vieja (otra persona tomó la habitación): se avisa y se vuelve a leer. */
const orRefreshQueue = (action) => async (button) => {
  try { await action(button); } catch (error) { fail(error); await showQueue(); }
};

function greeting() {
  const hour = new Date().getHours();
  if (hour < 12) return "Buen día";
  return hour < 19 ? "Buenas tardes" : "Buenas noches";
}

const roomNumber = (number) => `<div class="n ${number.length > 3 ? "long" : ""}">${esc(number)}</div>`;

const myCleaningCard = ({ number, minutes, cleaning_id }) => `<div class="card mine">${roomNumber(number)}<div><b>Tu limpieza en curso</b><div class="t">${minutes} min</div></div>
      <button class="mid go" data-go="${cleaning_id}">Seguir</button></div>`;

const waitingCard = (room, { isFirst, isBusy }) => `<div class="card ${isFirst && room.priority ? "hot" : ""}">
        ${roomNumber(room.number)}
        <div><div>${room.jacuzzi ? '<span class="badge j">jacuzzi</span>' : ""}<span class="t">${esc(room.name || room.type)}</span></div><div class="w">espera ${room.waiting_min} min</div></div>
        <button class="mid ${isBusy ? "" : "go"}" data-start="${room.id}" ${isBusy ? "disabled" : ""}>Empezar</button></div>`;

/** Marca un botón como elegido entre sus hermanos. */
const selectButton = (button) => [...button.parentElement.children].forEach((other) => other.classList.toggle("on", other === button));

function reportOrphan(freeRooms) {
  let roomId = null;
  const { el, close } = modal(`<h3>Habitación usada</h3><p>Si una habitación figura libre pero alguien la usó, avísalo aquí. Le llega al dueño como posible turno no registrado.</p>
    <div class="pick">${freeRooms.map((room) => `<button data-r="${room.id}">${esc(room.number)}</button>`).join("")}</div>
    <input id="on" placeholder="Qué encontraste (opcional)">
    <div class="actions"><button class="btn ghost mid" data-close>Cancelar</button><button class="mid go" id="ook">Avisar y limpiar</button></div>`);
  onClick(el, {
    "[data-r]": (button) => {
      roomId = +button.dataset.r;
      selectButton(button);
    },
    "#ook": async () => {
      if (!roomId) return toast("Elige la habitación", true);
      const { cleaning_id } = await api("POST", "/cleaning/orphan", { room_id: roomId, note: $("#on", el).value });
      close();
      await openChecklist(cleaning_id);
    },
  });
}

// ---------- borrador en el teléfono: si la página se recarga, no se pierde lo respondido ----------
const drafts = () => window.llaveDemo ? sessionStorage : localStorage;
const draftKey = (cleaningId) => `llave-limpieza-${cleaningId}`;

function readDraft(cleaningId) {
  let saved = null;
  try { saved = JSON.parse(drafts().getItem(draftKey(cleaningId))); } catch { /* sin almacenamiento */ }
  return { answers: saved?.ans ?? {}, incidents: saved?.incidents ?? [], used: saved?.used ?? {} };
}
function saveDraft() {
  const { id, answers, incidents, used } = current;
  try { drafts().setItem(draftKey(id), JSON.stringify({ ans: answers, incidents, used })); } catch { /* sin almacenamiento */ }
}
function deleteDraft(cleaningId) {
  try { drafts().removeItem(draftKey(cleaningId)); } catch { /* sin almacenamiento */ }
}

// ---------- checklist ----------
async function openChecklist(id) {
  isQueueVisible = false;
  const data = await api("GET", `/cleaning/${id}`);
  current = { id, data, ...readDraft(id) };
  drawChecklist();
}

function isAnswered(item) {
  const answer = current.answers[item.id];
  if (!answer?.status) return false;
  return answer.status !== "no_hecho" || (answer.reason || "").trim().length >= MIN_TEXT;
}

function progress() {
  const total = current.data.items.length;
  const done = current.data.items.filter(isAnswered).length;
  return { pct: (done / total) * 100, isComplete: done === total, label: `Terminar · ${done}/${total}` };
}

function drawChecklist() {
  const { data, incidents } = current;
  app.innerHTML = `
    ${checklistHeader(data)}
    ${data.orphan ? `<div class="banner"><b>Aviso enviado</b>El dueño ya sabe que esta habitación estaba usada sin turno.</div>` : ""}
    ${data.items.map(itemCard).join("")}
    <h3 class="sec">Reportar algo</h3>
    ${incidents.map(({ kind, note }, i) => `<div class="inc"><span><b>${INCIDENT_KINDS[kind]}:</b> ${esc(note)}</span><button class="link" data-rminc="${i}">quitar</button></div>`).join("")}
    <button class="mid" id="addinc" style="width:100%">+ Daño, faltante u objeto olvidado</button>
    ${data.amenities.length ? `<h3 class="sec">Insumos que usaste</h3>${data.amenities.map(amenityRow).join("")}` : ""}
    <p style="text-align:center"><button class="link" id="back">Volver a la lista</button></p>
    ${checklistFooter()}`;
  /** Cambia el borrador, lo guarda y redibuja. */
  const edit = (change) => (button) => { change(button); saveDraft(); drawChecklist(); };
  onClick(app, {
    "[data-ans]": edit(({ dataset }) => updateAnswer(dataset.ans, { status: dataset.st })),
    "[data-qr]": edit((button) => updateAnswer(button.dataset.qr, { reason: button.textContent })),
    "[data-u]": edit(({ dataset }) => { current.used[dataset.u] = Math.max(0, (current.used[dataset.u] || 0) + +dataset.d); }),
    "[data-rminc]": edit(({ dataset }) => current.incidents.splice(+dataset.rminc, 1)),
    "#back": showQueue,
    "#addinc": addIncident,
    "#finish": finish,
  });
  app.oninput = (event) => {
    const input = event.target.closest("[data-reason]");
    if (!input) return;
    // sin redibujar todo: el teclado del celular quedaría sin campo
    updateAnswer(input.dataset.reason, { reason: input.value });
    saveDraft();
    refreshFooter();
  };
  app.onchange = (event) => {
    const input = event.target.closest("[data-file]");
    if (input) uploadPhoto(+input.dataset.file, input.files[0]);
  };
}

const updateAnswer = (itemId, change) => { current.answers[itemId] = { ...current.answers[itemId], ...change }; };

const checklistHeader = (data) => `<div class="head"><div><div class="n">${esc(data.number)}</div><div class="sub" style="margin:4px 0 0">${esc([data.name || data.type, data.jacuzzi && "jacuzzi"].filter(Boolean).join(" · "))}</div></div>
      <div style="text-align:right"><div class="clock" id="clk">${minsAgo(data.started_at)}:00</div><div class="sub" style="margin:0">limpiando</div></div></div>`;

const amenityRow = ({ id, name }) => `<div class="inc"><span>${esc(name)}</span>
      <span class="stepper"><button data-u="${id}" data-d="-1">−</button><b>${current.used[id] || 0}</b><button data-u="${id}" data-d="1">+</button></span></div>`;

function checklistFooter() {
  const { pct, isComplete, label } = progress();
  return `<div class="foot"><div class="inner"><div class="progress"><i style="width:${pct}%"></i></div>
      <button class="big go" id="finish" ${isComplete ? "" : "disabled"}>${label}</button>
      <small>${isComplete ? "Listo para devolver la habitación" : "Responde todos los puntos para terminar"}</small></div></div>`;
}

function refreshFooter() {
  const { pct, isComplete, label } = progress();
  const button = $("#finish");
  button.disabled = !isComplete;
  button.textContent = label;
  $(".progress i").style.width = `${pct}%`;
}

function itemCard(item) {
  const answer = current.answers[item.id] || {};
  const option = (status, label) => `<button class="${status} ${answer.status === status ? "on" : ""}" data-ans="${item.id}" data-st="${status}">${label}</button>`;
  return `<div class="item ${answer.status || ""}">
    <div class="q">${item.critical ? '<span class="badge c">obligatorio</span>' : ""}${esc(item.label)}</div>
    <div class="tri">${option("hecho", "Hecho")}${option("no_hecho", "No")}${option("no_aplica", "No aplica")}</div>
    ${answer.status === "no_hecho" ? reasonFields(item, answer.reason) : ""}
    ${item.photo ? photoRow(item) : ""}
  </div>`;
}

const reasonFields = (item, reason) => `<div class="why"><div class="chips">${REASONS.map((text) => `<button data-qr="${item.id}" class="${reason === text ? "on" : ""}">${text}</button>`).join("")}</div>
      <input class="inp" data-reason="${item.id}" placeholder="¿Por qué no se hizo?" value="${esc(reason || "")}">
      ${item.critical ? `<small style="color:#d64a3a">Punto obligatorio: la habitación quedará bloqueada hasta resolverlo.</small>` : ""}</div>`;

function photoRow(item) {
  const photos = current.data.photos.filter((photo) => photo.item_id === item.id);
  return `<div class="photo-row">${photos.map((photo) => `<img src="${window.llaveDemo ? window.llaveDemo.photo(photo.id) : `/api/photos/${photo.id}`}" alt="foto" loading="lazy" decoding="async">`).join("")}
      <label class="photo-btn">Foto<input type="file" accept="image/*" capture="environment" data-file="${item.id}" hidden></label></div>`;
}

function addIncident() {
  let kind = "dano";
  const { el, close } = modal(`<h3>Reportar</h3><div class="chips" id="kinds">${Object.entries(INCIDENT_KINDS).map(([value, label]) => `<button data-k="${value}" class="${value === kind ? "on" : ""}">${label}</button>`).join("")}</div>
    <p></p><input id="inote" placeholder="Ej.: lámpara del velador no prende">
    <div class="actions"><button class="mid" data-close>Cancelar</button><button class="mid go" id="iok">Agregar</button></div>`);
  onClick(el, {
    "[data-k]": (button) => {
      kind = button.dataset.k;
      selectButton(button);
    },
    "#iok": () => {
      const note = $("#inote", el).value.trim();
      if (note.length < MIN_TEXT) return toast("Describe qué pasó", true);
      current.incidents.push({ kind, note });
      saveDraft();
      close();
      drawChecklist();
    },
  });
}

// ---------- fotos ----------
/** Reduce la foto en el teléfono antes de subirla: lado mayor 1024 px, WEBP (o JPG si el navegador
 *  no sabe crear WEBP, como Safari). Una foto de 3–5 MB queda en unos 60–120 KB. */
async function shrink(file) {
  const image = await loadImage(file);
  const scale = Math.min(1, MAX_PHOTO_SIDE / Math.max(image.width, image.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);
  canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
  URL.revokeObjectURL(image.src);
  const webp = canvas.toDataURL("image/webp", 0.6);
  return webp.startsWith("data:image/webp") ? webp : canvas.toDataURL("image/jpeg", 0.65);
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = URL.createObjectURL(file);
  });
}

async function uploadPhoto(itemId, file) {
  if (!file) return;
  const cleaning = current;
  try {
    const data = await shrink(file);
    const { photo_id } = await api("POST", `/cleaning/${cleaning.id}/photo`, { item_id: itemId, data });
    cleaning.data.photos.push({ id: photo_id, item_id: itemId });
    toast("Foto guardada");
    if (current === cleaning) drawChecklist(); // si no, ya se salió de esta limpieza
  } catch (error) { fail(error); }
}

// ---------- cierre ----------
async function finish(button) {
  button.disabled = true;
  const { id, data, answers, incidents, used } = current;
  const outcome = await api("POST", `/cleaning/${id}/finish`, {
    results: data.items.map((item) => ({ item_id: item.id, status: answers[item.id].status, reason: answers[item.id].reason || null })),
    incidents,
    used: Object.entries(used).filter(([, qty]) => qty > 0).map(([productId, qty]) => ({ product_id: +productId, qty })),
  });
  deleteDraft(id);
  showResult(data.number, outcome);
}

function showResult(number, { result, failed_critical }) {
  const isFree = result === "libre";
  app.innerHTML = `<div class="result ${isFree ? "ok" : "bad"}"><div class="n">${esc(number)}</div>
      <p>${isFree ? "Lista para vender. ¡Gracias!" : "Quedó bloqueada: avisamos a recepción."}</p>
      ${isFree ? "" : `<p class="sub">${failed_critical.map(esc).join("<br>")}</p>`}
      <button class="big" id="next">Siguiente habitación</button></div>`;
  onClick(app, { "#next": showQueue });
}

init().catch(fail);
