// Caja: venta directa, apertura y cierre del turno, stock.
import { $, METHODS, api, dayTime, esc, modal, money, onClick, toCents, toast } from "/static/common.js";
import { RECEIPT_TOAST_MS, applyChoice, billing, bindInputs, methodSegment, newReceipt, receiptBlock, receiptToast } from "/static/recepcion/forms.js";
import { counterProducts, findProduct, isAdmin, isSoldOut, loadProducts, refresh, state } from "/static/recepcion/state.js";

/** Venta en curso: sobrevive al cambio de pestaña. cart: id del producto → cantidad. */
const sale = { cart: new Map(), method: "efectivo", receipt: newReceipt() };

export async function renderCaja() {
  const [cash] = await Promise.all([api("GET", "/cash"), loadProducts()]);
  const view = $("#v-caja");
  view.innerHTML = `<h2 class="sec">Caja</h2><div class="grid2">
    <div>${productGrid()}${isAdmin() ? stockTable() : ""}</div>
    <div style="display:grid;gap:14px">${cartPanel(cash.open)}${cash.open ? openShiftPanel(cash) : closedShiftPanel()}</div></div>`;
  bindInputs($("#cartPanel", view), sale);
  onClick(view, {
    "[data-add]": (button) => changeQty(+button.dataset.add, 1),
    "[data-q]": (button) => changeQty(+button.dataset.q, +button.dataset.d),
    "[data-set]": (button) => { applyChoice(sale, button); return renderCaja(); },
    "[data-stock]": (button) => adjustStock(findProduct(+button.dataset.stock)),
    "#sell": sell,
    "#openCash": openShift,
    "#closeCash": closeShift,
  });
}

// ---------- venta directa ----------
const isLow = (product) => product.stock !== null && product.stock <= product.min_stock;

function productGrid() {
  const products = counterProducts();
  const categories = [...new Set(products.map((product) => product.category))];
  return categories.map((category) => `<div class="cat">${esc(category)}</div>
    <div class="pos">${products.filter((product) => product.category === category).map(productButton).join("")}</div>`).join("");
}

const productButton = (product) => `<button class="prod ${isLow(product) ? "low" : ""}" data-add="${product.id}" ${isSoldOut(product) ? "disabled" : ""}>
          <b>${esc(product.name)}</b><span class="mono">${money(product.price_cents)}</span><small>${product.stock === null ? "servicio" : `stock ${product.stock}`}</small></button>`;

function cartPanel(shiftOpen) {
  const lines = [...sale.cart].map(([id, qty]) => ({ ...findProduct(id), qty }));
  const total = lines.reduce((sum, line) => sum + line.qty * line.price_cents, 0);
  const checkout = `<div class="d-sec"><label>Pago</label>${methodSegment(sale)}</div>${receiptBlock(sale, total)}
        <button class="cta" id="sell" ${shiftOpen ? "" : "disabled"}><span>Cobrar</span><span class="amt">${money(total)}</span></button>`;
  return `<div class="panel paper" id="cartPanel"><span class="lbl">Venta directa</span>${lines.length
    ? lines.map(cartLine).join("") + checkout
    : `<p class="muted">Toca un producto para agregarlo.</p>`}</div>`;
}

const cartLine = ({ id, name, qty, price_cents }) => `<div class="cart-line"><span>${esc(name)}</span>
        <span class="qty"><button data-q="${id}" data-d="-1">−</button><b class="mono">${qty}</b><button data-q="${id}" data-d="1">+</button></span><span class="mono">${money(qty * price_cents)}</span></div>`;

function changeQty(id, delta) {
  const qty = (sale.cart.get(id) || 0) + delta;
  if (qty > 0) sale.cart.set(id, qty);
  else sale.cart.delete(id);
  return renderCaja();
}

async function sell(button) {
  button.disabled = true;
  const items = [...sale.cart].map(([product_id, qty]) => ({ product_id, qty }));
  const { receipt } = await api("POST", "/sales/direct", { items, method: sale.method, ...billing(sale) });
  sale.cart.clear();
  sale.receipt = newReceipt();
  sale.external_ref = ""; // el número escrito era de esta venta, no de la próxima
  toast(receiptToast(receipt, "Venta cobrada"), false, RECEIPT_TOAST_MS);
  renderCaja();
}

