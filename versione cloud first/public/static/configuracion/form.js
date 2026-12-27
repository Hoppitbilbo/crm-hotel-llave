// Piezas de los formularios de configuración: <form> nativo, con el error escrito junto al botón.
import { $, esc, modal } from "/static/common.js";

export const cents = (value) => (value / 100).toFixed(2);

/** attrs: atributos HTML ya escritos (required, pattern…). hint: ayuda debajo del campo. */
export const field = (label, name, value, attrs = "", hint = "") => `<label class="field"><span>${label}</span>
    <input class="inp" name="${name}" value="${esc(value ?? "")}" autocomplete="off" ${attrs}>${hint ? `<small class="cfg-hint">${hint}</small>` : ""}</label>`;
export const numberField = (label, name, value, min, max, hint) => field(label, name, value, `type="number" inputmode="numeric" min="${min}" max="${max}" step="1" required`, hint);
export const moneyField = (label, name, value) => field(label, name, value == null ? "" : cents(value), 'type="number" inputmode="decimal" min="0" step="0.01" required');
export const selectField = (label, name, options, selected) => `<label class="field"><span>${label}</span><select class="inp" name="${name}">${options.map(([value, text]) =>
  `<option value="${esc(value)}" ${String(value) === String(selected) ? "selected" : ""}>${esc(text)}</option>`).join("")}</select></label>`;
export const checkField = (label, name, checked) => `<label class="cfg-check"><input type="checkbox" name="${name}" ${checked ? "checked" : ""}> ${label}</label>`;
export const errorLine = '<p class="cfg-error" role="alert"></p>';

/** handler recibe los datos del formulario; si falla, el mensaje queda a la vista y se puede corregir. */
export function onSubmit(form, handler) {
  form.onsubmit = async (event) => {
    event.preventDefault();
    const button = $("[type=submit]", form), error = $(".cfg-error", form);
    button.disabled = true;
    error.textContent = "";
    try { await handler(Object.fromEntries(new FormData(form))); } catch (e) { error.textContent = e.message; }
    button.disabled = false;
  };
}

/** Formulario en una ventana: se cierra solo si se guardó. */
export function formModal(title, fields, handler) {
  const { el, close } = modal(`<h3>${esc(title)}</h3><form>${fields}${errorLine}
    <div class="actions"><button type="button" class="btn ghost" data-close>Cancelar</button><button type="submit" class="btn dark">Guardar</button></div></form>`);
  onSubmit($("form", el), async (data) => { await handler(data); close(); });
}

/** Pide confirmación antes de una acción que quita algo. text puede llevar HTML propio. */
export function confirmModal(title, text, label, action) {
  const { el, close } = modal(`<h3>${esc(title)}</h3><form><p>${text}</p>${errorLine}
    <div class="actions"><button type="button" class="btn ghost" data-close>Cancelar</button><button type="submit" class="btn danger">${label}</button></div></form>`);
  onSubmit($("form", el), async () => { await action(); close(); });
  $("[data-close]", el).focus();
}
