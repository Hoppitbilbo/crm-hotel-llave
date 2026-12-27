// Formularios que se redibujan enteros: lo escrito vive en un objeto (form), no en el DOM.
// data-k="ruta": campo que se escribe. data-set="ruta" + data-val: opción que se elige.
import { METHODS, api, docTypes, esc, money } from "/static/common.js";
import { hasSunat, state } from "/static/recepcion/state.js";

const DEFAULT_ID_LIMIT_CENTS = 70000;

const getPath = (object, path) => path.split(".").reduce((value, key) => value?.[key], object);
function setPath(object, path, value) {
  const keys = path.split(".");
  const last = keys.pop();
  const parent = keys.reduce((current, key) => (current[key] ??= {}), object);
  parent[last] = value;
}
/** Valor de un campo, listo para el atributo value. */
export const fieldValue = (form, path) => esc(getPath(form, path) ?? "");

/** Aplica la opción de un botón data-set. */
export const applyChoice = (form, { dataset }) => setPath(form, dataset.set, /^\d+$/.test(dataset.val) ? +dataset.val : dataset.val);

export function bindInputs(root, form) {
  root.querySelectorAll("[data-k]").forEach((input) => {
    const store = () => setPath(form, input.dataset.k, input.value);
    input.addEventListener("input", store);
    input.addEventListener("change", store);
  });
  root.querySelectorAll("[data-dni]").forEach(input => {
    const path = input.dataset.dni;
    const person = getPath(form, path);
    const type = root.querySelector(`[data-k="${path}.doc_type"]`);
    const name = root.querySelector(`[data-k="${path}.name"]`);
    const hint = document.createElement("small");
    hint.className = "dni-status";
    hint.setAttribute("role", "status");
    name.closest("label").append(hint);
    const demo = window.llaveDemo?.names;
    if (demo && demo.get(person.doc) === person.name && person.name) autoNames.set(person, person.name);
    function update(changed) {
      const isDni = type.value === "DNI";
      input.inputMode = isDni ? "numeric" : "text";
      const dni = input.value.trim();
      if (changed && autoNames.has(person)) {
        if (person.name === autoNames.get(person)) name.value = person.name = "";
        autoNames.delete(person);
      }
      if (changed) pending.delete(person);
      hint.textContent = "";
      if (!isDni) return;
      if (!demo && !state.me.features.reniec) {
        hint.textContent = "RENIEC desactivado. Escribe el nombre a mano.";
        return;
      }
      hint.textContent = demo ? "Demo ficticia · Prueba 00000001 o 00000002" : "El nombre se completa con los 8 dígitos del DNI.";
      if (!/^\d{8}$/.test(dni)) return;
      if (demo) {
        const example = demo.get(dni);
        if (!example) hint.textContent = "Solo datos ficticios. Usa 00000001 o 00000002.";
        else if (changed) {
          name.value = person.name = example;
          autoNames.set(person, example);
        }
        return;
      }
      if (!changed && !pending.has(person)) return;
      const request = pending.get(person) ?? api("GET", `/dni?numero=${dni}`);
      pending.set(person, request);
      hint.textContent = "Buscando en RENIEC…";
      const current = () => pending.get(person) === request && root.contains(input) &&
        getPath(form, path) === person && type.value === "DNI" && input.value.trim() === dni;
      request.then(result => {
        if (!current()) return;
        name.value = person.name = result.name;
        autoNames.set(person, result.name);
        hint.textContent = "Nombre completado con RENIEC";
      }, error => {
        if (current()) hint.textContent = error.message;
      }).finally(() => { if (pending.get(person) === request) pending.delete(person); });
    }
    name.addEventListener("input", () => {
      autoNames.delete(person);
      pending.delete(person);
      hint.textContent = "";
    });
    input.addEventListener("input", () => update(true));
    type.addEventListener("change", () => update(true));
    update(false);
  });
}

// Solo durante la edición de esta persona. No conservar DNI en una caché global.
const autoNames = new WeakMap();
const pending = new WeakMap();