// ---------- turno de caja ----------
const closedShiftPanel = () => `<div class="panel paper"><span class="lbl">Caja cerrada</span><p class="muted">Abre la caja con el fondo en efectivo para empezar a cobrar.</p>
      <div class="row"><label class="field"><span>Fondo inicial (S/)</span><input id="fondo" class="inp mono" inputmode="decimal" value="100.00"></label>
      <div style="align-self:end;margin-bottom:8px"><button class="btn dark wide" id="openCash">Abrir caja</button></div></div></div>`;

const openShiftPanel = (cash) => `<div class="panel paper"><span class="lbl">Turno de caja</span>
      <p class="muted">Abierta por ${esc(cash.opened_by)} · ${dayTime(cash.opened_at)} · ${cash.transactions} cobros</p>${cash.by_method ? shiftTotals(cash) : ""}
      <div class="row" style="margin-top:12px"><label class="field"><span>Efectivo contado al cerrar (S/)</span><input id="contado" class="inp mono" inputmode="decimal" placeholder="0.00"></label>
      <div style="align-self:end;margin-bottom:8px"><button class="btn wide" id="closeCash">Cerrar caja</button></div></div>
      ${isAdmin() ? "" : `<p class="muted">Cierre ciego: cuenta el efectivo sin ver lo esperado. La diferencia la revisa el administrador.</p>`}</div>`;

/** El servidor manda los totales solo al administrador. */
const shiftTotals = (cash) => `<table class="lines" style="margin-top:8px"><tbody>
        <tr><td>Fondo inicial</td><td>${money(cash.opening_cents)}</td></tr>
        ${METHODS.map(([method, label]) => `<tr><td>${label} (${cash.by_method[method].count})</td><td>${money(cash.by_method[method].cents)}</td></tr>`).join("")}
        ${cash.paid_out_cents ? `<tr><td>Pagado a proveedores en efectivo</td><td>−${money(cash.paid_out_cents)}</td></tr>` : ""}
        <tr class="total"><td>Efectivo esperado</td><td>${money(cash.expected_cash_cents)}</td></tr></tbody></table>`;

async function openShift() {
  await api("POST", "/cash/open", { opening_cents: toCents($("#fondo").value) });
  toast("Caja abierta");
  refresh();
  renderCaja();
}

async function closeShift() {
  const counted = $("#contado").value;
  if (counted === "") return toast("Escribe el efectivo contado", true);
  const { difference_cents } = await api("POST", "/cash/close", { counted_cents: toCents(counted) });
  toast(difference_cents !== undefined ? `Caja cerrada · diferencia ${money(difference_cents)}` : "Caja cerrada. El administrador revisará el cuadre.");
  refresh();
  renderCaja();
}

// ---------- stock ----------
const stockTable = () => `<h4 class="sub">Stock</h4><div class="panel"><table class="tbl"><thead><tr><th>Producto</th><th class="r">Precio</th><th class="r">Stock</th><th class="r">Mínimo</th><th></th></tr></thead><tbody>
      ${state.products.filter((product) => product.stock !== null).map(stockRow).join("")}</tbody></table></div>`;

const stockRow = (product) => `<tr><td>${esc(product.name)}${product.amenity ? ' <span class="dark-muted">· insumo</span>' : ""}</td><td class="r mono">${money(product.price_cents)}</td>
        <td class="r mono" style="${isLow(product) ? "color:var(--bad)" : ""}">${product.stock}</td><td class="r mono">${product.min_stock}</td>
        <td class="r"><button class="dbtn" data-stock="${product.id}">Ajustar</button></td></tr>`;

function adjustStock(product) {
  const { el, close } = modal(`<h3>${esc(product.name)}</h3><p class="muted">Stock actual: ${product.stock}. Usa números negativos para mermas.</p>
    <div class="row"><label class="field"><span>Cantidad (+/−)</span><input id="sd" class="mono" inputmode="numeric" placeholder="+24"></label>
    <label class="field"><span>Motivo</span><input id="sr" placeholder="Compra a proveedor"></label></div>
    <div class="actions"><button class="btn ghost" data-close>Cancelar</button><button class="btn dark" id="sok">Guardar</button></div>`);
  onClick(el, {
    "#sok": async () => {
      await api("POST", `/products/${product.id}/stock`, { delta: parseInt($("#sd", el).value, 10) || 0, reason: $("#sr", el).value });
      close();
      toast("Stock actualizado");
      renderCaja();
    },
  });
}
