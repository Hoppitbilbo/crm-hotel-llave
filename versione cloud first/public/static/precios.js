// Llave — Almacén: importar costos y precios de Excel, y proyecciones de ventas y ganancia.
import { api, esc, money, toCents, toast, fail } from "/static/common.js";
import { chip, field, input, options, select, table } from "/static/forms.js";
import { E4, FIELDS, SYMBOL, columnsAt, findHead, norm, priceFor, project, month, rateOf, readFile, readProducts, saysNoIgv, unitCost } from "/static/hoja.js";

const $ = (s, el = document) => el.querySelector(s);
const PRICE = /^\d+([.,]\d{1,2})?$/;
export const toE4 = (s) => { const n = Number(String(s).trim().replace(",", ".")); return String(s).trim() && Number.isFinite(n) ? Math.round(n * E4) : null; };
export const e4 = (n) => (n == null ? "" : String(n / E4));
export const costText = (r) => `${SYMBOL[r.currency]} ${(r.cost_e4 / E4).toFixed(r.cost_e4 % 100 ? 4 : 2)}${r.units > 1 ? ` / ${r.units}` : ""}`;
export const marginOf = (price, cost) => (cost == null || !price ? "–" : `${Math.round(((price - cost) / price) * 100)} %`);
const low = (price, cost) => cost != null && price != null && price <= cost;
export const rateFields = (r) => `${field("1 US$ en soles", input("usd", e4(r.usd_e4), `class="inp" inputmode="decimal" placeholder="Ej. 3.75"`))}${field("1 € en soles", input("eur", e4(r.eur_e4), `class="inp" inputmode="decimal" placeholder="Ej. 4.10"`))}<div class="al-online"><button type="button" class="dbtn" data-online>Traer de internet</button><small class="dark-muted" data-online-note></small></div>`;
// rellena los dos campos del mismo formulario; guardar sigue siendo decisión de quien lo usa
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-online]");
  if (!b) return;
  const box = b.closest(".al-online").parentElement;
  b.disabled = true;
  try {
    const r = await api("GET", "/warehouse/rates/online");
    for (const [n, v] of [["usd", r.usd_e4], ["eur", r.eur_e4]]) {
      const i = $(`[name=${n}]`, box);
      i.value = (v / E4).toFixed(3);
      i.dispatchEvent(new Event("input", { bubbles: true })); i.dispatchEvent(new Event("change", { bubbles: true }));
    }
    $("[data-online-note]", box).innerHTML = `Mercado, ${r.date}; no es el oficial SUNAT. <a href="https://www.exchangerate-api.com" target="_blank" rel="noopener">Rates By Exchange Rate API</a>`;
  } catch (err) { fail(err); }
  b.disabled = false;
});

