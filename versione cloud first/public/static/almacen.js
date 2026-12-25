// Llave — Almacén (solo administración): productos, compras, inventario, salidas y vencimientos.
import { api, esc, money, toCents, dayTime, fail, modal, todayISO } from "/static/common.js";
import { act, actions, amount, chip, field, form, input, select, table } from "/static/forms.js";
import { unitCost } from "/static/hoja.js";
import { costText, e4, importView, marginOf, projectionView, rateFields, toE4 } from "/static/precios.js";

const $ = (s, el = document) => el.querySelector(s);
const CATEGORY = [["bebida", "Bebidas"], ["comida", "Comida"], ["snack", "Snacks"], ["cuidado", "Preservativos y cuidado"], ["servicio", "Servicios extra"], ["insumo", "Insumos de limpieza y cortesía"], ["otros", "Otros"]];
const KIND = { inicial: "Saldo inicial", venta: "Venta", interno: "Uso interno", compra: "Compra", compra_anulada: "Compra anulada", merma: "Salida", ajuste: "Ajuste", conteo: "Inventario" };
const REASONS = ["Vencido", "Roto o dañado", "Cortesía", "Consumo del personal", "Faltante", "Otro"];
const catName = (k) => (CATEGORY.find(([x]) => x === k) || [k, k])[1];
const signed = (n) => (n > 0 ? `+${n}` : String(n));

