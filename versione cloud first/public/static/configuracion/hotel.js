// Datos del hotel y logotipo.
import { $, api, esc, onClick, toast } from "/static/common.js";
import { errorLine, field, onSubmit } from "/static/configuracion/form.js";
import { reloadMe } from "/static/recepcion/state.js";

const MAX_LOGO_SIDE = 512;
const RUC_ATTRS = 'inputmode="numeric" maxlength="11" pattern="\\d{11}" title="11 dígitos"';

export const nameFields = (hotel) => `${field("Nombre del hotel", "nombre_comercial", hotel.nombre_comercial, 'required minlength="2" maxlength="100"')}
  ${field("Sede (opcional)", "sede_nombre", hotel.sede_nombre, 'maxlength="100"', "Si tienes un solo local, déjalo vacío.")}`;
export const taxFields = (hotel) => `${field("Razón social", "razon_social", hotel.razon_social, 'maxlength="100"')}
  ${field("RUC", "ruc", hotel.ruc, RUC_ATTRS, "Sale en los comprobantes. Puedes ponerlo más tarde.")}`;
export const logoPicker = (logo) => `<div class="cfg-logo"><div class="cfg-logo-box">${logo ? `<img src="${esc(logo)}" alt="Logo actual">` : "<span>Sin logo</span>"}</div>
  <div><label class="dbtn cfg-file">Elegir logo<input type="file" accept="image/png,image/jpeg,image/webp" data-logo></label>
  ${logo ? '<button type="button" class="dbtn" data-logo-remove>Quitar</button>' : ""}
  <small class="cfg-hint">PNG, JPG o WEBP. Se ajusta solo al tamaño correcto.</small></div></div>`;

/** El logo se reduce aquí: así cualquier foto del celular sirve. PNG conserva el fondo transparente. */
async function shrink(file) {
  const image = await createImageBitmap(file).catch(() => { throw new Error("No se pudo leer la imagen: usa PNG, JPG o WEBP"); });
  const scale = Math.min(1, MAX_LOGO_SIDE / Math.max(image.width, image.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
  // WEBP pesa mucho menos; Safari no lo genera y devuelve PNG
  return canvas.toDataURL("image/webp", 0.9);
}

/** root contiene logoPicker. onChange recibe la dirección del logo nuevo, o null. */
export function bindLogo(root, onChange) {
  const save = async (data) => {
    const { logo } = await api("POST", "/settings/logo", { data });
    await reloadMe();
    onChange(logo);
  };
  $("[data-logo]", root).onchange = async ({ target }) => {
    const [file] = target.files;
    if (!file) return;
    try { await save(await shrink(file)); toast("Logo guardado"); } catch (error) { toast(esc(error.message), true); }
    target.value = "";
  };
  onClick(root, { "[data-logo-remove]": () => save(null) });
}

export async function renderHotel(root) {
  const { hotel } = await api("GET", "/settings");
  root.innerHTML = `<div class="panel cfg-panel"><h4 class="sub">Logo</h4><div id="cfgLogo">${logoPicker(hotel.logo)}</div>
    <form><h4 class="sub">Datos</h4>${nameFields(hotel)}${taxFields(hotel)}${errorLine}
    <button type="submit" class="btn dark">Guardar</button></form></div>`;
  const picker = $("#cfgLogo", root);
  const drawLogo = (logo) => { picker.innerHTML = logoPicker(logo); bindLogo(picker, drawLogo); };
  bindLogo(picker, drawLogo);
  onSubmit($("form", root), async (data) => {
    await api("POST", "/settings/hotel", data);
    await reloadMe();
    toast("Datos del hotel guardados");
  });
}
