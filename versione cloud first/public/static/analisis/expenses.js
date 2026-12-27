import { bindPicker, documents, picker } from "/static/analisis/documents.js";
import { loadProducts, refresh } from "/static/recepcion/state.js";
export { documents };
// Gastos del periodo: tabla, alta y borrado.
import { $, api, askAdminPin, esc, modal, money, onClick, toCents, toast, todayISO } from "/static/common.js";

export const CATEGORY_LABEL = { insumos: "Insumos", lavanderia: "Lavandería", servicios: "Luz, agua, internet", personal: "Personal y sueldos", mantenimiento: "Mantenimiento", alquiler: "Alquiler", impuestos: "Impuestos y tasas", otros: "Otros" };

export const expensesTable = (expenses) => (expenses.length
  ? `<div class="tv-wrap expense-table"><table class="tbl"><thead><tr><th>Fecha</th><th>Categoría</th><th>Concepto</th><th class="r">Monto</th><th>Comprobante</th><th>Documentos</th><th></th></tr></thead><tbody>
        ${expenses.map(expenseRow).join("")}</tbody></table></div>`
  : `<p class="dark-muted">No hay gastos en este periodo. Usa «+ Registrar gasto» para que el resultado sea real.</p>`);

const expenseRow = ({ id, day, category, description, amount_cents, invoice, reference, quantity, product, provider, file_count }) => `<tr><td class="mono">${esc(day)}</td><td>${esc(CATEGORY_LABEL[category] ?? category)}</td><td>${esc(description)}
    ${provider ? `<br><small>${esc(provider)}</small>` : ""}
    ${quantity ? `<br><small>${quantity} × ${esc(product)} · ${money(Math.round(amount_cents/quantity))} c/u</small>` : ""}</td><td class="r mono">${money(amount_cents)}</td><td>${invoice ? "Factura " : ""}${esc(reference ?? "")}</td>
    <td><button class="dbtn" data-files="${id}">Adjuntos (${file_count})</button></td>
          <td class="r"><button class="dbtn warn" data-del-exp="${id}" data-label="${esc(`${description} · ${money(amount_cents)}`)}">Borrar</button></td></tr>`;


const tracked = products => products.filter(p=>p.active && p.stock != null);
const options = rows => rows.map(r=>`<option value="${r.id}">${esc(r.name)}</option>`).join("");

export async function addExpense(onSaved, selected = "") {
  const [{products},{providers}] = await Promise.all([api("GET","/products"),api("GET","/providers")]);
  const { el, close } = modal(`<h3>Registrar gasto</h3><form>
    <fieldset class="expense-fields">
    <div class="row"><label class="field"><span>Fecha</span><input name="day" type="date" required value="${todayISO()}" max="${todayISO()}"></label>
    <label class="field"><span>Categoría</span><select name="category">${Object.entries(CATEGORY_LABEL).map(([value,label])=>`<option value="${value}">${label}</option>`).join("")}</select></label></div>
    <label class="field"><span>Concepto</span><input name="description" maxlength="120" required placeholder="Ej. Papel higiénico, rollos"></label>
    <label class="field"><span>Proveedor</span><select name="supplier"><option value="">Sin proveedor</option><option value="new">+ Nuevo proveedor</option>${options(providers.filter(p=>p.active))}</select></label>
    <div class="row" data-supplier hidden><label class="field"><span>Nombre del proveedor</span><input name="supplier_name" maxlength="60"></label>
      <label class="field"><span>Teléfono</span><input name="phone" type="tel"></label></div>
    <label class="field"><span>Entrada al inventario</span><select name="stock_item"><option value="">Sin movimiento de stock</option><option value="new">+ Nuevo insumo de limpieza</option>${options(tracked(products))}</select></label>
    <label class="field" data-new hidden><span>Insumo y unidad</span><input name="product" maxlength="80" placeholder="Papel higiénico (rollos)"></label>
    <div class="row"><label class="field" data-qty hidden><span>Unidades compradas</span><input name="quantity" type="number" min="1" max="1000000" value="1"></label>
      <label class="field"><span>Costo total (S/)</span><input name="amount" required type="number" inputmode="decimal" step=".01" min=".01" max="1000000" placeholder="0.00"></label></div>
    <output></output>
    <label class="field"><span>Número de comprobante (opcional)</span><input name="reference" maxlength="80" placeholder="F001-123"></label>
    <label class="expense-check"><input type="checkbox" name="invoice"> Con factura (IGV recuperable)</label></fieldset>
    ${picker}<p role="alert"></p><div class="actions"><button class="btn ghost" type="button" data-close>Cancelar</button>
    <button class="btn go" type="submit">Guardar gasto</button></div></form>`);
  const form = $("form",el), f = form.elements;
  const upload = bindPicker(el);
  f.stock_item.value = selected;
  function sync() {
    const buying = !!f.stock_item.value;
    f.product.required = f.stock_item.value === "new";
    $("[data-new]",el).hidden = !f.product.required;
    f.quantity.required = buying;
    $("[data-qty]",el).hidden = !buying;
    f.quantity.disabled = !buying;
    f.supplier_name.required = f.phone.required = f.supplier.value === "new";
    $("[data-supplier]",el).hidden = !f.phone.required;
    $("output",el).textContent = buying && +f.quantity.value && +f.amount.value
      ? "Costo por unidad: " + money(Math.round(toCents(f.amount.value)/+f.quantity.value)) : "";
  }
  f.stock_item.onchange = () => {
    if (+f.stock_item.value && !f.description.value) f.description.value = f.stock_item.selectedOptions[0].text;
    sync();
  };
  f.stock_item.onchange();
  form.oninput = sync;
  let id;
  form.onsubmit = async event => {
    event.preventDefault();
    const button = $('[type=submit]',el);
    if (button.disabled) return;
    button.disabled = true;
    try {
      if (!id) {
        const result = await api("POST","/expenses",{
          day:f.day.value, category:f.category.value, description:f.description.value, reference:f.reference.value,
          invoice:f.invoice.checked, amount_cents:toCents(f.amount.value),
          provider_id:+f.supplier.value || null, new_provider:f.supplier.value==="new" ? f.supplier_name.value : null,
          phone:f.phone.value, product_id:+f.stock_item.value || null, new_product:f.stock_item.value==="new" ? f.product.value : null,
          quantity:f.stock_item.value ? +f.quantity.value : null,
        });
        id = result.id;
        $(".expense-fields",el).disabled = true;
        button.textContent = "Reintentar adjuntos";
        loadProducts().then(refresh);
      }
      await upload(id);
      close();
      toast("Gasto registrado");
    } catch(e) {
      $('[role="alert"]',el).textContent = (id ? "Gasto guardado. Quedan archivos pendientes. " : "") + e.message;
    } finally { button.disabled = false; if (id) onSaved(); }
  };
}

