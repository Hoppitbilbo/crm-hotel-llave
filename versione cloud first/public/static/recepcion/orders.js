// Pedidos: de la habitación al proveedor, y del proveedor a la habitación.
import { $, api, dayTime, esc, minsAgo, modal, money, onClick, toCents, toast } from "/static/common.js";
import { contactLinks, pickupMessage, providerMessage, staffMessage } from "/static/orders.js";
import { isAdmin, refresh, state } from "/static/recepcion/state.js";

const COLUMNS = [["nuevo", "Pedir al proveedor"], ["pedido", "En preparación"], ["por_subir", "Subir a la habitación"]];
const PAY_METHODS = [["efectivo", "Efectivo de la caja"], ["yape", "Yape"], ["plin", "Plin"]];
const payLabel = (method) => ({ efectivo: "en efectivo", yape: "por Yape", plin: "por Plin" })[method];
const ROLE = { recepcion: "Recepción", limpieza: "Limpieza", admin: "Administración" };

/** Último HTML dibujado: el sondeo no redibuja si nada cambió (se perdería el foco del teclado). */
let painted = "";

export async function renderOrders() {
  const data = await api("GET", "/orders");
  const { orders, today, debts, payments } = data;
  const view = $("#v-pedidos");
  const html = `<h2 class="sec">Pedidos</h2>
    ${orders.length ? `<div class="grid3 orders">${COLUMNS.map(([status, title]) => column(title, orders.filter((order) => order.status === status), data.hotel)).join("")}</div>`
      : '<div class="calm">Sin pedidos en curso. Se crean desde la habitación, en «Cargar consumo».</div>'}
    ${debts.length ? debtTable(debts) : ""}${payments.length ? paymentTable(payments) : ""}${today.length ? todayTable(today) : ""}
    ${contacts(data)}`;
  if (html !== painted) view.innerHTML = html;
  painted = html;
  const byId = (id) => orders.find((order) => order.id === +id);
  const post = async (id, action, body, message) => {
    await api("POST", `/orders/${id}/${action}`, body);
    await updated(message);
  };
  onClick(view, {
    "[data-confirm]": ({ dataset }) => post(dataset.confirm, "confirm", {}, "Pedido confirmado"),
    "[data-ready]": ({ dataset }) => chooseStaff(byId(dataset.ready), data.staff, "ready", post),
    "[data-pickup]": ({ dataset }) => chooseStaff(byId(dataset.pickup), data.staff, "pickup", post),
    "[data-pay]": ({ dataset }) => { const order = byId(dataset.pay); payProvider(order, order.total_cost_cents, [order.id]); },
    "[data-debt]": ({ dataset }) => { const debt = debts.find((row) => row.provider_id === +dataset.debt); payProvider(debt, debt.cost_cents, debt.order_ids); },
    "[data-void]": ({ dataset }) => voidPayment(payments.find((payment) => payment.id === +dataset.void)),
    "[data-deliver]": ({ dataset }) => post(dataset.deliver, "deliver", {}, "Entregado"),
    "[data-other]": ({ dataset }) => chooseProvider(byId(dataset.other), post),
    "[data-cancel]": ({ dataset }) => cancelOrder(byId(dataset.cancel), post),
  });
}

async function updated(message) {
  toast(message);
  await Promise.all([renderOrders(), refresh()]);
}

const column = (title, orders, hotel) => `<section aria-label="${title}"><h4 class="sub">${title} (${orders.length})</h4>${orders.map((order) => orderCard(order, hotel)).join("") || '<p class="muted">Nada aquí.</p>'}</section>`;

