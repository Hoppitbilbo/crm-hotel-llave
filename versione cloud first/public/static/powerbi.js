// Llave — conectar Power BI (solo administración): clave de solo lectura y archivo de conexión.
import { api, esc, dayTime, toast, fail, modal } from "/static/common.js";

const url = () => `${location.origin}/api/bi/llave.xlsx`;
function save() {
  const pbids = { version: "0.1", connections: [{ details: { protocol: "http", address: { url: url() } } }] };
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(pbids, null, 2)], { type: "application/json" }));
  a.download = "llave.pbids"; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
export async function open(key = null) {
  const s = await api("GET", "/bi");
  const local = ["localhost", "127.0.0.1"].includes(location.hostname);
  const m = modal(`<h3>Power BI</h3>
    ${s.active ? `<p>Conexión activa desde ${dayTime(s.created)}. ${s.last_used ? `Última lectura: ${dayTime(s.last_used)}.` : "Todavía no la usó nadie."}</p>` : "<p>Power BI lee los datos de los últimos 12 meses y los actualiza cuando tú quieras. Está desactivado hasta que crees una clave.</p>"}
    ${key ? `<label class="field"><span>Clave (cópiala ahora: no se vuelve a mostrar)</span><input readonly data-key value="${esc(key)}"></label><p><button type="button" class="btn" data-copy>Copiar clave</button></p>` : ""}
    ${s.active ? `<ol class="bi-steps"><li><button type="button" class="btn" data-file>Descargar llave.pbids</button> y ábrelo con Power BI Desktop.</li><li>Elige <b>Básico</b>. Usuario: <b>llave</b>. Contraseña: la clave.</li><li>Marca las tablas y pulsa <b>Cargar</b>. Después basta «Actualizar».</li></ol>
      <details><summary>Que se actualice solo, en línea</summary>${location.protocol === "https:" ? `<ol class="bi-steps"><li>En Power BI Desktop: <b>Publicar</b>.</li><li>En app.powerbi.com: modelo semántico → <b>Configuración → Credenciales del origen de datos</b> → Básico, privacidad «Organizativo», con la misma clave.</li><li><b>Actualización programada</b>: activa las horas que quieras (hasta 8 al día con Power BI Pro).</li></ol><p>Si nadie abre el informe en dos meses, Power BI detiene la actualización.</p>` : "<p>Power BI en línea solo llega a direcciones https públicas. Publica Llave con un dominio o instala la puerta de enlace de datos de Microsoft en una PC del hotel.</p>"}</details>
      <label class="field"><span>Dirección (también sirve en Excel: Datos → Desde la web)</span><input readonly value="${esc(url())}"></label>
      ${local ? "<p><b>Esta dirección solo sirve en esta misma computadora.</b> Para otra, abre Llave con la dirección del servidor.</p>" : ""}
      ${location.protocol === "https:" ? "" : "<p>La conexión no es https: úsala solo dentro de la red del hotel.</p>"}` : ""}
    <p class="dark-muted">Quien tenga la clave ve ingresos, gastos y nombres del personal, no los datos de los huéspedes. No puede cambiar nada.</p>
    <div class="actions"><button type="button" class="btn ghost" data-close>Cerrar</button>${s.active ? `<button type="button" class="btn danger" data-off>Desactivar</button>` : ""}<button type="button" class="btn ${s.active ? "" : "dark"}" data-new>${s.active ? "Cambiar clave" : "Crear clave"}</button></div>`);
  const on = (q, f) => { const b = m.el.querySelector(q); if (b) b.onclick = async () => { b.disabled = true; try { await f(); } catch (e) { fail(e); } b.disabled = false; }; };
  on("[data-file]", save);
  on("[data-copy]", async () => {
    const i = m.el.querySelector("[data-key]"); i.select();
    // sin https el navegador no da acceso al portapapeles: queda seleccionada
    try { await navigator.clipboard.writeText(key); toast("Clave copiada"); } catch { toast("Clave seleccionada: cópiala con Ctrl+C"); }
  });
  let sure = false;
  on("[data-new]", async () => {
    if (s.active && !sure) { sure = true; m.el.querySelector("[data-new]").textContent = "Confirmar: la anterior deja de servir"; return; }
    const r = await api("POST", "/bi/key", {}); m.close(); await open(r.key);
  });
  on("[data-off]", async () => { await api("POST", "/bi/off", {}); m.close(); toast("Power BI desactivado"); });
}
