// Llave — utilidades compartidas (sin dependencias)
const TZ = "America/Lima";

export const $ = (selector, root = document) => root.querySelector(selector);

/** Un solo escuchador de clics por contenedor. handlers: selector → función que recibe el elemento.
 *  Atiende el primer selector que coincide; un error se muestra en un aviso y el botón vuelve a servir. */
export function onClick(root, handlers) {
  root.onclick = async (event) => {
    for (const [selector, handler] of Object.entries(handlers)) {
      const target = event.target.closest(selector);
      if (!target || target.disabled) continue;
      try { await handler(target); } catch (error) { fail(error); target.disabled = false; }
      return;
    }
  };
}

export const request = (...args) => (window.llaveDemo?.request ?? fetch)(...args);

export async function api(method, path, body) {
  const response = await request("/api" + path, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: "same-origin",
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) { location.href = "/"; throw new Error(data.error || "Sesión vencida"); }
  if (!response.ok) throw new Error(data.error || `Error ${response.status}`);
  return data;
}

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export const money = (c) => {
  const v = (c || 0) / 100;
  return "S/ " + v.toLocaleString("es-PE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};
export const toCents = (s) => Math.round(parseFloat(String(s).replace(",", ".")) * 100) || 0;

export const hhmm = (iso) => new Date(iso).toLocaleTimeString("es-PE", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: TZ });
export const dayTime = (iso) => new Date(iso).toLocaleString("es-PE", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: TZ });
export const todayISO = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });

const twoDigits = (n) => String(n).padStart(2, "0");
/** "1:05:09" restante o "+12'" excedido */
export function countdown(ms) {
  const seconds = Math.floor(Math.abs(ms) / 1000);
  const h = Math.floor(seconds / 3600), m = Math.floor((seconds % 3600) / 60), s = seconds % 60;
  if (ms < 0) return h > 0 ? `+${h}h${twoDigits(m)}'` : `+${m}'`;
  return h > 0 ? `${h}:${twoDigits(m)}:${twoDigits(s)}` : `${m}:${twoDigits(s)}`;
}
export const clockTime = (date) =>
  date.toLocaleDateString("es-PE", { day: "2-digit", month: "short", year: "numeric", timeZone: TZ }) + " · " +
  date.toLocaleTimeString("es-PE", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false, timeZone: TZ });
export const minsAgo = (iso, offset = 0) => Math.max(0, Math.floor((Date.now() + offset - new Date(iso)) / 60000));

let toastWrap;
export function toast(html, err = false, ms = 4200) {
  if (!toastWrap) { toastWrap = document.createElement("div"); toastWrap.className = "toast-wrap"; document.body.append(toastWrap); }
  const t = document.createElement("div");
  t.className = "toast" + (err ? " err" : "");
  t.innerHTML = html;
  toastWrap.append(t);
  setTimeout(() => t.remove(), ms);
}
export const fail = (e) => toast(esc(e.message || e), true);

/** Modal simple. Devuelve {el, close}. */
export function modal(html, { onClose } = {}) {
  const back = document.createElement("div");
  back.className = "modal-back";
  back.innerHTML = `<div class="modal" role="dialog" aria-modal="true">${html}</div>`;
  const close = () => { back.remove(); document.removeEventListener("keydown", key); onClose?.(); };
  const key = (e) => e.key === "Escape" && back === [...document.querySelectorAll(".modal-back")].at(-1) && close();
  back.addEventListener("click", (e) => { if (e.target === back || e.target.closest("[data-close]")) close(); });
  document.addEventListener("keydown", key);
  document.body.append(back);
  $("input, select, textarea, button:not([data-close])", back)?.focus();
  return { el: back.querySelector(".modal"), close };
}