export async function render(root) {
  root.oninput = null; // lo usa la vista de proyecciones
  const reload = () => render(root).catch(fail);
  const d = await api("GET", "/warehouse");
  const by = (id) => d.products.find((p) => p.id === id);
  const tracked = d.products.filter((p) => p.active && p.stock !== null);
  const reorder = tracked.filter((p) => p.reorder > 0);
  const expiring = tracked.filter((p) => p.lots.some((l) => l.soon));
  const cats = [...new Set([...CATEGORY.map(([k]) => k), ...d.products.map((p) => p.category)])].filter((k) => d.products.some((p) => p.category === k && p.active));
  const off = d.products.filter((p) => !p.active);

  const back = () => { scrollTo(0, 0); reload(); };
  const cost = (p) => {
    const c = unitCost(p, d.rates);
    const far = p.ref && c != null && p.cost_cents != null && Math.abs(p.cost_cents - c) > c * 0.1;
    return `${c == null ? (p.ref ? "falta cambio" : "–") : money(Math.round(c))}${p.ref ? `<br><small class="dark-muted">${esc(costText(p.ref))}</small>` : ""}${far ? `<br><small style="color:var(--bad)">pagado ${money(p.cost_cents)}</small>` : ""}`;
  };

  const row = (p) => `<tr style="${p.active ? "" : "opacity:.6"}"><td><b>${esc(p.name)}</b>${p.amenity ? `<br><small class="dark-muted">insumo: no se vende</small>` : ""}
      ${p.lots.filter((l) => l.soon).map((l) => `<br>${chip(l.expires_on < d.today ? "vencida" : "por_vencer", `${l.qty} ${l.expires_on < d.today ? "vencieron" : "vencen"} ${l.expires_on}`)}`).join("")}</td>
    <td class="r">${p.amenity ? "–" : money(p.price_cents)}</td><td class="r">${cost(p)}</td>
    <td class="r">${p.amenity ? "–" : marginOf(p.price_cents, unitCost(p, d.rates))}</td>
    <td class="r">${p.stock === null ? `<span class="dark-muted">servicio</span>` : `<b style="${p.stock <= p.min_stock ? "color:var(--bad)" : ""}">${p.stock}</b><br><small class="dark-muted">mín. ${p.min_stock}</small>`}</td>
    <td class="r">${p.sold_30 + p.internal_30}</td><td class="r">${p.reorder ? `<b>${p.reorder}</b>` : ""}</td>
    <td class="r ps-acts">${p.stock === null ? "" : `${act("out", "Salida", p.id)} ${act("hist", "Movimientos", p.id)}`} ${act("edit", "Editar", p.id)}</td></tr>`;
  const head = ["Producto", ">Precio", ">Costo", ">Margen", ">Stock", ">Uso 30 d", ">Pedir", ""];

  root.innerHTML = `<h2 class="sec">Almacén</h2>
    <div class="kpis"><div class="kpi"><span>Valor del stock</span><b>${money(d.value_cents)}</b><small>al costo promedio</small></div>
      <div class="kpi ${reorder.length ? "bad" : ""}"><span>Por pedir</span><b>${reorder.length}</b><small>${esc(reorder.slice(0, 3).map((p) => p.name).join(", ")) || "todo en orden"}</small></div>
      <div class="kpi ${expiring.length ? "bad" : ""}"><span>Vencen en 30 días</span><b>${expiring.length}</b><small>según la fecha de cada compra</small></div>
      <div class="kpi ${d.loss_30_cents > 0 ? "bad" : ""}"><span>Pérdidas 30 días</span><b>${money(d.loss_30_cents)}</b><small>salidas y faltantes de inventario</small></div></div>
    <p>${act("buy", "+ Registrar compra", "", "go")} ${act("count", "Contar inventario")} ${act("new", "+ Nuevo producto")} ${act("import", "Importar de Excel")} ${act("project", "Proyecciones")} ${act("rates", "Tipo de cambio")}</p>
    ${cats.map((k) => `<h4 class="sub">${esc(catName(k))}</h4>${table(esc(catName(k)), head, d.products.filter((p) => p.active && p.category === k).map(row), "")}`).join("")}
    ${off.length ? `<h4 class="sub">Inactivos</h4>${table("Inactivos", head, off.map(row), "")}` : ""}
    <h4 class="sub">Compras</h4>
    ${table("Compras", ["Fecha", "Proveedor", "Productos", ">Total", ""], d.purchases.map((x) => `<tr style="${x.cancelled ? "opacity:.6" : ""}"><td class="mono">${x.day}</td><td>${esc(x.supplier || "–")}<br><small class="dark-muted">${x.invoice ? "con factura · " : ""}registró ${esc(x.by)}</small></td>
      <td>${esc(x.detail)}</td><td class="r">${money(x.total_cents)}</td><td class="r">${x.cancelled ? chip("anulado", "Anulada") : act("cancel", "Anular", x.id, "warn")}</td></tr>`), "Todavía no hay compras.")}
    <p class="dark-muted">El stock baja solo con cada venta, cargo a habitación y uso de limpieza. Cada compra entra sola en los gastos de Análisis: no la registres también allí.
      El margen usa el costo de lista (Excel o ficha del producto); si no hay, el promedio pagado.
      «Pedir» propone llegar a 14 días de uso, o al doble del mínimo. Los vencimientos suponen que sale primero lo más antiguo.</p>`;

  actions(root, {
    buy: () => buyForm(tracked, reload),
    import: () => importView(root, { products: d.products, rates: d.rates, categories: CATEGORY, back }),
    project: () => projectionView(root, { products: d.products, rates: d.rates, back }),
    rates: () => form("Tipo de cambio", `<p>Convierte los costos de lista en dólares y euros. Cámbialo cuando cambie el dólar: márgenes y proyecciones se actualizan solos.</p><div class="row">${rateFields(d.rates)}</div>`, {
      done: "Tipo de cambio guardado", reload, save: (v) => api("POST", "/warehouse/rates", { usd_e4: toE4(v.usd), eur_e4: toE4(v.eur) }),
    }),
    count: () => countForm(tracked, reload),
    new: () => productForm(null, d.products, reload),
    edit: (id) => productForm(by(id), d.products, reload),
    out: (id) => {
      const p = by(id);
      form(`Salida de ${p.name}`, `<p>Stock actual: <b>${p.stock}</b>. No es una venta: baja el stock y cuenta como pérdida.</p>
        <div class="row">${field("Cantidad", input("qty", "1", `type="number" min="1" max="${p.stock}" required`))}${field("Motivo", select("why", REASONS.map((r) => [r, r])))}</div>
        ${field("Detalle", input("note", "", "maxlength=100"))}`, {
        ok: "Registrar salida", done: "Salida registrada", reload,
        save: (v) => api("POST", `/products/${id}/stock`, { delta: -v.qty, reason: v.note.trim() ? `${v.why}: ${v.note.trim()}` : v.why }),
      });
    },
    hist: async (id) => {
      const h = await api("GET", `/products/${id}/moves`);
      modal(`<h3>Movimientos de ${esc(h.name)}</h3>${table("Movimientos", ["Fecha", "Qué", ">Cambio", ">Queda"], h.moves.map((m) => `<tr><td class="mono">${dayTime(m.at)}<br><small class="dark-muted">${esc(m.by)}</small></td>
        <td>${esc(KIND[m.kind])}${m.note ? `<br><small class="dark-muted">${esc(m.note)}</small>` : ""}</td><td class="r">${signed(m.delta)}</td><td class="r">${m.balance}</td></tr>`), "Sin movimientos.")}
        <div class="actions"><button type="button" class="btn dark" data-close>Listo</button></div>`);
    },
    cancel: (id) => {
      const x = d.purchases.find((y) => y.id === id);
      form("¿Anular esta compra?", `<p>${esc(x.detail)} · ${money(x.total_cents)}</p><p class="dark-muted">Salen del stock y se borra su gasto. Si ya se vendió parte, no se puede anular.</p>`, {
        ok: "Anular compra", danger: true, done: "Compra anulada", reload, save: () => api("POST", `/purchases/${id}/cancel`),
      });
    },
  });
}