const ACTIONS = {
  nuevo: (order, hotel) => `<p><b>${esc(order.provider)}</b> · costo ${money(order.qty * order.cost_cents)}${order.order_text ? `<br><span class="muted">Pedir: ${esc(order.order_text)}</span>` : ""}</p>
    <div class="order-actions">${contactLinks(order, order.provider, providerMessage(order, hotel))}
      <button class="btn dark" data-confirm="${order.id}">Ya aceptó</button>${otherButton(order)}</div>`,
  pedido: (order, hotel) => (order.pickup
    ? `<p>${order.assignee ? `<b>${esc(order.assignee)}</b> va a recogerlo` : "Lo recoge quien pueda"} en <b>${esc(order.provider)}</b> y lo sube.</p>${payLine(order)}
      <div class="order-actions">${order.assignee ? contactLinks({ phone: order.assignee_phone }, order.assignee, pickupMessage(order)) : ""}
        <button class="btn dark" data-deliver="${order.id}">Entregado</button><button class="dbtn" data-pickup="${order.id}">Cambiar persona</button><button class="dbtn" data-ready="${order.id}">Llegó a recepción</button></div>`
    : `<p><b>${esc(order.provider)}</b> lo está preparando.</p>${payLine(order)}
      <div class="order-actions"><button class="btn dark" data-ready="${order.id}">Llegó: avisar para subir</button><button class="dbtn" data-pickup="${order.id}">Mandar a recoger</button>
        ${contactLinks(order, order.provider, providerMessage(order, hotel))}${order.paid_method ? "" : otherButton(order)}</div>`),
  por_subir: (order) => `<p>${order.assignee ? `Lo sube <b>${esc(order.assignee)}</b>` : "Lo ve todo el personal en su celular"}</p>${order.provider ? payLine(order) : ""}
    <div class="order-actions">${order.assignee ? contactLinks({ phone: order.assignee_phone }, order.assignee, staffMessage(order)) : ""}
      <button class="btn dark" data-deliver="${order.id}">Entregado</button><button class="dbtn" data-ready="${order.id}">${order.assignee ? "Cambiar persona" : "Avisar a alguien"}</button></div>`,
};
const payLine = (order) => (order.paid_method
  ? `<p class="order-paid">✓ Pagado ${payLabel(order.paid_method)} · ${money(order.total_cost_cents)}</p>`
  : `<p><button class="dbtn" data-pay="${order.id}">Pagar al proveedor · ${money(order.total_cost_cents)}</button></p>`);
const otherButton = (order) => (order.offers.length > 1 ? `<button class="dbtn" data-other="${order.id}">No puede: otro proveedor</button>` : "");

const orderCard = (order, hotel) => `<article class="panel order"><div class="order-head"><b class="order-room">${esc(order.room)}</b><span>${order.qty} × ${esc(order.product)}</span><span class="muted">${minsAgo(order.status_at, state.clockOffset)} min</span></div>
    ${order.details ? `<p class="muted">${esc(order.details)}</p>` : ""}${order.note ? `<div class="note-box">${esc(order.note)}</div>` : ""}
    ${ACTIONS[order.status](order, hotel)}
    <button class="btn ghost order-cancel" data-cancel="${order.id}">Cancelar pedido</button></article>`;

const todayTable = (today) => `<h4 class="sub order-title">Hoy por proveedor</h4><div class="panel"><table class="tbl"><thead><tr><th>Proveedor</th><th class="r">Pedidos</th><th class="r">Vendido</th><th class="r">Costo</th><th class="r">Ganancia</th></tr></thead><tbody>
    ${today.map((row) => `<tr><td>${esc(row.provider)}</td><td class="r">${row.orders}</td><td class="r">${money(row.sold_cents)}</td><td class="r">${money(row.cost_cents)}</td><td class="r">${money(row.sold_cents - row.cost_cents)}</td></tr>`).join("")}</tbody></table></div>`;

const debtTable = (debts) => `<h4 class="sub order-title">Por pagar a proveedores</h4><div class="panel"><table class="tbl"><thead><tr><th>Proveedor</th><th class="r">Pedidos</th><th>Desde</th><th class="r">Se le debe</th><th></th></tr></thead><tbody>
    ${debts.map((debt) => `<tr><td>${esc(debt.provider)}</td><td class="r">${debt.order_ids.length}</td><td>${dayTime(debt.since)}</td><td class="r">${money(debt.cost_cents)}</td><td class="r"><button class="dbtn" data-debt="${debt.provider_id}" aria-label="Pagar todo a ${esc(debt.provider)}">Pagar todo</button></td></tr>`).join("")}</tbody></table></div>`;

const paymentTable = (payments) => `<h4 class="sub order-title">Pagos de hoy</h4><div class="panel"><table class="tbl"><thead><tr><th>Proveedor</th><th>Cómo</th><th>Quién</th><th class="r">Monto</th><th></th></tr></thead><tbody>
    ${payments.map((payment) => `<tr><td>${esc(payment.provider)}${payment.note ? `<br><span class="muted">${esc(payment.note)}</span>` : ""}</td><td>${payLabel(payment.method)}</td><td>${esc(payment.by)} · ${dayTime(payment.created_at)}</td><td class="r">${money(payment.amount_cents)}</td><td class="r"><button class="dbtn warn" data-void="${payment.id}" aria-label="Anular pago a ${esc(payment.provider)}">Anular</button></td></tr>`).join("")}</tbody></table></div>`;