/** Pide la contraseña de un administrador. Resuelve con la contraseña o null. */
export function askAdminPin(title = "Autorización") {
  return new Promise((resolve) => {
    // al cerrar sin autorizar vale null; después de autorizar, este segundo resolve no tiene efecto
    const { el, close } = modal(`<h3>${esc(title)}</h3>
      <p>Esta acción queda registrada. Ingresa la contraseña de administración.${window.llaveDemo ? " En la demo: rosa1234." : ""}</p>
      <input type="password" autocomplete="off" placeholder="Contraseña de administrador">
      <div class="actions"><button class="btn ghost" data-close>Cancelar</button><button class="btn dark" data-ok>Autorizar</button></div>`,
      { onClose: () => resolve(null) });
    const input = $("input", el);
    const authorize = () => { resolve(input.value || null); close(); };
    $("[data-ok]", el).onclick = authorize;
    input.addEventListener("keydown", (e) => e.key === "Enter" && authorize());
  });
}

export const docTypes = ["DNI", "CE", "PASAPORTE"];
export const METHODS = [["efectivo", "Efectivo"], ["yape", "Yape"], ["plin", "Plin"], ["tarjeta", "Tarjeta"]];

export const INCIDENT_LABEL = { dano: "Daño", faltante: "Faltante", objeto: "Objeto olvidado", tv: "TV / streaming", limpieza: "Limpieza", otro: "Otro" };

/** Icono de llave del logotipo */
export const keyLogo = `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7.5" cy="15.5" r="4.5"/><path d="M10.7 12.3 20 3"/><path d="M16 7l3 3"/><path d="M18.5 4.5 21 7"/></svg>`;

/** Marca de la cabecera: el logo del hotel o, si no hay, la llave. */
export const brandHtml = ({ hotel, logo }) => (logo ? `<img class="brand-logo" src="${esc(logo)}" alt="${esc(hotel || "Logo")}">` : `${keyLogo}<b>Llave</b>`);

const ROLE = { admin: "Administración", recepcion: "Recepción", limpieza: "Limpieza" };
const chevron = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`;
const lockIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>`;
const exitIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/></svg>`;

/** Botón del hotel arriba a la derecha: abre un menú con el usuario y "Salir". */
export function hotelMenu(root, me) {
  const isFirstTime = !root.childElementCount;
  root.innerHTML = `<button class="hotel" type="button" aria-haspopup="menu" aria-expanded="false"><span><b>${esc(me.hotel || "Llave")}</b><small>${esc(me.sede || "")}</small></span>${chevron}</button>
    <div class="menu" role="menu" hidden>
      <div class="menu-user"><b>${esc(me.name)}</b><small>${esc(ROLE[me.role] || me.role)}</small></div>
      <button type="button" role="menuitem" data-pass>${lockIcon} Cambiar contraseña</button>
      <button type="button" role="menuitem" data-logout>${exitIcon} Salir</button>
    </div>`;
  const set = (open) => { $(".menu", root).hidden = !open; $(".hotel", root).setAttribute("aria-expanded", String(open)); };
  $(".hotel", root).onclick = (e) => { e.stopPropagation(); set($(".menu", root).hidden); };
  if (isFirstTime) {
    document.addEventListener("click", (e) => { if (!root.contains(e.target)) set(false); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") set(false); });
  }
  root.querySelector("[data-logout]").onclick = async () => { await api("POST", "/logout"); location.href = "/"; };
  root.querySelector("[data-pass]").onclick = () => { set(false); changePassword(); };
}

function changePassword() {
  const { el, close } = modal(`<h3>Cambiar contraseña</h3>
    <label class="field"><span>Contraseña actual</span><input type="password" id="pw0" autocomplete="current-password"></label>
    <label class="field"><span>Nueva contraseña (mínimo 8)</span><input type="password" id="pw1" autocomplete="new-password"></label>
    <label class="field"><span>Repite la nueva</span><input type="password" id="pw2" autocomplete="new-password"></label>
    <div class="actions"><button class="btn ghost" data-close>Cancelar</button><button class="btn dark" data-ok>Guardar</button></div>`);
  onClick(el, {
    "[data-ok]": async () => {
      const current = $("#pw0", el).value, password = $("#pw1", el).value;
      if (password !== $("#pw2", el).value) return toast("Las contraseñas nuevas no coinciden", true);
      await api("POST", "/me/password", { current, password });
      close();
      toast("Contraseña cambiada");
    },
  });
}
