// HTML del cajón: una vista por estado de la habitación.
import { INCIDENT_LABEL, dayTime, esc, hhmm, minsAgo, money } from "/static/common.js";
import { docTypeOptions, fieldValue, methodSegment, receiptBlock, segment } from "/static/recepcion/forms.js";
import { STATE_LABEL, isAdmin, isSoldOut, sellableProducts, state } from "/static/recepcion/state.js";

const MAX_GUESTS = 3;
const VIEWS = { libre: checkInView, ocupada: checkOutView, por_limpiar: waitingView, limpiando: cleaningView, bloqueada: blockedView };

export const drawerHtml = (room, form) => header(room) + VIEWS[room.state](room, form);

function header(room) {
  const details = [room.name && esc(room.name), esc(room.type), room.jacuzzi && "jacuzzi", room.has_tv && `streaming ${room.streaming}`].filter(Boolean).join(" · ");
  return `<button class="x" data-act="close" aria-label="Cerrar">×</button>
    <div class="d-head" style="--c:var(--${room.state})"><div class="big">${esc(room.number)}</div>
      <div><span class="chip">${STATE_LABEL[room.state]}</span><div class="info">${details}</div></div></div>`;
}

const section = (label, html) => `<div class="d-sec"><label>${label}</label>${html}</div>`;

// ---------- libre: check-in ----------
function checkInView(room, form) {
  const tariffs = state.board.tariffs.filter((tariff) => tariff.type_id === room.type_id);
  const price = (tariffs.find((tariff) => tariff.id === form.tariff_id) ?? tariffs[0])?.price_cents || 0;
  const payNow = form.pay_mode === "adelantado";
  const needsShift = payNow && !state.board.shift_open;
  const payModes = segment(form, "pay_mode", [["adelantado", "Cobrar ahora"], ["al_salir", "Al salir"]]);
  return `${section("Tarifa", `<div class="tiles">${tariffs.map((tariff) => tariffTile(tariff, tariff.id === form.tariff_id)).join("")}</div>`)}
    <div class="d-sec"><label>Registro de huéspedes</label>${form.guests.map((guest, i) => guestFields(form, guest, i)).join("")}
      ${form.guests.length < MAX_GUESTS ? `<button class="btn" data-act="add-guest" style="font-size:13px;padding:6px 10px">+ acompañante</button>` : ""}
      <p class="muted">${window.llaveDemo ? "Usa el huésped ficticio. No ingreses documentos reales." : "Datos cifrados. Menores de edad: el sistema no permite el ingreso."}</p></div>
    ${section("Pago", payModes + (payNow ? `<div style="margin-top:8px">${methodSegment(form)}</div>` : ""))}
    ${payNow ? receiptBlock(form, price) : ""}
    ${needsShift ? `<div class="note-box bad">Caja cerrada: ábrela en Caja o elige “Al salir”.</div>` : ""}
    <button class="cta" data-act="checkin" ${needsShift ? "disabled" : ""}><span>Entregar llave</span><span class="amt">${payNow ? money(price) : "al salir"}</span></button>
    <p style="margin-top:20px"><button class="btn ghost" data-act="block" style="padding:0;font-size:13px;text-decoration:underline">Bloquear por mantenimiento</button></p>`;
}

const tariffTile = (tariff, selected) => `<button class="tile ${selected ? "on" : ""}" data-set="tariff_id" data-val="${tariff.id}">
      <b>${esc(tariff.name)}</b><span class="mono">${money(tariff.price_cents)}</span><br><small>${tariff.kind === "pernocte" ? "hasta 08:00" : `+${money(tariff.extra_price_cents)} c/${tariff.extra_block_min}'`}</small></button>`;

function guestFields(form, guest, i) {
  const path = `guests.${i}`;
  return `<div class="guest">
      <label class="field"><span>Nombre completo ${i ? "(acompañante)" : ""}</span><input data-k="${path}.name" value="${fieldValue(form, `${path}.name`)}" autocomplete="off"></label>
      <div class="row3"><label class="field"><span>Doc.</span><select data-k="${path}.doc_type">${docTypeOptions(guest.doc_type)}</select></label>
        <label class="field"><span>Número</span><input data-k="${path}.doc" data-dni="${path}" value="${fieldValue(form, `${path}.doc`)}" autocomplete="off"></label>
        <label class="field"><span>Nacimiento</span><input type="date" data-k="${path}.birthdate" value="${fieldValue(form, `${path}.birthdate`)}"></label></div>
      ${i ? `<button class="btn ghost" data-act="rm-guest" data-i="${i}" style="padding:2px 0;font-size:13px">Quitar</button>` : ""}</div>`;
}

// ---------- ocupada: cuenta y check-out ----------
function checkOutView({ stay }, form) {
  const { quote } = form;
  const bill = quote && visibleBill(quote, form.waive);
  const total = bill?.total ?? 0;
  const needsShift = total > 0 && !state.board.shift_open;
  return `<div class="d-sec"><div class="big-timer" data-due="${stay.due_at}" data-start="${stay.started_at}"></div>
      <p class="muted">Entró ${hhmm(stay.started_at)} · vence ${hhmm(stay.due_at)} · ${esc(stay.tariff)} · ${stay.pay_mode === "adelantado" ? "pagado al entrar" : "paga al salir"}</p></div>
    ${section("Cuenta", bill ? billTable(quote, bill) + overtimeNote(quote, form.waive) : `<p class="muted">Calculando la cuenta…</p>`)}
    ${total > 0 ? section("Pago", methodSegment(form)) + receiptBlock(form, total) : ""}
    ${needsShift ? `<div class="note-box bad">Caja cerrada: ábrela en Caja para cobrar.</div>` : ""}
    <button class="cta" data-act="checkout" ${!quote || needsShift ? "disabled" : ""}><span>Recibir llave</span><span class="amt">${total > 0 ? "cobrar " + money(total) : "sin saldo"}</span></button>
    <div class="d-sec" style="margin-top:26px;border-top:2px dashed var(--line);padding-top:14px"><label>Cargar consumo a la habitación</label>${chargeMenu()}</div>`;
}

