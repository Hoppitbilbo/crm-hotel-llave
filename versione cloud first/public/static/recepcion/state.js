// Datos compartidos por las vistas de recepción. Una vista que depende del tablero se suscribe con
// onRefresh: así este módulo no necesita conocer ninguna vista.
import { api } from "/static/common.js";

export const state = { me: null, board: null, incidents: [], products: [], tab: "tablero", clockOffset: 0 };

export const STATE_LABEL = { libre: "Libre", ocupada: "Ocupada", por_limpiar: "Por limpiar", limpiando: "Limpiando", bloqueada: "Bloqueada" };

/** Hora del servidor: el reloj del equipo puede estar mal. */
export const now = () => Date.now() + state.clockOffset;
export const isAdmin = () => state.me.role === "admin";
export const hasSunat = () => state.me.features.sunat;
export const findRoom = (id) => state.board?.rooms.find((room) => room.id === id);
export const findProduct = (id) => state.products.find((product) => product.id === id);
/** Productos en venta: activos y que no son insumos de limpieza. */
export const sellableProducts = () => state.products.filter((product) => product.active && !product.amenity);
/** Lo que va a la habitación abre un pedido: no se vende en el mostrador. */
export const counterProducts = () => sellableProducts().filter((product) => !product.room_service);
export const isSoldOut = (product) => product.stock !== null && product.stock <= 0;

export async function loadProducts() {
  state.products = (await api("GET", "/products")).products;
}

const identityListeners = [];
export const onIdentity = (listener) => identityListeners.push(listener);

/** Usuario, hotel, logo y módulos activos. Al cambiar la configuración se vuelve a leer y se avisa a la cabecera. */
export async function reloadMe() {
  state.me = await api("GET", "/me");
  identityListeners.forEach((listener) => listener());
}

const listeners = [];
export const onRefresh = (listener) => listeners.push(listener);

/** Vuelve a leer tablero e incidencias y avisa a las vistas suscritas. */
export async function refresh() {
  try {
    const [board, { incidents }] = await Promise.all([api("GET", "/board"), api("GET", "/incidents")]);
    state.board = board;
    state.incidents = incidents;
    state.clockOffset = new Date(board.now) - Date.now();
    listeners.forEach((listener) => listener());
  } catch (error) { console.warn(error); }
}