// ---------- importar ----------
export function importView(root, { products, rates, categories, back }) {
  let sheets = [], rows = [], head = 0, cols = [], list = [];
  const typed = new Map(); // precios escritos o calculados, por fila del archivo
  const existing = new Map(products.map((p) => [norm(p.name), p]));
  const catKey = (t) => { const n = norm(t); return n ? categories.find(([k, l]) => norm(k) === n || norm(l) === n || `${norm(k)}s` === n)?.[0] || t.toLowerCase().slice(0, 30) : null; };

  root.onclick = null;
  root.innerHTML = `<p><button type="button" class="dbtn" data-back>← Almacén</button></p><h2 class="sec">Importar de Excel</h2>
    <div class="panel"><p>Sube tu lista (.xlsx o .csv) con una fila de títulos: producto, costo unitario o de paquete, unidades por paquete, moneda y precio de venta. Nada cambia hasta que confirmes.</p>
      <div class="al-tools">${field("Archivo", `<input type="file" name="file" class="inp" accept=".xlsx,.csv">`)}
      <a class="dbtn" href="/api/products/export" download>Descargar mis productos en Excel</a></div></div>
    <div data-setup></div><div data-preview></div>`;
  $("[data-back]", root).onclick = back;
  const setup = $("[data-setup]", root), preview = $("[data-preview]", root);
  const val = (n) => $(`[name="${n}"]`, setup)?.value ?? "";
  const tc = () => ({ usd_e4: toE4(val("usd")), eur_e4: toE4(val("eur")) });

  $("[name=file]", root).onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    setup.innerHTML = preview.innerHTML = "";
    try { sheets = await readFile(file); openSheet(0); } catch (err) { fail(err); }
  };

  function openSheet(i, row) {
    const kept = $("[name=usd]", setup) ? tc() : rates;
    rows = sheets[i].rows; head = row ?? findHead(rows); cols = columnsAt(rows, head); typed.clear();
    setup.innerHTML = `<h4 class="sub">Cómo leer el archivo</h4><div class="panel"><div class="al-tools">
        ${sheets.length > 1 ? field("Hoja", select("sheet", sheets.map((s, k) => [k, s.name]), i, `class="inp"`)) : ""}
        ${field("Fila de títulos", input("head", head + 1, `class="inp" type="number" min="1" max="${rows.length}"`))}
        ${field("Moneda si no se indica", select("def", [["PEN", "Soles"], ["USD", "Dólares"], ["EUR", "Euros"]], "PEN", `class="inp"`))}
        ${rateFields(kept)}</div>
        <label class="al-check"><input type="checkbox" name="noigv" ${saysNoIgv(cols) ? "checked" : ""}> Los costos no incluyen IGV: sumar 18 %</label></div>
      <h4 class="sub">Columnas</h4><div class="panel al-cols">${cols.map((c, k) => (c.label || c.sample !== "" ? field(`<b>${esc(c.label || `Columna ${k + 1}`)}</b> · ej. ${esc(String(c.sample).slice(0, 24))}`, select(`col${k}`, FIELDS, c.field, `class="inp"`)) : "")).join("")}</div>`;
    setup.onchange = (e) => {
      const n = e.target.name;
      if (n === "sheet") return openSheet(+e.target.value);
      if (n === "head") return openSheet(+val("sheet"), Math.min(Math.max(1, +e.target.value || 1), rows.length) - 1);
      if (n.startsWith("col")) { cols[+n.slice(3)].field = e.target.value; typed.clear(); }
      draw();
    };
    draw();
  }

  const priceOf = (p) => { const s = typed.get(p.row) ?? p.suggested; return PRICE.test(s) ? toCents(s) : null; };
  const problem = (p) => p.errors[0] || (p.price_missing_rate || p.cost_missing_rate ? "falta el tipo de cambio" : priceOf(p) == null && p.category_key !== "insumo" ? "falta el precio de venta" : null);

  function draw() {
    if (!cols.some((c) => c.field === "name")) { preview.innerHTML = `<p class="dark-muted">Elige qué columna es el producto.</p>`; return; }
    const rate = tc(), plus = $("[name=noigv]", setup).checked;
    const read = readProducts(rows, head, cols, val("def"));
    list = read.products.map((p) => {
      const cur = existing.get(norm(p.name));
      let ref = p.ref && plus && cur?.igv !== "exonerado" ? { ...p.ref, cost_e4: Math.round(p.ref.cost_e4 * 1.18) } : p.ref;
      // costo promedio que venía en nuestro propio Excel: no es un costo de lista nuevo
      if (ref && cur && !cur.ref && ref.currency === "PEN" && ref.units === 1 && ref.cost_e4 === (cur.cost_cents ?? -1) * 100) ref = null;
      const pr = p.price == null ? null : rateOf(rate, p.price_currency);
      const cents = p.price == null ? cur?.price_cents ?? null : pr ? Math.round((p.price * pr) / 100) : null;
      return { ...p, cur, ref, category_key: catKey(p.category) ?? cur?.category ?? "otros", cost: unitCost(ref ? { ref } : cur ?? {}, rate),
        cost_missing_rate: !!ref && !rateOf(rate, ref.currency), price_missing_rate: p.price != null && !pr, suggested: cents == null ? "" : (cents / 100).toFixed(2) };
    });
    preview.innerHTML = `<h4 class="sub">Revisa antes de importar</h4>
      <div class="panel"><div class="al-tools">${field("Margen deseado (%)", input("margin", "50", `class="inp" type="number" min="1" max="95"`))}
        <button type="button" class="dbtn" data-fill="missing">Calcular precios que faltan</button><button type="button" class="dbtn" data-fill="all">Calcular todos</button></div>
        <p class="dark-muted">Precio = costo ÷ (1 − margen), redondeado a S/ 0.10 hacia arriba. Puedes cambiar cada precio en la tabla.${read.skipped ? ` Se saltaron ${read.skipped} filas sin producto, costo ni precio.` : ""}</p></div>
      ${table("Productos del archivo", ["Producto", "Costo en el archivo", ">Costo unidad", ">Precio hoy", ">Precio nuevo (S/)", ">Margen", "Estado"], list.map((p) => `<tr><td><b>${esc(p.name)}</b><br><small class="dark-muted">fila ${p.row} · ${esc(categories.find(([k]) => k === p.category_key)?.[1] ?? p.category_key)}</small></td>
        <td>${p.ref ? esc(costText(p.ref)) : "–"}${p.warnings.map((w) => `<br><small style="color:var(--bad)">${esc(w)}</small>`).join("")}</td><td class="r">${p.cost == null ? "–" : money(Math.round(p.cost))}</td><td class="r">${p.cur ? money(p.cur.price_cents) : "–"}</td>
        <td class="r"><input class="inp al-num" data-price="${p.row}" aria-label="Precio de ${esc(p.name)}" inputmode="decimal" autocomplete="off" value="${esc(typed.get(p.row) ?? p.suggested)}"></td>
        <td class="r" data-margin="${p.row}"></td><td data-state="${p.row}"></td></tr>`), "No se encontraron productos: revisa la fila de títulos y las columnas.")}
      <p data-summary aria-live="polite"></p><p><button type="button" class="dbtn go" data-import></button></p>`;
    paint();
  }

  function paint() {
    let ready = 0, isNew = 0;
    for (const p of list) {
      const why = problem(p), price = priceOf(p);
      const m = $(`[data-margin="${p.row}"]`, preview);
      m.textContent = marginOf(price, p.cost); m.style.color = low(price, p.cost) ? "var(--bad)" : "";
      $(`[data-state="${p.row}"]`, preview).innerHTML = why ? chip("rechazado", why) : p.cur ? chip("activa", p.cur.active ? "Actualiza" : "Actualiza (inactivo)") : chip("pendiente", "Nuevo");
      if (!why) { ready++; if (!p.cur) isNew++; }
    }
    const lossy = list.filter((p) => !problem(p) && low(priceOf(p), p.cost) && p.category_key !== "insumo").length;
    $("[data-summary]", preview).textContent = `${isNew} nuevos · ${ready - isNew} se actualizan · ${list.length - ready} con problemas (no se importan)${lossy ? ` · ${lossy} con precio igual o menor al costo` : ""}`;
    const b = $("[data-import]", preview);
    b.textContent = `Importar ${ready} productos`; b.disabled = !ready;
  }
  preview.oninput = (e) => { if (e.target.dataset.price) { typed.set(+e.target.dataset.price, e.target.value.trim()); paint(); } };
  preview.onclick = async (e) => {
    const fill = e.target.closest("[data-fill]")?.dataset.fill, go = e.target.closest("[data-import]");
    if (fill) {
      const pct = Number($("[name=margin]", preview).value);
      if (!(pct >= 1 && pct <= 95)) return toast("El margen va de 1 a 95 %", true);
      for (const p of list) if (p.cost && p.category_key !== "insumo" && (fill === "all" || priceOf(p) == null)) typed.set(p.row, (priceFor(p.cost, pct) / 100).toFixed(2));
      for (const i of preview.querySelectorAll("[data-price]")) if (typed.has(+i.dataset.price)) i.value = typed.get(+i.dataset.price);
      paint();
    }
    if (!go) return;
    go.disabled = true;
    try {
      const r = await api("POST", "/products/import", { rates: tc(), items: list.filter((p) => !problem(p)).map((p) => ({
        id: p.cur?.id ?? null, name: p.name, category: p.category ? p.category_key : null, ref: p.ref, price_cents: priceOf(p), min_stock: p.min, stock: p.cur ? null : p.stock, plan_units: p.plan })) });
      toast(`Importado: ${r.created} nuevos, ${r.updated} actualizados`);
      back();
    } catch (err) { fail(err); go.disabled = false; }
  };
}

