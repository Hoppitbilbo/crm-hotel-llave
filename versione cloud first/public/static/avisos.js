// Llave — activar los avisos de alta demanda en este teléfono.
import { api, toast, fail, modal } from "/static/common.js";

const supported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const iphone = () => /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const bytes = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const current = async () => (await (await navigator.serviceWorker.getRegistration("/"))?.pushManager.getSubscription()) || null;

/** Al abrir Llave: si este teléfono ya tiene avisos, los asocia a quien entró. */
export async function sync() {
  if (!supported() || Notification.permission !== "granted") return;
  const s = await current();
  if (s) await api("POST", "/push", { endpoint: s.endpoint });
}

async function activate(key) {
  // el permiso se pide primero: el iPhone solo lo muestra justo después del toque
  if ((await Notification.requestPermission()) !== "granted") throw new Error("No diste permiso. Actívalo en los ajustes del teléfono, en las notificaciones de Llave.");
  await navigator.serviceWorker.register("/sw.js");
  const reg = await navigator.serviceWorker.ready, want = bytes(key);
  let s = await reg.pushManager.getSubscription();
  // creada con otra clave del servidor: ya no recibiría nada
  if (s && String(new Uint8Array(s.options.applicationServerKey || [])) !== String(want)) { await s.unsubscribe(); s = null; }
  // la primera vez el navegador puede tardar medio minuto en conectarse con Google o Apple; sin conexión, espera para siempre
  s ??= await Promise.race([
    reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: want }),
    new Promise((_, no) => setTimeout(() => no(new Error("El servicio de avisos del teléfono no responde. Revisa la conexión e intenta de nuevo.")), 60_000)),
  ]);
  await api("POST", "/push", { endpoint: s.endpoint });
}

export async function open() {
  let why = "", sub = null, key = "";
  if (!window.isSecureContext) why = "Los avisos necesitan que Llave tenga dirección https. Pídelo a quien instaló el sistema.";
  else if (!supported()) why = iphone() ? "En iPhone: abre Llave en Safari, toca Compartir → «Agregar a inicio» y entra desde ese ícono. Luego vuelve aquí." : "Este navegador no permite avisos. Prueba con Chrome.";
  else if (Notification.permission === "denied") why = "Las notificaciones de Llave están bloqueadas. Permítelas en los ajustes del teléfono o del navegador y vuelve aquí.";
  else { sub = await current(); key = (await api("GET", "/push/key")).key; }
  const m = modal(`<h3>Avisos en este teléfono</h3>
    ${why ? `<p>${why}</p>` : `<p>${sub ? "Están activados. Recibirás un aviso cuando se prevea alta demanda, aunque Llave esté cerrada." : "Recibe una notificación hasta 12 horas antes de una franja de alta demanda, aunque Llave esté cerrada. Nunca entre las 22:00 y las 8:00."}</p>`}
    <div class="actions"><button type="button" class="btn ghost" data-close>Cerrar</button>${why ? "" : sub ? `<button type="button" class="btn danger" data-off>Desactivar</button><button type="button" class="btn dark" data-test>Probar</button>` : `<button type="button" class="btn dark" data-on>Activar avisos</button>`}</div>`);
  const on = (q, f) => { const b = m.el.querySelector(q); if (b) b.onclick = async () => { b.disabled = true; try { await f(); } catch (e) { fail(e); } b.disabled = false; }; };
  on("[data-on]", async () => {
    m.el.querySelector("[data-on]").textContent = "Activando… (hasta 1 minuto)";
    try { await activate(key); } catch (e) { m.el.querySelector("[data-on]").textContent = "Activar avisos"; throw e; }
    m.close(); toast("Avisos activados"); await open(); });
  on("[data-test]", async () => { await api("POST", "/push/test", { endpoint: sub.endpoint }); toast("Enviado: debe llegar en unos segundos"); });
  on("[data-off]", async () => { await api("POST", "/push/off", { endpoint: sub.endpoint }); await sub.unsubscribe(); m.close(); toast("Avisos desactivados"); });
}
