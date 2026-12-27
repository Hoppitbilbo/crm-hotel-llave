// Productos y platos del menú: precio, qué incluyen y qué proveedores los venden. El stock se ajusta en Caja, con motivo.
import { api, esc, money, onClick, toCents, toast } from "/static/common.js";
import { cents, checkField, field, formModal, moneyField, numberField, selectField } from "/static/configuracion/form.js";
import { loadProducts, state } from "/static/recepcion/state.js";

const IGV = [["gravado", "Con IGV"], ["exonerado", "Exonerado"]];
const NEW_PRODUCT = { category: "producto", min_stock: 0, igv: "gravado", active: true };

/** Lo que queda con el proveedor habitual. */
const profit = (product, offers) => (offers.length ? money(product.price_cents - offers[0].cost_cents) : "");

const productRow = (product, offers) => `<tr style="${product.active ? "" : "opacity:.55"}"><td>${esc(product.name)}${product.amenity ? ' <span class="muted">· insumo</span>' : ""}</td><td>${esc(product.category)}</td>
  <td class="r mono">${money(product.price_cents)}</td><td class="r mono">${profit(product, offers)}</td><td>${esc(offers.map((offer) => offer.provider).join(", ")) || (product.room_service ? "Lo hace el hotel" : "")}</td><td>${product.active ? "En venta" : "Desactivado"}</td>
  <td class="r"><button type="button" class="dbtn" data-product="${product.id}" aria-label="Editar ${esc(product.name)}">Editar</button></td></tr>`;

export async function renderProducts(root) {
  const [{ providers, offers }] = await Promise.all([api("GET", "/providers"), loadProducts()]);
  const offersOf = (id) => offers.filter((offer) => offer.product_id === id);
  const edit = (product) => editProduct(product, providers.filter((provider) => provider.active), offersOf(product.id), root);
  root.innerHTML = `<div class="panel"><table class="tbl"><thead><tr><th>Producto</th><th>Categoría</th><th class="r">Precio</th><th class="r">Ganancia</th><th>Proveedores</th><th>Estado</th><th></th></tr></thead>
    <tbody>${state.products.map((product) => productRow(product, offersOf(product.id))).join("")}</tbody></table></div>
    <button type="button" class="dbtn go" id="newProduct" style="margin-top:12px">+ Producto</button>`;
  onClick(root, {
    "[data-product]": ({ dataset }) => edit(state.products.find((product) => product.id === +dataset.product)),
    "#newProduct": () => edit(NEW_PRODUCT),
  });
}

/** Una fila por proveedor: con costo = lo vende; vacío = no lo vende. */
function offerRow(provider, offer) {
  return `<fieldset class="cfg-offer"><legend>${esc(provider.name)}</legend><div class="row">
    ${field("Te cobra (S/)", `cost_${provider.id}`, offer ? cents(offer.cost_cents) : "", 'type="number" inputmode="decimal" min="0" step="0.01" placeholder="no lo vende"')}
    ${field("Cómo pedirlo (opcional)", `text_${provider.id}`, offer?.order_text, 'maxlength="200" placeholder="igual que el nombre"')}</div>
    <label class="cfg-check"><input type="radio" name="preferred" value="${provider.id}" ${offer?.preferred ? "checked" : ""}> Llamar primero a este</label></fieldset>`;
}

const readOffers = (data, providers) => providers.filter(({ id }) => data[`cost_${id}`] !== "").map(({ id }) => ({
  provider_id: id, cost_cents: toCents(data[`cost_${id}`]), order_text: data[`text_${id}`], preferred: data.preferred === String(id),
}));

function editProduct(product, providers, offers, root) {
  const categories = [...new Set(state.products.map(({ category }) => category))];
  const isNew = !product.id;
  formModal(isNew ? "Nuevo producto" : "Editar producto", `${field("Nombre", "name", product.name, 'required maxlength="60"')}
    <div class="row">${field("Categoría", "category", product.category, 'required maxlength="30" list="cfgCategories"')}${moneyField("Precio (S/)", "price", product.price_cents)}</div>
    <datalist id="cfgCategories">${categories.map((category) => `<option value="${esc(category)}">`).join("")}</datalist>
    <div class="row">${isNew ? field("Stock inicial", "stock", "", 'type="number" inputmode="numeric" min="0" step="1"', "Vacío = servicio, sin stock.") : ""}
      ${numberField("Avisar si quedan", "min_stock", product.min_stock, 0, 100000)}${selectField("Impuesto", "igv", IGV, product.igv)}</div>
    ${field("Qué incluye (opcional)", "details", product.details, 'maxlength="300" placeholder="ej. 2 anticuchos, 2 chichas y Netflix"', "Lo lee quien vende y quien lo lleva.")}
    ${checkField("Se lleva a la habitación (abre un pedido)", "room_service", product.room_service)}
    <div data-offers><h4 class="sub">Quién lo vende</h4>${providers.map((provider) => offerRow(provider, offers.find((offer) => offer.provider_id === provider.id))).join("")
      || '<p class="muted">Si lo compras afuera, agrega primero el proveedor en Proveedores.</p>'}<p class="muted">Sin proveedor: lo hace el hotel y pasa directo a «subir».</p></div>
    ${checkField("Es un insumo de limpieza (no se vende)", "amenity", product.amenity)}${checkField("Activo", "active", product.active)}`, async (data) => {
    await api("POST", "/products", {
      id: product.id, name: data.name, category: data.category.trim(), price_cents: toCents(data.price), stock: data.stock ? +data.stock : null,
      min_stock: +data.min_stock, igv: data.igv, amenity: !!data.amenity, active: !!data.active,
      details: data.details, room_service: !!data.room_service, offers: data.room_service ? readOffers(data, providers) : [],
    });
    toast("Producto guardado");
    await renderProducts(root);
  });
  const { room_service } = document.querySelector(".modal form").elements;
  const syncOffers = () => { document.querySelector(".modal [data-offers]").hidden = !room_service.checked; };
  room_service.addEventListener("change", syncOffers);
  syncOffers();
}
