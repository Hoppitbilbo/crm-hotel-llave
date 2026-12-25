// Llave — utilidades compartidas (sin dependencias)
const TZ = "America/Lima";

export async function api(method, path, body) {
  const r = await fetch("/api" + path, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: "same-origin",
  });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401) { location.href = "/"; throw new Error(data.error || "Sesión vencida"); }
  if (!r.ok) throw new Error(data.error || `Error ${r.status}`);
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

/** "1:05:09" restante o "+12'" excedido */
export function countdown(ms) {
  const neg = ms < 0;
  const s = Math.floor(Math.abs(ms) / 1000);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (neg) return h > 0 ? `+${h}h${String(m).padStart(2, "0")}'` : `+${m}'`;
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
}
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
  const close = () => { back.remove(); document.removeEventListener("keydown", key); onClose && onClose(); };
  const key = (e) => e.key === "Escape" && close();
  back.addEventListener("click", (e) => { if (e.target === back || e.target.closest("[data-close]")) close(); });
  document.addEventListener("keydown", key);
  document.body.append(back);
  const first = back.querySelector("input, select, textarea, button:not([data-close])");
  first && first.focus();
  return { el: back.querySelector(".modal"), close };
}

/** Pide la contraseña de un administrador. Resuelve con la contraseña o null. */
export function askAdminPin(title = "Autorización") {
  return new Promise((resolve) => {
    let done = false;
    const m = modal(`<h3>${esc(title)}</h3>
      <p>Esta acción queda registrada. Un administrador escribe su contraseña.</p>
      <input type="password" autocomplete="off" placeholder="Contraseña de administrador">
      <div class="actions"><button class="btn ghost" data-close>Cancelar</button><button class="btn dark" data-ok>Autorizar</button></div>`,
      { onClose: () => !done && resolve(null) });
    const go = () => { done = true; const v = m.el.querySelector("input").value; m.close(); resolve(v || null); };
    m.el.querySelector("[data-ok]").onclick = go;
    m.el.querySelector("input").addEventListener("keydown", (e) => e.key === "Enter" && go());
  });
}

export const docTypes = ["DNI", "CE", "PASAPORTE"];
export const METHODS = [["efectivo", "Efectivo"], ["yape", "Yape"], ["plin", "Plin"], ["tarjeta", "Tarjeta"]];

/** Icono de llave del logotipo */
export const keyLogo = `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7.5" cy="15.5" r="4.5"/><path d="M10.7 12.3 20 3"/><path d="M16 7l3 3"/><path d="M18.5 4.5 21 7"/></svg>`;

const ROLE = { admin: "Administración", recepcion: "Recepción", limpieza: "Limpieza" };
const chevron = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`;
const lockIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>`;
const bellIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9a6 6 0 0 1 12 0c0 6 2 7 2 7H4s2-1 2-7"/><path d="M10 20a2 2 0 0 0 4 0"/></svg>`;
const exitIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/></svg>`;

/** Botón del hotel arriba a la derecha: abre un menú con el usuario y "Salir". */
export function hotelMenu(root, me) {
  root.innerHTML = `<button class="hotel" type="button" aria-haspopup="menu" aria-expanded="false"><span><b>${esc(me.hotel || "Llave")}</b><small>${esc(me.sede || "")}</small></span>${chevron}</button>
    <div class="menu" role="menu" hidden>
      <div class="menu-user"><b>${esc(me.name)}</b><small>${esc(ROLE[me.role] || me.role)}</small></div>
      <button type="button" role="menuitem" data-push>${bellIcon} Avisos en este teléfono</button>
      <button type="button" role="menuitem" data-pass>${lockIcon} Cambiar contraseña</button>
      <button type="button" role="menuitem" data-logout>${exitIcon} Salir</button>
    </div>`;
  const btn = root.querySelector(".hotel"), menu = root.querySelector(".menu");
  const set = (open) => { menu.hidden = !open; btn.setAttribute("aria-expanded", String(open)); };
  btn.onclick = (e) => { e.stopPropagation(); set(menu.hidden); };
  document.addEventListener("click", (e) => { if (!root.contains(e.target)) set(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") set(false); });
  root.querySelector("[data-logout]").onclick = async () => { await api("POST", "/logout"); location.href = "/"; };
  root.querySelector("[data-push]").onclick = () => { set(false); import("/static/avisos.js").then((m) => m.open()).catch(fail); };
  root.querySelector("[data-pass]").onclick = () => { set(false); changePassword(); };
}

function changePassword() {
  const m = modal(`<h3>Cambiar contraseña</h3>
    <label class="field"><span>Contraseña actual</span><input type="password" id="pw0" autocomplete="current-password"></label>
    <label class="field"><span>Nueva contraseña (mínimo 8)</span><input type="password" id="pw1" autocomplete="new-password"></label>
    <label class="field"><span>Repite la nueva</span><input type="password" id="pw2" autocomplete="new-password"></label>
    <div class="actions"><button class="btn ghost" data-close>Cancelar</button><button class="btn dark" data-ok>Guardar</button></div>`);
  const v = (id) => m.el.querySelector("#" + id).value;
  m.el.querySelector("[data-ok]").onclick = async () => {
    if (v("pw1") !== v("pw2")) return toast("Las contraseñas nuevas no coinciden", true);
    try {
      await api("POST", "/me/password", { current: v("pw0"), password: v("pw1") });
      m.close(); toast("Contraseña cambiada");
    } catch (e) { fail(e); }
  };
}