function buyForm(products, reload) {
  if (!products.length) return productForm(null, [], reload);
  const line = () => `<fieldset class="al-line"><legend class="lbl">Producto</legend>
    ${field("Producto", select("product", [["", "Elige…"], ...products.map((p) => [p.id, `${p.name} (hay ${p.stock}${p.reorder ? `, pedir ${p.reorder}` : ""})`])], "", "required"))}
    <div class="row">${field("Unidades", input("qty", "", `type="number" min="1" max="100000" required`))}${field("Costo total (S/)", amount("cost"))}</div>
    ${field("Vence el (opcional)", input("expires", "", `type="date"`))}</fieldset>`;
  const f = form("Registrar compra", `
    <div class="row">${field("Fecha", input("day", todayISO(), `type="date" required max="${todayISO()}"`))}${field("Proveedor", input("supplier", "", "maxlength=80"))}</div>
    <label class="al-check"><input type="checkbox" name="invoice"> Con factura (IGV recuperable)</label>
    <div data-lines>${line()}</div>
    <button type="button" class="btn" data-add>+ Otro producto</button>
    <p class="dark-muted">Cuenta unidades sueltas: una caja de 24 son 24.</p>`, {
    ok: "Registrar compra", done: "Compra registrada", reload,
    save: (v, el) => {
      const all = (n) => [...el.querySelectorAll(`[name="${n}"]`)].map((i) => i.value);
      const [qty, cost, expires] = [all("qty"), all("cost"), all("expires")];
      return api("POST", "/purchases", {
        day: v.day, supplier: v.supplier, invoice: !!v.invoice,
        items: all("product").map((id, i) => ({ product_id: +id, qty: +qty[i], cost_cents: toCents(cost[i]), expires_on: expires[i] || null })),
      });
    },
  });
  $("[data-add]", f).onclick = () => { $("[data-lines]", f).insertAdjacentHTML("beforeend", line()); $("[data-lines] fieldset:last-child select", f).focus(); };
}

function countForm(products, reload) {
  form("Contar inventario", `<p>Escribe lo que hay de verdad. Deja vacío lo que no contaste.</p>
    ${products.map((p) => field(`${esc(p.name)} · esperado ${p.stock}`, input(`p${p.id}`, "", `type="number" min="0" max="1000000" inputmode="numeric"`))).join("")}`, {
    ok: "Guardar inventario", reload, done: (r) => r.differences ? `Inventario guardado · diferencias: ${r.differences}` : "Inventario guardado · todo cuadra",
    save: (v) => api("POST", "/warehouse/count", {
      items: products.filter((p) => v[`p${p.id}`] !== "").map((p) => ({ product_id: p.id, seen: p.stock, counted: +v[`p${p.id}`] })),
    }),
  });
}

function productForm(p, all, reload) {
  const cats = [...CATEGORY, ...[...new Set(all.map((x) => x.category))].filter((k) => !CATEGORY.some(([c]) => c === k)).map((k) => [k, k])];
  const check = (name, text, on) => `<label class="al-check"><input type="checkbox" name="${name}" ${on ? "checked" : ""}> ${text}</label>`;
  form(p ? "Editar producto" : "Nuevo producto", `
    ${field("Nombre", input("name", p?.name, "required maxlength=80"))}
    <div class="row">${field("Categoría", select("category", cats, p?.category))}${field("Precio de venta (S/)", amount("price", p?.price_cents ?? 0))}</div>
    <div class="row al-three">${field("Costo de compra", input("refcost", p?.ref ? e4(p.ref.cost_e4) : "", `inputmode="decimal" pattern="\\d+([.,]\\d{1,4})?" title="Solo números, sin separador de miles. Ej. 12.50"`))}
      ${field("Moneda", select("refcur", [["PEN", "Soles"], ["USD", "Dólares"], ["EUR", "Euros"]], p?.ref?.currency))}${field("Unidades que trae", input("refunits", p?.ref?.units ?? 1, `type="number" min="1" max="100000" required`))}</div>
    ${check("tracked", "Controlar stock (quítalo para servicios)", p ? p.stock !== null : true)}
    <div class="row">${p ? "" : field("Stock que ya tienes", input("stock", "0", `type="number" min="0" max="1000000" required`))}${field("Avisar cuando queden", input("min", p?.min_stock ?? 5, `type="number" min="0" max="1000000" required`))}</div>
    ${field("IGV", select("igv", [["gravado", "Gravado (18 %)"], ["exonerado", "Exonerado"]], p?.igv))}
    ${check("amenity", "Insumo: lo usa limpieza, no se vende", p?.amenity)}
    ${p ? check("active", "Activo", p.active) : ""}`, {
    done: "Producto guardado", reload,
    save: (v) => api("POST", "/products", {
      id: p?.id ?? null, name: v.name, category: v.category, price_cents: toCents(v.price), tracked: !!v.tracked, stock: !p && v.tracked ? +v.stock : null,
      min_stock: +v.min, igv: v.igv, ref: v.refcost ? { cost_e4: toE4(v.refcost), units: +v.refunits, currency: v.refcur } : null, amenity: !!v.amenity, active: p ? !!v.active : true,
    }),
  });
}
