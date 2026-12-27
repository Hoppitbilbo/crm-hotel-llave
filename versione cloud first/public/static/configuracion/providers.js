// Proveedores: restaurantes y otros negocios a los que se les pide.
import { api, esc, onClick, toast } from "/static/common.js";
import { checkField, field, formModal } from "/static/configuracion/form.js";

const row = (provider, dishes) => `<tr style="${provider.active ? "" : "opacity:.55"}"><td>${esc(provider.name)}${provider.note ? `<br><span class="muted">${esc(provider.note)}</span>` : ""}</td><td class="mono"><a href="tel:+${esc(provider.phone)}">+${esc(provider.phone)}</a>${provider.whatsapp ? `<br><span class="muted">WhatsApp +${esc(provider.whatsapp)}</span>` : ""}</td>
  <td>${dishes}</td><td>${provider.active ? "Activo" : "Desactivado"}</td><td class="r"><button type="button" class="dbtn" data-provider="${provider.id}" aria-label="Editar ${esc(provider.name)}">Editar</button></td></tr>`;

export async function renderProviders(root) {
  const { providers, offers } = await api("GET", "/providers");
  root.innerHTML = `<p class="muted">Usa estos proveedores en Gastos e inventario. Para pedidos de comida, configura sus platos y precios en Productos y menú.</p>
    ${providers.length ? `<div class="panel"><table class="tbl"><thead><tr><th>Nombre</th><th>Teléfono</th><th>Platos</th><th>Estado</th><th></th></tr></thead><tbody>
      ${providers.map((provider) => row(provider, offers.filter((offer) => offer.provider_id === provider.id).length)).join("")}</tbody></table></div>` : ""}
    <button type="button" class="dbtn go" id="newProvider" style="margin-top:12px">+ Proveedor</button>`;
  onClick(root, {
    "[data-provider]": ({ dataset }) => edit(providers.find((provider) => provider.id === +dataset.provider), root),
    "#newProvider": () => edit({ active: true }, root),
  });
}

function edit(provider, root) {
  formModal(provider.id ? "Editar proveedor" : "Nuevo proveedor", `${field("Nombre", "name", provider.name, 'required maxlength="60" placeholder="ej. Anticuchos Doña Rosita"')}
    ${field("Teléfono", "phone", provider.phone && `+${provider.phone}`, 'type="tel" inputmode="tel" required placeholder="987 654 321"', "Para llamar. Si es celular, sirve también para WhatsApp.")}
    ${field("WhatsApp (si es otro número)", "whatsapp", provider.whatsapp && `+${provider.whatsapp}`, 'type="tel" inputmode="tel" placeholder="igual que el teléfono"')}
    ${field("Dirección (opcional)", "address", provider.address, 'maxlength="200" placeholder="ej. Jr. Lima 245, frente al parque"', "La ve quien va a recoger el pedido.")}
    ${field("Nota (opcional)", "note", provider.note, 'maxlength="200" placeholder="ej. abre a las 18:00"')}${checkField("Activo", "active", provider.active)}`, async ({ name, phone, whatsapp, address, note, active }) => {
    await api("POST", "/providers", { id: provider.id, name, phone, whatsapp, address, note, active: !!active });
    toast("Proveedor guardado");
    await renderProviders(root);
  });
}