export async function deleteExpense(id,label,onDeleted) {
  const pin = await askAdminPin("Borrar gasto y revertir su entrada de stock · " + label);
  if (!pin) return;
  await api("POST",`/expenses/${id}/delete`,{pin});
  await loadProducts();
  await refresh();
  toast("Gasto borrado");
  onDeleted();
}

let from = new Date(Date.now()-30*86400000).toLocaleDateString("en-CA",{timeZone:"America/Lima"});
let to = todayISO();
let supplier = "";
export async function renderExpenses() {
  const view = $("#v-gastos");
  const [{expenses:all},{products},{providers}] = await Promise.all([
    api("GET",`/expenses?from=${from}&to=${to}`),api("GET","/products"),api("GET","/providers")
  ]);
  const expenses = supplier ? all.filter(e=>e.provider_id===+supplier) : all;
  const costs = new Map();
  for (const row of expenses) {
    if (row.product_id == null) continue;
    const total = costs.get(row.product_id) ?? {qty:0, cents:0};
    total.qty += row.quantity;
    total.cents += row.amount_cents;
    costs.set(row.product_id,total);
  }
  view.innerHTML = `<h2 class="sec">Gastos e inventario</h2>
    <div class="purchase-tools"><button class="dbtn go" data-add-exp>+ Registrar gasto</button>
      <button class="dbtn" data-providers>Proveedores</button>
      <label>Desde <input type="date" value="${from}" data-from></label><label>Hasta <input type="date" value="${to}" data-to></label>
      <select aria-label="Filtrar por proveedor" data-provider><option value="">Todos los proveedores</option>${options(providers)}</select>
      <button class="dbtn" data-range>Ver</button><b>Total · ${money(expenses.reduce((s,e)=>s+e.amount_cents,0))}</b></div>
    <div class="panel">${expensesTable(expenses)}</div>
    <h3>Inventario actual</h3><div class="panel tv-wrap stock-table"><table class="tbl"><thead><tr><th>Producto</th><th>Stock</th><th>Mínimo</th><th>Compras del periodo</th><th></th></tr></thead>
    <tbody>${tracked(products).map(p=>`<tr><td>${esc(p.name)}</td><td>${p.stock} ${p.stock<=p.min_stock?"· Reponer":""}</td>
    <td>${p.min_stock}</td><td>${costs.has(p.id) ? costs.get(p.id).qty + " uds. · " + money(costs.get(p.id).cents) : "—"}</td><td><button class="dbtn" data-buy="${p.id}">Comprar</button></td></tr>`).join("")}</tbody></table></div>`;
  $("[data-provider]",view).value = supplier;
  onClick(view,{
    "[data-providers]": async () => (await import("/static/configuracion.js")).showProviders(),
    "[data-range]":()=>{
      const start=$("[data-from]",view).value,end=$("[data-to]",view).value;
      if (!start || !end || start>end) throw Error("Revisa el periodo");
      from=start;to=end;supplier=$("[data-provider]",view).value;return renderExpenses();
    },
    "[data-add-exp]":()=>addExpense(renderExpenses),
    "[data-buy]":b=>addExpense(renderExpenses,b.dataset.buy),
    "[data-files]":b=>documents(+b.dataset.files,renderExpenses),
    "[data-del-exp]":b=>deleteExpense(+b.dataset.delExp,b.dataset.label,renderExpenses),
  });
}
