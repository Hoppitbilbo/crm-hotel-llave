// Pedidos: piezas comunes a recepción y limpieza (texto del encargo, llamar y escribir por WhatsApp).
import { METHODS, esc, money } from "/static/common.js";

/** El servidor guarda el teléfono con el código del país. Un fijo del Perú no tiene WhatsApp. */
const hasWhatsapp = (phone) => !phone.startsWith("51") || /^519\d{8}$/.test(phone);

/** Botones para llamar o escribir. wa.me abre la app en el celular o la tablet; en la PC, la app de escritorio o WhatsApp Web.
 *  El mensaje va escrito: falta tocar «enviar». whatsapp: número aparte, si no es el mismo del teléfono. */
export function contactLinks({ phone, whatsapp: other }, name, message = "") {
  const chat = other || (phone && hasWhatsapp(phone) ? phone : null);
  const text = message ? `?text=${encodeURIComponent(message)}` : "";
  const whatsapp = chat
    ? `<a class="dbtn go" href="https://wa.me/${esc(chat)}${esc(text)}" target="_blank" rel="noopener noreferrer" aria-label="WhatsApp a ${esc(name)}">WhatsApp</a>` : "";
  return whatsapp + (phone ? `<a class="dbtn" href="tel:+${esc(phone)}" aria-label="Llamar a ${esc(name)}">Llamar</a>` : "");
}

const noteLine = (note) => (note ? `\nNota: ${note}` : "");
/** Al proveedor no se le dice la habitación: solo qué preparar. */
export const providerMessage = (order, hotel) =>
  `Hola, somos ${hotel}. ¿Pueden preparar ${order.qty} x ${order.order_text || order.product}?${noteLine(order.note)}`;
export const staffMessage = (order) =>
  `Por favor sube a la habitación ${order.room}: ${order.qty} x ${order.product}.${order.details ? `\n${order.details}` : ""}${noteLine(order.note)}`;

/** Qué hacer con el dinero al recoger: si se pagó en efectivo, lo lleva la persona que va. */
export function pickupPayment({ paid_method, cost_cents }) {
  if (paid_method === "efectivo") return `Lleva ${money(cost_cents)} en efectivo.`;
  if (paid_method) return `Ya está pagado por ${METHODS.find(([key]) => key === paid_method)[1]}.`;
  return "Sin pagar: pregunta en recepción.";
}
/** order: con los datos del proveedor. */
export const pickupMessage = (order) =>
  `Por favor recoge en ${order.provider}${order.address ? ` (${order.address})` : ""}: ${order.qty} x ${order.order_text || order.product}.${noteLine(order.note)}\n${pickupPayment({ ...order, cost_cents: order.total_cost_cents })}\nLuego súbelo a la habitación ${order.room}.${order.details ? `\n${order.details}` : ""}`;