/** Para escribir o llamar en cualquier momento, también sin un pedido. */
function contacts({ providers, staff }) {
  const card = (contact, detail) => `<div class="contact"><div><b>${esc(contact.name)}</b><small>${esc(detail)}</small></div><div class="order-actions">${contactLinks(contact, contact.name) || '<span class="muted">sin teléfono</span>'}</div></div>`;
  return `<h4 class="sub order-title">Contactos</h4><div class="grid2">
    <div class="panel"><h4 class="sub">Proveedores</h4>${providers.map((provider) => card(provider, [provider.address, provider.note].filter(Boolean).join(" · "))).join("") || '<p class="muted">Se agregan en Configuración → Proveedores.</p>'}</div>
    <div class="panel"><h4 class="sub">Personal</h4>${staff.map((person) => card(person, ROLE[person.role])).join("")}<p class="muted">El administrador agrega los celulares en Usuarios.</p></div></div>`;
}

/** target: un pedido o la deuda completa; los dos llevan provider_id y provider. */
function payProvider({ provider_id, provider }, agreedCents, orderIds) {
  let method = "efectivo";
  const { el, close } = modal(`<h3>Pagar a ${esc(provider)}</h3><p>${orderIds.length === 1 ? "1 pedido" : `${orderIds.length} pedidos`} · acordado ${money(agreedCents)}</p>
    <div class="field"><span>Cómo se paga</span><div class="seg" role="group" aria-label="Cómo se paga">${PAY_METHODS.map(([value, label]) => `<button type="button" data-method="${value}" class="${value === method ? "on" : ""}" aria-pressed="${value === method}">${label}</button>`).join("")}</div></div>
    <p class="muted" id="pp_h"></p>
    <div class="row"><label class="field"><span>Monto pagado (S/)</span><input id="pp_a" inputmode="decimal" value="${(agreedCents / 100).toFixed(2)}"></label>
      <label class="field"><span>Nota (si el monto cambió)</span><input id="pp_n" maxlength="200" placeholder="ej. + mototaxi"></label></div>
    <div class="actions"><button class="btn ghost" data-close>Volver</button><button class="btn dark" id="pp_ok">Registrar pago</button></div>`);
  const paint = () => {
    el.querySelectorAll("[data-method]").forEach((button) => { const on = button.dataset.method === method; button.classList.toggle("on", on); button.setAttribute("aria-pressed", on); });
    $("#pp_h", el).textContent = method === "efectivo" ? "Saca el dinero de la caja: el cierre ya lo descuenta." : "Haz primero el pago desde tu celular y luego regístralo aquí. No toca el efectivo.";
  };
  paint();
  onClick(el, {
    "[data-method]": ({ dataset }) => { method = dataset.method; paint(); },
    "#pp_ok": async (button) => {
      button.disabled = true;
      await api("POST", `/providers/${provider_id}/pay`, { order_ids: orderIds, method, amount_cents: toCents($("#pp_a", el).value), note: $("#pp_n", el).value });
      close();
      await updated("Pago registrado");
    },
  });
}

function voidPayment(payment) {
  const { el, close } = modal(`<h3>Anular pago a ${esc(payment.provider)}</h3><p>${money(payment.amount_cents)} ${payLabel(payment.method)}. Úsalo si se registró por error o si devolvió el dinero. Sus pedidos vuelven a quedar por pagar.</p>
    ${isAdmin() ? "" : '<label class="field"><span>Contraseña de administrador</span><input id="vp_p" type="password" autocomplete="off"></label>'}
    <div class="actions"><button class="btn ghost" data-close>Volver</button><button class="btn danger" id="vp_ok">Anular pago</button></div>`);
  onClick(el, { "#vp_ok": async () => { await api("POST", `/provider-payments/${payment.id}/void`, { pin: $("#vp_p", el)?.value }); close(); await updated("Pago anulado"); } });
}

