import { $, api, esc } from "/static/common.js";
import { checkField, errorLine, onSubmit } from "/static/configuracion/form.js";

const path = "/settings/nubefact";

export async function renderTrial(root) {
  const { configured, code, payload, attempted } = await api("GET", path);
  root.innerHTML = `<h3>NUBEFACT · Pruebas</h3>
    <p>Boleta ${esc(code)} · Alojamiento ficticio · S/ ${payload.total.toFixed(2)}. La caja y la cola SUNAT de Llave no cambian.</p>
    <details><summary>Ver JSON de prueba</summary><pre>${esc(JSON.stringify(payload, null, 2))}</pre></details>
    ${configured ? `<div class="note-box">La ruta no permite distinguir una cuenta real de una cuenta de prueba. Verifica la cuenta y la numeración en NUBEFACT antes de generar. Se solicita desactivar el envío automático a SUNAT y al cliente.</div>
      <form>${checkField("Confirmo que la cuenta es de prueba y el número está libre", "confirmed", false)}
        ${errorLine}<button type="submit" class="btn dark">Generar en NUBEFACT</button></form>
      <p class="muted" data-attempt>Número reservado. Consulta el estado sin repetir el envío.</p>
      <form>${errorLine}<button type="submit" class="btn ghost">Consultar en NUBEFACT</button></form>
      <p role="status"></p>` : `<p class="muted">Vista previa local. Para habilitar la prueba, configura NUBEFACT_TEST_URL, NUBEFACT_TEST_TOKEN y NUBEFACT_TEST_BOLETA en el servidor y reinicia la demo.</p>`}`;
  if (!configured) return;
  const [generate, consult] = root.querySelectorAll("form");
  const status = $('[role="status"]', root);
  const showAttempt = (sent) => {
    generate.hidden = sent;
    $("[data-attempt]", root).hidden = !sent;
  };
  showAttempt(attempted);
  generate.elements.confirmed.required = true;
  const run = async (action) => {
    const sending = action === "generate";
    const other = $("button", sending ? consult : generate);
    other.disabled = true;
    status.textContent = "Esperando respuesta de NUBEFACT…";
    for (const error of root.querySelectorAll(".cfg-error")) error.textContent = "";
    try {
      const result = await api("POST", path, { action, code, confirm_test: sending && generate.elements.confirmed.checked });
      const files = ["pdf", "xml", "cdr"].filter((key) => result[key]).join(", ").toUpperCase();
      status.textContent = `NUBEFACT reconoce ${code}. ${files ? "Archivos disponibles: " + files : "Sin archivos disponibles."} Esta consulta no acredita validez fiscal.`;
      showAttempt(true);
    } catch (error) {
      if (!sending) {
        status.textContent = "";
        throw error;
      }
      showAttempt(true);
      status.textContent = error.message;
    } finally {
      other.disabled = false;
    }
  };
  onSubmit(generate, () => run("generate"));
  onSubmit(consult, () => run("consult"));
}