// ---------- proyecciones ----------
export function projectionView(root, { products, rates, back }) {
  const list = products.filter((p) => p.active && !p.amenity);
  root.onclick = null;
  root.innerHTML = `<p><button type="button" class="dbtn" data-back>← Almacén</button></p><h2 class="sec">Proyecciones</h2>
    <div class="panel"><div class="al-tools">${field("Meses", input("months", "6", `class="inp" type="number" min="1" max="24"`))}${field("Ventas: cambio por mes (%)", input("growth", "0", `class="inp" type="number" min="-50" max="100" step="0.5"`))}
      ${field("Costos: cambio (%)", input("extra", "0", `class="inp" type="number" min="-90" max="300" step="0.5"`))}${rateFields(rates)}</div>
      <p class="dark-muted">Prueba precios, cantidades y dólar: nada se guarda hasta que lo pidas. El tipo de cambio y los porcentajes de aquí son solo para la prueba.</p></div>
    <div data-kpi aria-live="polite"></div>
    ${table("Productos", ["Producto", ">Costo", ">Precio (S/)", ">Margen", ">Unidades / mes", ">Ventas / mes", ">Ganancia / mes"], list.map((p) => `<tr><td><b>${esc(p.name)}</b>${p.ref ? `<br><small class="dark-muted">${esc(costText(p.ref))}</small>` : ""}</td><td class="r" data-c="cost${p.id}"></td>
      <td class="r"><input class="inp al-num" data-price="${p.id}" aria-label="Precio de ${esc(p.name)}" inputmode="decimal" autocomplete="off" value="${(p.price_cents / 100).toFixed(2)}"></td><td class="r" data-c="margin${p.id}"></td>
      <td class="r"><input class="inp al-num" data-units="${p.id}" aria-label="Unidades por mes de ${esc(p.name)}" type="number" min="0" max="1000000" value="${p.plan_units ?? ""}" placeholder="${p.sold_30}"></td>
      <td class="r" data-c="sales${p.id}"></td><td class="r" data-c="profit${p.id}"></td></tr>`), "No hay productos.")}
    <p><button type="button" class="dbtn go" data-save disabled>Guardar precios y cantidades</button></p>
    <h4 class="sub">Mes a mes</h4><div data-months></div>
    <p class="dark-muted">Unidades vacías = lo vendido en los últimos 30 días. Ganancia = ventas − compras − IGV por pagar, suponiendo compras con factura; no resta sueldos, alquiler ni otros gastos.
      Si subes un precio, las unidades no bajan solas: cámbialas tú. Los productos sin costo no entran en los totales.</p>`;
  $("[data-back]", root).onclick = back;
  const num = (n, lo, hi) => { const v = Number($(`[name="${n}"]`, root).value); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : 0; };
  const price = (p) => { const s = $(`[data-price="${p.id}"]`, root).value.trim(); return PRICE.test(s) ? toCents(s) : null; };
  const units = (p) => { const s = $(`[data-units="${p.id}"]`, root).value; return s === "" ? null : Math.max(0, Math.round(+s)); };
  const changed = () => list.filter((p) => price(p) != null && (price(p) !== p.price_cents || units(p) !== p.plan_units));
  const set = (k, t, bad = false) => { const el = $(`[data-c="${k}"]`, root); el.textContent = t; el.style.color = bad ? "var(--bad)" : ""; };
  const cents = (n) => money(Math.round(n));

  function paint() {
    const months = Math.round(num("months", 1, 24)), growth = num("growth", -50, 100), extra = 1 + num("extra", -90, 300) / 100;
    const tc = { usd_e4: toE4($("[name=usd]", root).value), eur_e4: toE4($("[name=eur]", root).value) };
    const plan = [], today = [];
    let missing = 0;
    for (const p of list) {
      const base = unitCost(p, tc), cost = base == null ? null : base * extra, now = unitCost(p, rates), pr = price(p), u = units(p) ?? p.sold_30;
      const one = cost == null || pr == null ? null : month({ price: pr, cost, units: u, igv: p.igv });
      set(`cost${p.id}`, cost == null ? (p.ref ? "falta cambio" : "sin costo") : cents(cost)); set(`margin${p.id}`, marginOf(pr, cost), low(pr, cost));
      set(`sales${p.id}`, one ? cents(one.sales) : "–"); set(`profit${p.id}`, one ? cents(one.profit) : "–", one?.profit < 0);
      if (!one) { missing++; continue; }
      plan.push({ price: pr, cost, units: u, igv: p.igv });
      if (now != null) today.push({ price: p.price_cents, cost: now, units: u, igv: p.igv });
    }
    const a = project(plan, months, growth), b = project(today, months, growth), diff = Math.round(a.total.profit) - Math.round(b.total.profit);
    $("[data-kpi]", root).innerHTML = `<div class="kpis"><div class="kpi"><span>Ventas en ${months} meses</span><b>${cents(a.total.sales)}</b><small>con IGV</small></div>
      <div class="kpi"><span>Compras</span><b>${cents(a.total.buys)}</b><small>IGV por pagar ${cents(a.total.tax)}</small></div>
      <div class="kpi ${a.total.profit < 0 ? "bad" : ""}"><span>Ganancia</span><b>${cents(a.total.profit)}</b><small>antes de sueldos y otros gastos</small></div>
      <div class="kpi ${diff < 0 ? "bad" : ""}"><span>Frente a hoy</span><b>${diff > 0 ? "+" : ""}${money(diff)}</b><small>mismas cantidades, precios y costos de hoy</small></div></div>
      ${missing ? `<p style="color:var(--bad)">${missing} productos no entran en los totales: les falta costo, precio o tipo de cambio.</p>` : ""}`;
    let sum = 0;
    $("[data-months]", root).innerHTML = table("Mes a mes", ["Mes", ">Unidades", ">Ventas", ">Compras", ">IGV", ">Ganancia", ">Acumulado"], a.byMonth.map((m, i) => { sum += m.profit; return `<tr><td>${i + 1}</td><td class="r">${Math.round(m.units)}</td><td class="r">${cents(m.sales)}</td><td class="r">${cents(m.buys)}</td><td class="r">${cents(m.tax)}</td><td class="r">${cents(m.profit)}</td><td class="r">${cents(sum)}</td></tr>`; }), "");
    $("[data-save]", root).disabled = !changed().length;
  }
  root.oninput = paint;
  $("[data-save]", root).onclick = async (e) => {
    e.target.disabled = true;
    try {
      await api("POST", "/warehouse/plan", { items: changed().map((p) => ({ id: p.id, price_cents: price(p), plan_units: units(p) })) });
      toast("Precios y cantidades guardados");
      back();
    } catch (err) { fail(err); e.target.disabled = false; }
  };
  paint();
}