function chooseProvider(order, post) {
  const { el, close } = modal(`<h3>Otro proveedor</h3><p>${order.qty} × ${esc(order.product)}</p><div class="tiles">
    ${order.offers.filter((offer) => offer.provider_id !== order.provider_id).map((offer) => `<button class="tile" data-provider="${offer.provider_id}"><b>${esc(offer.provider)}</b><span class="mono">costo ${money(order.qty * offer.cost_cents)}</span></button>`).join("")}</div>
    <div class="actions"><button class="btn ghost" data-close>Cerrar</button></div>`);
  onClick(el, { "[data-provider]": async ({ dataset }) => { await post(order.id, "provider", { provider_id: +dataset.provider }, "Proveedor cambiado: falta pedirlo"); close(); } });
}

/** action: "ready" = subirlo desde recepción; "pickup" = ir a recogerlo y subirlo. */
function chooseStaff(order, staff, action, post) {
  const { el, close } = modal(`<h3>${action === "pickup" ? `¿Quién recoge en ${esc(order.provider)}?` : `¿Quién sube a la ${esc(order.room)}?`}</h3><p class="muted">Le aparece en su app. Si tiene teléfono, después puedes llamarle o mandarle un WhatsApp.</p><div class="tiles">
    <button class="tile" data-person=""><b>Cualquiera</b><small>avisa a todos</small></button>
    ${staff.map((person) => `<button class="tile" data-person="${person.id}"><b>${esc(person.name)}</b><small>${ROLE[person.role]}${person.phone ? "" : " · sin teléfono"}</small></button>`).join("")}</div>
    <div class="actions"><button class="btn ghost" data-close>Cerrar</button></div>`);
  onClick(el, { "[data-person]": async ({ dataset }) => { await post(order.id, action, { user_id: dataset.person ? +dataset.person : null }, "Aviso enviado a la app"); close(); } });
}

function cancelOrder(order, post) {
  const needsPin = !isAdmin() && order.status !== "nuevo" && order.provider_id !== null;
  const { el, close } = modal(`<h3>Cancelar ${order.qty} × ${esc(order.product)}</h3><p>Se quita de la cuenta de la ${esc(order.room)}.${order.status !== "nuevo" && order.provider_id ? (order.paid_method ? " El pago al proveedor queda como costo; si devuelve el dinero, anula también el pago." : " Si igual hay que pagarle, paga antes de cancelar.") : ""}</p>
    <label class="field"><span>Motivo</span><input id="oc_r" maxlength="200" placeholder="Ej.: el huésped cambió de idea"></label>
    ${needsPin ? '<label class="field"><span>Contraseña de administrador (el proveedor ya aceptó)</span><input id="oc_p" type="password" autocomplete="off"></label>' : ""}
    <div class="actions"><button class="btn ghost" data-close>Volver</button><button class="btn danger" id="oc_ok">Cancelar pedido</button></div>`);
  onClick(el, { "#oc_ok": async () => { await post(order.id, "cancel", { reason: $("#oc_r", el).value, pin: $("#oc_p", el)?.value }, "Pedido cancelado"); close(); } });
}

/** Desde el cajón de la habitación: cantidad y nota antes de cargarlo. */
export function askOrder(room, product, send) {
  let qty = 1;
  const { el, close } = modal(`<h3>${esc(product.name)} · ${esc(room.number)}</h3>${product.details ? `<p>${esc(product.details)}</p>` : ""}
    <div class="field"><span>Cantidad</span><div class="qty"><button type="button" data-d="-1" aria-label="Menos">−</button><b class="mono" id="oq" aria-live="polite">1</b><button type="button" data-d="1" aria-label="Más">+</button></div></div>
    <label class="field"><span>Nota (opcional)</span><input id="on" maxlength="200" placeholder="ej. sin ají"></label>
    <div class="actions"><button class="btn ghost" data-close>Cancelar</button><button class="btn dark" id="ook"></button></div>`);
  const paint = () => { $("#oq", el).textContent = qty; $("#ook", el).textContent = `Pedir · ${money(qty * product.price_cents)}`; };
  paint();
  onClick(el, {
    "[data-d]": ({ dataset }) => { qty = Math.min(50, Math.max(1, qty + +dataset.d)); paint(); },
    "#ook": async (button) => { button.disabled = true; await send(qty, $("#on", el).value.trim() || null); close(); },
  });
}