// ---------- piezas comunes ----------
const choice = (path, value, label, selected) => `<button data-set="${path}" data-val="${value}" class="${selected ? "on" : ""}">${label}</button>`;
/** Botones para elegir un valor. options: [valor, texto]. */
export const segment = (form, path, options) =>
  `<div class="seg">${options.map(([value, label]) => choice(path, value, label, getPath(form, path) === value)).join("")}</div>`;
export const methodSegment = (form) => segment(form, "method", METHODS);
export const docTypeOptions = (selected) => docTypes.map((type) => `<option ${selected === type ? "selected" : ""}>${type}</option>`).join("");

// ---------- comprobante ----------
export const newReceipt = () => ({ kind: "boleta", doc_type: "DNI" });

const externalReceipt = (form) => `<div class="d-sec"><label>Comprobante</label>
      <label class="field"><span>N° de boleta o factura hecha aparte (opcional)</span><input data-k="external_ref" value="${fieldValue(form, "external_ref")}" maxlength="40" autocomplete="off" placeholder="ej. B001-245"></label></div>`;

const facturaFields = (form) => `<div class="row"><label class="field"><span>RUC</span><input data-k="receipt.doc" value="${fieldValue(form, "receipt.doc")}" inputmode="numeric" maxlength="11" placeholder="20xxxxxxxxx"></label>
       <label class="field"><span>Razón social</span><input data-k="receipt.name" value="${fieldValue(form, "receipt.name")}"></label></div>`;

function boletaFields(form, totalCents) {
  const limit = state.board?.boleta_identificar_desde ?? DEFAULT_ID_LIMIT_CENTS;
  const mustIdentify = totalCents > limit;
  return `<div class="row3"><label class="field"><span>Doc.</span><select data-k="receipt.doc_type">${docTypeOptions(form.receipt.doc_type)}</select></label>
       <label class="field"><span>Número ${mustIdentify ? "(obligatorio)" : "(opcional)"}</span><input data-k="receipt.doc" data-dni="receipt" value="${fieldValue(form, "receipt.doc")}" autocomplete="off"></label>
       <label class="field"><span>Nombre</span><input data-k="receipt.name" value="${fieldValue(form, "receipt.name")}"></label></div>
       ${mustIdentify ? `<div class="note-box">Boleta mayor a ${money(limit)}: SUNAT pide identificar al cliente.</div>` : ""}`;
}

/** Bloque de comprobante: boleta (identificación opcional u obligatoria) o factura (RUC).
 *  Sin módulo SUNAT: solo el número (opcional) del comprobante hecho en otro sistema. */
export function receiptBlock(form, totalCents) {
  if (!hasSunat()) return externalReceipt(form);
  const fields = form.receipt.kind === "factura" ? facturaFields(form) : boletaFields(form, totalCents);
  const kinds = segment(form, "receipt.kind", [["boleta", "Boleta"], ["factura", "Factura"]]);
  return `<div class="d-sec"><label>Comprobante</label>${kinds}<div style="margin-top:10px">${fields}</div></div>`;
}

function receiptBody({ kind, doc_type, doc, name }) {
  const cleanDoc = (doc || "").trim(), cleanName = (name || "").trim();
  if (kind === "factura") return { kind, doc_type: "RUC", doc: cleanDoc, name: cleanName };
  return { kind: "boleta", doc_type: doc ? doc_type || "DNI" : null, doc: cleanDoc || null, name: cleanName || null };
}
/** Datos del comprobante para el cobro: según el módulo SUNAT, comprobante electrónico o referencia externa. */
export const billing = (form) => (hasSunat()
  ? { receipt: receiptBody(form.receipt) }
  : { external_ref: (form.external_ref || "").trim() || null });

/** Texto del aviso de cobro, con enlace para imprimir si se emitió un comprobante. */
export const receiptToast = (receipt, message) => (receipt?.code
  ? `${message} · <b>${esc(receipt.code)}</b> ${money(receipt.total_cents)} · <a href="#" data-print="${receipt.id}">imprimir</a>`
  : message);
export const RECEIPT_TOAST_MS = 7000;
