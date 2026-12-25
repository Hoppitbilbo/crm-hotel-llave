// Llave — primera instalación desde el navegador: código, dirección segura, hotel y primer administrador.
import { api, esc, fail } from "/static/common.js";
import { field, input } from "/static/forms.js";
import { domainHelp } from "/static/configuracion.js";

const body = document.getElementById("body"), $ = (s) => body.querySelector(s);
const local = ["localhost", "127.0.0.1"].includes(location.hostname);
const codeField = (v = "") => field("Código de instalación (aparece al terminar el instalador y en el registro del servidor)", input("code", v, `required placeholder="XXXX-XXXX" autocapitalize="characters" spellcheck="false"`));
const submit = (f, run) => { f.onsubmit = async (e) => { e.preventDefault(); const b = f.querySelector("[type=submit]"); b.disabled = true; try { await run(f); } catch (err) { fail(err); } b.disabled = false; }; };

function domain(s) {
  body.innerHTML = `<form class="panel"><h3>1. Dirección segura</h3><p>Antes de escribir contraseñas, conviene que Llave tenga https.</p>${domainHelp()}
    ${codeField()}${field("Dominio", input("domain", s.domain, `required placeholder="llave.mihotel.com" autocapitalize="none" spellcheck="false"`))}
    <p data-msg aria-live="polite"></p><button type="submit" class="btn dark">Verificar</button></form>
    <p><button type="button" class="btn" data-skip>Seguir sin https (solo dentro de la red del hotel)</button></p>`;
  submit($("form"), async (f) => {
    $("[data-msg]").textContent = "Verificando… puede tardar hasta un minuto.";
    let r;
    try { r = await api("POST", "/setup/domain", { code: f.code.value, domain: f.domain.value }); } catch (e) { $("[data-msg]").textContent = ""; throw e; }
    $("[data-msg]").innerHTML = r.ok ? `${esc(r.message)}. <a class="btn dark" href="https://${esc(r.domain)}/instalar">Continuar en la dirección segura</a>` : esc(r.message);
  });
  $("[data-skip]").onclick = hotel;
}

function hotel() {
  body.innerHTML = `<form class="panel"><h3>Tu hotel</h3>${codeField()}
    <div class="row">${field("Nombre del hotel", input("name", "", "required maxlength=60"))}${field("Sede (opcional)", input("site", "", "maxlength=60"))}</div>
    <div class="row">${field("Razón social (opcional)", input("legal", "", "maxlength=120"))}${field("RUC (opcional)", input("ruc", "", `inputmode="numeric" maxlength="11" pattern="\\d{11}" title="11 dígitos"`))}</div>
    <h3>Primer administrador</h3>
    <div class="row">${field("Tu nombre", input("admin", "", `required maxlength="60"`))}${field("Usuario para entrar", input("username", "", `required pattern="[a-z0-9._\\-]{3,32}" title="De 3 a 32 minúsculas o números, sin espacios" autocapitalize="none" spellcheck="false"`))}</div>
    <div class="row">${field("Contraseña (mínimo 8)", `<input type="password" name="password" required minlength="8" autocomplete="new-password">`)}${field("Repite la contraseña", `<input type="password" name="again" required minlength="8" autocomplete="new-password">`)}</div>
    <p class="dark-muted">Llave empieza con habitaciones, tarifas y productos de ejemplo: cámbialos después en Configuración y Almacén.</p>
    <button type="submit" class="btn dark">Instalar</button></form>`;
  submit($("form"), async (f) => {
    const v = Object.fromEntries(new FormData(f));
    if (v.password !== v.again) throw new Error("Las contraseñas no coinciden");
    const r = await api("POST", "/setup", v);
    body.innerHTML = `<div class="panel"><h3>Llave está instalado</h3>${r.key ? `<p><b>Guarda esta clave de recuperación</b> en un lugar seguro, fuera del servidor. Sin ella, una copia de seguridad no puede leer los datos de los huéspedes. No se vuelve a mostrar.</p><p class="key">${esc(r.key)}</p><label class="al-check"><input type="checkbox" id="ok"> Ya la guardé</label>` : ""}<p><button type="button" class="btn dark" id="go" ${r.key ? "disabled" : ""}>Entrar</button></p></div>`;
    const go = $("#go"), ok = $("#ok");
    if (ok) ok.onchange = () => { go.disabled = !ok.checked; };
    go.onclick = () => { localStorage.setItem("llave_user", v.username); location.href = "/"; };
  });
}

const s = await api("GET", "/setup");
if (!s.needed) location.href = "/";
else if (location.protocol === "https:" || local) hotel();
else domain(s);
