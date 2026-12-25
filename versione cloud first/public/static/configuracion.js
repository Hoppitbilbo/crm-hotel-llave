// Llave — Configuración (solo administración): hotel, habitaciones, tarifas, módulos, https, avisos y Power BI.
import { api, esc, money, toCents, toast, fail } from "/static/common.js";
import { act, actions, amount, chip, field, form, input, select, table } from "/static/forms.js";

const $ = (s, el = document) => el.querySelector(s);
const check = (name, text, on, attrs = "") => `<label class="al-check"><input type="checkbox" name="${name}" ${on ? "checked" : ""} ${attrs}> ${text}</label>`;
const num = (name, v, lo, hi) => input(name, v, `type="number" min="${lo}" max="${hi}" required`);
const isIp = (h) => /^\d+\.\d+\.\d+\.\d+$/.test(h);
export const domainHelp = () => `<ol class="bi-steps"><li>Donde compraste el dominio, crea un registro <b>A</b> (por ejemplo «llave»)${isIp(location.hostname) ? ` que apunte a <b>${esc(location.hostname)}</b>` : " que apunte a la IP del servidor"}.</li><li>Escribe aquí el nombre completo y pulsa Verificar. El certificado se obtiene solo.</li></ol>`;

export async function render(root) {
  const reload = () => render(root).catch(fail);
  const d = await api("GET", "/config");
  const h = d.hotel, secure = location.protocol === "https:", type = (id) => d.types.find((t) => t.id === id)?.name ?? "";
  const types = d.types.map((t) => [t.id, t.name]);
  const step = (ok, text) => `<li>${chip(ok ? "activa" : "pendiente", ok ? "Listo" : "Pendiente")} ${text}</li>`;
  root.innerHTML = `<h2 class="sec">Configuración</h2>
    <div class="panel"><ul class="cf-steps">${step(h.ruc && h.legal, "Datos fiscales del hotel")}${step(secure || d.domain.ok, "Dirección segura (https)")}${step(d.users > 1, "Usuarios del personal")}</ul></div>
    <h4 class="sub">Hotel</h4>
    <div class="panel"><p><b>${esc(h.name)}</b>${h.site ? ` · ${esc(h.site)}` : ""}<br>${esc(h.legal || "Sin razón social")} · RUC ${esc(h.ruc || "sin definir")}</p>${act("hotel", "Editar datos")}</div>
    <h4 class="sub">Habitaciones</h4>
    <p>${act("room", "+ Agregar habitaciones", "", "go")} ${act("type", "+ Nuevo tipo")}</p>
    ${d.types.map((t) => { const rs = d.rooms.filter((r) => r.type_id === t.id), ts = d.tariffs.filter((x) => x.type_id === t.id); return `<div class="panel cf-type"><div class="cf-head"><b>${esc(t.name)}</b> <small class="dark-muted">${[t.jacuzzi && "jacuzzi", t.has_tv && "TV"].filter(Boolean).join(" · ")}</small> ${act("type", "Editar tipo", t.id)} ${act("newtariff", "+ Tarifa", t.id)}</div>
      <div class="cf-rooms">${rs.map((r) => act("room", `${esc(r.number)}${r.name ? ` · ${esc(r.name)}` : ""}`, r.id)).join("") || `<span class="dark-muted">Sin habitaciones: este tipo no aparece en el tablero.</span>`}</div>
      ${ts.length ? table(`Tarifas ${esc(t.name)}`, ["Tarifa", ">Duración", ">Precio", ">Extra", ""], ts.map((x) => `<tr><td>${esc(x.name)}</td><td class="r">${x.minutes % 60 ? `${x.minutes} min` : `${x.minutes / 60} h`}</td><td class="r">${money(x.price_cents)}</td><td class="r">${money(x.extra_price_cents)} / ${x.extra_block_min} min</td><td class="r">${act("tariff", "Editar", x.id)}</td></tr>`), "") : rs.length ? `<p style="color:var(--bad)">Sin tarifas: no se puede hacer check-in en estas habitaciones.</p>` : ""}</div>`; }).join("")}
    <h4 class="sub">Módulos</h4>
    <div class="panel"><form data-modules>${check("sunat", "Emitir boletas y facturas en Llave", d.modules.sunat)}
      <p style="color:var(--bad)"><b>El envío a SUNAT todavía es una simulación:</b> Llave numera los comprobantes, pero no los envía. Hasta conectar un proveedor (PSE), emítelos con tu sistema actual y deja esto desactivado.</p>
      ${check("reniec", "Completar el nombre con el DNI (RENIEC, servicio de pago Decolecta)", d.modules.reniec)}
      <div class="al-tools">${field(`Token de Decolecta ${d.modules.has_token ? "(vacío = no cambiar)" : ""}`, input("token", "", `class="inp" type="password"`))}<button type="submit" class="dbtn">Guardar módulos</button></div></form></div>
    <h4 class="sub">Dirección segura (https)</h4>
    <div class="panel">${secure ? `<p>${chip("activa", "Listo")} Estás usando Llave con https.</p>` : `<p>Hace falta para los avisos en el teléfono, para Power BI en línea y para que las contraseñas viajen protegidas.</p>${domainHelp()}`}
      <form data-domain class="al-tools">${field("Dominio", input("domain", d.domain.name, `class="inp" placeholder="llave.mihotel.com" autocapitalize="none" spellcheck="false" required`))}<button type="submit" class="dbtn">Verificar</button></form>
      <p data-domain-msg aria-live="polite">${d.domain.name ? (d.domain.ok ? `Verificado: <a href="https://${esc(d.domain.name)}">https://${esc(d.domain.name)}</a>` : "Pendiente de verificar.") : ""}</p></div>
    <h4 class="sub">Conexiones y accesos</h4>
    <p>${act("bi", `Power BI${d.bi ? " · activo" : ""}`)} ${act("push", "Avisos en este teléfono")} ${act("users", "Usuarios")} ${act("stock", "Productos y precios")}</p>`;

  $("[data-modules]", root).onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target, b = $("[type=submit]", f); b.disabled = true;
    // al cambiar los módulos cambian las pestañas y el cobro: se vuelve a cargar todo
    try { await api("POST", "/config/modules", { sunat: f.sunat.checked, reniec: f.reniec.checked, token: f.token.value }); location.reload(); } catch (err) { fail(err); b.disabled = false; }
  };
  $("[data-domain]", root).onsubmit = async (e) => {
    e.preventDefault();
    const b = $("[type=submit]", e.target), msg = $("[data-domain-msg]", root); b.disabled = true; msg.textContent = "Verificando… puede tardar hasta un minuto.";
    try { const r = await api("POST", "/config/domain", { domain: e.target.domain.value }); msg.textContent = r.message; if (r.ok) await reload(); } catch (err) { msg.textContent = ""; fail(err); }
    b.disabled = false;
  };

  const tariff = (t, typeId) => {
    const f = form(t ? `Tarifa de ${type(t.type_id)}` : `Nueva tarifa de ${type(typeId)}`, `
      ${field("Nombre", input("name", t?.name, `required maxlength="40" placeholder="Ej. 3 horas"`))}
      <div class="row">${field("Tipo", select("kind", [["bloque", "Por horas"], ["pernocte", "Pernocte"]], t?.kind))}${field("Duración (minutos)", num("minutes", t?.minutes ?? 180, 10, 2880))}</div>
      <div class="row">${field("Precio (S/)", amount("price", t?.price_cents))}${field("Tolerancia (minutos)", num("tol", t?.tolerance_min ?? 10, 0, 120))}</div>
      <div class="row">${field("Cada bloque extra (minutos)", num("extramin", t?.extra_block_min ?? 30, 5, 720))}${field("Precio del bloque extra (S/)", amount("extra", t?.extra_price_cents))}</div>
      <p class="dark-muted">Los turnos ya abiertos conservan las condiciones anteriores.</p>${t ? check("off", "Dejar de ofrecer esta tarifa", false) : ""}`, {
      done: "Tarifa guardada", reload,
      save: (v) => api("POST", "/config/tariffs", { id: t?.id ?? null, type_id: t?.type_id ?? typeId, name: v.name, kind: v.kind, minutes: +v.minutes, price_cents: toCents(v.price), tolerance_min: +v.tol, extra_block_min: +v.extramin, extra_price_cents: toCents(v.extra), active: !v.off }),
    });
    return f;
  };
  actions(root, {
    hotel: () => form("Datos del hotel", `
      <div class="row">${field("Nombre comercial", input("name", h.name, "required maxlength=60"))}${field("Sede", input("site", h.site, "maxlength=60"))}</div>
      <div class="row">${field("Razón social", input("legal", h.legal, "maxlength=120"))}${field("RUC", input("ruc", h.ruc, `inputmode="numeric" maxlength="11" pattern="\\d{11}" title="11 dígitos"`))}</div>
      <div class="row">${field("Meta de limpieza (min)", num("limpieza_max_min", h.limpieza_max_min, 5, 240))}${field("Avisar antes del fin del turno (min)", num("aviso_vencimiento_min", h.aviso_vencimiento_min, 1, 120))}</div>
      ${field("Días que se guardan las fotos de limpieza", num("fotos_dias", h.fotos_dias, 7, 730))}
      <details><summary>Series de comprobantes</summary><div class="row">${field("Boletas", input("serie_boleta", h.serie_boleta, "required maxlength=4"))}${field("Facturas", input("serie_factura", h.serie_factura, "required maxlength=4"))}</div>
      <div class="row">${field("Notas de crédito (boletas)", input("serie_nc_boleta", h.serie_nc_boleta, "required maxlength=4"))}${field("Notas de crédito (facturas)", input("serie_nc_factura", h.serie_nc_factura, "required maxlength=4"))}</div></details>`, {
      done: "Datos guardados", reload, save: (v) => api("POST", "/config/hotel", { ...v, limpieza_max_min: +v.limpieza_max_min, aviso_vencimiento_min: +v.aviso_vencimiento_min, fotos_dias: +v.fotos_dias }) }),
    type: (id) => {
      const t = d.types.find((x) => x.id === id);
      form(t ? "Editar tipo" : "Nuevo tipo de habitación", `${field("Nombre", input("name", t?.name, `required maxlength="30" placeholder="Ej. Suite"`))}${check("jacuzzi", "Tiene jacuzzi", t?.jacuzzi)}${check("has_tv", "Tiene TV", t ? t.has_tv : true)}`, {
        done: "Tipo guardado", reload, save: (v) => api("POST", "/config/types", { id: t?.id ?? null, name: v.name, jacuzzi: !!v.jacuzzi, has_tv: !!v.has_tv }) });
    },
    room: (id) => {
      const r = d.rooms.find((x) => x.id === id);
      const f = form(r ? `Habitación ${r.number}` : "Agregar habitaciones", `${field(r ? "Número" : "Números, separados por comas", input("number", r?.number, `required placeholder="${r ? "" : "101, 102, 103"}" ${r ? `maxlength="8"` : ""}`))}
        <div class="row">${field("Tipo", select("type_id", types, r?.type_id))}${field("Nombre (opcional)", input("name", r?.name, "maxlength=30"))}</div>${r ? `<p><button type="button" class="btn danger" data-del>Eliminar habitación</button></p>` : ""}`, {
        done: "Habitaciones guardadas", reload, save: (v) => api("POST", "/config/rooms", { id: r?.id ?? null, number: v.number, name: v.name, type_id: +v.type_id }) });
      const del = $("[data-del]", f);
      if (del) del.onclick = async () => {
        if (!del.dataset.sure) { del.dataset.sure = "1"; del.textContent = "Confirmar: eliminar"; return; }
        try { await api("POST", `/config/rooms/${r.id}/delete`, {}); $("[data-close]", f).click(); toast("Habitación eliminada"); reload(); } catch (err) { fail(err); }
      };
    },
    tariff: (id) => { tariff(d.tariffs.find((x) => x.id === id)); },
    newtariff: (id) => { tariff(null, id); },
    bi: () => import("/static/powerbi.js").then((m) => m.open()),
    push: () => import("/static/avisos.js").then((m) => m.open()),
    users: () => { location.hash = "usuarios"; },
    stock: () => { location.hash = "almacen"; },
  });
}