/** Por categoría cuando hay menú: con pocos productos sueltos basta una sola lista. */
function chargeMenu() {
  const products = sellableProducts();
  const tiles = (list) => `<div class="tiles minis">${list.map(chargeTile).join("")}</div>`;
  const dishes = products.filter((product) => product.room_service);
  if (!dishes.length) return tiles(products);
  const categories = [...new Set(dishes.map((dish) => dish.category))];
  return `${categories.map((category) => `<div class="cat">${esc(category)}</div>${tiles(dishes.filter((dish) => dish.category === category))}`).join("")}
    <div class="cat">En recepción</div>${tiles(products.filter((product) => !product.room_service))}`;
}

/** Cuenta que se muestra: si se condona el tiempo extra, su línea sale del total. */
function visibleBill(quote, waive) {
  const extraLine = quote.extra_cents ? quote.lines.find((line) => line.desc.startsWith("Tiempo adicional")) : undefined;
  const waivedLine = waive ? extraLine : undefined;
  const lines = quote.lines.filter((line) => line !== waivedLine);
  return { lines, waivedLine, total: lines.reduce((sum, line) => sum + line.total_cents, 0) };
}

const billTable = (quote, { lines, waivedLine, total }) => `<table class="lines"><tbody>
        ${quote.pay_mode === "adelantado" ? `<tr><td>Alojamiento ${esc(quote.tariff)} (pagado)</td><td>${money(quote.base_cents)}</td></tr>` : ""}
        ${lines.map((line) => `<tr><td>${line.qty > 1 ? line.qty + " × " : ""}${esc(line.desc)}</td><td>${money(line.total_cents)}</td></tr>`).join("")}
        ${waivedLine ? `<tr><td><s>${esc(waivedLine.desc)}</s> condonado</td><td><s>${money(waivedLine.total_cents)}</s></td></tr>` : ""}
        <tr class="total"><td>Por cobrar</td><td>${money(total)}</td></tr></tbody></table>`;

function overtimeNote({ minutes_over, extra_cents, extra_blocks, tolerance_min }, waive) {
  if (minutes_over <= 0) return "";
  if (!extra_cents) return `<div class="note-box">${minutes_over} min pasado el horario · dentro de la tolerancia (${tolerance_min} min).</div>`;
  return `<div class="note-box bad">${minutes_over} min pasado el horario · ${extra_blocks} bloque(s) de tiempo adicional.
        <br><label style="display:flex;gap:6px;align-items:center;margin-top:6px"><input type="checkbox" data-act="waive" ${waive ? "checked" : ""} style="width:auto"> Condonar tiempo extra (contraseña de administrador)</label></div>`;
}

const chargeTile = (product) => `<button class="tile mini" data-act="charge" data-p="${product.id}" ${isSoldOut(product) ? "disabled" : ""}>
      <b>${esc(product.name)}</b><span class="mono">+${money(product.price_cents)}</span></button>`;

// ---------- limpieza y bloqueo ----------
const minutesSince = (iso) => minsAgo(iso, state.clockOffset);

function cleaningView({ cleaning }) {
  return `<div class="d-sec"><p style="font-size:18px">${esc(cleaning?.by || "Personal")} está limpiando desde hace <b>${minutesSince(cleaning?.started_at)} min</b>.</p>
      ${cleaning?.orphan ? `<div class="note-box bad">Esta habitación figuraba libre y se encontró usada: posible turno no registrado.</div>` : ""}
      <p class="muted">Vuelve a la venta cuando cierre la checklist en su celular.</p></div>`;
}

function waitingView(room) {
  return `<div class="d-sec"><p style="font-size:18px">Esperando limpieza desde hace <b>${minutesSince(room.state_since)} min</b>.</p>
    <p class="muted">Aparece en la cola del personal de limpieza.</p></div>
    <button class="btn" data-act="block">Bloquear por mantenimiento</button>`;
}

function blockedView(room) {
  const incidents = state.incidents.filter((incident) => incident.room_id === room.id);
  const rows = incidents.map((incident) => `<tr><td>${INCIDENT_LABEL[incident.kind] ?? incident.kind}: ${esc(incident.note)}<br><span class="muted">${esc(incident.by)} · ${dayTime(incident.created_at)}</span></td><td></td></tr>`).join("");
  return `<div class="d-sec"><div class="note-box bad">${esc(room.note || "Bloqueada")}</div>
      ${rows ? `<table class="lines"><tbody>${rows}</tbody></table>` : ""}</div>
    <button class="cta" data-act="unblock"><span>Desbloquear</span><span class="amt">${isAdmin() ? "" : "con admin"}</span></button>
    <p class="muted">Al desbloquear, la habitación pasa a limpieza antes de volver a la venta.</p>`;
}
