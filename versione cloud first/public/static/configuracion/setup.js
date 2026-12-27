// Primer ingreso del administrador: pide los datos del hotel paso a paso. Hasta guardarlos, vuelve a aparecer.
import { $, api, modal, toast } from "/static/common.js";
import { errorLine, onSubmit } from "/static/configuracion/form.js";
import { bindLogo, logoPicker, nameFields, taxFields } from "/static/configuracion/hotel.js";
import { reloadMe } from "/static/recepcion/state.js";

/** Los datos de ejemplo no se proponen: los campos empiezan vacíos. */
const hotel = { nombre_comercial: "", sede_nombre: "", razon_social: "", ruc: "" };

const STEPS = [
  { title: "¿Cómo se llama tu hotel?", fields: () => nameFields(hotel) },
  { title: "Datos de la empresa", fields: () => taxFields(hotel) },
];

export async function runSetup() {
  const { hotel: { logo } } = await api("GET", "/settings");
  const { el, close } = modal("");
  showStep(el, 0, () => showLogoStep(el, logo, close));
}

const progress = (step) => `<p class="muted">Paso ${step + 1} de ${STEPS.length + 1}</p>`;

function showStep(el, step, onSaved) {
  const { title, fields } = STEPS[step];
  const isLast = step === STEPS.length - 1;
  el.innerHTML = `${progress(step)}<h3>${title}</h3><form>${fields()}${errorLine}
    <div class="actions">${step ? '<button type="button" class="btn ghost" data-back>Atrás</button>' : '<button type="button" class="btn ghost" data-close>Más tarde</button>'}
    <button type="submit" class="btn dark">${isLast ? "Guardar" : "Siguiente"}</button></div></form>`;
  $("[data-back]", el)?.addEventListener("click", () => showStep(el, step - 1, onSaved));
  onSubmit($("form", el), async (data) => {
    Object.assign(hotel, data);
    if (!isLast) return showStep(el, step + 1, onSaved);
    await api("POST", "/settings/hotel", hotel);
    await reloadMe();
    onSaved();
  });
  $("input", el).focus();
}

function showLogoStep(el, logo, close) {
  el.innerHTML = `${progress(STEPS.length)}<h3>Tu logo (opcional)</h3>${logoPicker(logo)}
    <p class="muted">Ahora revisa las habitaciones y los precios: vienen con ejemplos.</p>
    <div class="actions"><button type="button" class="btn dark" data-finish>Ir a Configuración</button></div>`;
  bindLogo(el, (newLogo) => showLogoStep(el, newLogo, close));
  $("[data-finish]", el).addEventListener("click", () => {
    close();
    toast("Hotel configurado");
    location.hash = "configuracion";
  });
  $("[data-finish]", el).focus();
}
