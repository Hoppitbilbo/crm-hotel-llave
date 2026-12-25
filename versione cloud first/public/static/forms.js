// Llave — tablas, formularios y botones comunes a Personal y Almacén.
import { esc, toast, fail, modal } from "/static/common.js";

const $ = (s, el = document) => el.querySelector(s);
export const options = (list, sel) => list.map(([k, l]) => `<option value="${esc(k)}" ${String(k) === String(sel ?? "") ? "selected" : ""}>${esc(l)}</option>`).join("");
export const field = (l, input) => `<label class="field"><span>${l}</span>${input}</label>`;
export const input = (name, value = "", attrs = "") => `<input name="${name}" value="${esc(value)}" autocomplete="off" ${attrs}>`;
export const select = (name, list, sel, attrs = "") => `<select name="${name}" ${attrs}>${options(list, sel)}</select>`;
// sin separador de miles: "1,500" no puede entenderse como 1.50
export const amount = (name, cents) => input(name, cents == null ? "" : (cents / 100).toFixed(2), `inputmode="decimal" required pattern="\\d+([.,]\\d{1,2})?" title="Solo números, sin separador de miles. Ej. 1500.00"`);
export const table = (name, head, rows, empty) => `<div class="panel" role="region" tabindex="0" aria-label="${name}"><table class="tbl"><thead><tr>${head.map((h) =>
  h.startsWith(">") ? `<th class="r">${h.slice(1)}</th>` : `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.join("") || `<tr><td colspan="${head.length}" class="dark-muted">${empty}</td></tr>`}</tbody></table></div>`;
export const chip = (cls, text) => `<span class="st-chip ${cls}">${esc(text)}</span>`;

/** Formulario en un modal. save(datos, form) hace la llamada; al terminar cierra, avisa y vuelve a cargar. */
export function form(title, html, { ok = "Guardar", danger = false, done, reload, save }) {
  const m = modal(`<form><h3>${esc(title)}</h3>${html}
    <div class="actions"><button type="button" class="btn ghost" data-close>Cancelar</button><button type="submit" class="btn ${danger ? "danger" : "dark"}">${esc(ok)}</button></div></form>`);
  const f = $("form", m.el), btn = $("[type=submit]", f);
  f.onsubmit = async (e) => {
    e.preventDefault();
    btn.disabled = true;
    try {
      const out = await save(Object.fromEntries(new FormData(f)), f);
      m.close();
      toast(typeof done === "function" ? done(out) : done);
      await reload();
    } catch (err) { fail(err); btn.disabled = false; }
  };
  return f;
}
/** Un solo manejador de clics por sección: data-<acción>="id". */
export function actions(root, map) {
  root.onclick = async (e) => {
    const b = e.target.closest("button[data-do]");
    if (!b) return;
    try { await map[b.dataset.do](+b.dataset.id); } catch (err) { fail(err); }
  };
}
export const act = (name, text, id = "", cls = "") => `<button type="button" class="dbtn ${cls}" data-do="${name}" data-id="${id}">${text}</button>`;
