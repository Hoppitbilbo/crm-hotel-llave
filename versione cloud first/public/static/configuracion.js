// Configuración (solo administración): se descarga al abrir la pestaña. Cada sección tiene su módulo.
import { $, onClick } from "/static/common.js";
import { renderGuide } from "/static/configuracion/guide.js";
import { renderHotel } from "/static/configuracion/hotel.js";
import { renderModules } from "/static/configuracion/modules.js";
import { renderProducts } from "/static/configuracion/products.js";
import { renderProviders } from "/static/configuracion/providers.js";
import { renderRooms } from "/static/configuracion/rooms.js";
import { renderRules } from "/static/configuracion/rules.js";

export { runSetup } from "/static/configuracion/setup.js";

// el estilo se descarga con el módulo; se espera para no mostrar la pantalla sin él
await new Promise((resolve) => {
  document.head.append(Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/static/configuracion.css", onload: resolve, onerror: resolve }));
});

const SECTIONS = {
  asistente: { label: "Asistente", render: renderGuide },
  hotel: { label: "Hotel", render: renderHotel },
  habitaciones: { label: "Habitaciones y tarifas", render: renderRooms },
  productos: { label: "Productos y menú", render: renderProducts },
  proveedores: { label: "Proveedores", render: renderProviders },
  modulos: { label: "SUNAT y RENIEC", render: renderModules },
  reglas: { label: "Reglas", render: renderRules },
};
let section = "hotel";

export function showProviders() {
  section = "proveedores";
  location.hash = "configuracion";
}

export async function render(view) {
  view.innerHTML = `<h2 class="sec">Configuración</h2>
    <nav class="seg cfg-nav" aria-label="Secciones de configuración">${Object.entries(SECTIONS).map(([name, { label }]) =>
      `<button type="button" data-section="${name}" class="${name === section ? "on" : ""}" ${name === section ? 'aria-current="page"' : ""}>${label}</button>`).join("")}</nav>
    <div id="cfgBody"></div>`;
  onClick($(".cfg-nav", view), { "[data-section]": (button) => { section = button.dataset.section; return render(view); } });
  await SECTIONS[section].render($("#cfgBody", view));
}
