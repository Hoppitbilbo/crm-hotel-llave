// Módulos: comprobantes de SUNAT y nombres desde RENIEC.
import { $, api, esc, onClick, toast } from "/static/common.js";
import { confirmModal, errorLine, field, onSubmit } from "/static/configuracion/form.js";
import { renderTrial } from "/static/configuracion/nubefact.js";
import { reloadMe } from "/static/recepcion/state.js";

const SERIES = [["serie_boleta", "Boleta"], ["serie_factura", "Factura"], ["serie_nc_boleta", "Nota de crédito de boleta"], ["serie_nc_factura", "Nota de crédito de factura"]];

const switchButton = (id, active, label, disabled = false) =>
  `<button type="button" class="cfg-switch" role="switch" id="${id}" aria-checked="${active}" ${disabled ? "disabled" : ""}><i aria-hidden="true"></i><span>${label}</span></button>`;

function sunatPanel({ active, blocker, simulated, series }) {
  const cannotActivate = !active && blocker;
  return `<div class="panel cfg-panel">${switchButton("sunatSwitch", active, "Emitir boletas y facturas con Llave (SUNAT)", cannotActivate)}
    <p class="muted">${active ? "Cada cobro genera un comprobante numerado." : "Llave registra el cobro y, si quieres, el número de la boleta hecha con otro sistema."}</p>
    ${cannotActivate ? `<div class="note-box">${esc(blocker)}.</div>` : ""}
    ${active && simulated ? '<div class="note-box bad">El envío a SUNAT es simulado: los comprobantes salen como «aceptado», pero no llegan a SUNAT. No los entregues a clientes reales.</div>' : ""}
    <form><h4 class="sub">Series</h4><div class="row">${SERIES.map(([key, label]) => field(label, key, series[key], 'required maxlength="4" autocapitalize="characters"')).join("")}</div>
    <p class="muted">Si cambias una serie, la numeración de la nueva empieza en 1.</p>${errorLine}<button type="submit" class="btn dark">Guardar series</button></form></div>`;
}

const reniecPanel = ({ active, has_token }) => `<div class="panel cfg-panel"><form>
    ${switchButton("reniecSwitch", active, "Completar el nombre a partir del DNI (RENIEC)")}
    <p class="muted">Usa el servicio de pago Decolecta. El token se guarda cifrado y no se vuelve a mostrar.</p>
    ${field(has_token ? "Token guardado. Pega otro para cambiarlo" : "Token de Decolecta", "token", "", `type="password" autocomplete="new-password" ${has_token ? 'placeholder="••••••••"' : ""}`)}
    ${errorLine}<button type="submit" class="btn dark">Guardar token</button></form></div>`;

export async function renderModules(root) {
  const { sunat, reniec } = await api("GET", "/settings");
  root.innerHTML = `<div class="cfg-stack">${sunatPanel(sunat)}
    ${sunat.can_test_nubefact ? '<section class="panel cfg-panel cfg-nubefact"></section>' : ""}
    ${reniecPanel(reniec)}</div>`;
  const [sunatForm, reniecForm] = root.querySelectorAll("form");
  if (window.llaveDemo) {
    reniecForm.parentElement.innerHTML = "<h3>RENIEC</h3><p>Prueba el autocompletado con los DNI ficticios 00000001 y 00000002. La demo no consulta documentos reales.</p>";
  }
  const reload = async (message) => { await reloadMe(); toast(message); await renderModules(root); };
  const setSunat = async (active) => {
    await api("POST", "/settings/sunat", { active });
    await reload(active ? "SUNAT activado" : "SUNAT desactivado");
  };
  const setReniec = async (active, token) => {
    await api("POST", "/settings/reniec", { active, token: token || null });
    await reload(active ? "RENIEC activado" : "RENIEC desactivado");
  };
  onClick(root, {
    "#sunatSwitch": () => (sunat.active
      ? confirmModal("Desactivar SUNAT", `Los próximos cobros no tendrán boleta ni factura de Llave. Los comprobantes ya emitidos se siguen viendo.${sunat.blocker ? `<br><br><b>No podrás volver a activarlo por ahora.</b> ${esc(sunat.blocker)}.` : ""}`, "Desactivar", () => setSunat(false))
      : setSunat(true)),
    "#reniecSwitch": () => setReniec(!reniec.active, reniecForm.elements.token.value),
  });
  onSubmit(sunatForm, async (data) => { await api("POST", "/settings/series", data); toast("Series guardadas"); });
  onSubmit(reniecForm, async ({ token }) => {
    if (!token) throw new Error("Pega el token de Decolecta");
    await setReniec(reniec.active, token);
  });
  if (sunat.can_test_nubefact) await renderTrial($(".cfg-nubefact", root));
}
