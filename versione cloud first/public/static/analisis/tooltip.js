// Tooltip único para todos los gráficos (puntero, toque y teclado).
// data-tip: filas [valor, etiqueta, color] en JSON; se insertan con textContent.
import { esc } from "/static/common.js";

const MARGIN = 8, GAP = 14;

export const tipAttr = (rows) => `data-tip="${esc(JSON.stringify(rows))}"`;

let box = null;

function createBox() {
  box = document.createElement("div");
  box.className = "an-tip";
  box.setAttribute("aria-hidden", "true");
  document.body.append(box);
}

const element = (tag, text = "") => Object.assign(document.createElement(tag), { textContent: text });

function tipRow([value, label, color]) {
  const row = element("div");
  if (color) {
    const key = element("i");
    key.style.background = color;
    row.append(key);
  }
  row.append(element("b", value));
  if (label) row.append(element("span", label));
  return row;
}

export function showTip(x, y, rows) {
  if (!box) createBox();
  box.replaceChildren(...rows.map(tipRow));
  box.hidden = false;
  const { offsetWidth: width, offsetHeight: height } = box;
  const above = y - height - GAP;
  box.style.left = `${Math.max(MARGIN, Math.min(x + GAP, innerWidth - width - MARGIN))}px`;
  box.style.top = `${above < MARGIN ? y + 18 : above}px`;
}

export function hideTip() {
  if (box) box.hidden = true;
}

/** Barras, celdas y segmentos: cualquier elemento con data-tip dentro de root. Se llama una sola vez. */
export function bindTips(root) {
  const show = (event) => {
    const target = event.target.closest("[data-tip]");
    if (!target) return;
    const { left, top, width } = target.getBoundingClientRect();
    showTip(event.clientX ?? left + width / 2, event.clientY ?? top, JSON.parse(target.dataset.tip));
  };
  root.addEventListener("pointermove", (event) => {
    if (event.target.closest("[data-tip]")) show(event);
    // las líneas de tiempo (svg con tabindex) manejan su propio tooltip
    else if (!event.target.closest("svg[tabindex]")) hideTip();
  });
  root.addEventListener("pointerdown", show);
  root.addEventListener("pointerleave", hideTip);
  root.addEventListener("focusin", show);
  root.addEventListener("focusout", hideTip);
  addEventListener("scroll", hideTip, { passive: true });
}
