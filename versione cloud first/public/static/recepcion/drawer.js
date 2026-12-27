// Cajón de la habitación elegida: qué habitación está abierta, su formulario y las acciones.
import { $, api, askAdminPin, esc, hhmm, modal, onClick, toast } from "/static/common.js";
import { paintCountdowns } from "/static/recepcion/clock.js";
import { drawerHtml } from "/static/recepcion/drawer-view.js";
import { RECEIPT_TOAST_MS, applyChoice, billing, bindInputs, newReceipt, receiptToast } from "/static/recepcion/forms.js";
import { askOrder } from "/static/recepcion/orders.js";
import { findProduct, findRoom, isAdmin, refresh, state } from "/static/recepcion/state.js";

/** null = cajón cerrado. roomState: estado de la habitación cuando se armó el formulario. */
let open = null; // { roomId, roomState, form }

export const selectedRoomId = () => open?.roomId ?? null;

export function closeDrawer() {
  open = null;
  $("#drawer").hidden = true;
  $("#drawerBack").hidden = true;
  document.querySelectorAll(".fob.sel").forEach((card) => card.classList.remove("sel"));
}

export function openRoom(id) {
  const room = findRoom(id);
  if (!room) return;
  if (state.tab !== "tablero") location.hash = "tablero";
  document.querySelectorAll(".fob").forEach((card) => card.classList.toggle("sel", +card.dataset.id === id));
  if (open?.roomId !== id || open.roomState !== room.state) {
    open = { roomId: id, roomState: room.state, form: newForm(room) };
    if (room.state === "ocupada") loadQuote();
  }
  draw();
}

/** Si la habitación abierta cambió de estado (otra persona la movió), se arma de nuevo. */
export function syncDrawer() {
  const room = open && findRoom(open.roomId);
  if (room && room.state !== open.roomState) openRoom(room.id);
}

/** La cuenta del check-out cambia con el tiempo extra. */
export async function loadQuote() {
  if (open?.roomState !== "ocupada") return;
  const { form, roomId } = open;
  try {
    const quote = await api("GET", `/rooms/${roomId}/quote`);
    if (open?.form !== form) return;
    form.quote = quote;
    redrawKeepingFocus();
  } catch { /* turno cerrado entre tanto */ }
}

function newForm(room) {
  const form = { receipt: newReceipt(), method: "efectivo" };
  if (room.state !== "libre") return form;
  const firstTariff = state.board.tariffs.find((tariff) => tariff.type_id === room.type_id);
  return { ...form, tariff_id: firstTariff?.id, guests: [window.llaveDemo ? { doc_type: "DNI", name: "Ana Ejemplo", doc: "00000000", birthdate: "1990-01-01" } : { doc_type: "DNI" }], pay_mode: "adelantado" };
}

/** La cuenta llega sola cada pocos segundos: quien está escribiendo no debe perder el campo ni el cursor. */
function redrawKeepingFocus() {
  const { dataset, selectionStart, selectionEnd } = document.activeElement;
  const isTyping = dataset.k && $("#drawer").contains(document.activeElement);
  draw();
  const field = isTyping && $(`#drawer [data-k="${dataset.k}"]`);
  if (!field) return;
  field.focus();
  if (selectionStart != null) field.setSelectionRange(selectionStart, selectionEnd);
}

function draw() {
  const room = findRoom(open.roomId);
  if (!room) return closeDrawer();
  const { form } = open;
  const drawer = $("#drawer");
  drawer.hidden = false;
  $("#drawerBack").hidden = false;
  drawer.innerHTML = drawerHtml(room, form);
  bindInputs(drawer, form);
  const edit = (change) => (button) => { change(button); draw(); };
  onClick(drawer, {
    "[data-set]": edit((button) => applyChoice(form, button)),
    "[data-act=close]": closeDrawer,
    "[data-act=add-guest]": edit(() => form.guests.push({ doc_type: "DNI" })),
    "[data-act=rm-guest]": edit((button) => form.guests.splice(+button.dataset.i, 1)),
    "[data-act=waive]": edit(() => { form.waive = !form.waive; }),
    "[data-act=checkin]": (button) => checkIn(room, form, button),
    "[data-act=charge]": (button) => charge(room, +button.dataset.p),
    "[data-act=checkout]": (button) => checkOut(room, form, button),
    "[data-act=block]": () => askBlock(room),
    "[data-act=unblock]": () => unblock(room),
  });
  paintCountdowns();
}

// ---------- acciones ----------
function finish(message) {
  toast(message, false, RECEIPT_TOAST_MS);
  closeDrawer();
  refresh();
}

/** Los acompañantes que quedaron en blanco no se envían. */
const filledGuests = (guests) => guests
  .filter((guest, i) => i === 0 || guest.name || guest.doc)
  .map(({ name, doc_type, doc, birthdate }) => ({ name: (name || "").trim(), doc_type: doc_type || "DNI", doc: (doc || "").trim(), birthdate: birthdate || "" }));

async function checkIn(room, form, button) {
  button.disabled = true;
  const { receipt, due_at } = await api("POST", `/rooms/${room.id}/checkin`, {
    tariff_id: form.tariff_id, guests: filledGuests(form.guests), pay_mode: form.pay_mode,
    method: form.pay_mode === "adelantado" ? form.method : null,
    ...billing(form),
  });
  finish(receiptToast(receipt, `Llave ${esc(room.number)} entregada · vence ${hhmm(due_at)}`));
}

async function charge(room, productId) {
  const product = findProduct(productId);
  if (product?.room_service) return askOrder(room, product, (qty, note) => sendCharge(room, product, qty, note));
  await sendCharge(room, product, 1, null);
}

async function sendCharge(room, product, qty, note) {
  await api("POST", `/rooms/${room.id}/charge`, { product_id: product.id, qty, note });
  if (product.stock !== null) product.stock -= qty;
  if (product.room_service) {
    toast(`${esc(product.name)} para la ${esc(room.number)} · <a href="#pedidos">ver en Pedidos</a>`, false, RECEIPT_TOAST_MS);
    refresh();
    return loadQuote();
  }
  toast(`${esc(product.name)} cargado a la ${esc(room.number)}`);
  loadQuote();
}

async function checkOut(room, form, button) {
  const pin = form.waive ? await askAdminPin("Condonar tiempo extra") : null;
  if (form.waive && !pin) return;
  button.disabled = true;
  const { receipt } = await api("POST", `/rooms/${room.id}/checkout`, { method: form.method, ...billing(form), waive: !!form.waive, waive_pin: pin });
  finish(receiptToast(receipt, `Llave ${esc(room.number)} recibida · pasa a limpieza`));
}

function askBlock(room) {
  const { el, close } = modal(`<h3>Bloquear ${esc(room.number)}</h3><label class="field"><span>Motivo</span><input id="bn" placeholder="Ej.: fuga en la ducha"></label>
    <div class="actions"><button class="btn ghost" data-close>Cancelar</button><button class="btn dark" id="bok">Bloquear</button></div>`);
  onClick(el, {
    "#bok": async () => {
      await api("POST", `/rooms/${room.id}/block`, { note: $("#bn", el).value });
      close();
      toast(`${esc(room.number)} bloqueada`);
      await refresh();
      openRoom(room.id);
    },
  });
}

async function unblock(room) {
  const pin = isAdmin() ? null : await askAdminPin(`Desbloquear ${room.number}`);
  if (!isAdmin() && !pin) return;
  await api("POST", `/rooms/${room.id}/unblock`, { pin });
  toast(`${esc(room.number)} desbloqueada · pasa a limpieza`);
  closeDrawer();
  refresh();
}
